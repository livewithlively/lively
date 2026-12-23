# Points the app at the fixture server on this machine. Used on the runner's copy only.
import json, plistlib, sys
m = sys.argv[1]
p = m + '/ios/App/App/capacitor.config.json'; c = json.load(open(p))
c['server']['url'] = 'http://localhost:8765/ui/'; c['server']['allowNavigation'].append('localhost'); json.dump(c, open(p, 'w'), indent=1)
p = m + '/ios/App/App/Info.plist'; d = plistlib.load(open(p, 'rb')); d['NSAppTransportSecurity'] = {'NSAllowsLocalNetworking': True, 'NSAllowsArbitraryLoads': True}; plistlib.dump(d, open(p, 'wb'))
p = m + '/ios/App/App/CapacitorView.swift'; s = open(p).read(); a = 'guard url.scheme == "https", let host'; assert s.count(a) == 1
open(p, 'w').write(s.replace(a, 'guard url.scheme == "https" || url.host == "localhost", let host'))
