#!/bin/bash
# GitHub 이 준 맥에서 아이폰 앱을 지을 Xcode 를 고른다 — 정식으로 나온 27 가운데 가장 새것(시험판 · 출시 후보는 뺀다).
#  27.1 이상이어야 한다: 접는 아이폰(iPhone Duo)에서 화면 전체를 쓰는 코드가 iOS 27.1 SDK 를 쓴다(LivelyPhoneChromeController.swift).
#  Capacitor 9 도 Xcode 27 이상을 요구한다(https://capacitorjs.com/docs/updating/9-0).
#  없으면 멈춘다 — 옛 판으로 조용히 지으면 접는 아이폰에서 앱이 화면 가운데에 작게 뜨는데 업로드는 그대로 된다.
set -euo pipefail
X="$(find /Applications -maxdepth 1 -type d -name 'Xcode_27*.app' | grep -E '/Xcode_27\.[1-9][0-9]*(\.[0-9]+)*\.app$' | sort -V | tail -1 || true)"
if [ -z "$X" ]; then
  echo "::error::정식으로 나온 Xcode 27.1 이상이 이 맥에 없다"; ls -d /Applications/Xcode* || true; exit 1
fi
echo "DEVELOPER_DIR=$X/Contents/Developer" >> "$GITHUB_ENV"
DEVELOPER_DIR="$X/Contents/Developer" xcodebuild -version
