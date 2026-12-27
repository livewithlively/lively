#!/usr/bin/env bash
# 맥 설치 프로그램을 짓는다 (#6783). desktop/ 에서: bash installer-mac/build.sh qa|prod [서버 주소] [자산 주소 앞부분]
#  결과: installer-mac/out/Lively-Setup.dmg (QA 는 Lively-QA-Setup.dmg)
#  서명 신원이 SIGN_ID 에 있으면 그것으로 서명하고, NOTARY_ARGS 가 있으면 공증까지 받는다. 없으면 임시 서명이다(내 컴퓨터 시험용).
#  서버 주소와 자산 주소는 시험에서만 바꾼다.
set -euo pipefail
cd "$(dirname "$0")"
CH="${1:?qa 또는 prod}"; REL=https://github.com/livewithlively/lively/releases
if [ "$CH" = prod ]; then
  APP=Lively; ID=io.lvly.desktop; SITE="${2:-https://lvly.io}"; BASE="${3:-$REL/latest/download}"; MAN="$BASE/latest-mac.yml"; DMG=; OUT=Lively-Setup; ICON=icon.png; NAME="라이블리 설치"
elif [ "$CH" = qa ]; then
  APP="Lively QA"; ID=io.lvly.desktop.qa; SITE="${2:-https://qa.lvly.io}"; BASE="${3:-$REL/download/desktop-qa}"; MAN=; DMG=Lively-QA-universal.dmg; OUT=Lively-QA-Setup; ICON=icon-qa.png; NAME="라이블리 QA 설치"
else echo "qa 또는 prod"; exit 1; fi

ATS=; case "$SITE" in http://localhost*) ATS="<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>";; https://*) ;; *) echo "서버 주소는 https 여야 한다"; exit 1;; esac

rm -rf out && mkdir -p out/tmp
swiftc rules.swift rules-test.swift -parse-as-library -o out/tmp/rules-test && out/tmp/rules-test
ARCHS="${ARCHS:-arm64 x86_64}"   # 내 컴퓨터의 컴파일러가 한쪽만 되면 ARCHS=arm64
for a in $ARCHS; do swiftc -O -target "$a-apple-macos12.0" rules.swift main.swift -o "out/tmp/setup-$a"; done
#  디스크와 앱의 파일 이름은 영문이다. 한글이면 dmgbuild 가 이름을 못 맞춰(NFC · NFD) 배경을 적다가 죽거나 아이콘을 엉뚱한 자리에 놓는다(2026-12-27 실측).
#  사람에게는 한글로 보인다 — Finder 는 ko.lproj 의 이름을 그린다(LSHasLocalizedDisplayName).
FILE="$APP Setup"
B="out/tmp/$FILE.app"; mkdir -p "$B/Contents/MacOS" "$B/Contents/Resources"
lipo -create $(for a in $ARCHS; do echo "out/tmp/setup-$a"; done) -output "$B/Contents/MacOS/LivelySetup"

(cd .. && node tools-gen-icon.mjs >/dev/null)
S=out/tmp/i.iconset; mkdir -p "$S"
for n in 16 32 128 256 512; do sips -z $n $n "../build/$ICON" --out "$S/icon_${n}x$n.png" >/dev/null; sips -z $((n*2)) $((n*2)) "../build/$ICON" --out "$S/icon_${n}x$n@2x.png" >/dev/null; done
iconutil -c icns "$S" -o out/tmp/i.icns && cp out/tmp/i.icns "$B/Contents/Resources/icon.icns"
swiftc background.swift -o out/tmp/bg && out/tmp/bg out/tmp

cat > "$B/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$ID.setup</string>
<key>CFBundleName</key><string>$FILE</string>
<key>CFBundleDisplayName</key><string>$FILE</string>
<key>LSHasLocalizedDisplayName</key><true/>
<key>CFBundleExecutable</key><string>LivelySetup</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleDevelopmentRegion</key><string>ko</string>
<key>LSMinimumSystemVersion</key><string>12.0</string>
<key>NSHighResolutionCapable</key><true/>
$ATS<key>LivelyAppName</key><string>$APP</string>
<key>LivelyAppId</key><string>$ID</string>
<key>LivelyTeam</key><string>L5WYS6HJC3</string>
<key>LivelySite</key><string>$SITE</string>
<key>LivelyDownloadBase</key><string>$BASE</string>
<key>LivelyManifest</key><string>$MAN</string>
<key>LivelyDmg</key><string>$DMG</string>
<key>LivelyPage</key><string>$REL/latest</string>
</dict></plist>
P
plutil -lint "$B/Contents/Info.plist"
mkdir -p "$B/Contents/Resources/ko.lproj"; printf 'CFBundleName = "%s";\nCFBundleDisplayName = "%s";\n' "$NAME" "$NAME" > "$B/Contents/Resources/ko.lproj/InfoPlist.strings"

notarize() { xcrun notarytool submit "$1" "${NOTARY[@]}" --wait --timeout 20m | tee out/tmp/notary.txt; grep -q "status: Accepted" out/tmp/notary.txt; }
NOTARY=(); if [ -n "${NOTARY_KEY:-}" ]; then NOTARY=(--key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER"); fi
if [ -n "${SIGN_ID:-}" ]; then codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$B"; else codesign --force --sign - "$B"; fi
codesign --verify --strict --verbose=1 "$B"
if [ ${#NOTARY[@]} -gt 0 ]; then ditto -c -k --keepParent "$B" out/tmp/app.zip; notarize out/tmp/app.zip; xcrun stapler staple "$B"; fi

# 디스크 창(배경 · 아이콘 자리)은 앱을 묶는 도구와 같은 것으로 만든다.
cat > out/tmp/dmg.json <<J
{ "appId": "$ID.setup", "productName": "$FILE", "mac": { "icon": "out/tmp/i.icns" }, "directories": { "output": "out/tmp/dmg", "buildResources": "out/tmp" }, "publish": null,
  "dmg": { "title": "$FILE", "background": "out/tmp/background.png", "iconSize": 128, "iconTextSize": 13, "window": { "width": 540, "height": 372 }, "contents": [{ "x": 270, "y": 190 }], "artifactName": "$OUT.\${ext}", "writeUpdateInfo": false, "sign": false } }
J
node -e 'const fs=require("fs"),p=require("path"),f="out/tmp/dmg.json",j=JSON.parse(fs.readFileSync(f));const a=(x)=>p.resolve(x);j.directories.output=a(j.directories.output);j.directories.buildResources=a(j.directories.buildResources);j.dmg.background=a(j.dmg.background);j.mac.icon=a(j.mac.icon);fs.writeFileSync(f,JSON.stringify(j))'
HERE="$PWD"; (cd .. && CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg --universal --publish never --config "$HERE/out/tmp/dmg.json" --prepackaged "$HERE/$B")
mv "out/tmp/dmg/$OUT.dmg" "out/$OUT.dmg"
if [ -n "${SIGN_ID:-}" ]; then codesign --force --timestamp --sign "$SIGN_ID" "out/$OUT.dmg"; fi
if [ ${#NOTARY[@]} -gt 0 ]; then notarize "out/$OUT.dmg"; xcrun stapler staple "out/$OUT.dmg"; spctl -a -vv -t open --context context:primary-signature "out/$OUT.dmg"; fi
ls -la out/*.dmg; shasum -a 256 out/*.dmg
