#!/bin/sh
# 웹 칸 키 입력 재기 (#6721). 레포 뿌리에서(빌드 불필요):  desktop/tools/key-probe/run.sh <Electron 판> [cells 문자열]
#  ELECTRON=<실행 파일> 로 이미 받은 Electron 을 쓸 수 있다. 맥은 탐침을 지어 진짜 NSEvent 로 친다(하네스 자기 창에만).
set -eu
VER="${1:?Electron 판을 주세요}"; DIR="$(cd "$(dirname "$0")" && pwd)"; WORK="${TMPDIR:-/tmp}/lively-key-probe-$$"; mkdir -p "$WORK"
CELLS="${2:-$(tr -d '\r' < "$DIR/cells.txt" | grep -v '^#' | tr '\n' ';')}"; shift; [ "$#" -gt 0 ] && shift || true
PROBE=""
if [ "$(uname)" = Darwin ]; then
  INC="$(node -p "require('node:path').join(process.execPath,'..','..','include','node')")"
  xcrun clang++ -shared -undefined dynamic_lookup -fobjc-arc -ObjC++ -std=c++17 -framework Cocoa -framework Carbon -I"$INC" "$DIR/probe.mm" -o "$WORK/probe.node"; PROBE="--probe=$WORK/probe.node"
fi
E="${ELECTRON:-}"
if [ -z "$E" ]; then mkdir -p "$WORK/e"; (cd "$WORK/e" && npm init -y >/dev/null && npm i --silent "electron@$VER" >/dev/null 2>&1; [ -d node_modules/electron/dist ] || node node_modules/electron/install.js); E="$(cd "$WORK/e" && node -p "require('electron')")"; fi
"$E" "$DIR/main.mjs" --user-data-dir="$WORK/ud" $PROBE --cells="$CELLS" "$@" 2>&1 | grep -v "ERROR:\|Electron Security\|DevTools\|^$"
