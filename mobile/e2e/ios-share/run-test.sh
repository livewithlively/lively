#!/bin/bash
# 시험 하나를 돌리고 판정 줄만 보인다 — xcodebuild 원문에는 친 글자(비밀번호)가 남으므로 화면에 내지 않는다.
#  쓰는 값: UDID(시뮬레이터) · RUNNER_TEMP(build-for-testing 산출이 든 폴더) · TEST_RUNNER_*(시험에 넘길 env)
set -u
NAME="$1"
LOG="$RUNNER_TEMP/$NAME.log"
RUN="$(ls "$RUNNER_TEMP"/dd-e2e/Build/Products/*.xctestrun | head -1)"
xcodebuild test-without-building -xctestrun "$RUN" -destination "id=$UDID" \
  -only-testing:"ShareE2E/ShareFlowTests/$NAME" -resultBundlePath "$RUNNER_TEMP/$NAME.xcresult" > "$LOG" 2>&1
RC=$?
grep -E "error:|^Test Case .*(passed|failed|skipped)|Test skipped|TEST (EXECUTE )?(SUCCEEDED|FAILED)|Testing failed" "$LOG" | grep -v 'Type ' | sort -u | head -30
# 실행 첫 화면에도 까닭을 남긴다 — 건너뛴 시험이 초록으로만 보이면 통과로 읽힌다.
grep -E "error: -\[" "$LOG" | sed -E 's/^.*error: -\[[^]]*\] : //' | sort -u | head -5 | while IFS= read -r L; do echo "::error title=$NAME::$L"; done
if grep -qE "^Test Case .*skipped" "$LOG"; then echo "::warning title=$NAME::건너뛰었다 — 시험 계정이 없다"; fi
exit $RC
