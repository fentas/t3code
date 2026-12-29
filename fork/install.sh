#!/usr/bin/env bash
# Installs the launcher, the desktop entry and the nightly timer for this user.
# Run it again after fork/ changes; it only copies files and reloads systemd.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)

install -Dm755 "$src/t3-pools" "$HOME/.local/bin/t3-pools"
install -Dm755 "$src/nightly.sh" "$HOME/.local/share/t3-pools/nightly.sh"
install -Dm644 "$src/t3-pools.desktop" "$HOME/.local/share/applications/t3-pools.desktop"
install -Dm644 "$src/systemd/t3-pools-nightly.service" "$HOME/.config/systemd/user/t3-pools-nightly.service"
install -Dm644 "$src/systemd/t3-pools-nightly.timer" "$HOME/.config/systemd/user/t3-pools-nightly.timer"

systemctl --user daemon-reload
systemctl --user enable --now t3-pools-nightly.timer
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
systemctl --user list-timers t3-pools-nightly.timer --no-pager
