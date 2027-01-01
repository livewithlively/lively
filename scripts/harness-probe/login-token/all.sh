#!/bin/bash
# 진짜 Claude Code · Codex 와 가짜 모델 서버로, 빌린 접근 토큰의 동작을 다시 잰다(#6745). 컨테이너마다 바깥 통신이 없다.
#  제공사 문서에 없는 동작이라 판이 바뀌면 다시 재야 한다: 파일 번호로 넘긴 토큰 · 도는 중 교체 · 턴이 실패한 뒤 이어 가기(agent-jobs/runner.ts 가 기대는 것).
#   1) docker build -t login-probe --build-arg CLAUDE_VERSION=<판> --build-arg CODEX_VERSION=<판> .
#   2) all.sh login-probe claude-fd.mjs fd-msg fd-late   ·   all.sh login-probe claude-after.mjs after-tool after-first after-same after-wait   ·   all.sh login-probe codex-case.mjs <이름…>   ·   all.sh login-probe codex-revoke.mjs logout cancel done relend swap
#  결과는 OUT(기본 임시 폴더)에 이름마다 한 파일로 남는다. J = 함께 도는 수.
S=$(cd "$(dirname "$0")" && pwd); O=${OUT:-$(mktemp -d)}; IMG=$1; SCRIPT=$2; shift 2
one() { tar -C "$S" -cf - . | docker run -i --rm --network none --memory 700m "$IMG" sh -c 'mkdir -p /tmp/t && tar -xf - -C /tmp/t && exec node /tmp/t/'"$SCRIPT"' '"$1" > "$O/$1.json" 2> "$O/$1.err"; }
for n in "$@"; do while [ "$(jobs -rp | wc -l)" -ge "${J:-3}" ]; do sleep 0.3; done; one "$n" & done; wait
for n in "$@"; do echo "##### $n"; cat "$O/$n.json"; grep -v 'Ignoring unknown extended header' "$O/$n.err" | head -c 300; done
echo "($O)"
