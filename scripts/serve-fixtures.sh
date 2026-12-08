#!/usr/bin/env bash
# Serves test/fixtures on http://127.0.0.1:8000 for manual testing in Chrome.
# Open http://127.0.0.1:8000/index.html?p=master/index.m3u8 (or plain/, aes/,
# aes-noiv/, low/) and the extension's popup lists the playlist.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
port=${1:-8000}
if [ ! -f "$root/test/fixtures/plain/index.m3u8" ]; then
  "$root/scripts/make-fixtures.sh"
fi
echo "serving $root/test/fixtures on http://127.0.0.1:$port/"
exec python3 -m http.server "$port" --bind 127.0.0.1 \
  --directory "$root/test/fixtures"
