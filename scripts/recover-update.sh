#!/bin/sh
# Puts the previous version back after a failed update, or at the next start when an update was cut off
# (power loss, forced quit). Needs only git, because node_modules may be incomplete at this point.
# The updater writes .git/karva-update: previous commit, updater pid, new commit, branch.
[ -n "$1" ] || set -- "$(dirname -- "$0")/.."
cd -- "$1" || exit 0
gitdir="$(git rev-parse --absolute-git-dir 2>/dev/null)"
marker="$gitdir/karva-update"
[ -n "$gitdir" ] && [ -f "$marker" ] || exit 0
{ read -r previous; read -r owner; read -r target; read -r branch; } < "$marker"
fail() { echo "Karva could not restore its previous version: $1" >&2; exit 1; }
# The update may still be running in another Karva, which then handles its own failure.
if [ -z "$KARVA_UNDO" ] && ps -p "$owner" -o command= 2>/dev/null | grep -q 'scripts/app.ts'; then exit 0; fi
# Git was stopped with the update, so a lock it left behind belongs to nobody.
rm -f "$gitdir/index.lock"
head="$(git rev-parse HEAD)"
[ "$(git symbolic-ref --quiet --short HEAD)" = "$branch" ] || fail "the folder is on another branch now. Switch to $branch and start Karva again."
if [ "$head" = "$previous" ]; then
  # The download may have stopped partway: restore exactly the files it touches and nothing else.
  git diff --no-renames --name-only -z --diff-filter=A "$previous" "$target" | xargs -0 rm -f -- || fail 'new files could not be removed.'
  git diff --no-renames --name-only -z --diff-filter=a "$previous" "$target" | xargs -0 git checkout --quiet "$previous" -- || fail 'files could not be restored.'
elif [ "$head" = "$target" ]; then
  git reset --keep --quiet "$previous" || fail 'git could not go back.'
else fail 'newer work was saved since the update stopped.'; fi
for name in node_modules dist; do
  if [ -d "$name.previous" ]; then rm -rf "$name" && mv "$name.previous" "$name" || fail "$name could not be restored."; fi
done
rm -f "$marker"
[ -n "$KARVA_UNDO" ] || echo 'An interrupted update was undone. Your previous version is back.'
