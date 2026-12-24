#!/bin/sh
# Finishes undoing an update that was cut off (power loss, forced quit). Runs before Karva starts and needs
# only git, because node_modules may be incomplete at this point. Does nothing after a normal update.
cd -- "$(dirname -- "$0")/.." || exit 0
marker="$(git rev-parse --absolute-git-dir 2>/dev/null)/karva-update"
[ -f "$marker" ] || exit 0
owner="$(sed -n 2p "$marker")"
# The update may still be running in another Karva.
if [ -n "$owner" ] && ps -p "$owner" -o command= 2>/dev/null | grep -q 'scripts/app.ts'; then exit 0; fi
git reset --keep --quiet "$(sed -n 1p "$marker")" || { echo 'Karva could not restore its previous version after an interrupted update.' >&2; exit 1; }
for name in node_modules dist; do
  if [ -d "$name.previous" ]; then rm -rf "$name" && mv "$name.previous" "$name" || exit 1; fi
done
rm -f "$marker"
echo 'An interrupted update was undone. Your previous version is back.'
