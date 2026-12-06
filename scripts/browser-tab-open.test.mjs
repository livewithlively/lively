// #5918 — 웹 칸 새 탭(원준 2026-12-07 «새 탭이 우리 앱 안에서 떠야하는데 그게 밖에서 뜬다»): 웹 쪽 판정(web/v2/browser-tabs.ts).
//  데스크톱이 target=_blank 를 넘기면(desktop/main browser-surface createTabRouter) 이 화면이 보낸 탭의 세션에 다음 번호 탭을 연다.
//  표: id 없음 · http(s) 아님 · 보낸 탭을 모름 → opened:false(데스크톱이 밖으로 연다) / 다음 번호 = 떠 있는 탭과 잠든 칸 번호를 다 피한 첫 빈 번호 /
//      자리 — 다음 번호가 8 을 넘으면 열지 않는다(페이지가 탭을 끝없이 쌓지 못하게)
//  열기 자체(webview 를 만들고 칸을 켠다)는 DOM 이 있어야 해서 배선으로 본다 — ensureTab(다음 번호) · requestReveal · 층을 세울 때 구독.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
const eq = (got, want, name) => { assert.deepEqual(got, want, `${name}: ${JSON.stringify(want)} 여야 하는데 ${JSON.stringify(got)}`); pass++; console.log(`ok  ${name}`); };
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { openTabFrom, nextTabKey, pageTabRoom, MAX_PAGE_TABS } = await import(join(root, "public/app/v2/browser-tabs.js"));

eq(openTabFrom(undefined), { id: "", opened: false }, "1 빈 사건 → 못 엶");
eq(openTabFrom({ id: "a", url: "javascript:alert(1)", guest: 5 }), { id: "a", opened: false }, "2 http(s) 아님 → 못 엶");
eq(openTabFrom({ id: "a", url: "file:///etc/passwd", guest: 5 }), { id: "a", opened: false }, "2 file: → 못 엶");
eq(openTabFrom({ id: "", url: "https://x.com", guest: 5 }), { id: "", opened: false }, "1 id 없음 → 못 엶");
eq(openTabFrom({ id: "b", url: "https://accounts.google.com/AccountChooser", guest: 999 }), { id: "b", opened: false }, "3 보낸 탭을 모름 → 못 엶(데스크톱이 밖으로)");

eq(nextTabKey("box-a-1"), "box-a-1", "4 탭이 없으면 첫 번호(세션 그대로)");
const SRC = readFileSync(join(root, "web/v2/browser-tabs.ts"), "utf8");
const key = (SRC.match(/const WEB_URL_KEY = '([^']+)'/) || SRC.match(/WEB_URL_KEY = "([^"]+)"/) || [])[1];
ok(!!key, "잠든 칸 주소 저장 열쇠를 찾았다");
store.set(key, JSON.stringify({ "box-a-1": "https://a", "box-a-1#2": "https://b", "box-a-1#4": "https://d", "other#3": "https://o" }));
eq(nextTabKey("box-a-1"), "box-a-1#3", "4 잠든 칸 번호(1·2·4)를 피한 첫 빈 번호 — 다른 세션 번호는 상관없다");
eq(nextTabKey("other"), "other", "4 다른 세션은 따로 센다");

//  5 자리 — 페이지가 연 새 탭은 세션마다 번호 8 까지(넘으면 데스크톱이 밖으로 연다)
eq(MAX_PAGE_TABS, 8, "5 끝 번호 정책값");
const seven = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i ? `cap#${i + 1}` : "cap", "https://x"]));
store.set(key, JSON.stringify(seven));
eq([nextTabKey("cap"), pageTabRoom("cap")], ["cap#8", true], "5 7개면 8번째는 연다(경계)");
store.set(key, JSON.stringify({ ...seven, "cap#8": "https://x" }));
eq([nextTabKey("cap"), pageTabRoom("cap")], ["cap#9", false], "5 8개면 더 열지 않는다");
store.set(key, JSON.stringify(Object.fromEntries(Object.entries({ ...seven, "cap#8": "https://x" }).filter(([k]) => k !== "cap#3"))));
eq([nextTabKey("cap"), pageTabRoom("cap")], ["cap#3", true], "5 가운데 빈 번호가 있으면 그 자리에 연다");

const fn = (SRC.match(/export function openTabFrom[\s\S]*?\n\}/) || [""])[0];
ok(/const session = sessionOfKey\(from\.key\);\n  if \(!pageTabRoom\(session\)\) return \{ id, opened: false \};\n  const t = ensureTab\(nextTabKey\(session\), url\);/.test(fn), "배선 보낸 탭의 세션에 · 자리가 있을 때만 · 다음 번호 탭을 연다");
ok(/requestReveal\(t\)/.test(fn), "배선 그 웹 칸을 사람에게 보인다");
ok(!/markAi\(/.test(fn), "배선 사람이 연 탭이다(AI 표시 안 함)");
ok(/listenDialogs\(\);\n  listenTabOpens\(\);/.test(SRC), "배선 층을 세울 때 대화상자와 함께 새 탭도 받는다고 알린다");
ok(/livelyDesktop\?\.browserTabs/.test(SRC) && readFileSync(join(root, "desktop/preload/web.cjs"), "utf8").includes("browserTabs: boot.browserSurface"), "배선 웹 다리 이름이 preload 와 같다(browserTabs)");

console.log(`\n${pass} passed`);
