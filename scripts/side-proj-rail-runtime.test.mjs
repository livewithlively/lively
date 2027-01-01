#!/usr/bin/env node
// 프로젝트로 묶은 홈 사이드바 — 줄의 상태점 · 압정이 세션별 「고정」 줄(#5577)과 같은 고정 칸에, 카드 머리의 점 · 압정이 그 칸과
//  같은 세로선에 선다. 실제 side.ts 를 크롬에서 돌려 자리 · 색 · 크기를 재는 회귀 테스트 (#6692)
//
//  원준 2026-12-22: "얼마전에 사이드바에서 진행중 도트랑 핀 위치 정신 없어서 한번 싹 수정을 했단말야? … 근데 지금 프로젝트로 묶으면
//   다시 두 번째 사진처럼 정신이 하나도 없거든? 이건 심지어 진행상태표시 도트랑 핀이 프로젝트 칸에도 있어서 더 정신이 없어."
//  종전 — 프로젝트 카드 안 줄은 [제목 | 압정 | (얼굴) | 상태점] 이라 압정이 점 왼쪽에 섰고, 점이 없는 줄은 압정이 오른쪽으로 밀렸다.
//   손을 얹으면 압정이 절대위치(53px)로 튀고 ✓ · 휴지통이 나란히 섰다. 머리에는 상태마다 점이 하나씩(완료는 후광까지) 섰다.
//
// 사양(엣지 표 — 행마다 단언 하나 이상).
//  재료: 「고정」 — 프로젝트 1 의 고정 세션 셋(작업 중 · 작업 완료 · 점 없음).
//        날짜 — 프로젝트 2(작업 중 · 작업 완료 · 점 없음 · 남의 세션(확인 필요, 얼굴)) · 3(작업 중만) · 4(확인 필요 · 작업 완료) ·
//        5(점 없는 줄만) · 6(끝난 줄만) · 프로젝트 없음(작업 중).
//  R1  모든 줄의 상태점이 한 세로선에 선다(카드 · 고정 여부 · 얼굴 유무와 무관)
//  R2  고정한 줄의 압정이 한 세로선에 서고, 상태점 **오른쪽** 26px(22 칸 + 4 사이)이다 — 점이 없는 줄도 압정이 안 밀린다
//  R2′ 고정 안 한 줄은 손을 안 얹으면 압정이 없다
//  R3  얼굴이 있는 줄(남의 세션)도 점 · 압정 칸이 같은 자리다 · 얼굴은 점 칸 왼쪽 · 제목은 얼굴 앞에서 끝난다
//  R4  머리 이름은 점 칸 앞(줄 제목 칸과 같은 자리)에서 끝난다
//  H1  카드 머리 점은 하나뿐이다 · 차례: 확인 필요 > 작업 완료(초록) > 작업 중(파랑)
//  H1-빈 새 헬퍼가 빔 — 상태 없는 줄만 든 카드의 머리엔 점이 없다
//  H1-경계 끝난 줄만 든 카드 — 속 빈 고리 하나가 같은 세로선에 선다
//  H2  카드 머리 점 = 줄 상태점과 **같은 세로선** · 같은 7px · 같은 색 · 후광(box-shadow) 없음
//  H3  고정한 프로젝트 카드 머리의 압정 = 줄 압정과 같은 세로선
//  H4  접힌 카드(고정 · 고정 아님)도 머리 점 · 압정 자리가 같다
//  V1  고정한 줄에 손을 얹음(점 있음 · 없음) — 점은 물러나고 압정이 점 칸으로, 더보기(⋯)가 압정 칸으로 · 제목은 압정 앞에서 끝난다
//  V2  고정 안 한 줄에 손을 얹음 — 압정이 점 칸에, ⋯ 가 압정 칸에 선다 · ✓ · 휴지통 단추를 줄에 따로 세우지 않는다
//  V3  ⋯ 메뉴 — 내 세션 줄은 «완료» · «휴지통으로» 를 든다(조작은 메뉴로 그대로 닿는다)
//  V4  머리에 손을 얹음 — 점은 물러나고 압정이 점 칸으로, ＋ 가 압정 칸으로, [→] 가 그 앞 칸으로 · 이름은 [→] 앞에서 끝난다
//  V5  키보드 — 줄 안에 초점이 있으면 손을 얹은 것과 같다(압정 · ⋯ 가 Tab 으로 닿는 자리에 선다)
//  V6  단추가 없는 머리(프로젝트 없음)에 손을 얹어도 점은 그대로다(내줄 자리가 없다)
//  V7  ⋯ 메뉴를 연 줄의 압정을 누르기 시작해도 메뉴가 먼저 닫히지 않는다 — 압정은 메뉴와 함께 떠서, 메뉴가 닫히면 사파리가 그 누름을 버렸다(#7088)
//  F1  남의 세션 줄에 손을 얹어도 얼굴이 제 칸에 그대로 선다(얼굴 칸은 점 · 압정 칸과 겹치지 않는다)
//  T1  터치 화면 — 더보기(⋯)는 손 없이 압정 칸에 선다(내 세션 · 남의 세션 줄)
//  T2  터치 화면 — 고정한 줄은 압정이 점 칸으로 오고 점은 물러난다 · **지금 연 줄(.on)** 도 점이 압정 위에 겹치지 않는다
//  T3  터치 화면 — 고정 안 한 줄은 압정을 띄우지 않고 점이 제 칸에 그대로다
//  T4  터치 화면 — ⋯ 는 하나만 서고(작은 메뉴는 없다), 누르면 그 줄을 길게 누를 때와 같은 메뉴를 연다 — 그 메뉴에 «맨 위에 고정» 이 있다(#7088)
//  S1  세션별 축은 종전 그대로 — 「고정」 카드 줄만 고정 칸을 쓰고, 그 자리는 #5577 과 같다 · 머리 점 부품(.v2-pg-st)이 없다 ·
//      날짜 카드 줄은 ✓ · 휴지통 단추를 그대로 든다
//  W1  배선 — 묶는 축이 실제로 켜지고 카드 · 줄이 화면까지 간다(«아무것도 안 그리는 페이지» 에서 초록이 되지 않게)
//
// fail-first(2026-12-22): 고치기 전 side.ts · 스타일(SIDE_SRC · STYLES_DIR 로 origin/main 판을 물림)에서 빨강 — 아래 실행 기록은
//  PR 본문에 남긴다. S1 · W1 · R2′ · V3 는 종전에도 참이라 초록(무회귀 가드).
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
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 프로젝트별 축 고정 칸 런타임 검증 미실행"); process.exit(0); }
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }
const SRC = process.env.SIDE_SRC || path.join(ROOT, "web/v2/side.ts");
const STYLES = process.env.STYLES_DIR || path.join(ROOT, "public/styles");
const bundle = execFileSync(ESBUILD, [SRC, "--bundle", "--format=iife", "--global-name=Side", "--platform=browser", "--log-level=error"],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
//  마우스 화면으로 못박는다 — 헤드리스 크롬은 면마다 (hover: none) 이 갈린다(side-row-done-trash-runtime 머리말).
//   70ms 뒤에 서는 전환 · 굵은 포인터 규칙도 끈다 — 여기서 보는 것은 마우스 화면의 자리이지 시간이 아니다.
const RAW = ["01-base.css", "40-v2.css", "47-v2-rail.css", "91-controls.css"].map((f) => readFileSync(path.join(STYLES, f), "utf8")).join("\n");
const FINGER = /@media \(max-width: 640px\), \(hover: none\) and \(pointer: coarse\)/g;   // 휴대폰 폭이거나 손가락 기기 — ⋯ 단추(.v2-app-inst-dots)가 서는 조건(#7088)
const CSS = RAW
  .replace(FINGER, "@media not all")
  .replace(/@media \(hover: none\)/g, "@media not all")
  .replace(/@media \(hover: hover\) and \(pointer: fine\)/g, "@media not all")
  .replace(/@media \(pointer: coarse\)[^{]*/g, "@media not all ");
//  손을 얹은 모양 — 헤드리스 dump 로는 :hover 를 못 만든다. 같은 스타일시트에서 :hover 를 클래스(.h)로 바꾼 사본을 뒤에 얹고,
//   실제로 그려진 줄 · 머리에 .h 를 달아 잰다.
const HCSS = CSS.replace(/:hover/g, ".h");
//  터치 화면(T1~T3) — (hover: none) 규칙을 켜고 마우스 전용 · 굵은 포인터 규칙은 끈 사본. 손 얹기 사본은 쓰지 않는다.
const TCSS = RAW
  .replace(FINGER, "@media all")
  .replace(/@media \(hover: none\)/g, "@media all")
  .replace(/@media \(hover: hover\) and \(pointer: fine\)/g, "@media not all")
  .replace(/@media \(pointer: coarse\)[^{]*/g, "@media not all ");

const pageFor = (MODE, CSS, HCSS) => `<!doctype html><html data-theme="light"><meta charset="utf-8"><style>${CSS.replace(/<\/style/gi, "<\\/style")}
  html,body{margin:0} #v2-root{display:block} .v2-side{width:300px;height:1600px}
</style><style>${HCSS.replace(/<\/style/gi, "<\\/style")}</style>
<div id="v2-root"><nav class="v2-side stu-side"><div class="stu-panel"><div class="stu-panel-tree" id="host"></div></div></nav></div>
<div id="toasts"></div>
<pre id="out">PENDING</pre>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>
(async function(){
  const MODE = '${MODE}';
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const host = document.getElementById('host');
    const PIN = '\\uACE0\\uC815', DAY = 'TODAY-GROUP';
    const NOW = Date.now();
    let t = NOW;
    const ST = { busy: { key: 'busy', label: 'busy' }, done: { key: 'done', label: 'done' }, waiting: { key: 'waiting', label: 'waiting' } };
    const row = (id, pid, o) => Object.assign({ id: 'sess:' + id, title: 'ROW-' + id, active: false, icon: 'chat', meta: 'AI',
      project: pid ? { id: pid, name: 'PROJ-' + pid } : null, owner: null, ask: null, pinned: false, past: false,
      status: null, group: DAY, rank: 9, at: t-- }, o || {});
    const pin = (id, pid, o) => row(id, pid, Object.assign({ pinned: true, group: PIN }, o || {}));
    const rows = [
      pin('pa1', 1, { status: ST.busy, active: MODE === 'touch' }), pin('pa2', 1, { status: ST.done }), pin('pa3', 1),
      row('q1', 2, { status: ST.busy, title: 'ROW-q1-WITH-A-VERY-LONG-TITLE-THAT-MUST-ELLIPSIZE-0123456789' }), row('q2', 2, { status: ST.done }), row('q3', 2),
      row('qo', 2, { status: ST.waiting, owner: { id: 'someone', name: 'Someone' } }),
      row('r1', 3, { status: ST.busy }),
      row('s1', 4, { status: ST.waiting }), row('s2', 4, { status: ST.done }),
      row('t1', 5),
      row('e1', 6, { past: true }),
      row('u1', 0, { status: ST.busy }),
    ];
    //  내 세션(목록 재료에 있다) — 줄의 ⋯ 메뉴가 «완료 · 휴지통» 을 든다.
    const sess = (id) => ({ id: id, label: id.toUpperCase(), projectId: null, node: null, live: true, alive: true, owned: true,
      stateKey: 'idle', stateLabel: 'idle', lastSeen: NOW, raw: { id: id, owner: 'me', owned: true } });
    const data = { projects: [], sessions: [sess('pa1'), sess('q1'), sess('q2')], lists: [], folders: [], loadedAt: NOW };
    const hooks = { section: () => 'home', instances: () => rows, navHost: () => null, railHidden: () => false, onCloseInstance: () => {} };
    const draw = async () => { Side.drawSide(host, data, () => '', hooks); await sleep(60); };
    const rc = (x) => { if (!x) return null; const r = x.getBoundingClientRect(); const s = getComputedStyle(x);
      return { l: r.left, r: r.right, cx: (r.left + r.right) / 2, w: r.width, h: r.height, d: s.display, v: s.visibility, bg: s.backgroundColor, sh: s.boxShadow }; };
    const rowEl = (id) => host.querySelector('.v2-app-inst[data-instance="sess:' + id + '"]');
    const rowGeo = (id) => { const e = rowEl(id); if (!e) return null;
      return { cls: e.className, dot: rc(e.querySelector('.v2-app-inst-st')), pin: rc(e.querySelector('.v2-app-inst-pin')), more: rc(e.querySelector(MODE === 'touch' ? '.v2-app-inst-dots' : '.v2-app-inst-more')), small: rc(e.querySelector('.v2-app-inst-more')),
        face: rc(e.querySelector('.v2-app-inst-face1')), title: rc(e.querySelector('.v2-app-inst-title')),
        trash: e.querySelectorAll('.v2-app-inst-trash').length, done: e.querySelectorAll('.v2-app-inst-close--done').length, row: rc(e) }; };
    const card = (anch) => host.querySelector('.v2-pg[data-anch="' + anch + '"]');
    const headEl = (anch) => card(anch) && card(anch).querySelector(':scope > .v2-pg-row');
    const headGeo = (anch) => { const c = card(anch); const h = headEl(anch); if (!c || !h) return null;
      const st = h.querySelectorAll('.v2-pg-st');
      return { rail: c.classList.contains('v2-pg--rail'), open: c.classList.contains('open'), n: st.length, dots: h.querySelectorAll('.v2-dot').length,
        key: st[0] ? st[0].getAttribute('data-st') : null, tip: st[0] ? st[0].getAttribute('title') : null, dot: rc(st[0]),
        pin: rc(h.querySelector('.v2-pinb')), pinOn: !!h.querySelector('.v2-pinb.on'), plus: rc(h.querySelector('.v2-newb')), open2: rc(h.querySelector('.v2-openb')),
        name: rc(h.querySelector('.v2-pg-t .n')) }; };
    const hovered = async (e, fn) => { if (!e) return null; e.classList.add('h'); await sleep(20); const out = fn(); e.classList.remove('h'); await sleep(10); return out; };

    // ── 세션별 축(기본) — S1
    await draw();
    R.sAxis = { rail: host.querySelectorAll('.v2-pg--rail').length, pgSt: host.querySelectorAll('.v2-pg-st').length,
      pinmenuOutsidePins: Array.from(host.querySelectorAll('.v2-app-inst--pinmenu')).filter((e) => !e.closest('.v2-pg--pins')).length,
      pa1: rowGeo('pa1'), pa3: rowGeo('pa3'), q1: rowGeo('q1') };
    R.sAxis.pa1h = await hovered(rowEl('pa1'), () => rowGeo('pa1'));

    // ── 프로젝트별 축
    const axis = host.querySelector('.v2-axisbtn');
    if (!axis) throw new Error('no axis button');
    axis.click(); await sleep(60);
    R.axisOn = !!host.querySelector('.v2-axisbtn.on');
    R.cards = Array.from(host.querySelectorAll('.v2-pg')).map((c) => c.getAttribute('data-anch'));
    //  작업 중 · 점 없는 줄만 든 카드는 기본이 접힘이다(OPENS — 볼 일 있는 상태만 편다). 줄을 재려고 편다(접힌 머리는 H4 가 잰다).
    for (const a of ['p:3', 'p:5', 'p:0:normal']) { const c = card(a); if (c && !c.classList.contains('open')) { c.querySelector('.v2-pg-t').click(); await sleep(60); } }
    R.opened = ['p:3', 'p:5', 'p:0:normal'].map((a) => !!card(a) && card(a).classList.contains('open'));
    R.rows = {}; for (const id of ['pa1', 'pa2', 'pa3', 'q1', 'q2', 'q3', 'qo', 'r1', 's1', 's2', 't1', 'u1']) R.rows[id] = rowGeo(id);
    R.heads = {}; for (const a of ['pin:p:1', 'p:2', 'p:3', 'p:4', 'p:5', 'p:6', 'p:0:normal']) R.heads[a] = headGeo(a);
    //  T4 — ⋯ 는 길게 누를 때와 같은 메뉴(우클릭 사건)를 그 줄에 띄운다
    if (MODE === 'touch') { const got = []; host.addEventListener('contextmenu', (e) => got.push(e.target.getAttribute('data-instance'))); rowEl('q1').querySelector('.v2-app-inst-dots').click(); R.dotsOpen = got; }
    if (MODE === 'touch') throw 'TOUCH-DONE';   // 터치 화면은 가만히 둔 자리만 잰다(손 얹기 · 클릭 시나리오는 마우스 판의 몫)

    //  V1 · V2 — 줄에 손을 얹는다
    R.hov = { pa1: await hovered(rowEl('pa1'), () => rowGeo('pa1')), q1: await hovered(rowEl('q1'), () => rowGeo('q1')), pa3: await hovered(rowEl('pa3'), () => rowGeo('pa3')),
      qo: await hovered(rowEl('qo'), () => rowGeo('qo')) };
    //  V3 — ⋯ 메뉴
    { const sm = rowEl('q1') && rowEl('q1').querySelector('.v2-app-inst-more summary');
      if (sm) { sm.click(); await sleep(20); R.menu = Array.from(rowEl('q1').querySelectorAll('.v2-app-inst-menu button')).map((b) => b.textContent);
        //  V7 — 메뉴를 연 줄의 압정을 누르기 시작해도 메뉴(와 함께 뜬 압정)가 먼저 사라지지 않는다 · 다른 줄의 압정을 누르면 닫힌다
        const more = () => rowEl('q1').querySelector('.v2-app-inst-more');
        const press = (id) => rowEl(id).querySelector('.v2-app-inst-pin').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        const own = [more().open, press('q1'), more().open], other = [press('q2'), more().open]; R.pinPress = [own[0], own[2], other[1]];
        more().open = false; await sleep(10); } }
    //  V5 — 키보드 초점
    { const ob = rowEl('q3') && rowEl('q3').querySelector('.v2-app-inst-open'); if (ob) { ob.focus(); await sleep(20); R.focusQ3 = rowGeo('q3'); ob.blur(); await sleep(10); } }
    //  V4 · V6 — 머리에 손을 얹는다
    R.headHov = await hovered(headEl('p:2'), () => headGeo('p:2'));
    R.looseHov = await hovered(headEl('p:0:normal'), () => headGeo('p:0:normal'));
    //  H4 — 접는다(머리 누르기) → 재고 → 도로 편다
    { const tb = card('p:2') && card('p:2').querySelector('.v2-pg-t'); if (tb) { tb.click(); await sleep(60); R.closedHead = headGeo('p:2'); const tb2 = card('p:2').querySelector('.v2-pg-t'); tb2.click(); await sleep(60); } }
    //  H3 — 프로젝트 3 을 카드째 고정한다(머리 압정) → 머리 압정 자리 · 접어도 같은 자리 → 도로 푼다
    { const pb = card('p:3') && card('p:3').querySelector('.v2-pinb'); if (pb) { pb.click(); await sleep(60); R.pinnedHead = headGeo('p:3');
        const tb = card('p:3').querySelector('.v2-pg-t'); tb.click(); await sleep(60); R.pinnedClosed = headGeo('p:3');
        const tb2 = card('p:3').querySelector('.v2-pg-t'); tb2.click(); await sleep(60);
        const pb2 = card('p:3').querySelector('.v2-pinb'); if (pb2) { pb2.click(); await sleep(60); } } }
  } catch (e) { if (e !== 'TOUCH-DONE') R.error = String((e && e.stack) || e).slice(0, 700); }
  document.getElementById('out').textContent = 'RESULT' + JSON.stringify(R) + 'ENDRESULT';
})();
</script></html>`;

async function run(mode, css, hcss) {
  const dom = await dumpDom(chrome, { html: pageFor(mode, css, hcss), prefix: "side-proj-rail-", args: ["--window-size=1200,1700"] });
  const m = /RESULT(\{.*\})ENDRESULT/s.exec(dom.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  if (!m) { console.error(`FAIL  결과 표지를 못 받았다(${mode}) — 페이지가 끝까지 못 돌았다\n` + dom.slice(-600)); process.exit(1); }
  const out = JSON.parse(m[1]);
  if (out.error) { console.error(`FAIL  페이지 예외(${mode}) — ` + out.error); process.exit(1); }
  if (process.env.RAIL_DUMP) console.log(mode, JSON.stringify(out, null, 1));
  return out;
}
const R = await run("mouse", CSS, HCSS);
const T = await run("touch", TCSS, "");
const j = (o) => JSON.stringify(o);
const near = (a, b, eps = 0.5) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= eps;
const shown = (g) => !!g && g.d !== "none" && g.v !== "hidden" && g.w > 0;
const rows = R.rows || {};
const H = R.heads || {};
const HEADS4 = ["pin:p:1", "p:2", "p:3", "p:4"];

// W1
check(R.axisOn === true && ["pin:p:1", "p:2", "p:3", "p:4", "p:5", "p:6", "p:0:normal"].every((a) => (R.cards || []).includes(a)) && j(R.opened) === j([true, true, true])
  && ["pa1", "pa2", "pa3", "q1", "q2", "q3", "qo", "r1", "s1", "s2", "t1", "u1"].every((k) => rows[k]),
  "W1 묶는 축이 켜지고 카드 · 줄이 화면까지 간다", j({ axisOn: R.axisOn, cards: R.cards, missing: Object.keys(rows).filter((k) => !rows[k]) }));

// R1 — 줄 상태점 한 세로선
const dotRows = ["pa1", "pa2", "q1", "q2", "qo", "r1", "s1", "s2", "u1"];
const dotX = rows.pa1 && rows.pa1.dot ? rows.pa1.dot.cx : NaN;
check(dotRows.every((id) => rows[id] && shown(rows[id].dot) && near(rows[id].dot.cx, dotX)),
  "R1 모든 줄의 상태점이 한 세로선(고정 · 고정 아님 · 얼굴 줄 · 카드와 무관)", j(dotRows.map((id) => [id, rows[id] && rows[id].dot && rows[id].dot.cx])));
// R2 — 고정 줄 압정 한 세로선 · 점 오른쪽 26px · 점 없는 줄도 같은 자리
const pinX = rows.pa1 && rows.pa1.pin ? rows.pa1.pin.cx : NaN;
check(["pa1", "pa2", "pa3"].every((id) => rows[id] && shown(rows[id].pin) && near(rows[id].pin.cx, pinX)) && near(pinX - dotX, 26),
  "R2 고정한 줄의 압정이 한 세로선 · 상태점 오른쪽 26px · 점 없는 줄(pa3)도 안 밀린다",
  j({ dotX, pins: ["pa1", "pa2", "pa3"].map((id) => rows[id] && rows[id].pin && [rows[id].pin.cx, rows[id].pin.d]) }));
check(["q1", "q2", "q3", "r1", "t1"].every((id) => rows[id] && !shown(rows[id].pin)),
  "R2′ 고정 안 한 줄은 손을 안 얹으면 압정이 없다", j(["q1", "q2", "q3", "r1", "t1"].map((id) => rows[id] && rows[id].pin)));
// R3 — 얼굴 줄
const qo = rows.qo;
check(!!qo && shown(qo.face) && near(qo.dot.cx, dotX) && qo.face.r <= qo.dot.l - 2 && qo.title.r <= qo.face.l + 0.5,
  "R3 얼굴 줄도 점 칸이 같은 자리 · 얼굴은 점 칸 왼쪽 · 제목은 얼굴 앞에서 끝난다", j(qo && { face: qo.face, dot: qo.dot && qo.dot.cx, title: qo.title && qo.title.r }));
// R4 — 머리 이름 끝
const h2 = H["p:2"];
check(!!h2 && !!h2.name && h2.name.r <= dotX - 11 - 4 + 0.5,
  "R4 머리 이름은 점 칸 앞(줄 제목 칸과 같은 자리)에서 끝난다", j({ name: h2 && h2.name && h2.name.r, dotX }));

// H1 — 머리 점 하나 · 차례
check(HEADS4.every((a) => H[a] && H[a].rail && H[a].n === 1 && H[a].dots === 0),
  "H1 카드 머리마다 점은 하나(.v2-pg-st) · 상태마다 늘어놓던 점(.v2-dot)은 없다", j(Object.entries(H).map(([a, h]) => [a, h && h.n, h && h.dots, h && h.rail])));
check(H["pin:p:1"] && H["pin:p:1"].key === "done" && H["p:2"] && H["p:2"].key === "waiting" && H["p:3"] && H["p:3"].key === "busy" && H["p:4"] && H["p:4"].key === "waiting",
  "H1′ 차례 — 확인 필요 > 작업 완료(초록) > 작업 중(파랑). 완료 + 작업 중 카드는 초록 하나", j(HEADS4.map((a) => [a, H[a] && H[a].key, H[a] && H[a].tip])));
check(!!H["p:5"] && H["p:5"].rail && H["p:5"].n === 0 && H["p:5"].dots === 0,
  "H1-빈 상태 없는 줄만 든 카드의 머리엔 점이 없다", j(H["p:5"]));
const e6 = H["p:6"];
check(!!e6 && e6.n === 1 && e6.key === "past" && near(e6.dot.cx, dotX) && near(e6.dot.w, 7) && e6.dot.bg === "rgba(0, 0, 0, 0)",
  "H1-경계 끝난 줄만 든 카드 — 속 빈 고리 하나가 같은 세로선에", j(e6 && { n: e6.n, key: e6.key, dot: e6.dot }));
// H2 — 머리 점 = 줄 점: 세로선 · 크기 · 색 · 후광
const colorOf = (key) => { const id = { busy: "pa1", done: "pa2", waiting: "s1" }[key]; return rows[id] && rows[id].dot && rows[id].dot.bg; };
check(HEADS4.concat(["p:0:normal"]).every((a) => H[a] && H[a].dot && near(H[a].dot.cx, dotX) && near(H[a].dot.w, rows.pa1.dot.w) && near(H[a].dot.h, rows.pa1.dot.h)
  && H[a].dot.bg === colorOf(H[a].key) && (H[a].dot.sh === "none" || !H[a].dot.sh)),
  "H2 머리 점 = 줄 점 — 같은 세로선 · 같은 크기 · 같은 색 · 후광 없음",
  j({ dotX, w: rows.pa1 && rows.pa1.dot && [rows.pa1.dot.w, rows.pa1.dot.h], heads: Object.entries(H).map(([a, h]) => [a, h && h.dot && [h.dot.cx, h.dot.w, h.dot.h, h.dot.bg, h.dot.sh], h && colorOf(h.key)]) }));
// H3 — 고정한 프로젝트 머리 압정 = 줄 압정 세로선
const ph = R.pinnedHead;
check(!!ph && ph.pinOn && shown(ph.pin) && near(ph.pin.cx, pinX) && !!ph.dot && near(ph.dot.cx, dotX),
  "H3 고정한 프로젝트 카드 머리 — 압정은 줄 압정 세로선 · 점은 줄 점 세로선", j({ ph: ph && { pin: ph.pin, dot: ph.dot && ph.dot.cx }, pinX, dotX }));
// H4 — 접힌 카드
const ch = R.closedHead, pc = R.pinnedClosed;
check(!!ch && !ch.open && !!ch.dot && near(ch.dot.cx, dotX) && !!pc && !pc.open && pc.pinOn && near(pc.pin.cx, pinX) && !!pc.dot && near(pc.dot.cx, dotX),
  "H4 접힌 카드(고정 · 고정 아님)도 머리 점 · 압정 자리가 같다", j({ ch: ch && [ch.open, ch.dot && ch.dot.cx], pc: pc && [pc.open, pc.pin && pc.pin.cx, pc.dot && pc.dot.cx] }));

// V1 — 고정 줄 호버
const hp = R.hov && R.hov.pa1;
check(!!hp && hp.dot.v === "hidden" && near(hp.pin.cx, dotX) && shown(hp.more) && near(hp.more.cx, pinX) && hp.title.r <= hp.pin.l + 0.5 && hp.trash === 0 && hp.done === 0,
  "V1 고정한 줄에 손 — 점은 물러나고 압정이 점 칸으로 · ⋯ 가 압정 칸 · 제목은 압정 앞에서 끝난다", j(hp && { pin: hp.pin.cx, more: hp.more, dot: hp.dot.v, title: hp.title.r }));
const hp3 = R.hov && R.hov.pa3;
check(!!hp3 && near(hp3.pin.cx, dotX) && shown(hp3.more) && near(hp3.more.cx, pinX),
  "V1′ 점이 없는 고정 줄도 손을 얹은 모양이 같다", j(hp3 && { pin: hp3.pin.cx, more: hp3.more && hp3.more.cx }));
// V2 — 고정 안 한 줄 호버
const hq = R.hov && R.hov.q1;
check(!!hq && hq.dot.v === "hidden" && shown(hq.pin) && near(hq.pin.cx, dotX) && shown(hq.more) && near(hq.more.cx, pinX) && hq.trash === 0 && hq.done === 0 && hq.title.r <= hq.pin.l + 0.5,
  "V2 고정 안 한 줄에 손 — 압정이 점 칸 · ⋯ 가 압정 칸 · ✓ · 휴지통을 줄에 따로 안 세운다 · 제목은 압정 앞에서 끝난다",
  j(hq && { pin: hq.pin, more: hq.more && hq.more.cx, trash: hq.trash, done: hq.done, title: hq.title.r }));
// V3 — 메뉴
check(Array.isArray(R.menu) && R.menu.includes("완료") && R.menu.includes("휴지통으로"),
  "V3 ⋯ 메뉴가 «완료» · «휴지통으로» 를 든다", j(R.menu));
// V7
check(j(R.pinPress) === j([true, true, false]), "V7 메뉴를 연 줄의 압정을 눌러도 메뉴가 먼저 닫히지 않고, 다른 줄을 누르면 닫힌다", j(R.pinPress));
// V4 — 머리 호버
const hh = R.headHov;
check(!!hh && !!hh.dot && hh.dot.v === "hidden" && shown(hh.pin) && near(hh.pin.cx, dotX) && shown(hh.plus) && near(hh.plus.cx, pinX) && shown(hh.open2) && near(hh.open2.cx, dotX - 26) && hh.name.r <= hh.open2.l + 0.5,
  "V4 머리에 손 — 점은 물러나고 압정이 점 칸 · ＋ 가 압정 칸 · [→] 가 그 앞 칸 · 이름은 [→] 앞에서 끝난다",
  j(hh && { pin: hh.pin && hh.pin.cx, plus: hh.plus && hh.plus.cx, open: hh.open2 && hh.open2.cx, name: hh.name && hh.name.r, dot: hh.dot && hh.dot.v }));
// V5 — 키보드 초점
const fq = R.focusQ3;
check(!!fq && shown(fq.pin) && near(fq.pin.cx, dotX) && shown(fq.more) && near(fq.more.cx, pinX),
  "V5 줄 안에 키보드 초점 — 압정 · ⋯ 가 손을 얹은 자리에 선다(Tab 으로 닿는다)", j(fq && { pin: fq.pin, more: fq.more }));
// V6 — 단추 없는 머리
const lh = R.looseHov;
check(!!lh && lh.n === 1 && shown(lh.dot) && near(lh.dot.cx, dotX) && !lh.pin && !lh.plus,
  "V6 단추 없는 머리(프로젝트 없음)에 손 — 점이 그대로 같은 자리", j(lh && { dot: lh.dot, pin: lh.pin, plus: lh.plus }));

// F1 — 얼굴 줄 호버
const hqo = R.hov && R.hov.qo;
check(!!hqo && shown(hqo.face) && near(hqo.face.cx, qo.face.cx) && hqo.face.r <= hqo.pin.l - 2,
  "F1 남의 세션 줄에 손 — 얼굴이 제 칸에 그대로(압정 · ⋯ 칸과 안 겹친다)", j(hqo && { face: hqo.face, rest: qo && qo.face && qo.face.cx, pin: hqo.pin }));

// T1~T3 — 터치 화면(가만히 둔 자리)
const tr = T.rows || {};
check(["pa1", "pa2", "q1", "q2", "qo"].every((id) => tr[id] && shown(tr[id].more) && near(tr[id].more.cx, pinX)),
  "T1 터치 — 더보기(⋯)가 손 없이 압정 칸에 선다(내 세션 · 남의 세션 줄)", j(["pa1", "pa2", "q1", "q2", "qo"].map((id) => [id, tr[id] && tr[id].more && tr[id].more.cx])));
const t1 = tr.pa1, t2 = tr.pa2;
check(!!t1 && /\bon\b/.test(t1.cls) && !!t2 && !/\bon\b/.test(t2.cls) && [t1, t2].every((g) => shown(g.pin) && near(g.pin.cx, dotX) && g.dot.v === "hidden"),
  "T2 터치 — 고정한 줄은 압정이 점 칸, 점은 물러난다 · 지금 연 줄(.on)도 점이 압정 위에 겹치지 않는다",
  j([t1, t2].map((g) => g && { cls: g.cls, pin: g.pin && g.pin.cx, dot: g.dot && [g.dot.cx, g.dot.v] })));
check(["q1", "q2"].every((id) => tr[id] && !shown(tr[id].pin) && shown(tr[id].dot) && near(tr[id].dot.cx, dotX)),
  "T3 터치 — 고정 안 한 줄은 압정을 안 띄우고 점이 제 칸에", j(["q1", "q2"].map((id) => [id, tr[id] && tr[id].pin, tr[id] && tr[id].dot && [tr[id].dot.cx, tr[id].dot.v]])));

check(["pa1", "q1", "qo"].every((id) => tr[id] && !shown(tr[id].small)) && j(T.dotsOpen) === j(["sess:q1"]),
  "T4 터치 — ⋯ 는 하나만 서고 그 줄의 메뉴를 연다", j({ small: ["pa1", "q1", "qo"].map((id) => tr[id] && tr[id].small && tr[id].small.d), open: T.dotsOpen }));

// S1 — 세션별 축 불변
const S = R.sAxis || {};
check(S.rail === 0 && S.pgSt === 0 && S.pinmenuOutsidePins === 0,
  "S1 세션별 축 — 프로젝트 축 부품(.v2-pg--rail · .v2-pg-st)이 없고, 고정 칸은 「고정」 카드 줄만 쓴다", j({ rail: S.rail, pgSt: S.pgSt, outside: S.pinmenuOutsidePins }));
const sp = S.pa1, sp3 = S.pa3, sph = S.pa1h;
check(!!sp && !!sp3 && !!sph && near(sp.pin.cx - sp.dot.cx, 26) && near(sp3.pin.cx, sp.pin.cx) && near(sph.pin.cx, sp.dot.cx) && !!sph.more && near(sph.more.cx, sp.pin.cx) && sph.dot.v === "hidden",
  "S1′ 세션별 「고정」 줄은 #5577 그대로 — [점][압정], 손을 얹으면 [압정][⋯]", j({ sp: sp && [sp.dot.cx, sp.pin.cx], sp3: sp3 && sp3.pin.cx, sph: sph && [sph.pin.cx, sph.more && sph.more.cx, sph.dot.v] }));
check(!!S.q1 && !/v2-app-inst--pinmenu/.test(S.q1.cls) && /v2-app-inst--acts/.test(S.q1.cls) && S.q1.trash === 1 && S.q1.done === 1,
  "S1″ 세션별 날짜 카드 줄은 종전 그대로 — 고정 칸이 아니고 ✓ · 휴지통 단추를 든다", j(S.q1 && { cls: S.q1.cls, trash: S.q1.trash, done: S.q1.done }));

console.log(`\nside-proj-rail-runtime: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
