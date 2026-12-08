#!/usr/bin/env bash
# PostToolUse hook: formats the file Claude just wrote with Prettier, then lints
# it with ESLint once an eslint config exists. Problems go to stderr with exit
# 2, which shows them to Claude so it fixes them in the same turn.
set -uo pipefail

f=$(jq -r '.tool_input.file_path // empty')
[ -n "$f" ] && [ -f "$f" ] || exit 0

cd "$CLAUDE_PROJECT_DIR" || exit 0
bin=node_modules/.bin

if [ ! -x "$bin/prettier" ]; then
  echo "prettier is not installed; run npm install" >&2
  exit 2
fi

if ! out=$("$bin/prettier" --write --ignore-unknown --log-level warn "$f" 2>&1); then
  printf 'prettier failed on %s:\n%s\n' "$f" "$out" >&2
  exit 2
fi

case "$f" in
  *.ts | *.tsx | *.mts | *.cts | *.js | *.mjs | *.cjs) ;;
  *) exit 0 ;;
esac

if ls eslint.config.* >/dev/null 2>&1 && [ -x "$bin/eslint" ]; then
  if ! out=$("$bin/eslint" --no-warn-ignored "$f" 2>&1); then
    printf 'eslint found problems in %s:\n%s\n' "$f" "$out" >&2
    exit 2
  fi
fi

exit 0
