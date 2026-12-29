#!/bin/bash
# «파일에 저장» 까지 하는 시험 하나 — 앱이 말한 «저장했다» 가 아니라 이 시험 동안 기기에 새로 생긴 파일로 판정한다.
set -u
NAME="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
MARK="$RUNNER_TEMP/$NAME.mark"
touch "$MARK"; sleep 1
bash "$HERE/run-test.sh" "$NAME" || exit $?
OUT="$TEST_RUNNER_SHOT_DIR/$NAME-saved.txt"
find "$HOME/Library/Developer/CoreSimulator/Devices/$UDID/data" -path '*File Provider Storage*' -type f -size +0 -newer "$MARK" 2>/dev/null \
  | grep -vE '/\.[^/]*$' | sed 's|.*File Provider Storage/||' | tee "$OUT"
test -s "$OUT" || { echo "::error title=$NAME::기기에 새로 저장된 파일이 없다"; exit 1; }