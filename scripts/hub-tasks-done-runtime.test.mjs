#!/usr/bin/env node
// 태스크 위젯의 「완료 보기」 런타임 시험(#6950, GitHub 이슈 #2309) — 실제 허브(detail-hub)와 실제 목록(detail-tasks)을 크롬에 세워 누른다.
//
// 사양(엣지 표 — 행마다 확인 하나 이상):
//  H1 처음에는 어느 크기에도 완료 묶음이 없고, 끝낸 하위 태스크는 줄의 하위 수에 들지 않는다
//  H2 도구 줄이 없는 크기(1×1 · 1×2 · 2×1 · 3×1)는 「보기 설정」 안의 스위치로, 있는 크기(2×2 · 3×2)는 도구 줄의 칩으로 켠다
//  H3 「보기 설정」의 묶기 · 필터 · 오른쪽 열은 1칸 폭에만 있다(그 값을 쓰는 크기가 거기뿐이다)
//  H4 켜면 맨 끝에 완료 묶음이 서고, 끝낸 하위 태스크도 하위 수에 든다. 묶음이 가려지는 크기는 위젯 안 목록만 내려가 보인다(화면은 그대로)
//  H5 새로고침(새로 세움) 뒤에도, 다른 프로젝트에서도 켜진 채다. 새로 열었을 때 목록은 맨 위다
//  H6 큰 창과 위젯이 한 값을 쓴다: 위젯에서 켜면 창도 켜져 있고, 창에서 끄면 위젯도 꺼진다
//  H7 저장소에 쓸 수 없는 브라우저(막힘 · 가득 참)에서도 스위치 · 칩 · 큰 창이 모두 켜진다. 다시 쓸 수 있게 되면 그때 고른 값이 저장된다
//  H8 다른 탭에서 켠 값은 이 탭에서 다른 칸(묶기)을 바꿔도 남는다
//  H9 전폭 목록의 [Closed] 와 보드의 「완료된 항목 표시」 두 스위치는 누르는 대로 저장된다
import { buildSync } from "esbuild";
import path from "node:path";
import { dumpDom, findChrome, readOut, WAIT_FOR_PAGE_RESULT_PATH } from "./headless-chrome.mjs";

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 태스크 위젯 완료 보기 런타임 검증 미실행"); process.exit(0); }
const ROOT = path.resolve(import.meta.dirname, "..");
const bundle = buildSync({
  stdin: { contents: "import './web/projects.ts';\nexport { personDisplayName } from './web/core.ts';\nexport { mountProjectHub } from './web/projects/detail-hub.ts';\nexport { pjvTasksSection } from './web/projects/detail-tasks.ts';\nexport { pjvClosedPopover } from './web/projects/filters.ts';\n", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "HUB", write: false, platform: "browser", target: "es2022", logLevel: "silent",
}).outputFiles[0].text;
const CSS = ["01-base.css", "13-projects.css", "16-projects-board.css", "37-projects-hub.css", "39-ds3.css"];
const PAGE = `<!doctype html><html><head><meta charset="utf-8">${CSS.map((f) => `<link rel="stylesheet" href="${f}">`).join("")}</head><body>
<img id="pending" src="${WAIT_FOR_PAGE_RESULT_PATH}" alt="" hidden><div id="toasts"></div><div id="host"></div><div style="height:3000px"></div><pre id="out">PENDING</pre>
<script>window.fetch = async (u) => new Response(JSON.stringify(String(u).includes('/dash/members') ? { members: [{ id: 'me', display_name: '나' }] } : {}), { status: 200, headers: { 'content-type': 'application/json' } });</script>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>
(async () => {
  const R = {}, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await wait(20); };
  const task = (id, status, over) => ({ id, name: '태스크 ' + id, status, level: 'task', assignee: 'me', due_date: null, priority: null, subtasks: [], sessions: [], tags: [], field_values: {}, ...over });
  const tasks = () => [
    task(1, 'in_progress', { subtasks: [task(11, 'done', { level: 'subtask' }), task(12, 'todo', { level: 'subtask' })] }),
    ...[2, 3, 4, 5, 6, 7, 8, 9].map((i) => task(i, 'todo')), task(21, 'done'), task(22, 'done')];
  const HIDDEN = ['sessions', 'body', 'knowledge', 'folder', 'timeline'];
  // 새로 세운다 = 새로고침. 저장된 값은 그대로다.
  const mount = (pid, w, h) => {
    localStorage.setItem('lively_hub_layout', JSON.stringify({ v: 2, m: 9, items: [{ tool: 'tasks', w, h }], hidden: HIDDEN }));
    const host = document.createElement('div'); host.className = 'h3-page'; document.getElementById('host').replaceChildren(host);
    const p = { id: pid, name: 'p' + pid, tasks: tasks(), knowledge: [], description: '', members: [], fields: [] }, none = () => document.createElement('div');
    HUB.mountProjectHub(host, { id: pid, p, members: [], reload: () => {}, base: '/api/ui/v6/projects/', inModal: false, focus: null, meId: 'me',
      tasksList: (o) => HUB.pjvTasksSection(pid, p.tasks, [], () => {}, [], o), sections: Object.fromEntries(['tasks', ...HIDDEN].map((t) => [t, none])) });
  };
  const card = () => document.querySelector('.pjh-w[data-tool="tasks"]');
  const list = () => card().querySelector('.pjv-tasks-body');
  const read = (root) => {
    const gs = [...root.querySelectorAll('.pjv-tgroup')], text = (n) => (n ? n.textContent.trim() : '');
    return { labels: gs.map((g) => text(g.querySelector('.pjv-tgroup-label')) + ' ' + text(g.querySelector('.pjv-tgroup-count'))), subs: text(root.querySelector('[data-task-id="1"] .pjv-trow-subcount')) };
  };
  const look = () => {
    const box = list().getBoundingClientRect(), last = [...list().querySelectorAll('.pjv-tgroup')].pop().getBoundingClientRect();
    return { ...read(card()), top: list().scrollTop, seen: last.top >= box.top - 1 && last.top < box.bottom - 20, page: window.scrollY };
  };
  const saved = (key) => JSON.parse(localStorage.getItem(key));
  const chip = (root) => [...root.querySelectorAll('.pjh-tools .pjh-chip')].find((b) => b.textContent.includes('완료 보기')) || null;
  const cfg = () => card().querySelector('.pjh-hbtn[aria-label="보기 설정"]');
  try {
    mount(100, 1, 1); await until(() => HUB.personDisplayName('me'));   // 사람 이름을 받으면 허브가 한 번 더 그린다 — 그 그리기가 아래 «켜기» 와 겹치지 않게 먼저 끝낸다
    for (const [w, h] of [[1, 1], [1, 2], [2, 1], [3, 1], [2, 2], [3, 2]]) {
      localStorage.clear(); mount(100, w, h);
      const r = R[w + 'x' + h] = { first: look(), cfg: !!cfg(), chip: !!chip(card()) };
      if (r.cfg) {
        cfg().click(); r.rows = [...document.querySelectorAll('.pjh-pop .pjh-pop-r > span:first-child, .pjh-pop .pjv-closed-row-label')].map((n) => n.textContent);
        const sw = document.querySelector('.pjh-pop [role="switch"]'); r.sw = sw && sw.getAttribute('aria-label') + ' ' + sw.getAttribute('aria-checked');
        if (sw) sw.click();
        r.closed = !document.querySelector('.pjh-pop');
      } else if (r.chip) { chip(card()).click(); r.pressed = chip(card()).getAttribute('aria-pressed'); }
      await until(() => look().seen); r.on = look();
      mount(100, w, h); r.reload = look();
      mount(200, w, h); r.other = look();
    }
    // 위젯에서 켠 채 큰 창을 연다 → 창에서 끈다 → 닫는다
    card().querySelector('.pjh-open').click(); const m = () => document.querySelector('.pjh-modal');
    R.modal = { ...read(m()), pressed: chip(m()).getAttribute('aria-pressed') };
    chip(m()).click(); R.modalOff = { ...read(m()), pressed: chip(m()).getAttribute('aria-pressed') };
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !m());
    R.after = { ...look(), modal: !!m() };
    // 저장소에 쓸 수 없는 브라우저 — 읽기는 되고 쓰기만 던진다(가득 참)
    const write = Storage.prototype.setItem, sw = (name) => { cfg().click(); return [...document.querySelectorAll('.pjh-pop [role="switch"]')].find((b) => b.getAttribute('aria-label') === name); };
    const layout = (w, h) => { Storage.prototype.setItem = write; mount(100, w, h); Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; };
    localStorage.clear(); layout(2, 2); chip(card()).click(); R.fullChip = read(card()).labels.at(-1);
    card().querySelector('.pjh-open').click(); chip(m()).click(); R.fullModalOff = read(m()).labels.at(-1); chip(m()).click(); R.fullModalOn = read(m()).labels.at(-1);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(() => !m());
    layout(1, 2); sw('완료 보기').click(); R.fullSwitchOff = read(card()).labels.at(-1); sw('완료 보기').click(); R.fullSwitchOn = read(card()).labels.at(-1);
    R.fullSaved = saved('lively_hub_tasks_view');
    Storage.prototype.setItem = write; cfg().click(); [...document.querySelectorAll('.pjh-pop button')].find((b) => b.textContent === '없음').click(); R.fullBack = saved('lively_hub_tasks_view');
    // 다른 탭이 켠 값 — 이 탭은 다시 그리지 않은 채 묶기만 바꾼다
    localStorage.clear(); mount(100, 1, 2); localStorage.setItem('lively_hub_tasks_view', JSON.stringify({ group: 'status', filter: 'all', col: 'due', done: true }));
    cfg().click(); [...document.querySelectorAll('.pjh-pop button')].find((b) => b.textContent === '없음').click(); R.tabs = saved('lively_hub_tasks_view');
    // 전폭 목록의 [Closed] 와 보드의 「완료된 항목 표시」
    localStorage.clear(); const full = document.getElementById('host'); full.replaceChildren(HUB.pjvTasksSection(100, tasks(), [], () => {}, []));
    full.querySelector('.pjv-closed-btn').click(); R.closed = [read(full).labels.at(-1), saved('pjv:closedView')];
    full.querySelector('.pjv-closed-btn').click(); R.closedOff = saved('pjv:closedView');
    HUB.pjvClosedPopover(full.querySelector('.pjv-closed-btn'), () => {});
    R.board = [...document.querySelectorAll('.pjv-closed-pop [role="switch"]')].map((b) => { b.click(); return [b.getAttribute('aria-label'), saved('pjv:closedView')]; });
  } catch (e) { R.error = String((e && e.stack) || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'END' + 'RESULT'; document.getElementById('pending').removeAttribute('src');
})();
</script></body></html>`;
const res = readOut(await dumpDom(chrome, { html: PAGE, prefix: "hub-tasks-done-", serve: true, realTime: true, timeoutMs: 60000, args: ["--window-size=1400,1000"], copy: CSS.map((f) => path.join(ROOT, "public/styles", f)) }));
if (res.text == null) { console.error(`FAIL  화면이 결과를 내지 않았다 — ${res.out}`); process.exit(1); }
const R = JSON.parse(res.text);
if (R.error) { console.error("FAIL  화면이 던졌다 — " + R.error); process.exit(1); }

let pass = 0, fail = 0;
const same = (got, want, m) => { const a = JSON.stringify(got), b = JSON.stringify(want); if (a === b) { pass++; console.log(`ok  ${m}`); } else { fail++; console.error(`FAIL  ${m}\n      받음 ${a}\n      바람 ${b}`); } };
const OPEN = { "1x1": ["내 것 · 열림 9"], "1x2": ["진행 중 1", "할 일 8"], "2x1": ["열림 9"], "3x1": ["열림 9"], "2x2": ["진행 중 1", "할 일 8"], "3x2": ["진행 중 1", "할 일 8"] };
for (const [size, open] of Object.entries(OPEN)) {
  const r = R[size], tools = size === "2x2" || size === "3x2", done = [...open, size === "1x1" ? "내 것 · 완료 2" : "완료 2"];
  same([r.first.labels, r.first.subs], [open, "1"], `H1 ${size} 처음에는 완료 묶음이 없고 하위 수는 열린 것만`);
  same([r.cfg, r.chip], [!tools, tools], `H2 ${size} 켜는 자리는 ${tools ? "도구 줄의 칩" : "「보기 설정」"} 하나`);
  if (tools) same(r.pressed, "true", `H2 ${size} 칩이 켜진 모습`);
  else {
    same(r.rows, size.startsWith("1x") ? ["묶기", "필터", "오른쪽 열", "완료 보기"] : ["완료 보기"], `H3 ${size} 「보기 설정」의 줄`);
    same([r.sw, r.closed], ["완료 보기 false", true], `H2 ${size} 스위치에 이름이 있고, 고르면 창이 닫힌다`);
  }
  same([r.on.labels, r.on.subs, r.on.seen, r.on.page], [done, "2", true, 0], `H4 ${size} 완료 묶음이 맨 끝에 서고 보인다 · 화면은 안 움직인다`);
  same([r.reload.labels, r.reload.top], [done, 0], `H5 ${size} 새로고침 뒤에도 켜진 채 · 목록은 맨 위`);
  same(r.other.labels, done, `H5 ${size} 다른 프로젝트에서도 켜진 채`);
}
same([R.modal.pressed, R.modal.labels], ["true", ["진행 중 1", "할 일 8", "완료 2"]], "H6 위젯에서 켠 값이 큰 창에도");
same([R.modalOff.pressed, R.modalOff.labels], ["false", ["진행 중 1", "할 일 8"]], "H6 큰 창에서 끈다");
same([R.after.modal, R.after.labels], [false, ["진행 중 1", "할 일 8"]], "H6 닫으면 위젯도 꺼져 있다");
same([R.fullChip, R.fullModalOff, R.fullModalOn], ["완료 2", "할 일 8", "완료 2"], "H7 저장소에 못 써도 도구 줄과 큰 창의 칩이 켜지고 꺼진다");
same([R.fullSwitchOff, R.fullSwitchOn, R.fullSaved], ["할 일 8", "완료 2", null], "H7 저장소에 못 써도 「보기 설정」의 스위치가 켜지고 꺼진다");
same(R.fullBack, { group: "none", filter: "all", col: "assignee", done: true }, "H7 다시 쓸 수 있으면 고른 값이 모두 저장된다");
same(R.tabs, { group: "none", filter: "all", col: "due", done: true }, "H8 다른 탭에서 바꾼 칸을 덮지 않는다");
same([R.closed, R.closedOff], [["완료 2", { projects: false, tasks: true }], { projects: false, tasks: false }], "H9 전폭 목록의 [Closed]");
same(R.board, [["프로젝트", { projects: true, tasks: false }], ["태스크", { projects: true, tasks: true }]], "H9 보드의 두 스위치");
console.log(`\nhub-tasks-done-runtime: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
