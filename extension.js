import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

const SHELL_COMMS = new Set([
    'bash', 'zsh', 'fish', 'sh', 'dash', 'nu', 'xonsh',
]);

const WM_CLASS_TERMINALS = new Set([
    'gnome-terminal-server',
    'org.gnome.Console',
    'org.gnome.Ptyxis',
    'kitty',
    'Alacritty',
    'foot',
    'com.mitchellh.ghostty',
]);

export default class ContextBarExtension extends Extension {
    enable() {
        this._buildPanel();
        this._terminalPollId = 0;
        this._terminalPollWindow = null;

        global.display.connectObject(
            'notify::focus-window',
            () => this._onFocusWindowChanged(),
            this._indicator,
        );
        this._onFocusWindowChanged();
    }

    disable() {
        this._stopTerminalPolling();
        this._indicator?.destroy();
        this._indicator = null;
        this._label = null;
    }

    _buildPanel() {
        this._indicator = new PanelMenu.Button(0.0, this.metadata.name, false);

        this._label = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._indicator.add_child(this._label);

        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    _setLabel(text) {
        if (this._label)
            this._label.text = text ?? '';
    }

    _onFocusWindowChanged() {
        const window = global.display.focus_window;
        if (!window) {
            log('[context-bar] focus: none');
            this._stopTerminalPolling();
            this._setLabel('');
            return;
        }

        const wmClass = window.get_wm_class();
        const isTerminal = this._isTerminal(wmClass);
        log(`[context-bar] focus wm_class=${wmClass} terminal=${isTerminal}`);

        if (!isTerminal) {
            this._stopTerminalPolling();
            this._setLabel('');
            return;
        }

        this._startTerminalPolling(window);
    }

    _startTerminalPolling(window) {
        this._terminalPollWindow = window;
        this._refreshTerminalLabel(window);

        if (this._terminalPollId)
            return;

        this._terminalPollId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            1,
            () => {
                const focused = global.display.focus_window;
                if (!focused || focused !== this._terminalPollWindow) {
                    this._stopTerminalPolling();
                    return GLib.SOURCE_REMOVE;
                }

                this._refreshTerminalLabel(focused);
                return GLib.SOURCE_CONTINUE;
            },
        );
    }

    _stopTerminalPolling() {
        if (this._terminalPollId) {
            GLib.Source.remove(this._terminalPollId);
            this._terminalPollId = 0;
        }
        this._terminalPollWindow = null;
    }

    _refreshTerminalLabel(window) {
        const {label, cwd, pid, title, pts} = this._gitBranchLabelForWindow(window);
        log(`[context-bar] pid=${pid} pts=${pts ?? '?'} cwd=${cwd ?? '?'} label=${label} title=${title}`);
        if (global.display.focus_window === window)
            this._setLabel(label);
    }

    _isTerminal(wmClass) {
        return wmClass != null && WM_CLASS_TERMINALS.has(wmClass);
    }

    _gitBranchLabelForWindow(window) {
        const pid = window.get_pid();
        const title = window.get_title() ?? '';
        if (!pid)
            return {label: '—', cwd: null, pid: 0, title, pts: null};

        const wmClass = window.get_wm_class();
        const picked = this._resolveGitCwd(pid, wmClass, window);
        if (!picked)
            return {label: '—', cwd: null, pid, title, pts: null};

        const branch = this._readGitBranch(picked.cwd);
        return {
            label: branch ?? '—',
            cwd: picked.cwd,
            pid: picked.pid,
            title,
            pts: picked.pts ?? null,
        };
    }

    /**
     * Match the focused terminal tab to its shell via /dev/pts (Ptyxis titles
     * are "user@host:~", not the project path).
     */
    _resolveGitCwd(rootPid, wmClass, window) {
        const windowPts = this._collectPtsFromTree(rootPid);
        if (windowPts.size === 0 && wmClass === 'org.gnome.Ptyxis')
            this._addPtyxisPts(windowPts);

        const targetWayland = this._readProcEnvVar(rootPid, 'WAYLAND_DISPLAY');
        let shells = this._collectShellGitCwds().filter(shell =>
            !targetWayland || shell.waylandDisplay === targetWayland);

        if (wmClass === 'org.gnome.Ptyxis') {
            const ptyxisPids = this._listPidsByCommPrefix('ptyxis');
            const nestedShells = shells.filter(shell =>
                this._isDescendantOfAny(shell.pid, ptyxisPids));
            if (nestedShells.length > 0)
                shells = nestedShells;
        }

        if (shells.length === 0)
            return null;

        log(`[context-bar] shells=${shells.length} wayland=${targetWayland ?? '?'} windowPts=${[...windowPts].join(',') || 'none'}`);

        if (windowPts.size > 0) {
            const matched = shells.filter(shell => shell.pts && windowPts.has(shell.pts));
            if (matched.length > 0)
                return matched.reduce((a, b) => (a.pid > b.pid ? a : b));
        }

        const fromTree = this._pickShellInTree(rootPid, shells);
        if (fromTree)
            return fromTree;

        return this._pickGitCwd(shells, window);
    }

    _pickShellInTree(rootPid, shells) {
        const shellByPid = new Map(shells.map(s => [s.pid, s]));
        const seen = new Set();
        const queue = [rootPid];

        while (queue.length > 0) {
            const pid = queue.shift();
            if (seen.has(pid))
                continue;
            seen.add(pid);

            if (shellByPid.has(pid))
                return shellByPid.get(pid);

            for (const child of this._readProcChildren(pid))
                queue.push(child);
        }

        return null;
    }

    _collectShellGitCwds() {
        const shells = [];
        for (const pid of this._listProcPids()) {
            if (!this._isShellProcess(pid))
                continue;

            const cwd = this._readProcCwd(pid);
            if (!cwd || !this._hasGitRepo(cwd))
                continue;

            shells.push({
                pid,
                cwd,
                shell: true,
                pts: this._getProcessPts(pid),
                waylandDisplay: this._readProcEnvVar(pid, 'WAYLAND_DISPLAY'),
            });
        }
        return shells;
    }

    _collectPtsFromTree(rootPid) {
        const pts = new Set();
        const seen = new Set();
        const queue = [rootPid];

        while (queue.length > 0) {
            const pid = queue.shift();
            if (seen.has(pid))
                continue;
            seen.add(pid);

            const p = this._getProcessPts(pid);
            if (p)
                pts.add(p);

            for (const child of this._readProcChildren(pid))
                queue.push(child);
        }

        return pts;
    }

    _addPtyxisPts(ptsSet) {
        for (const pid of this._listPidsByCommPrefix('ptyxis')) {
            const cmdline = this._readProcCmdline(pid);
            if (cmdline.includes('gapplication-service'))
                continue;

            for (const p of this._collectPtsFromTree(pid))
                ptsSet.add(p);
        }
    }

    _listPidsByCommPrefix(prefix) {
        const pids = [];
        for (const pid of this._listProcPids()) {
            const bytes = this._readFileBytes(`/proc/${pid}/comm`);
            if (!bytes)
                continue;
            const comm = new TextDecoder().decode(bytes).trim();
            if (comm.startsWith(prefix))
                pids.push(pid);
        }
        return pids;
    }

    _isDescendantOfAny(pid, ancestorPids) {
        if (ancestorPids.length === 0)
            return false;
        const ancestors = new Set(ancestorPids);
        const seen = new Set();
        let current = pid;

        while (current > 1 && !seen.has(current)) {
            if (ancestors.has(current))
                return true;
            seen.add(current);
            current = this._readProcPpid(current);
            if (!current)
                break;
        }
        return false;
    }

    _readProcPpid(pid) {
        const bytes = this._readFileBytes(`/proc/${pid}/stat`);
        if (!bytes)
            return 0;

        const text = new TextDecoder().decode(bytes);
        const close = text.lastIndexOf(')');
        if (close < 0 || close + 4 >= text.length)
            return 0;

        const rest = text.slice(close + 2).trim();
        const fields = rest.split(/\s+/);
        if (fields.length < 3)
            return 0;
        const ppid = parseInt(fields[1], 10);
        return Number.isNaN(ppid) ? 0 : ppid;
    }

    _readProcCmdline(pid) {
        const bytes = this._readFileBytes(`/proc/${pid}/cmdline`);
        if (!bytes)
            return '';
        return new TextDecoder().decode(bytes).split('\0').join(' ');
    }

    _readProcEnvVar(pid, key) {
        const bytes = this._readFileBytes(`/proc/${pid}/environ`);
        if (!bytes)
            return null;

        const vars = new TextDecoder().decode(bytes).split('\0');
        const prefix = `${key}=`;
        for (const entry of vars) {
            if (entry.startsWith(prefix))
                return entry.slice(prefix.length);
        }
        return null;
    }

    _getProcessPts(pid) {
        for (let fd = 0; fd < 32; fd++) {
            try {
                const target = GLib.file_read_link(`/proc/${pid}/fd/${fd}`);
                if (target.startsWith('/dev/pts/'))
                    return target;
            } catch {
                // next fd
            }
        }
        return null;
    }

    _pickGitCwd(candidates, window) {
        if (candidates.length === 0)
            return null;

        const unique = [];
        const seenCwd = new Set();
        for (const c of candidates) {
            if (seenCwd.has(c.cwd))
                continue;
            seenCwd.add(c.cwd);
            unique.push(c);
        }

        if (unique.length === 1)
            return unique[0];

        const title = window.get_title() ?? '';
        if (title) {
            let best = null;
            let bestLen = 0;
            for (const c of unique) {
                if (title.includes(c.cwd) && c.cwd.length > bestLen) {
                    best = c;
                    bestLen = c.cwd.length;
                }
            }
            if (best)
                return best;

            for (const c of unique) {
                const base = GLib.path_get_basename(c.cwd);
                if (base.length > 2 && title.includes(base) && base.length > bestLen) {
                    best = c;
                    bestLen = base.length;
                }
            }
            if (best)
                return best;
        }

        const shells = unique.filter(c => c.shell);
        const pool = shells.length > 0 ? shells : unique;
        return pool.reduce((a, b) => (a.pid > b.pid ? a : b));
    }

    _isShellProcess(pid) {
        const bytes = this._readFileBytes(`/proc/${pid}/comm`);
        if (!bytes)
            return false;
        const comm = new TextDecoder().decode(bytes).trim();
        return SHELL_COMMS.has(comm);
    }

    _readFileBytes(path) {
        try {
            const result = GLib.file_get_contents(path);
            if (result instanceof Uint8Array)
                return result;
            if (Array.isArray(result) && result.length >= 2)
                return result[1];
        } catch {
            // ignore
        }
        return null;
    }

    _listProcPids() {
        const pids = [];
        try {
            const proc = Gio.File.new_for_path('/proc');
            const iter = proc.enumerate_children(
                'standard::name',
                Gio.FileQueryInfoFlags.NONE,
                null,
            );
            let info;
            while ((info = iter.next_file(null)))
                pids.push(parseInt(info.get_name(), 10));
            iter.close(null);
        } catch {
            // ignore
        }
        return pids.filter(n => !Number.isNaN(n) && n > 0);
    }

    _readProcCwd(pid) {
        try {
            return GLib.file_read_link(`/proc/${pid}/cwd`);
        } catch {
            return null;
        }
    }

    _readProcChildren(pid) {
        const path = `/proc/${pid}/task/${pid}/children`;
        const bytes = this._readFileBytes(path);
        if (!bytes)
            return [];

        const text = new TextDecoder().decode(bytes).trim();
        if (!text)
            return [];
        return text.split(/\s+/).map(s => parseInt(s, 10)).filter(n => !Number.isNaN(n));
    }

    _hasGitRepo(cwd) {
        return Gio.File.new_for_path(
            GLib.build_filenamev([cwd, '.git', 'HEAD']),
        ).query_exists(null);
    }

    _readGitBranch(cwd) {
        const headFile = Gio.File.new_for_path(
            GLib.build_filenamev([cwd, '.git', 'HEAD']),
        );
        if (!headFile.query_exists(null))
            return null;

        const bytes = this._readFileBytes(headFile.get_path());
        if (!bytes)
            return null;
        return this._parseGitHead(new TextDecoder().decode(bytes));
    }

    _parseGitHead(raw) {
        const line = raw.trim().split(/\n/)[0] ?? '';
        if (!line)
            return null;

        const heads = 'ref: refs/heads/';
        if (line.startsWith(heads))
            return line.slice(heads.length);

        const tags = 'ref: refs/tags/';
        if (line.startsWith(tags))
            return line.slice(tags.length);

        if (line.startsWith('ref: ')) {
            const rest = line.slice(5);
            const i = rest.lastIndexOf('/');
            return i >= 0 ? rest.slice(i + 1) : rest;
        }

        if (/^[0-9a-f]{7,40}$/i.test(line))
            return line.slice(0, 7);

        return null;
    }
}
