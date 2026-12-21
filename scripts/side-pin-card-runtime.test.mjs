#!/usr/bin/env node
// 프로젝트로 묶을 때 「고정」 란의 세션도 프로젝트마다 묶인다 — 실제 side.ts 를 크롬에서 돌려 재는 회귀 테스트 (#6650)
//
//  원준 2026-12-21: "프로젝트로 묶기 누르면 지금 고정되어있는 세션들은 안묶이더라. 고정 란에 있는 애들 한해서 프로젝트 단위로
//   묶어서 보여줄 수 있게 해."
//  종전 — 프로젝트별 축에서도 고정한 세션은 머리 없는 세션 카드 한 장에 나란히 섰다(#4233). 아래 층은 전부 프로젝트 머리 아래
//   묶이는데 「고정」 란만 풀린 채였다(lib/home-pins planPinCards 머리말).
//
// 사양(엣지 표 — 행마다 단언 하나 이상).
//  재료: 고정 — 프로젝트 1 세션 둘(떨어져 나온다) · 프로젝트 2 세션 하나 · 프로젝트 없는 세션 하나 · 프로젝트 5 **자신의 화면** ·
//        프로젝트 6 의 끝난 세션 하나(그 프로젝트의 유일한 줄).  고정 아님 — 프로젝트 1 둘 · 프로젝트 2 하나 · 프로젝트 3 하나.
//  E1  「고정」 아래 고정 세션이 프로젝트마다 카드 한 장으로 선다 · 머리에 프로젝트 이름
//  E2  같은 프로젝트의 고정 줄이 떨어져 나와도 한 카드 · 카드 순서는 처음 나온 순서
//  E3  그 프로젝트의 고정 안 한 줄은 날짜 아래 제 카드에 남는다 · 한 줄은 한 자리에만 선다
//  E4  프로젝트 없는 고정 줄은 머리 없는 카드에 선다(사라지지 않는다)
//  E5  프로젝트 자신의 화면을 고정한 줄도 머리 없는 카드에 선다(프로젝트 카드 안에 안 들어간다 — #3870)
//  E6·E8  조각 카드의 압정 = 그 프로젝트 고정 — 카드 하나로 합쳐지고(고정 세션 포함 4줄) 조각 카드는 사라진다
//  E7  조각 카드 머리를 누르면 접힌다 · 다시 그려도 접힌 채 · 다시 누르면 펴진다 · 다른 카드의 펼침은 안 건드린다
//  E9  세션별 축은 종전 그대로 — 머리 없는 카드 한 장에 고정 줄 전부 · 조각 카드 없음
//  E10 경계(최소) — 고정 세션 하나가 유일한 줄인 프로젝트: 조각 카드 한 장 한 줄 · 날짜 아래 빈 카드 없음
//  E11 경계 — 끝난 세션만 고정된 프로젝트의 조각 카드도 펴진 채 그 줄이 보인다(«끝난 카드는 접힌 채 이름만» 을 타지 않는다)
//  E12 새 헬퍼가 빔 — 고정 줄이 하나도 없으면 「고정」 이름표도 카드도 없다
//  E13 새 헬퍼가 일부 빔 — 고정 줄이 전부 프로젝트 소속이면 머리 없는 카드가 없고, 전부 프로젝트 없음이면 조각 카드가 없다
//  E14 조각 카드는 「지난 세션 n」 접힘을 들지 않고, 줄은 한 줄 구조다(머리가 소속을 말한다)
//  E15 접어 둔 조각 카드의 프로젝트에서 세션을 하나 더 꽂으면 그 카드가 펴진다(꽂은 줄이 접힌 카드 안으로 사라지지 않는다)
//      — fail-first: side.ts toggleAppPin 의 «꽂을 때 접힘 풀기» 세 줄을 뺀 변이에서 빨강(2026-12-21).
//  W1  배선 — 묶음 이름표가 실제로 서고 줄이 화면까지 간다(«아무것도 안 그리는 페이지» 에서 초록이 되지 않게)
//
// fail-first(2026-12-21): 고치기 전 side.ts(SIDE_SRC 로 origin/main 판을 물림)에서 9건 빨강(E1 · E2 · E5 · E6·E8 · E7 · E10 · E11 · E13a · E14) —
//  「고정」 아래에 머리 없는 카드 한 장뿐이다. W1 · E3 · E4 · E9 · E12 · E13b · E13c 는 종전에도 참이라 초록(무회귀 가드).
// 줄 · 프로젝트 이름은 ASCII 만 쓴다 — 글꼴 없는 면에서 한글 조판이 크롬을 죽인 적이 있다(side-past-dim-runtime 머리말).
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
const check = (cond, n, why = "기대와 다르다") => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — ${why}`); } };

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 「고정」 조각 카드 런타임 검증 미실행"); process.exit(0); }
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }
const SRC = process.env.SIDE_SRC || path.join(ROOT, "web/v2/side.ts");
const bundle = execFileSync(ESBUILD, [SRC, "--bundle", "--format=iife", "--global-name=Side", "--platform=browser", "--log-level=error"],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const CSS = ["01-base.css", "40-v2.css", "47-v2-rail.css"].map((f) => readFileSync(path.join(ROOT, "public/styles", f), "utf8")).join("\n");

const PAGE = `<!doctype html><html data-theme="light"><meta charset="utf-8"><style>${CSS.replace(/<\/style/gi, "<\\/style")}
  html,body{margin:0} #v2-root{display:block} .v2-side{width:300px;height:900px}
</style>
<div id="v2-root"><nav class="v2-side stu-side"><div class="stu-panel"><div class="stu-panel-tree" id="host"></div></div></nav></div>
<pre id="out">PENDING</pre>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>
(async function(){
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const host = document.getElementById('host');
    const PIN = '\\uACE0\\uC815', DAY = 'TODAY-GROUP';
    let t = 1700000000000;
    //  main.ts sideInstances 가 만드는 줄 모양 그대로 — 고정한 줄은 묶음이 「고정」이고 맨 위에 최신순으로 선다.
    const row = (id, pid, o) => Object.assign({ id: 'sess:' + id, title: 'ROW-' + id, active: false, icon: 'chat', meta: 'AI',
      project: pid ? { id: pid, name: 'PROJ-' + pid } : null, owner: null, ask: null, pinned: false, past: false,
      status: null, group: DAY, rank: 9, at: t-- }, o || {});
    const pin = (id, pid, o) => row(id, pid, Object.assign({ pinned: true, group: PIN }, o || {}));
    const pa1 = pin('pa1', 1), pb1 = pin('pb1', 2), pz = pin('pz', 0), pa2 = pin('pa2', 1);
    const pg5 = pin('pg5', 5, { id: 'route:proj5', icon: 'proj', project: { id: 5, name: 'PROJ-5', self: true } });
    const pe6 = pin('pe6', 6, { past: true });
    const quiet = [row('q1', 1), row('q2', 1), row('q3', 2), row('q5', 3)];
    const full = [pa1, pb1, pz, pa2, pg5, pe6].concat(quiet);
    let cur = full;
    const hooks = { section: () => 'home', instances: () => cur, navHost: () => null, railHidden: () => false };
    const data = { projects: [], sessions: [], lists: [], folders: [], loadedAt: 1700000000000 };
    const draw = async () => { Side.drawSide(host, data, () => '', hooks); await sleep(40); };
    //  목록을 묶음 이름표 기준으로 읽는다 — 이름표 뒤에 오는 카드가 그 묶음의 것이다.
    const snap = () => {
      const first = host.querySelector('.v2-app-group');
      const list = first ? first.parentElement : host;
      const out = []; let grp = null;
      for (const n of Array.from(list.children)) {
        if (n.classList.contains('v2-app-group')) { grp = { label: n.textContent, cards: [] }; out.push(grp); continue; }
        if (!n.classList.contains('v2-pg')) continue;
        if (!grp) { grp = { label: '', cards: [] }; out.push(grp); }
        const tt = (n.querySelector('.v2-pg-row .v2-pg-t') || { getAttribute: () => '' }).getAttribute('title') || '';
        const tm = /(?:세션|작업|화면) ([0-9]+)/.exec(tt);
        const insts = Array.from(n.querySelectorAll('.v2-app-inst'));
        grp.cards.push({ anch: n.getAttribute('data-anch'), open: n.classList.contains('open'), head: !!n.querySelector('.v2-pg-row'),
          name: (n.querySelector('.v2-pg-row .n') || {}).textContent || '', cnt: tm ? Number(tm[1]) : 0,
          one: insts.length > 0 && insts.every((x) => x.classList.contains('v2-app-inst--1')),
          pastFold: !!n.querySelector('.v2-pg-past'),
          rows: Array.from(n.querySelectorAll('.v2-app-inst-title')).map((x) => x.textContent) });
      }
      return out;
    };
    const head = (anch) => host.querySelector('.v2-pg[data-anch="' + anch + '"] .v2-pg-t');

    await draw();
    R.sess = snap();                                              // 세션별 축(기본)
    const axis = host.querySelector('.v2-axisbtn');
    if (!axis) throw new Error('no axis button');
    axis.click(); await sleep(40);
    R.proj = snap();                                              // 프로젝트별 축
    R.axisOn = !!host.querySelector('.v2-axisbtn.on');

    //  E7 — 조각 카드를 접는다 → 다시 그려도 접힌 채 → 다시 누르면 펴진다.
    const h1 = head('pin:p:1');
    if (h1) {
      h1.click(); await sleep(40); R.closed = snap();
      await draw(); R.closedAgain = snap();
      const h1b = head('pin:p:1'); if (h1b) { h1b.click(); await sleep(40); }
      R.reopened = snap();
    }

    //  E15 — 접어 둔 조각 카드의 프로젝트에서 세션을 하나 더 꽂는다 → 그 카드가 펴진다(방금 꽂은 줄이 접힌 카드 안으로 사라지지 않게).
    //   꽂는 단추는 날짜 아래 제 카드의 줄에 있다 — 그 카드를 펴서 누르고, 끝나면 도로 풀고 접어 처음 그림으로 돌린다.
    const pinOf = (id) => host.querySelector('.v2-app-inst[data-instance="sess:' + id + '"] .v2-app-inst-pin');
    const h1c = head('pin:p:1');
    if (h1c) {
      h1c.click(); await sleep(40);
      R.e15closed = (snap().flatMap((g) => g.cards).find((c) => c.anch === 'pin:p:1') || {}).open;
      const d1 = head('p:1'); if (d1) { d1.click(); await sleep(40); }
      const pq = pinOf('q1'); R.e15hasPin = !!pq;
      if (pq) { pq.click(); await sleep(40); }
      R.e15 = snap();
      const pq2 = pinOf('q1'); if (pq2) { pq2.click(); await sleep(40); }
      const d1b = head('p:1'); if (d1b) { d1b.click(); await sleep(40); }
    }

    //  E12 · E13 — 재료를 바꿔 다시 그린다(같은 페이지 · 같은 축).
    cur = quiet; await draw(); R.none = snap();
    cur = [pa1, pb1].concat(quiet); await draw(); R.allProj = snap();
    cur = [pz].concat(quiet); await draw(); R.allLoose = snap();
    cur = full; await draw(); R.back = snap();

    //  E6·E8 — 조각 카드의 프로젝트 압정.
    const pb = host.querySelector('.v2-pg[data-anch="pin:p:1"] .v2-pinb');
    R.hasPin = !!pb;
    if (pb) { pb.click(); await sleep(40); R.pinned = snap(); }
  } catch (e) { R.error = String((e && e.stack) || e).slice(0, 600); }
  document.getElementById('out').textContent = 'RESULT' + JSON.stringify(R) + 'ENDRESULT';
})();
</script></html>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "side-pin-", args: ["--window-size=1200,1000"] });
const m = /RESULT(\{.*\})ENDRESULT/s.exec(dom.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
if (!m) { console.error("FAIL  결과 표지를 못 받았다 — 페이지가 끝까지 못 돌았다\n" + dom.slice(-600)); process.exit(1); }
const R = JSON.parse(m[1]);
if (R.error) { console.error("FAIL  페이지 예외 — " + R.error); process.exit(1); }
const j = (o) => JSON.stringify(o);
const PIN = "고정", DAY = "TODAY-GROUP";
const grp = (s, label) => (s || []).find((g) => g.label === label) || { cards: [] };
const all = (s) => (s || []).flatMap((g) => g.cards);
const card = (s, anch) => all(s).find((c) => c.anch === anch);
const slices = (s) => all(s).filter((c) => String(c.anch).startsWith("pin:p:"));
const brief = (s) => (s || []).map((g) => [g.label, g.cards.map((c) => [c.anch, c.rows])]);
const count = (s, title) => all(s).flatMap((c) => c.rows).filter((x) => x === title).length;

const pinG = grp(R.proj, PIN), dayG = grp(R.proj, DAY);
//  날짜 아래 카드는 접힌 채 서므로(볼 일이 없는 카드) 줄 수는 머리 툴팁으로 센다.
check(R.axisOn === true && (R.proj || []).map((g) => g.label).join("|") === `${PIN}|${DAY}`
  && pinG.cards.flatMap((c) => c.rows).length === 6 && dayG.cards.reduce((a, c) => a + c.cnt, 0) === 4,
  "W1 프로젝트별 축 — 묶음 이름표 둘(고정 · 날짜)이 서고, 고정 여섯 줄이 화면까지 가고 나머지 네 줄이 날짜 카드에 든다", j(brief(R.proj)));
const p1 = card(R.proj, "pin:p:1"), p2 = card(R.proj, "pin:p:2"), p6 = card(R.proj, "pin:p:6"), loose = card(R.proj, "pins:");
check(!!p1 && !!p2 && p1.head && p2.head && p1.name === "PROJ-1" && p2.name === "PROJ-2" && j(p2.rows) === j(["ROW-pb1"])
  && pinG.cards.includes(p1) && pinG.cards.includes(p2),
  "E1 ★★ 「고정」 아래 고정 세션이 프로젝트마다 카드 한 장으로 선다 — 머리에 프로젝트 이름", j(brief([pinG])));
check(!!p1 && j(p1.rows) === j(["ROW-pa1", "ROW-pa2"]) && j(slices(R.proj).map((c) => c.anch)) === j(["pin:p:1", "pin:p:2", "pin:p:6"]),
  "E2 같은 프로젝트의 고정 줄이 떨어져 나와도 한 카드 · 카드 순서는 처음 나온 순서", j(slices(R.proj).map((c) => [c.anch, c.rows])));
check(j(dayG.cards.map((c) => [c.anch, c.cnt])) === j([["p:1", 2], ["p:2", 1], ["p:3", 1]])
  && ["ROW-pa1", "ROW-pa2", "ROW-pb1", "ROW-pz", "ROW-pg5", "ROW-pe6"].every((x) => count(R.proj, x) === 1),
  "E3 ★ 그 프로젝트의 고정 안 한 줄은 날짜 아래 제 카드에 남는다(프로젝트 1 = 2줄 · 2 = 1줄) · 고정 줄은 한 자리에만 선다", j(brief(R.proj)));
check(!!loose && !loose.head && loose.rows.includes("ROW-pz") && pinG.cards[0] === loose,
  "E4 프로젝트 없는 고정 줄은 머리 없는 카드에 선다 — 「고정」 층 맨 앞", j(loose));
check(!!loose && loose.rows.includes("ROW-pg5") && !card(R.proj, "pin:p:5") && !card(R.proj, "p:5") && j(loose.rows) === j(["ROW-pz", "ROW-pg5"]),
  "E5 프로젝트 자신의 화면을 고정한 줄도 머리 없는 카드에 선다 — 프로젝트 카드를 세우지도, 그 안에 들어가지도 않는다(#3870)", j(brief([pinG])));

const c1 = card(R.closed, "pin:p:1"), c1b = card(R.closedAgain, "pin:p:1"), c1c = card(R.reopened, "pin:p:1");
const others = (s) => j(all(s).filter((c) => c.anch !== "pin:p:1").map((c) => [c.anch, c.open]));
check(!!p1 && p1.open === true && !!c1 && c1.open === false && c1.rows.length === 0 && !!c1b && c1b.open === false
  && !!c1c && c1c.open === true && c1c.rows.length === 2 && others(R.closed) === others(R.proj) && others(R.closedAgain) === others(R.proj),
  "E7 조각 카드는 기본이 펴짐 · 머리를 누르면 접힌다 · 다시 그려도 접힌 채 · 다시 누르면 펴진다 · 다른 카드는 그대로", j([p1, c1, c1b, c1c]));

const merged = card(R.pinned, "p:1");
check(R.hasPin === true && !!merged && grp(R.pinned, PIN).cards.includes(merged) && !card(R.pinned, "pin:p:1") && merged.cnt === 4
  && all(R.pinned).filter((c) => c.anch === "p:1").length === 1 && !!card(R.pinned, "pin:p:2") && !!card(R.pinned, "p:2")
  && all(R.pinned).filter((c) => c !== merged).every((c) => !c.rows.includes("ROW-pa1") && !c.rows.includes("ROW-pa2")),
  "E6·E8 ★ 조각 카드의 압정 = 그 프로젝트 고정 — 「고정」 아래 카드 하나로 합쳐지고(4줄) 조각 카드는 사라진다 · 다른 프로젝트는 그대로",
  j((R.pinned || []).map((g) => [g.label, g.cards.map((c) => [c.anch, c.cnt])])));

const sPin = grp(R.sess, PIN);
check(sPin.cards.length === 1 && sPin.cards[0].anch === "pins:" && !sPin.cards[0].head
  && j(sPin.cards[0].rows) === j(["ROW-pa1", "ROW-pb1", "ROW-pz", "ROW-pa2", "ROW-pg5", "ROW-pe6"]) && slices(R.sess).length === 0,
  "E9 세션별 축은 종전 그대로 — 머리 없는 카드 한 장에 고정 줄 전부 · 조각 카드 없음", j(brief([sPin])));

check(!!p6 && j(p6.rows) === j(["ROW-pe6"]) && p6.cnt === 1 && !card(R.proj, "p:6"),
  "E10 경계(최소) — 고정 세션 하나가 유일한 줄인 프로젝트: 조각 카드 한 장 한 줄 · 날짜 아래 빈 카드 없음", j([p6, all(R.proj).map((c) => c.anch)]));
check(!!p6 && p6.open === true && p6.rows.length === 1,
  "E11 경계 — 끝난 세션만 고정된 프로젝트의 조각 카드도 펴진 채 그 줄이 보인다", j(p6));

check((R.none || []).length > 0 && !(R.none || []).some((g) => g.label === PIN) && !card(R.none, "pins:") && slices(R.none).length === 0
  && all(R.none).flatMap((c) => c.rows).length + all(R.none).filter((c) => !c.open).reduce((a, c) => a + c.cnt, 0) === 4,
  "E12 새 헬퍼가 빔 — 고정 줄이 하나도 없으면 「고정」 이름표도 카드도 없다 · 나머지 네 줄은 그대로", j(brief(R.none)));
check(j(grp(R.allProj, PIN).cards.map((c) => c.anch)) === j(["pin:p:1", "pin:p:2"]) && !card(R.allProj, "pins:"),
  "E13a 고정 줄이 전부 프로젝트 소속이면 머리 없는 카드가 없다(빈 카드를 만들지 않는다)", j(brief([grp(R.allProj, PIN)])));
check(j(grp(R.allLoose, PIN).cards.map((c) => [c.anch, c.rows])) === j([["pins:", ["ROW-pz"]]]) && slices(R.allLoose).length === 0,
  "E13b 고정 줄이 전부 프로젝트 없음이면 조각 카드가 없다 — 머리 없는 카드 한 장", j(brief([grp(R.allLoose, PIN)])));
check(j(brief(R.back)) === j(brief(R.proj)), "E13c 재료가 돌아오면 처음 그림 그대로다(재료를 바꾼 판이 기억을 남기지 않는다)", j(brief(R.back)));

check(slices(R.proj).length === 3 && slices(R.proj).every((c) => !c.pastFold && c.one),
  "E14 조각 카드는 「지난 세션 n」 접힘을 들지 않고, 줄은 한 줄 구조다(머리가 소속을 말한다)", j(slices(R.proj).map((c) => [c.anch, c.pastFold, c.one])));

const e15 = card(R.e15, "pin:p:1");
check(R.e15closed === false && R.e15hasPin === true && !!e15 && e15.open === true && e15.rows.length === 2,
  "E15 접어 둔 조각 카드의 프로젝트에서 세션을 꽂으면 그 카드가 펴진다 — 방금 꽂은 줄이 접힌 카드 안으로 사라지지 않는다", j([R.e15closed, R.e15hasPin, e15]));

console.log(`\n#6650 「고정」 조각 카드 런타임: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
