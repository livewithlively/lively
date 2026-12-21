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
exit $RC
