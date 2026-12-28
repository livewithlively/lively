#!/bin/bash
# 앱을 껐다가 켜는 순간을 영상으로 남긴다(#6916) — 시스템 첫 화면 → 로고 → 홈(로그인 전이면 로그인 화면).
#  XCUITest 로 켜지 않는다: 시험 도구는 움직임이 멎을 때까지 기다리므로 켜지는 동안의 화면을 보지 못한다.
#  쓰는 값: UDID(시뮬레이터) · SHOTS(남길 폴더)   인자: 이름 · light|dark · 켠 뒤 찍을 초
set -eu
NAME="$1"; LOOK="$2"; SECS="${3:-14}"
xcrun simctl ui "$UDID" appearance "$LOOK"
xcrun simctl terminate "$UDID" io.lvly.app 2>/dev/null || true
sleep 3
xcrun simctl io "$UDID" recordVideo --codec h264 --force "$SHOTS/$NAME-$LOOK.mp4" >/dev/null 2>&1 & REC=$!
sleep 3
xcrun simctl launch "$UDID" io.lvly.app
sleep "$SECS"
xcrun simctl io "$UDID" screenshot "$SHOTS/$NAME-$LOOK-end.png" >/dev/null 2>&1 || true
kill -INT "$REC"; wait "$REC" || true
