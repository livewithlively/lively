"""Prepare an archive for distribution signing, then verify its IPA."""
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys

def ensure(condition, message):
    if not condition:
        raise RuntimeError(message)


temporary = Path(os.environ['RUNNER_TEMP'])
team = os.environ['LIVELY_SIGNING_TEAM']
ensure(re.fullmatch(r'[A-Z0-9]{10}', team), 'Invalid signing team')
bundle_id = 'io.lvly.app'
source = Path('ios/App/App/App.entitlements')
required = plistlib.loads(source.read_bytes())

def run(*args):
    result = subprocess.run(args, capture_output=True)
    if result.returncode:
        raise RuntimeError(args[0] + ': ' + result.stderr.decode(errors='replace'))
    return result.stdout

def check_info(app):
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    ensure(info['CFBundleIdentifier'] == bundle_id, 'Bundle identifier changed')
    ensure(info['CFBundleShortVersionString'] == os.environ['LIVELY_APP_VERSION'], 'Version changed')
    ensure(str(info['CFBundleVersion']) == os.environ['LIVELY_BUILD_NUMBER'], 'Build number changed')

if sys.argv[1] == 'stage':
    app = temporary / 'App.xcarchive/Products/Applications/App.app'
    check_info(app)
    entitlements = dict(required)
    entitlements['application-identifier'] = team + '.' + bundle_id
    entitlements['com.apple.developer.team-identifier'] = team
    entitlements['get-task-allow'] = False
    if 'aps-environment' in required:
        entitlements['aps-environment'] = 'production'
    carrier = temporary / 'ios-archive-entitlements.plist'
    carrier.write_bytes(plistlib.dumps(entitlements))
    frameworks = app / 'Frameworks'
    nested = list(frameworks.rglob('*.framework')) + list(frameworks.rglob('*.dylib'))
    for path in sorted(nested, key=lambda item: len(item.parts), reverse=True):
        run('codesign', '--force', '--sign', '-', str(path))
    run('codesign', '--force', '--sign', '-', '--entitlements', str(carrier), str(app))
    run('codesign', '--verify', '--deep', '--strict', str(app))
    options = plistlib.loads(Path('ios/export/ExportOptions-export.plist').read_bytes())
    options['teamID'] = team
    profile_uuid = os.environ['LIVELY_IOS_PROFILE_UUID']
    fingerprint = os.environ['LIVELY_IOS_CERT_SHA1']
    ensure(re.fullmatch(r'[A-Fa-f0-9-]{36}', profile_uuid), 'Invalid profile UUID')
    ensure(re.fullmatch(r'[A-Fa-f0-9]{40}', fingerprint), 'Invalid signing certificate')
    options['signingStyle'] = 'manual'
    options['signingCertificate'] = fingerprint
    options['provisioningProfiles'] = {bundle_id: profile_uuid}
    (temporary / 'ios-distribution-export.plist').write_bytes(plistlib.dumps(options))
    print('Archive metadata and entitlements prepared for distribution signing')
elif sys.argv[1] == 'verify':
    packages = list((temporary / 'ios-export').glob('*.ipa'))
    ensure(len(packages) == 1, 'Expected exactly one exported IPA')
    unpacked = temporary / 'ios-signed-verification'
    run('ditto', '-x', '-k', str(packages[0]), str(unpacked))
    apps = [path for path in (unpacked / 'Payload').glob('*.app') if path.is_dir()]
    ensure(len(apps) == 1, 'Expected exactly one app')
    app = apps[0]
    check_info(app)
    run('codesign', '--verify', '--deep', '--strict', str(app))
    signature = subprocess.run(['codesign', '-dvv', str(app)], check=True, capture_output=True).stderr.decode()
    ensure('Authority=Apple Distribution:' in signature or 'Authority=iPhone Distribution:' in signature,
           'App is not distribution signed')
    ensure(('TeamIdentifier=' + team) in signature, 'Signer team changed')
    entitlements = plistlib.loads(run('codesign', '-d', '--entitlements', ':-', str(app)))
    ensure(entitlements['application-identifier'] == team + '.' + bundle_id, 'Application identifier changed')
    ensure(entitlements['com.apple.developer.team-identifier'] == team, 'Entitlement team changed')
    ensure(entitlements.get('get-task-allow', False) is False, 'Debugging entitlement enabled')
    ensure(entitlements.get('aps-environment') == 'production', 'Push entitlement missing')
    for key, value in required.items():
        if key != 'aps-environment':
            ensure(entitlements.get(key) == value, 'Entitlement changed: ' + key)
    profile = plistlib.loads(run('security', 'cms', '-D', '-i', str(app / 'embedded.mobileprovision')))
    ensure(profile['Entitlements']['application-identifier'] == team + '.' + bundle_id, 'Profile app changed')
    ensure(profile['Entitlements'].get('aps-environment') == 'production', 'Profile does not allow production push')
    ensure(profile['Entitlements'].get('get-task-allow', False) is False, 'Development profile selected')
    ensure(not profile.get('ProvisionedDevices') and not profile.get('ProvisionsAllDevices'), 'Not an App Store profile')
    print(json.dumps({'bundle': bundle_id, 'version': os.environ['LIVELY_APP_VERSION'],
                      'build': os.environ['LIVELY_BUILD_NUMBER'], 'signature_verified': True,
                      'production_push': True, 'app_store_profile': True}))
else:
    raise SystemExit('Expected stage or verify')
