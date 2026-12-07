#!/usr/bin/env node
// 웹 칸 탭 이름 = 페이지 제목 (원준 2026-12-06 «웹 브라우저도 탭에 url 주소가 나오는데 이게 아니라 다른 크롬이나 사파리처럼 탭 이름이 나오면»).
//  webTabName(web/v2/web-url.ts) 의 사양 + 세 웹 칸(iframe · 데스크톱 webview · 원격 브라우저)이 그것을 거쳐 이름을 다는지.
//   T1 제목이 있으면 제목 · T2 제목이 없으면 사이트 이름(www. 뺀 host) · T3 둘 다 없으면 null(종류 이름 «웹»)
//   T4 공백·줄바꿈은 한 칸으로 · T5 긴 제목은 80자에서 자른다 · T6 주소가 깨졌으면 null
//   W1 데스크톱 webview 칸은 탭의 title(page-title-updated) 을 넘긴다 · W2 원격 칸은 응답의 title 을 넘기고, 제목 없는 응답은 같은 주소면 앞 제목을 지킨다
//   W3 iframe 칸은 제목을 못 읽는다 — 사이트 이름
// 웹 칸 탭 아이콘 = 그 사이트의 파비콘 (원준 2026-12-07 «웹 브라우저 아이콘 대신 그 브라우저 주소의 파비콘 띄워줘»).
//   I1 알린 파비콘이 없으면 그 사이트의 /favicon.ico · I2 같은 사이트가 알린 파비콘은 그것(다른 출처 CDN 그림이어도)
//   I3 다른 사이트에서 알린 파비콘은 쓰지 않는다(옮겨 간 뒤 앞 사이트 그림이 남지 않게) · I4 http(s) 가 아니거나 깨진 주소는 null(종류 아이콘)
//   I5 javascript: · 큰 data: 는 받지 않는다 — 작은 data:image 는 받는다
//   I6 페이지가 우리 출처(라이블리 화면)의 주소를 파비콘으로 적으면 받지 않는다 — 셸의 <img> 가 우리 쿠키를 실어 부르게 된다(격리 리뷰)
//   F4 탭을 닫으면 그 탭의 파비콘도 잊는다 · 못 받은 그림은 시간이 지나면 다시 시도한다 · 늦게 온 오류는 갈린 자리를 건드리지 않는다
//   F1 세 웹 칸이 다 파비콘을 건다(데스크톱 = 알린 것, iframe · 원격 = /favicon.ico) · F2 데스크톱 webview 는 page-favicon-updated 를 알린 페이지와 함께 적는다
//   F3 셸 — 받지 못한 그림은 종류 아이콘으로 돌리고 다시 부르지 않는다 · 붙은 앱 얼굴이 파비콘보다 먼저 · 넘친 탭 목록도 같은 그림
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { webTabName, webTabIcon } = await import(join(root, "public/app/v2/web-url.js"));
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
ok(/addEventListener\('did-navigate', \(\) => \{[^}]*\bt\.title = '';/.test(btabs), "W5 데스크톱 webview 는 새 문서로 가면 앞 제목을 버린다 — 새 주소 옆에 옛 제목이 남지 않게");

ok(webTabIcon("https://www.notion.so/a/b?x=1") === "https://www.notion.so/favicon.ico" && webTabIcon("http://intra.local:8080/x", null) === "http://intra.local:8080/favicon.ico", "I1 알린 파비콘이 없으면 그 사이트의 /favicon.ico");
ok(webTabIcon("https://github.com/livewithlively", { href: "https://github.githubassets.com/favicons/favicon.svg", page: "https://github.com/" }) === "https://github.githubassets.com/favicons/favicon.svg", "I2 같은 사이트가 알린 파비콘은 그것(다른 출처 그림이어도)");
ok(webTabIcon("https://www.naver.com/", { href: "https://github.githubassets.com/favicons/favicon.svg", page: "https://github.com/x" }) === "https://www.naver.com/favicon.ico", "I3 다른 사이트에서 알린 파비콘은 쓰지 않는다");
ok(webTabIcon("about:blank") === null && webTabIcon("") === null && webTabIcon(undefined) === null && webTabIcon("not a url") === null && webTabIcon("file:///Users/a.html") === null, "I4 http(s) 가 아니거나 깨진 주소는 null");
ok(webTabIcon("https://a.b/", { href: "javascript:alert(1)", page: "https://a.b/" }) === "https://a.b/favicon.ico"
  && webTabIcon("https://a.b/", { href: "data:image/png;base64," + "A".repeat(200_000), page: "https://a.b/" }) === "https://a.b/favicon.ico"
  && webTabIcon("https://a.b/", { href: "data:image/png;base64,AAAA", page: "https://a.b/x" }) === "data:image/png;base64,AAAA", "I5 javascript: · 큰 data: 는 받지 않는다 — 작은 data:image 는 받는다");

ok(/ctx\.setTabFavicon\?\.\(webTabIcon\(t\.url, t\.favicon\)\)/.test(parts)
  && /ctx\.setTabFavicon\?\.\(webTabIcon\(u\)\)/.test(parts)
  && /ctx\.setTabFavicon\?\.\(webTabIcon\(u\)\)/.test(remote), "F1 세 웹 칸이 다 파비콘을 건다");
ok(/addEventListener\('page-favicon-updated'[\s\S]{0,400}?t\.favicon = href \? \{ href, page \} : null;/.test(btabs) && /favicon: null,/.test(btabs), "F2 데스크톱 webview 는 알린 파비콘을 알린 페이지와 함께 적는다");
const shell = readFileSync(join(root, "web/v2/panes.ts"), "utf8");
ok(/addEventListener\('error', \(\) => \{\s*badFavs\.set\(fav, Date\.now\(\)\);[\s\S]{0,300}?img\.replaceWith\(pnIcon/.test(shell)
  && /return f && !isBadFav\(f\) \? f : '';/.test(shell)
  && /if \(tabFaces\.get\(key\)\) return '';/.test(shell)
  && /leadArt\(t, 13\)/.test(shell), "F3 셸 — 못 받은 그림은 종류 아이콘으로(다시 안 부른다) · 앱 얼굴이 먼저 · 넘친 탭 목록도 같은 그림");

const APP = "https://lively-46e3.app.lvly.io";
ok(webTabIcon("https://evil.example/", { href: APP + "/api/ui/x?do=1", page: "https://evil.example/" }, APP) === "https://evil.example/favicon.ico"
  && webTabIcon("https://evil.example/", { href: "https://cdn.evil.example/i.png", page: "https://evil.example/" }, APP) === "https://cdn.evil.example/i.png"
  && webTabIcon(APP + "/ui/", null, APP) === APP + "/favicon.ico", "I6 우리 출처의 파비콘 주소는 받지 않는다(그 사이트의 /favicon.ico 로) — 남의 CDN 그림은 받는다 · 우리 화면 자체의 /favicon.ico 는 고정 경로라 된다");
ok(/tabFaces\.delete\(key\);\s*tabFavs\.delete\(key\);/.test(shell)
  && /if \(Date\.now\(\) - at < BAD_FAV_MS\) return true;/.test(shell)
  && /badFavs\.set\(fav, Date\.now\(\)\);[\s\S]{0,200}?if \(!img\.parentNode\) return;/.test(shell), "F4 닫으면 파비콘도 잊는다 · 못 받은 그림은 때가 지나면 다시 · 늦은 오류는 갈린 자리를 안 건드린다");

console.log(`\n# ${pass} passed`);
