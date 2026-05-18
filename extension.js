import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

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
        this._setLabel('hello world');

        global.display.connectObject(
            'notify::focus-window',
            () => this._onFocusWindowChanged(),
            this._indicator,
        );
        this._onFocusWindowChanged();
    }

    disable() {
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
            return;
        }

        const wmClass = window.get_wm_class();
        const isTerminal = this._isTerminal(wmClass);
        log(`[context-bar] focus wm_class=${wmClass} terminal=${isTerminal}`);
    }

    _isTerminal(wmClass) {
        return wmClass != null && WM_CLASS_TERMINALS.has(wmClass);
    }
}
