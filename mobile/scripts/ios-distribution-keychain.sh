#!/bin/bash
# A job-local keychain. Restore the original search list before removing it.
set -euo pipefail
umask 077
keychain="$RUNNER_TEMP/ios-distribution.keychain-db"
original="$RUNNER_TEMP/ios-original-keychains.txt"
load_original() {
  keychains=()
  while IFS= read -r -d '' item; do keychains+=("$item"); done < <(
    python3 - "$original" <<'PY'
import shlex, sys
for item in shlex.split(open(sys.argv[1]).read()):
    sys.stdout.buffer.write(item.encode() + b'\0')
PY
  )
}
if [ "${1:-install}" = cleanup ]; then
  if [ -f "$original" ]; then
    load_original
    security list-keychains -d user -s "${keychains[@]}"
  fi
  if [ -f "$keychain" ]; then security delete-keychain "$keychain"; fi
  rm -f "$RUNNER_TEMP/ios-distribution.p12" "$RUNNER_TEMP/ios-distribution-private.pem" \
    "$RUNNER_TEMP/ios-distribution-chain.pem"
  exit 0
fi
[ "${1:-install}" = install ] || exit 2
: "${IOS_DISTRIBUTION_P12:?Missing IOS_DISTRIBUTION_P12}"
: "${IOS_DISTRIBUTION_P12_PASSWORD:?Missing IOS_DISTRIBUTION_P12_PASSWORD}"
: "${IOS_DISTRIBUTION_PROFILE:?Missing IOS_DISTRIBUTION_PROFILE}"
: "${IOS_SHARE_DISTRIBUTION_PROFILE:?Missing IOS_SHARE_DISTRIBUTION_PROFILE}"
python3 - <<'PY'
import base64, os
from pathlib import Path
root = Path(os.environ['RUNNER_TEMP'])
for key, name in [('IOS_DISTRIBUTION_P12', 'ios-distribution.p12'),
                  ('IOS_DISTRIBUTION_PROFILE', 'ios-distribution.mobileprovision'),
                  ('IOS_SHARE_DISTRIBUTION_PROFILE', 'ios-share-distribution.mobileprovision')]:
    (root / name).write_bytes(base64.b64decode(os.environ[key], validate=True))
PY
security list-keychains -d user > "$original"
keychain_password=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
# OpenSSL reads the modern encrypted container; Keychain imports the decoded key.
openssl_bin="$(brew --prefix openssl@3)/bin/openssl"
"$openssl_bin" pkcs12 -in "$RUNNER_TEMP/ios-distribution.p12" \
  -passin env:IOS_DISTRIBUTION_P12_PASSWORD -nokeys -out "$RUNNER_TEMP/ios-distribution-chain.pem"
"$openssl_bin" pkcs12 -in "$RUNNER_TEMP/ios-distribution.p12" \
  -passin env:IOS_DISTRIBUTION_P12_PASSWORD -nocerts -noenc \
  | "$openssl_bin" pkey -traditional -outform PEM > "$RUNNER_TEMP/ios-distribution-private.pem"
security import "$RUNNER_TEMP/ios-distribution-private.pem" -f openssl -t priv -k "$keychain" \
  -T /usr/bin/codesign -T /usr/bin/security
security import "$RUNNER_TEMP/ios-distribution-chain.pem" -f pemseq -k "$keychain"
rm -f "$RUNNER_TEMP/ios-distribution-private.pem"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
load_original
security list-keychains -d user -s "$keychain" "${keychains[@]}"
for name in ios-distribution ios-share-distribution; do
  security cms -D -i "$RUNNER_TEMP/$name.mobileprovision" > "$RUNNER_TEMP/$name-profile.plist"
done
python3 - <<'PY'
import os, plistlib, re, shutil
from pathlib import Path
root = Path(os.environ['RUNNER_TEMP'])
team = os.environ.get('APPLE_TEAM_ID') or 'L5WYS6HJC3'
# The app and its share extension (#6565) each need a profile. Only the app receives push.
for name, identifier, push, variable in [
        ('ios-distribution', 'io.lvly.app', True, 'LIVELY_IOS_PROFILE_UUID'),
        ('ios-share-distribution', 'io.lvly.app.share', False, 'LIVELY_IOS_SHARE_PROFILE_UUID')]:
    profile = plistlib.loads((root / (name + '-profile.plist')).read_bytes())
    entitlements = profile['Entitlements']
    if (entitlements.get('application-identifier') != team + '.' + identifier
            or (push and entitlements.get('aps-environment') != 'production')
            or entitlements.get('get-task-allow', False)
            or profile.get('ProvisionedDevices') or profile.get('ProvisionsAllDevices')):
        raise RuntimeError('Expected an App Store profile for ' + identifier + (' with production push' if push else ''))
    uuid = profile['UUID']
    if not re.fullmatch(r'[A-Fa-f0-9-]{36}', uuid):
        raise RuntimeError('Invalid profile UUID')
    for relative in ['Library/MobileDevice/Provisioning Profiles',
                     'Library/Developer/Xcode/UserData/Provisioning Profiles']:
        destination = Path.home() / relative
        destination.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(root / (name + '.mobileprovision'), destination / (uuid + '.mobileprovision'))
    with open(os.environ['GITHUB_ENV'], 'a') as output:
        output.write(variable + '=' + uuid + '\n')
PY
fingerprint=$(security find-identity -v -p codesigning "$keychain" | python3 -c '
import re,sys
matches=re.findall(r"\b([A-Fa-f0-9]{40})\s+\"(?:Apple|iPhone) Distribution:",sys.stdin.read())
if len(matches)!=1:raise SystemExit("Expected one valid distribution signing identity")
print(matches[0])')
printf 'LIVELY_IOS_CERT_SHA1=%s\n' "$fingerprint" >> "$GITHUB_ENV"
echo 'Distribution signing identity and App Store profiles (app, share extension) installed for this job'
