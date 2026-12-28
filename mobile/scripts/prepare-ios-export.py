"""Prepare an archive for distribution signing, then verify its IPA.

Two bundles are signed: the app and its share extension (#6565). Each has its own entitlements file and App Store profile.
"""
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
share_id = 'io.lvly.app.share'

def expand(value):
    # The archive is built unsigned, so Xcode does not fill in the team prefix for us.
    if isinstance(value, str):
        return value.replace('$(AppIdentifierPrefix)', team + '.')
    if isinstance(value, list):
        return [expand(item) for item in value]
    return value

def load_entitlements(path):
    return {key: expand(value) for key, value in plistlib.loads(Path(path).read_bytes()).items()}

required = {
    bundle_id: load_entitlements('ios/App/App/App.entitlements'),
    share_id: load_entitlements('ios/App/ShareExtension/ShareExtension.entitlements'),
}

def run(*args):
    result = subprocess.run(args, capture_output=True)
    if result.returncode:
        raise RuntimeError(args[0] + ': ' + result.stderr.decode(errors='replace'))
    return result.stdout

def bundles(app):
    """The app's own bundles, innermost first (signing order)."""
    extensions = sorted((app / 'PlugIns').glob('*'))
    ensure([path.name for path in extensions] == ['ShareExtension.appex'], 'Unexpected app extensions')
    return [(extensions[0], share_id), (app, bundle_id)]

def check_info(app, identifier):
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    ensure(info['CFBundleIdentifier'] == identifier, 'Bundle identifier changed')
    ensure(info['CFBundleShortVersionString'] == os.environ['LIVELY_APP_VERSION'], 'Version changed')
    ensure(str(info['CFBundleVersion']) == os.environ['LIVELY_BUILD_NUMBER'], 'Build number changed')
    # Built with an older SDK, the app gets a small window on iPhone Duo. See scripts/pick-xcode.sh.
    sdk = info['DTPlatformVersion']
    ensure(tuple(int(part) for part in sdk.split('.')) >= (27, 1), identifier + ' was built with the iOS ' + sdk + ' SDK')
    print(identifier, 'iOS SDK', sdk, 'Xcode', info['DTXcode'])

if sys.argv[1] == 'stage':
    app = temporary / 'App.xcarchive/Products/Applications/App.app'
    frameworks = app / 'Frameworks'
    nested = list(frameworks.rglob('*.framework')) + list(frameworks.rglob('*.dylib'))
    for path in sorted(nested, key=lambda item: len(item.parts), reverse=True):
        run('codesign', '--force', '--sign', '-', str(path))
    for path, identifier in bundles(app):
        check_info(path, identifier)
        entitlements = dict(required[identifier])
        entitlements['application-identifier'] = team + '.' + identifier
        entitlements['com.apple.developer.team-identifier'] = team
        entitlements['get-task-allow'] = False
        if 'aps-environment' in entitlements:
            entitlements['aps-environment'] = 'production'
        carrier = temporary / (identifier + '-entitlements.plist')
        carrier.write_bytes(plistlib.dumps(entitlements))
        run('codesign', '--force', '--sign', '-', '--entitlements', str(carrier), str(path))
    run('codesign', '--verify', '--deep', '--strict', str(app))
    options = plistlib.loads(Path('ios/export/ExportOptions-export.plist').read_bytes())
    options['teamID'] = team
    profiles = {bundle_id: os.environ['LIVELY_IOS_PROFILE_UUID'], share_id: os.environ['LIVELY_IOS_SHARE_PROFILE_UUID']}
    fingerprint = os.environ['LIVELY_IOS_CERT_SHA1']
    ensure(all(re.fullmatch(r'[A-Fa-f0-9-]{36}', uuid) for uuid in profiles.values()), 'Invalid profile UUID')
    ensure(re.fullmatch(r'[A-Fa-f0-9]{40}', fingerprint), 'Invalid signing certificate')
    options['signingStyle'] = 'manual'
    options['signingCertificate'] = fingerprint
    options['provisioningProfiles'] = profiles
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
    run('codesign', '--verify', '--deep', '--strict', str(app))
    for path, identifier in bundles(app):
        check_info(path, identifier)
        signature = subprocess.run(['codesign', '-dvv', str(path)], check=True, capture_output=True).stderr.decode()
        ensure('Authority=Apple Distribution:' in signature or 'Authority=iPhone Distribution:' in signature,
               identifier + ' is not distribution signed')
        ensure(('TeamIdentifier=' + team) in signature, 'Signer team changed')
        entitlements = plistlib.loads(run('codesign', '-d', '--entitlements', ':-', str(path)))
        ensure(entitlements['application-identifier'] == team + '.' + identifier, 'Application identifier changed')
        ensure(entitlements['com.apple.developer.team-identifier'] == team, 'Entitlement team changed')
        ensure(entitlements.get('get-task-allow', False) is False, 'Debugging entitlement enabled')
        for key, value in required[identifier].items():
            if key != 'aps-environment':
                ensure(entitlements.get(key) == value, 'Entitlement changed: ' + identifier + ' ' + key)
        profile = plistlib.loads(run('security', 'cms', '-D', '-i', str(path / 'embedded.mobileprovision')))
        ensure(profile['Entitlements']['application-identifier'] == team + '.' + identifier, 'Profile app changed')
        ensure(profile['Entitlements'].get('get-task-allow', False) is False, 'Development profile selected')
        ensure(not profile.get('ProvisionedDevices') and not profile.get('ProvisionsAllDevices'), 'Not an App Store profile')
        if 'aps-environment' in required[identifier]:
            ensure(entitlements.get('aps-environment') == 'production', 'Push entitlement missing')
            ensure(profile['Entitlements'].get('aps-environment') == 'production', 'Profile does not allow production push')
    print(json.dumps({'bundles': list(required), 'version': os.environ['LIVELY_APP_VERSION'],
                      'build': os.environ['LIVELY_BUILD_NUMBER'], 'signature_verified': True,
                      'production_push': True, 'app_store_profile': True}))
else:
    raise SystemExit('Expected stage or verify')
