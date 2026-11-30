#!/bin/zsh
cd -- "$(dirname -- "$0")" || exit 1
print -r -- 'Press Ctrl+C to stop Karva.'
exec npm run dev
