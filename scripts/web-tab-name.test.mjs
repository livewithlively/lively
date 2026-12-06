#!/usr/bin/env node
// 웹 칸 탭 이름 = 페이지 제목 (원준 2026-12-06 «웹 브라우저도 탭에 url 주소가 나오는데 이게 아니라 다른 크롬이나 사파리처럼 탭 이름이 나오면»).
//  webTabName(web/v2/web-url.ts) 의 사양 + 세 웹 칸(iframe · 데스크톱 webview · 원격 브라우저)이 그것을 거쳐 이름을 다는지.
//   T1 제목이 있으면 제목 · T2 제목이 없으면 사이트 이름(www. 뺀 host) · T3 둘 다 없으면 null(종류 이름 «웹»)
//   T4 공백·줄바꿈은 한 칸으로 · T5 긴 제목은 80자에서 자른다 · T6 주소가 깨졌으면 null
//   W1 데스크톱 webview 칸은 탭의 title(page-title-updated) 을 넘긴다 · W2 원격 칸은 응답의 title 을 넘기고, 제목 없는 응답은 같은 주소면 앞 제목을 지킨다
//   W3 iframe 칸은 제목을 못 읽는다 — 사이트 이름
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { webTabName } = await import(join(root, "public/app/v2/web-url.js"));
let pass = 0;
const ok = (c, n) => { assert.ok(c, n); pass++; console.log(`ok  ${n}`); };

ok(webTabName("GitHub - livewithlively/lively", "https://github.com/livewithlively/lively") === "GitHub - livewithlively/lively", "T1 제목이 있으면 제목");
ok(webTabName("", "https://www.naver.com/") === "naver.com" && webTabName(null, "https://docs.example.com/a") === "docs.example.com", "T2 제목이 없으면 사이트 이름(www. 뺀 host)");
ok(webTabName("", "") === null && webTabName(undefined, undefined) === null, "T3 둘 다 없으면 null");
ok(webTabName("  첫 줄\n  둘째\t줄 ", "https://a.b/") === "첫 줄 둘째 줄", "T4 공백·줄바꿈은 한 칸으로");
const long = "가".repeat(120);
ok(webTabName(long, "https://a.b/").length === 80 && webTabName(long, "https://a.b/").endsWith("…"), "T5 긴 제목은 80자에서 자른다");
ok(webTabName("", "not a url") === null, "T6 주소가 깨졌으면 null");
ok(webTabName("https://slow.example.com/a/", "https://slow.example.com/a") === "slow.example.com"
  && webTabName("slow.example.com/a", "https://slow.example.com/a") === "slow.example.com", "T7 제목 자리에 주소가 왔으면(제목 없는 문서의 getTitle) 제목이 아니다 — 사이트 이름");

const parts = readFileSync(join(root, "web/v2/panes-parts.ts"), "utf8");
const remote = readFileSync(join(root, "web/v2/remote-web.ts"), "utf8");
ok(/ctx\.setTabTitle\?\.\(webTabName\(t\.title, t\.url\)\)/.test(parts), "W1 데스크톱 webview 칸은 탭의 title 을 넘긴다");
ok(/if \(typeof r\?\.title === 'string'\) curTitle = r\.title; else if \(u !== curUrl\) curTitle = '';/.test(remote)
  && /ctx\.setTabTitle\?\.\(webTabName\(curTitle, u\)\)/.test(remote), "W2 원격 칸은 응답의 title — 제목 없는 응답은 같은 주소면 앞 제목");
ok(/ctx\.setTabTitle\?\.\(webTabName\(null, u\)\)/.test(parts), "W3 iframe 칸은 사이트 이름");
ok(!/setTabTitle\?\.\([^)]*new URL\([^)]*\)\.host/.test(parts + remote), "W4 host 를 손으로 잘라 이름 짓던 옛 길은 남지 않았다");
const btabs = readFileSync(join(root, "web/v2/browser-tabs.ts"), "utf8");
ok(/addEventListener\('did-navigate', \(\) => \{ t\.secretAt = 0; t\.title = '';/.test(btabs), "W5 데스크톱 webview 는 새 문서로 가면 앞 제목을 버린다 — 새 주소 옆에 옛 제목이 남지 않게");

console.log(`\n# ${pass} passed`);
