#!/bin/sh
# 웹 칸 입력기 연결 재기 (#6595) — 맥 전용. Electron 판을 바꾸기 전에 그 판을 잰다.
#
#   npm run build:web                                   # 레포 뿌리 — 실제 초점 지킴이를 빌드한다
#   desktop/tools/ime-probe/run.sh 43.9.2               # 기본 네 칸을 차례로(한 번에 Electron 하나)
#   desktop/tools/ime-probe/run.sh 43.9.2 hs,Fa,ga,kx   # 단계를 직접(단계 뜻은 main.mjs 머리말)
#   ELECTRON=/…/Electron.app/Contents/MacOS/Electron desktop/tools/ime-probe/run.sh local   # 이미 받아 둔 Electron 으로
#
# 칸마다 «사람이 게스트 글 칸을 누른 뒤» 맥 화면의 입력 종류를 본다 — 0(없음)이면 입력기 연결이 없어 한글이 낱자모로 들어간다.
# 네 칸이 모두 ok 면 desktop/main/electron-pin.mjs 의 ELECTRON_IME_MEASURED 에 "ok" 로, 하나라도 broken 이면 "broken" 으로 적는다.
# ⚠ 키 입력은 맥 입력기를 거치지 않는다(연결 유무만 잰다). 실제 한글 확인은 그 판으로 앱을 띄워 사람이 쳐 본다.
set -eu
VER="${1:?Electron 판을 주세요 (예: 43.9.2)}"; shift || true
DIR="$(cd "$(dirname "$0")" && pwd)"
WORK="${TMPDIR:-/tmp}/lively-ime-probe"
mkdir -p "$WORK"

# 탐침(N-API)을 짓는다 — node 머리 파일은 지금 node 의 것(ABI 가 같아 Electron 메인에서 그대로 실린다).
INC="$(node -p "require('node:path').join(process.execPath, '..', '..', 'include', 'node')")"
[ -f "$INC/node_api.h" ] || { echo "node 머리 파일이 없습니다: $INC/node_api.h" >&2; exit 2; }
xcrun clang++ -shared -undefined dynamic_lookup -fobjc-arc -ObjC++ -std=c++17 -framework Cocoa -framework Carbon -I"$INC" "$DIR/probe.mm" -o "$WORK/probe.node"

run() {   # 이름 · 단계
  if [ -n "${ELECTRON:-}" ]; then
    "$ELECTRON" "$DIR/main.mjs" --user-data-dir="$WORK/ud-$VER" --probe="$WORK/probe.node" --out="$WORK/$VER-$1.json" --seq="$2"
  else
    npm exec --yes --package="electron@$VER" -- electron "$DIR/main.mjs" --user-data-dir="$WORK/ud-$VER" --probe="$WORK/probe.node" --out="$WORK/$VER-$1.json" --seq="$2"
  fi
}

if [ "$#" -gt 0 ]; then run custom "$1"; exit $?; fi
FAIL=0
run human      hs,ga,kx          || FAIL=1   # 대조 — 사람만
run page-focus hs,Fa,ga,kx       || FAIL=1   # 페이지가 스스로 칸에 초점을 둔 뒤 사람이 누름(자동 초점)
run ai-click   hs,E1,Aa,Tx,ga,kx || FAIL=1   # AI 가 누르고 글을 넣은 뒤 사람이 누름(초점 흉내 켬)
run ai-plain   hs,Aa,ga,kx       || FAIL=1   # 같은 일 — 초점 흉내 없이
[ "$FAIL" = 0 ] && echo "== Electron $VER: 네 칸 모두 ok" || echo "== Electron $VER: broken 인 칸이 있다"
exit "$FAIL"
