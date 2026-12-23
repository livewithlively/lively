#!/bin/bash
set -euo pipefail
mobile_root="$(cd "$(dirname "$0")/.." && pwd)"
: "${LIVELY_NATIVE_TEST_OUTPUT:=$mobile_root/../build/native-state-tests}"
: "${LIVELY_NATIVE_TEST_SIMULATOR:?Set LIVELY_NATIVE_TEST_SIMULATOR to the UUID of a booted iOS 26 iPhone simulator.}"
: "${LIVELY_NATIVE_TEST_CHROME_SOURCE:=$mobile_root/ios/App/App/LivelyPhoneChromeController.swift}"
developer_dir="$(xcode-select -p)"
simulator_library="$developer_dir/Platforms/iPhoneSimulator.platform/Developer/Library"
simulator_sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
test_bundle="$LIVELY_NATIVE_TEST_OUTPUT/LivelyPhoneChromeStateTests.xctest"
mkdir -p "$test_bundle"
xcrun --sdk iphonesimulator swiftc -swift-version 5 -D DEBUG -parse-as-library -emit-library -module-name LivelyPhoneChromeStateTests \
  -module-cache-path "$LIVELY_NATIVE_TEST_OUTPUT/ModuleCache" \
  -target arm64-apple-ios26.0-simulator -sdk "$simulator_sdk" \
  -I "$simulator_library/../usr/lib" -L "$simulator_library/../usr/lib" -lXCTestSwiftSupport \
  -F "$simulator_library/Frameworks" -framework XCTest \
  -Xlinker -rpath -Xlinker "$simulator_library/Frameworks" \
  -Xlinker -rpath -Xlinker "$simulator_library/../usr/lib" \
  "$LIVELY_NATIVE_TEST_CHROME_SOURCE" "$mobile_root/ios/App/App/LivelyDockController.swift" "$mobile_root/ios/Tests/LivelyPhoneChromeStateTests.swift" \
  -o "$test_bundle/LivelyPhoneChromeStateTests"
cat > "$test_bundle/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>LivelyPhoneChromeStateTests</string>
<key>CFBundleIdentifier</key><string>io.lvly.native-chrome-state-tests</string>
<key>CFBundlePackageType</key><string>BNDL</string>
</dict></plist>
PLIST
# A hostless XCTest process, never simctl launch/install and never the running app.
xcrun simctl spawn "$LIVELY_NATIVE_TEST_SIMULATOR" "$simulator_library/Xcode/Agents/xctest" "$test_bundle"
