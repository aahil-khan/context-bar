#!/usr/bin/env bash
# Nested GNOME Shell for extension dev.
# Edit extension.js → Ctrl+C here → run ./dev-shell.sh again (fresh JS load).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
UUID='context-bar@myshyt.github.com'
EXT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
LINK="$EXT_DIR/$UUID"
DEVKIT='/usr/libexec/mutter-devkit'

if [[ ! -x "$DEVKIT" ]]; then
    echo "error: mutter-devkit is not installed (no visible nested desktop without it)."
    echo ""
    echo "  sudo dnf install mutter-devkit"
    echo ""
    echo "Then run ./dev-shell.sh again."
    exit 1
fi

# Repo is a flat extension tree; GNOME expects EXT_DIR/<uuid>/...
mkdir -p "$EXT_DIR"
ln -sfn "$ROOT" "$LINK"

# Optional verbose logging (very noisy):
# export G_MESSAGES_DEBUG=all
# export SHELL_DEBUG=backtrace-warnings

echo "Extension link: $LINK -> $ROOT"
echo ""
echo "Starting nested GNOME Shell (--devkit)..."
echo "  • A GNOME desktop should appear in a window."
echo "  • Apps opened from the host may appear on your real desktop — that is normal."
echo "  • Test context-bar inside the nested window (panel / Extensions app)."
echo "  • After code changes: Ctrl+C, then ./dev-shell.sh again."
echo ""

dbus-run-session -- bash -euo pipefail -c "
  export GNOME_SHELL_EXTENSIONS_PATH='$EXT_DIR'

  gnome-shell --devkit --wayland &
  SHELL_PID=\$!

  cleanup() { kill \$SHELL_PID 2>/dev/null || true; }
  trap cleanup EXIT INT TERM

  echo 'Waiting for nested shell...'
  for i in \$(seq 1 60); do
    if gdbus call --session --dest org.gnome.Shell \
         --object-path /org/gnome/Shell \
         --method org.gnome.Shell.Eval 'true' 2>/dev/null | grep -q '(true,'; then
      break
    fi
    sleep 0.5
  done

  echo 'Enabling $UUID in nested session...'
  gnome-extensions enable '$UUID' 2>/dev/null || true

  echo 'Nested shell running. Press Ctrl+C to stop and reload code.'
  wait \$SHELL_PID
"
