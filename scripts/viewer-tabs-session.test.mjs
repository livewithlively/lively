// #5577 — 곁칸 뷰어 탭은 그 세션 것만(빈 «뷰어» 가 쌓이던 것).
//
//  신고(원준 2026-12-08): «곁칸 자료 아래 탭에 뷰어가 막 12개씩 열려 있다 … 들어가면 "자료 칸에서 파일을 두 번 누르면 여기에 열려요.
//   파일마다 뷰어가 하나씩 뜨고, 먼저 연 것은 그대로 남아요" 만 적혀 있다 … 원하는 탭에 가려면 하나씩 다 삭제해야 한다».
//  원인: 탭 배치는 프로젝트마다 한 벌(처음 여는 프로젝트는 마지막 배치를 물려받는다)인데 뷰어가 펴 둔 파일은 세션마다 기억한다(#1819).
//   다른 세션 · 다른 프로젝트에서 연 뷰어 탭이 이 세션에선 빈 탭이었다. 세션 폴더의 파일은 아예 기억하지 않고 누를 때마다 새 탭이었다.
//
//  1부 — 순수 규칙(web/lib/pane-tabs viewerTabsFor · viewerListOf · noteViewerList). 행 번호 = 사양의 엣지 표(V1~V12).
//  2부 — 셸(web/v2/panes.ts)이 그 규칙을 제때 부르는가(W1~W5) — 소스 배선. 화면을 띄우지 않고도 «언제 부르나» 를 못 박는다.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const SRC = process.env.PANE_TABS_SRC || path.join(root, "web/lib/pane-tabs.ts");
const PANES = readFileSync(process.env.PANES_SRC || path.join(root, "web/v2/panes.ts"), "utf8");
const KIT = readFileSync(process.env.PANES_KIT_SRC || path.join(root, "web/v2/panes-kit.ts"), "utf8");
const out = mkdtempSync(path.join(tmpdir(), "viewer-tabs-"));
execFileSync(path.join(root, "node_modules/typescript/bin/tsc"),
  [SRC, "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck"],
  { stdio: "inherit" });
const L = await import(path.join(out, path.basename(SRC).replace(/\.ts$/, ".js")));

let pass = 0, fail = 0;
const check = (cond, n, why = "기대와 다르다") => { if (cond) { pass++; console.log(`ok    ${n}`); } else { fail++; console.error(`FAIL  ${n} — ${why}`); } };
const J = (v) => JSON.stringify(v);
const eq = (got, want, n) => check(J(got) === J(want), n, `기대 ${J(want)} · 실제 ${J(got)}`);

// ── 1부: 순수 규칙 ────────────────────────────────────────────────────────────
const fn = typeof L.viewerTabsFor === "function" ? L.viewerTabsFor : null;
check(!!fn && typeof L.viewerListOf === "function" && typeof L.noteViewerList === "function", "V0 규칙이 있다(viewerTabsFor · viewerListOf · noteViewerList)");
const isViewer = (k) => k === "editor" || k.startsWith("editor#");
const kin = [isViewer, (k) => k === "files"];
const mk = (side, act = null, o = {}) => ({ main: ["sessions"], side, bottom: o.bottom || [], act: { main: "sessions", side: act, bottom: o.bottomAct ?? null }, pin: o.pin || [], sideOn: true, bottomOn: false });
const run = (lay, want, mem) => (fn ? fn(lay, { isViewer, want, has: (k) => !!mem[k], kin }) : { lay, removed: [], added: [] });

{ // V1 — 이 세션이 펴 둔 것이 없는 뷰어 셋(물려받은 배치 · 다른 세션 것) → 다 걷힌다. 다른 탭 순서는 그대로.
  const lay = mk(["console", "files", "editor", "editor#2", "web", "editor#3"], "web");
  const r = run(lay, null, {});
  eq(r.lay.side, ["console", "files", "web"], "V1 ★ 펴 둔 파일이 없는 뷰어는 서지 않는다 — 빈 «뷰어» 탭 셋이 걷힌다");
  eq(r.removed, ["editor", "editor#2", "editor#3"], "V1 걷힌 것 = 그 셋");
  eq(r.lay.act.side, "web", "V1 켜진 탭이 뷰어가 아니면 그대로");
}
{ // V2 — 셋 중 하나만 이 세션 것 → 그 하나만 제자리에.
  const r = run(mk(["files", "editor", "editor#2", "editor#3"], "files"), null, { "editor#2": "a.pdf" });
  eq(r.lay.side, ["files", "editor#2"], "V2 이 세션이 펴 둔 뷰어만 제자리에 남는다");
}
{ // V3 — 다른 세션에 다녀왔다: 이 세션이 열어 둔 editor#5 가 돌아온다(뷰어가 사는 칸 끝에).
  const r = run(mk(["files", "editor#2", "web"], "files"), ["editor#2", "editor#5"], { "editor#2": "a.pdf", "editor#5": "b.html" });
  eq(r.lay.side, ["files", "editor#2", "web", "editor#5"], "V3 ★ 세션을 갈아 끼우면 그 세션이 열어 두었던 뷰어가 돌아온다");
  eq(r.added, ["editor#5"], "V3 돌아온 것 = editor#5");
}
{ // V4 — 목록에 있지만 기억이 비었다(404 로 지웠다) → 안 돌아온다.
  const r = run(mk(["files"], "files"), ["editor#4"], {});
  eq(r.lay.side, ["files"], "V4 목록에 있어도 펴 둔 파일이 없으면 돌아오지 않는다");
}
{ // V5 — 목록이 없는 세션(새 세션 · 이 판 이전) · 배치에 없는 슬롯의 옛 기억(닫은 뷰어) → 되살리지 않는다.
  const r = run(mk(["files", "editor"], "editor"), null, { editor: "x.md", "editor#7": "old-closed.pdf" });
  eq(r.lay.side, ["files", "editor"], "V5 ★ 목록이 없으면 지금 배치의 뷰어 중에서만 — 닫은 뷰어의 옛 기억을 되살리지 않는다");
}
{ // V6 — 켜진 탭이 걷히는 뷰어 → 남은 뷰어, 없으면 자료. 걷히는 탭을 가리키지 않는다.
  let r = run(mk(["files", "web", "editor", "editor#2", "editor#3"], "editor#2"), null, { editor: "a" });
  eq(r.lay.act.side, "editor", "V6 켜진 뷰어가 걷히면 남은 다른 뷰어로(닫을 때와 같은 식구 순서)");
  r = run(mk(["console", "files", "web", "editor", "editor#2"], "editor#2"), null, {});
  eq(r.lay.act.side, "files", "V6 뷰어가 다 걷히면 자료로 — 걷힌 탭을 가리키지 않는다");
  check(r.lay.side.includes(r.lay.act.side), "V6 켜진 탭은 칸에 실제로 있는 탭", `act=${r.lay.act.side}`);
}
{ // V7 — 고정해 둔 뷰어가 걷힌다 → pin 에서도 빠진다.
  const r = run(mk(["editor", "files"], "files", { pin: ["editor", "files"] }), null, {});
  eq(r.lay.pin, ["files"], "V7 걷힌 뷰어는 고정 목록에서도 빠진다");
}
{ // V8 — 바뀔 것이 없으면 배치를 건드리지 않는다(같은 객체).
  const lay = mk(["files", "editor"], "editor");
  const r = run(lay, ["editor"], { editor: "a" });
  check(r.lay === lay && !r.removed.length && !r.added.length, "V8 바뀔 것이 없으면 같은 배치를 그대로 돌려준다");
}
{ // V9 — 뷰어가 아래 칸에만 있었고 다 걷힌 뒤 돌아올 것이 있다 → 곁칸으로(아래 칸에 새로 서지 않는다).
  const r = run(mk(["files"], "files", { bottom: ["editor#2"], bottomAct: "editor#2" }), ["editor#3"], { "editor#3": "c.png" });
  eq([r.lay.side, r.lay.bottom], [["files", "editor#3"], []], "V9 돌아오는 뷰어는 아래 칸이 아니라 곁칸에");
  eq(r.lay.act.bottom, null, "V9 아래 칸이 비면 켜진 탭도 없다");
}
{ // V10 — 경계: 빈 목록 [] 은 «다 닫았다» — null(모른다)과 다르다.
  const r = run(mk(["files", "editor"], "files"), [], { editor: "a" });
  eq(r.lay.side, ["files"], "V10 빈 목록([])이면 뷰어 0 — 그 세션은 뷰어를 다 닫았다");
}
// V11 · V12 — 저장 꼴.
if (L.viewerListOf && L.noteViewerList) {
  eq([L.viewerListOf(null, "s1"), L.viewerListOf("x", "s1"), L.viewerListOf([1, 2], "s1"), L.viewerListOf({ s1: "editor" }, "s1"), L.viewerListOf({ s1: ["editor", 3, "editor#2"] }, "s1")],
    [null, null, null, null, ["editor", "editor#2"]], "V11 망가진 저장값은 «모른다»(null) — 배열이면 글자만 추린다");
  eq(L.viewerListOf({ s1: [] }, "s1"), [], "V11 빈 배열은 그대로 [](다 닫았다)");
  let st = null;
  for (let i = 0; i < 300; i++) st = L.noteViewerList(st, "s" + i, ["editor"]);
  const at300 = Object.keys(st).length;
  st = L.noteViewerList(st, "s300", ["editor"]);   // 301 번째 — 경계: 꼭 하나만 접힌다
  const ks = Object.keys(st);
  check(at300 === 300 && ks.length === 300 && !ks.includes("s0") && ks.includes("s1") && ks.includes("s300"), "V12 세션이 300 을 넘으면 오래된 것부터 **하나씩** 접는다(300 까지는 그대로)", `at300=${at300} len=${ks.length}`);
  st = L.noteViewerList(st, "s5", ["editor#9"]);
  eq([Object.keys(st).at(-1), st.s5], ["s5", ["editor#9"]], "V12 다시 적은 세션은 맨 뒤(가장 최근) — 먼저 접히지 않는다");
  const bad = L.noteViewerList({ a: ["editor"], b: "garbage" }, "c", []);
  eq(bad, { a: ["editor"], c: [] }, "V12 망가진 항목은 적을 때 버린다");
}

// ── 2부: 셸 배선 ─────────────────────────────────────────────────────────────
const slice = (src, from, to) => { const a = src.indexOf(from); if (a < 0) return ""; const b = src.indexOf(to, a + 1); return b > a ? src.slice(a, b) : ""; };
const announce = slice(PANES, "function announceSession(", "\n  }");
check(/syncSessViewers\(\);[\s\S]*for \(const fn of \[\.\.\.sessSubs\]\)/.test(announce),
  "W1 ★ 세션을 알릴 때 뷰어 탭을 **부품 알림보다 먼저** 그 세션 것으로 맞춘다(걷힐 뷰어가 빈 안내를 한 번 그리지 않게)");
const sync = slice(PANES, "function syncSessViewers(", "\n  function forgetLiveViewer");
check(/viewerTabsFor\(lay, \{ isViewer: isFileTab, want: viewerTabsOf\(mem\), has: \(k\) => !!rememberedViewerPath\(mem, k\)/.test(sync),
  "W1 맞추기는 그 세션의 목록(viewerTabsOf)과 그 세션의 기억(rememberedViewerPath)으로");
check(/dropPartFrom\(pane, k\)/.test(sync) && !/recordClosed/.test(sync), "W1 걷힌 뷰어의 부품은 치우되 «닫은 탭» 더미에는 안 쌓는다(걷기 ≠ 닫기)");
const save = slice(PANES, "function saveLayout(): void {", "\n  }");
check(/if \(viewerMem !== null && viewerMem === \(curSession\(\) \|\| 'p' \+ id\)\) noteViewerTabs\(viewerMem,/.test(save),
  "W2 ★ 목록은 배치가 **지금 세션 것으로 맞춰진 뒤에만** 적는다 — 갈아타는 도중 옛 세션의 뷰어가 새 세션 목록에 적히지 않게");
const mount = PANES.indexOf("syncSessViewers();    // #5577 첫 그림 전에");
const firstPaint = PANES.indexOf("applyView();          // 첫 그림 전에");
check(mount > 0 && firstPaint > mount && PANES.indexOf("paintAll();", mount) > firstPaint, "W3 ★ 마운트 첫 그림 전에 한 번 맞춘다 — 열자마자 빈 뷰어가 안 보인다");
const ov = slice(PANES, "function openViewerAt(d: ViewerOpen | undefined): void {", "\n  }");
//  #6629 — 경로 계산은 viewerKeysOf 로 나왔다(뷰어가 제 탭 안에서 옆 파일로 넘길 때도 같은 규칙을 쓴다).
const vk = slice(PANES, "function viewerKeysOf(d: ViewerOpen | undefined): { memPath: string; liveKey: string } {", "\n  }");
check(/const memPath = !path \|\| d\?\.root \? '' : d\?\.sid \? String\(d\?\.alt \|\| ''\) : path;/.test(vk) && /const \{ memPath, liveKey \} = viewerKeysOf\(d\);/.test(ov),
  "W4 ★ 세션 폴더의 파일은 그 프로젝트 사본(alt)으로 기억한다 — 다시 열어도 빈 탭이 아니다");
check(/if \(memPath\) rememberViewerPath\(ctx\.memKey\(\), key, memPath\);[\s\S]{0,80}if \(!found\) addTab\(zone, key\)/.test(ov),
  "W4 기억을 적은 뒤에 탭을 만든다(갓 만든 뷰어가 빈 화면을 한 번 그리지 않게 — E30 과 같은 순서)");
check(/memPath \? viewerTabs\(\)\.find\(\(t\) => rememberedViewerPath\(ctx\.memKey\(\), t\.key\) === memPath\)/.test(ov) && /liveKey \? viewerTabs\(\)\.find\(\(t\) => t\.key === liveViewers\.get\(liveKey\)\)/.test(ov),
  "W4 ★ 같은 파일은 같은 탭 — 기억하는 파일은 기억으로, 기억 못 하는 파일(사본 없는 세션 파일 · 남의 프로젝트)은 이 화면의 짝(liveViewers)으로");
const drop = slice(PANES, "function dropTab(", "\n  }");
check(/liveViewers\.clear\(\)/.test(sync), "W5 ★ 세션이 바뀌면 «같은 파일 = 같은 탭» 짝을 비운다 — 옛 세션의 링크가 새 세션의 뷰어를 갈아입히지 않게(격리 리뷰)");
check(/if \(!found\) forgetLiveViewer\(key\);\s*\n\s*if \(liveKey\) liveViewers\.set\(liveKey, key\);/.test(ov) && !/forgetLiveViewer/.test(drop),
  "W5 ★ 짝은 탭 번호가 새로 쓰일 때 지운다 — 걷을 때(dropTab) 지우면 옮기기(moveTab)가 짝을 잃어 같은 파일이 또 새 탭으로 선다(격리 리뷰)");
const reopen = slice(PANES, "const key = allKeys().includes(t.key) ? nextTabKey(base, allKeys()) : t.key;", "\n      if (t.pinned");
check(/forgetLiveViewer\(key\)/.test(reopen), "W5 되살린 탭도 그 번호의 옛 짝을 지운다");
const rec = slice(PANES, "function recordClosed(keys: TabKey[]): void {", "\n  }");
check(/if \(\(isFileTab\(k\) \|\| isKdocTab\(k\)\) && !path\) continue;/.test(rec), "W6 ★ 펴 둔 파일을 모르는 뷰어(#5577 펴 둔 지식을 모르는 지식 문서 탭도)는 «닫은 탭» 더미에 안 쌓는다 — 되살리면 빈 «뷰어» 가 선다(격리 리뷰)");
check(/export function noteViewerTabs\(mem: string, keys: readonly TabKey\[\]\): void \{\s*\n\s*if \(EMBEDDED\)/.test(KIT),
  "W5 끼워 넣은 판은 목록을 이 판 안에서만 기억한다(바깥 사람의 목록을 덮어쓰지 않는다)");

console.log(`\n${pass} ok · ${fail} 실패`);
process.exit(fail ? 1 : 0);
