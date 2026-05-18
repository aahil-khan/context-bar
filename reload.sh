#!/usr/bin/env bash
# On Wayland, disable/enable does NOT reload changed extension.js — only re-runs enable().
# To pick up code edits on your real desktop: log out and back in.
# For fast iteration: use ./dev-shell.sh and restart it (Ctrl+C, run again).
set -euo pipefail
UUID='context-bar@myshyt.github.com'

gnome-extensions disable "$UUID"
sleep 0.5
gnome-extensions enable "$UUID"

echo "Re-enabled $UUID (same cached JS until you log out or restart dev-shell)."
