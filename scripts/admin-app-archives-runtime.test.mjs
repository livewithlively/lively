#!/usr/bin/env node
// [전체 설정 / 일반] «지운 앱 보관함» — 런타임 시험 (#4733 앱 v2-19 보관 표 2026-10-15 · #4778 앱 폴더 2026-10-16 · 옆 창으로 옮김 #6702)
//
// 사양(엣지 표 — 행마다 시나리오 하나):
//  ⓪ 화면의 한 줄
//  0 한 줄에 폴더 · 표 · 앱 없이 남은 폴더의 수가 보이고, 누르면 탭 셋(앱 폴더 · 앱이 만든 표 · 앱 없이 남은 폴더)이 있는 창이 열린다
//  ① 앱이 만든 표 탭
//  1 목록 — 워크스페이스 표 수/최대 · 쓰는 표 · 보관한 표 수 · 행마다 표(칸의 값 · 표 통째 · 모르면 보관한 이름)와 앱(기록 · 이름 짐작 · 주인 모름) · 줄 수 · 이유
//  2 아무것도 안 골랐으면 비우기 단추는 막혀 있다 · 둘 고르면 열리고 «2개 고름»
//  3 비우기 → 확인 창(고른 것이 보인다) → «비우기» → POST /api/ui/app-archives/clear {names:[고른 것]} → 결과 알림 · 목록을 다시 읽는다
//  4 확인 창에서 취소하면 아무것도 보내지 않는다
//  5 보관한 표가 없으면 «없음»
//  6 목록을 못 읽으면 까닭을 보여 준다(화면이 죽지 않는다)
//  7 비우기가 실패해도 목록을 다시 읽는다(지운 것이 화면에 남아 있지 않게)
//  ② 앱 폴더 탭(#4778)
//  F1 목록 — 보관 일수 · 행마다 앱 · 파일 수(없으면 «파일 없음» · 세다 멈췄으면 «이상») · 어디서(입구 · 누가) · 크기 · 남은 시간(«N일» · 기한이 지났으면 «다음 정비 때 지움»)
//  F2 «되돌리기» 단추는 같은 이름의 앱이 지금 있고 파일이 있고 보관 기간 안이고 지우다 멈추지 않은 보관에만 · 못 지운 보관은 «지우지 못함» 과 까닭
//  F3 완전히 지우기 → 확인 창(앱 이름이 보인다 · 되살릴 수 없다) → POST /api/ui/app-folder-archives/clear {names} → 알림 · 다시 읽는다
//  F4 되돌리기 → 확인 창 → 취소면 아무것도 안 보냄 · 확인이면 POST …/restore {name} → 알림 · 다시 읽는다
//  F5 보관이 없으면 한 줄은 «비어 있음», 탭은 «없음» · 앱 폴더 자리를 못 훑었으면 그 까닭
//  F6 목록을 못 읽으면 까닭(화면이 죽지 않는다)
//  ③ 앱 없이 남은 폴더 탭(#4778)
//  O1 행마다 앱 이름 · 파일 · 크기 · 아무것도 안 골랐으면 단추가 막혀 있다
//  O2 고르고 «보관함으로 옮기기» → 확인 창 → POST /api/ui/app-folder-archives/orphans {app_ids} → 알림 · 다시 읽는다
//
// 왜 런타임인가: 화면은 서버 응답의 칸 이름(archives · table_limit · owner · kind · entry · app_exists · missing …)에 기대어 그린다 —
//  타입 검사는 응답 모양을 모른다. 실제 화면 모듈(web/admin-app-archives.ts)을 묶어 진짜 DOM 에서 돌리고, 서버 자리(fetch)만 정해진 응답으로 바꾼다.
// 크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = findChrome();
if (!chrome) {
  console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 앱 보관 화면 런타임 검증 미실행");
  process.exit(0);
}
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }

const bundle = execFileSync(ESBUILD, [
  path.join(ROOT, "web/admin-app-archives.ts"), "--bundle", "--format=iife", "--global-name=AA", "--platform=browser", "--log-level=error",
], { encoding: "utf8" });

const LIST = {
  schema: "app_x_archive", count: 3, bytes: 3 * 16384,
  table_limit: { limit: 500, current: 7, archived: 3 },
  archives: [
    { name: "crm__deals__note__20261015094708", app_id: "crm", owner: "recorded", kind: "column", table: "deals", column: "note", rows: 2, bytes: 16384, archived_at: "2026-10-15T09:47:08.000Z", reason: "publish", columns: ["tenant_id", "id", "value"] },
    { name: "old_app__logs__20250101000000", app_id: "old-app", owner: "guessed", kind: "table", table: "logs", column: null, rows: 5, bytes: 16384, archived_at: "2025-01-01T00:00:00.000Z", reason: null, columns: ["tenant_id", "id", "line", "created_at"] },
    { name: "old-backup", app_id: null, owner: "unknown", kind: "table", table: null, column: null, rows: null, bytes: 16384, archived_at: null, reason: null, columns: ["x"] },
  ],
};

//  보관한 앱 폴더 — 되돌릴 수 있는 것(crm) · 같은 이름의 앱이 없는 것(memo · 세다 멈춤) · 파일이 사라진 것(gone) · 기한 지남(stale) · 지우다 멈춤(halt).
const FN = { crm: ".archived-app.crm.20261015000000Z.aaaaaa", memo: ".archived-app.memo.20261014000000Z.bbbbbb", gone: ".archived-app.gone.20261013000000Z.cccccc",
  stale: ".archived-app.stale.20261001000000Z.dddddd", halt: ".archived-app.halt.20261012000000Z.eeeeee" };
const FLIST = (expiresAt) => ({
  keep_days: 7, count: 5, bytes: 5020, orphan_count: 1, orphan_bytes: 7,
  archives: [
    { name: FN.crm, app_id: "crm", archived_at: "2026-10-15T00:00:00.000Z", archived_by: "pgt-admin", entry: "remove", kind: "dir", files: 3, bytes: 4096, truncated: false, expires_at: expiresAt, app_exists: true },
    { name: FN.memo, app_id: "memo", archived_at: "2026-10-14T00:00:00.000Z", archived_by: "pgt-maker", entry: "create", kind: "dir", files: 50000, bytes: 904, truncated: true, expires_at: expiresAt, app_exists: false },
    { name: FN.gone, app_id: "gone", archived_at: "2026-10-13T00:00:00.000Z", archived_by: null, entry: "unknown", kind: "dir", files: 1, bytes: 0, truncated: false, expires_at: expiresAt, app_exists: true, missing: true },
    //  기한이 지난 보관 — 같은 이름의 앱 · 파일이 있어도 되돌리기를 안 보인다(정비가 지우는 중) · 지울 때 칸은 «다음 정비 때»
    { name: FN.stale, app_id: "stale", archived_at: "2026-10-01T00:00:00.000Z", archived_by: "pgt-admin", entry: "remove", kind: "dir", files: 2, bytes: 10, truncated: false,
      expires_at: "2026-10-08T00:00:00.000Z", expired: true, last_error: null, last_try_at: null, app_exists: true },
    //  기간 안인데 지우다 멈춘 보관 — 되돌리기를 안 보이고(일부가 지워졌을 수 있다) · 지울 때 칸은 «못 지웠습니다»(까닭은 말풍선)
    { name: FN.halt, app_id: "halt", archived_at: "2026-10-12T00:00:00.000Z", archived_by: "pgt-admin", entry: "remove", kind: "dir", files: 2, bytes: 10, truncated: false,
      expires_at: expiresAt, expired: false, last_error: "지우지 못했습니다 — EACCES", last_try_at: "2026-10-15T00:00:00.000Z", app_exists: true },
  ],
  orphans: [{ app_id: "lost-app", kind: "dir", files: 1, bytes: 7, truncated: false }],
});

const PAGE = `<!doctype html><meta charset="utf-8">
<div id="toasts"></div><div id="d1"></div><div id="d2"></div><div id="d3"></div>
<pre id="out">PENDING</pre>
<script>
  window.__calls = []; window.__mode = 'list'; window.__fmode = 'list';
  const LIST = ${JSON.stringify(LIST)};
  const FN = ${JSON.stringify(FN)};
  const FLIST = (${FLIST.toString()})(new Date(Date.now() + 3 * 864e5 + 2 * 3600e3).toISOString());
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = String(url), method = (opts.method || 'GET').toUpperCase();
    window.__calls.push({ u, method, body: opts.body || null });
    if (u.indexOf('/api/ui/app-folder-archives/clear') >= 0) {
      const names = JSON.parse(opts.body).names;
      return json({ ok: true, cleared: names.map((n) => ({ name: n, app_id: 'x' })), kept: [], missing: [] });
    }
    if (u.indexOf('/api/ui/app-folder-archives/restore') >= 0) return json({ ok: true, restored: JSON.parse(opts.body).name, app_id: 'crm' });
    if (u.indexOf('/api/ui/app-folder-archives/orphans') >= 0) {
      const ids = JSON.parse(opts.body).app_ids;
      return json({ ok: true, archived: ids.map((id) => ({ app_id: id, name: '.archived-app.' + id + '.20261016000000Z.dddddd' })), skipped: [] });
    }
    if (u.indexOf('/api/ui/app-folder-archives') >= 0) {
      if (window.__fmode === 'empty') return json({ keep_days: 7, count: 0, bytes: 0, orphan_count: 0, orphan_bytes: 0, archives: [], orphans: [], scan_error: 'EACCES: 헬퍼가 없다' });
      if (window.__fmode === 'fail') return json({ error: '앱 폴더 자리를 읽지 못했습니다' }, 500);
      return json(FLIST);
    }
    if (u.indexOf('/api/ui/app-archives/clear') >= 0) {
      if (window.__mode === 'refuse') return json({ error: '지금은 비울 수 없습니다' }, 409);
      const names = JSON.parse(opts.body).names;
      return json({ ok: true, taken_at: '2026-10-15T00:00:00.000Z', cleared: names.map((n) => ({ name: n, app_id: null, rows: 1 })), kept: [], missing: [] });
    }
    if (u.indexOf('/api/ui/app-archives') >= 0) {
      if (window.__mode === 'empty') return json({ schema: 'app_x_archive', count: 0, bytes: 0, table_limit: { limit: 500, current: 7, archived: 0 }, archives: [] });
      if (window.__mode === 'fail') return json({ error: '보관 자리를 읽지 못했습니다' }, 500);
      return json(LIST);
    }
    return json({}, 404);
  };
</script>
<script>${bundle}</script>
<script>
(async function () {
  const R = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, n = 100) => { for (let i = 0; i < n; i++) { const v = f(); if (v) return v; await sleep(20); } return null; };
  const gets = (p) => window.__calls.filter((c) => c.method === 'GET' && c.u.indexOf(p) >= 0 && c.u.indexOf(p + '/') < 0).length;
  const posts = () => window.__calls.filter((c) => c.method === 'POST');
  const toasts = () => (document.getElementById('toasts') || {}).textContent || '';
  const text = (n) => (n ? n.textContent.replace(/\\s+/g, ' ').trim() : '');
  const win = () => document.querySelector('.st-side .st-dbx');
  const askDlg = () => until(() => document.querySelector('.st-ask .st-dbx'));
  const no = async () => { document.querySelectorAll('.st-ask .st-dft button')[0].click(); await sleep(50); };
  const yes = () => { document.querySelectorAll('.st-ask .st-dft button')[1].click(); };
  const open = async (host) => { (await until(() => host.querySelector('.st-go'))).click(); return until(win); };
  const tab = async (label) => { Array.from(win().querySelectorAll('[role=tab]')).find((b) => text(b) === label).click(); await sleep(50); };
  const trs = (n) => until(() => { const r = win().querySelectorAll('tbody tr'); return r.length === n && !r[0].classList.contains('st-em') ? Array.from(r) : null; });
  const cellsOf = (r) => (r || []).map((tr) => Array.from(tr.children).map(text));
  const act = () => { const b = win().querySelectorAll('.st-ft button'); return b[b.length - 1]; };
  const pick = (tr) => tr.querySelector('input[type=checkbox]').click();
  try {
    // ── ⓪ 한 줄과 창 ──
    const d1 = document.getElementById('d1');
    AA.appArchivesEditor(d1, {});
    R.z0_line = !!(await until(() => /폴더 5개, 표 3개, 앱 없이 남은 폴더 1개/.test(text(d1))));
    await open(d1);
    R.z0_tabs = Array.from(win().querySelectorAll('[role=tab]')).map(text).join(',') === '앱 폴더,앱이 만든 표,앱 없이 남은 폴더';

    // ── ① 앱이 만든 표 ──
    await tab('앱이 만든 표');
    let rows = await trs(3);
    const cells = cellsOf(rows), sum = text(win().querySelector('.st-tbd') || win());
    R.w_fetch_used = window.__calls.some((c) => c.u.indexOf('/api/ui/app-archives') >= 0);
    R.r1_rows = !!rows;
    R.r1_summary = /10개 \\/ 최대 500개/.test(sum) && /쓰는 표 7개, 보관한 표 3개/.test(sum);
    R.r1_what_owner = cells.length === 3 && cells[0][0] === 'deals.note 칸의 값crm' && cells[1][0] === 'logs 표old-app (이름으로 짐작)' && cells[2][0] === 'old-backup주인 모름';
    R.r1_rows_reason = cells.length === 3 && cells[0][1] === '2' && cells[1][1] === '5' && cells[2][1] === '모름' && cells[0][4] === '앱 공개' && cells[1][4] === '';
    R.cells = cells; R.summary = sum;
    R.r2_disabled_when_none = act().disabled === true && text(act()) === '비우기';
    pick(rows[0]); pick(rows[2]);
    R.r2_two_picked = act().disabled === false && /2개 고름/.test(text(win().querySelector('.st-ft')));
    act().click();
    let dlg = await askDlg();
    R.r3_dialog_names = !!dlg && /고른 표 2개를 비울까요/.test(text(dlg)) && /deals\\.note 칸의 값 \\(crm\\), old-backup \\(주인 모름\\)/.test(text(dlg)) && /되살릴 수 없습니다/.test(text(dlg));
    await no();
    R.r4_cancel_sends_nothing = !posts().length && !document.querySelector('.st-ask');
    await until(() => !act().disabled);
    const before = gets('/api/ui/app-archives');
    act().click();
    await askDlg(); yes();
    const post = await until(() => posts().find((c) => c.u.indexOf('/api/ui/app-archives/clear') >= 0));
    R.r3_post_names = !!post && JSON.stringify(JSON.parse(post.body)) === JSON.stringify({ names: ['crm__deals__note__20261015094708', 'old-backup'] });
    R.r3_reloaded = !!(await until(() => gets('/api/ui/app-archives') > before));
    R.r3_toast = !!(await until(() => /2개를 비웠습니다/.test(toasts())));
    //  7 서버가 거절해도 다시 읽는다
    await sleep(200);
    window.__mode = 'refuse';
    rows = await trs(3); if (act().disabled) pick(rows[1]);
    const before7 = gets('/api/ui/app-archives');
    act().click(); await askDlg(); yes();
    R.r7_fail_reload = !!(await until(() => /지금은 비울 수 없습니다/.test(toasts()))) && !!(await until(() => gets('/api/ui/app-archives') > before7));
    window.__mode = 'list';
    await sleep(200);

    // ── ② 앱 폴더 ──
    await tab('앱 폴더');
    let frows = await trs(5);
    const fcells = cellsOf(frows), fsum = text(win());
    R.f_fetch_used = gets('/api/ui/app-folder-archives') >= 1;
    R.f1_summary = /보관 기간.*7일/.test(fsum);
    R.f1_cells = fcells.length === 5
      && fcells[0][0] === 'crm파일 3개, 관리자가 앱을 지움 (pgt-admin)' && /KB/.test(fcells[0][1]) && fcells[0][3] === '3일'
      && fcells[1][0] === 'memo파일 50,000개 이상, 같은 이름으로 새로 만듦 (pgt-maker)' && / 이상$/.test(fcells[1][1])
      && fcells[2][0] === 'gone파일 없음, 이유 기록 없음' && fcells[2][1] === ''
      && fcells[3][3] === '다음 정비 때 지움'
      && fcells[4][3] === '지우지 못함' && /지우지 못했습니다 — EACCES$/.test(fcells[4][0]);
    R.fcells = fcells;
    const backBtn = (tr) => tr.lastElementChild.querySelector('button');
    R.f2_restore_only_restorable = (frows || []).map((tr) => !!backBtn(tr)).join(',') === 'true,false,false,false,false';
    //  F4 되돌리기 — 취소 먼저
    const fposts0 = posts().length;
    backBtn(frows[0]).click();
    dlg = await askDlg();
    R.f4_dialog = !!dlg && /crm 앱 폴더를 되돌릴까요/.test(text(dlg));
    await no();
    R.f4_cancel_sends_nothing = posts().length === fposts0 && !document.querySelector('.st-ask');
    const fbefore = gets('/api/ui/app-folder-archives');
    await until(() => !backBtn(frows[0]).disabled);
    backBtn(frows[0]).click();
    await askDlg(); yes();
    const rpost = await until(() => posts().find((c) => c.u.indexOf('/api/ui/app-folder-archives/restore') >= 0));
    R.f4_post = !!rpost && JSON.stringify(JSON.parse(rpost.body)) === JSON.stringify({ name: '${FN.crm}' });
    R.f4_toast_reload = !!(await until(() => /crm 앱 폴더를 되돌렸습니다/.test(toasts()))) && !!(await until(() => gets('/api/ui/app-folder-archives') > fbefore));
    //  F3 완전히 지우기
    await sleep(200);
    frows = await trs(5);
    R.f3_disabled_when_none = act().disabled === true && text(act()) === '완전히 지우기';
    pick(frows[1]);
    R.f3_one_picked = act().disabled === false && /1개 고름/.test(text(win().querySelector('.st-ft')));
    const fbefore2 = gets('/api/ui/app-folder-archives');
    act().click();
    dlg = await askDlg();
    R.f3_dialog = !!dlg && /고른 폴더 1개를 완전히 지울까요/.test(text(dlg)) && /memo/.test(text(dlg)) && /되살릴 수 없습니다/.test(text(dlg));
    yes();
    const cpost = await until(() => posts().find((c) => c.u.indexOf('/api/ui/app-folder-archives/clear') >= 0));
    R.f3_post = !!cpost && JSON.stringify(JSON.parse(cpost.body)) === JSON.stringify({ names: ['${FN.memo}'] });
    R.f3_toast_reload = !!(await until(() => /1개를 지웠습니다/.test(toasts()))) && !!(await until(() => gets('/api/ui/app-folder-archives') > fbefore2));

    // ── ③ 앱 없이 남은 폴더 ──
    await sleep(200);
    await tab('앱 없이 남은 폴더');
    const ot = await trs(1), orows = cellsOf(ot);
    R.o1_card = orows.length === 1 && orows[0][0] === 'lost-app' && orows[0][1] === '1개' && orows[0][2] === '7B' && act().disabled === true;
    R.orows = orows;
    pick(ot[0]);
    R.o2_picked = text(act()) === '보관함으로 옮기기' && act().disabled === false;
    const obefore = gets('/api/ui/app-folder-archives');
    act().click();
    dlg = await askDlg();
    R.o2_dialog = !!dlg && /고른 폴더 1개를 보관함으로 옮길까요/.test(text(dlg)) && /lost-app/.test(text(dlg)) && /보관 기간\\(7일\\)/.test(text(dlg));
    yes();
    const opost = await until(() => posts().find((c) => c.u.indexOf('/api/ui/app-folder-archives/orphans') >= 0));
    R.o2_post = !!opost && JSON.stringify(JSON.parse(opost.body)) === JSON.stringify({ app_ids: ['lost-app'] });
    R.o2_toast_reload = !!(await until(() => /1개를 옮겼습니다/.test(toasts()))) && !!(await until(() => gets('/api/ui/app-folder-archives') > obefore));
    await sleep(200);
    win().querySelector('[aria-label="닫기"]').click();
    await until(() => !win());

    // ── 비었음 · 못 읽음 ──
    window.__mode = 'empty'; window.__fmode = 'empty';
    const d2 = document.getElementById('d2');
    AA.appArchivesEditor(d2, {});
    R.f5_line = !!(await until(() => /비어 있음/.test(text(d2))));
    await open(d2);
    const empty = () => { const r = win().querySelectorAll('tbody tr'); return r.length === 1 && text(r[0]) === '없음' && !win().querySelector('.st-ft'); };
    R.f5_empty = empty() && /앱 폴더를 확인하지 못해 기록만 보입니다\\. EACCES/.test(text(win()));
    await tab('앱이 만든 표'); R.r5_empty = empty();
    await tab('앱 없이 남은 폴더'); R.f5_empty = R.f5_empty && empty();
    win().querySelector('[aria-label="닫기"]').click();
    await until(() => !win());
    window.__mode = 'fail'; window.__fmode = 'fail';
    const d3 = document.getElementById('d3');
    AA.appArchivesEditor(d3, {});
    await until(() => /불러오지 못함/.test(text(d3)));
    await open(d3);
    R.f6_error = /앱 폴더를 불러오지 못했습니다/.test(text(win())) && /앱 폴더 자리를 읽지 못했습니다/.test(text(win()));
    await tab('앱이 만든 표');
    R.r6_error = /보관한 표를 불러오지 못했습니다/.test(text(win())) && /보관 자리를 읽지 못했습니다/.test(text(win()));
  } catch (e) { R.error = String(e && e.stack || e); }
  document.getElementById('out').textContent = JSON.stringify(R) + 'ENDRESULT';
})();
</script>`;

const dom = await dumpDom(chrome, { html: PAGE, prefix: "admin-app-archives-", virtualTimeBudget: 12000 });
const res = readOut(dom);
if (res.text === null) { console.error(`FAIL  결과 표지를 못 받았다(out=${JSON.stringify(res.out)})\n` + dom.slice(0, 600)); process.exit(1); }
const R = JSON.parse(res.text.trim());
if (R.error) console.error("페이지 예외:", R.error);
let fails = 0, total = 0;
const check = (k, why) => { total++; const ok = R[k] === true; console.log(`${ok ? "ok  " : "FAIL"}  ${k} — ${why}`); if (!ok) fails++; };
check("w_fetch_used", "(배선) 화면이 서버 자리(/api/ui/app-archives)를 실제로 불렀다 — 가짜 응답이 화면에 닿는다는 증거");
check("z0_line", "0 한 줄에 폴더 · 표 · 앱 없이 남은 폴더의 수");
check("z0_tabs", "0 누르면 탭 셋이 있는 창이 열린다");
check("r1_rows", "1 보관한 표 셋이 표의 행 셋으로");
check("r1_summary", "1 워크스페이스 표 수/최대 · 쓰는 표/보관한 표");
check("r1_what_owner", "1 첫 칸 — 칸 보관은 «표.칸 칸의 값» · 통째는 «표 표» · 모르면 보관한 이름 / 앱은 기록이면 id · 짐작이면 «(이름으로 짐작)» · 모르면 «주인 모름»");
check("r1_rows_reason", "1 줄 수 · 이유 칸 — 모르는 줄 수는 «모름» · 이유 publish 는 «앱 공개»");
check("r2_disabled_when_none", "2 아무것도 안 골랐으면 비우기 단추가 막혀 있다");
check("r2_two_picked", "2 둘 고르면 열리고 «2개 고름»");
check("r3_dialog_names", "3 확인 창에 고른 것이 보인다 · 되살릴 수 없다");
check("r4_cancel_sends_nothing", "4 확인 창에서 취소하면 아무것도 보내지 않는다");
check("r3_post_names", "3 «비우기» 를 누르면 고른 이름으로 POST /api/ui/app-archives/clear");
check("r3_reloaded", "3 비운 뒤 목록을 다시 읽는다");
check("r3_toast", "3 비운 결과를 알린다(«2개를 비웠습니다»)");
check("r7_fail_reload", "7 서버가 거절하면 까닭을 알리고 목록을 다시 읽는다");
check("f_fetch_used", "(배선) 앱 폴더 탭이 /api/ui/app-folder-archives 를 실제로 불렀다");
check("f1_summary", "F1 보관 기간");
check("f1_cells", "F1 칸 — 앱 · 파일 수(없으면 «파일 없음» · 세다 멈췄으면 «이상») · 어디서(입구 · 누가) · 크기 · 남은 시간(«3일» · 못 지웠으면 «지우지 못함» 과 까닭)");
check("f2_restore_only_restorable", "F2 «되돌리기» 는 같은 이름의 앱이 있고 · 파일이 있고 · 보관 기간 안이고 · 지우다 멈추지 않은 보관에만");
check("f4_dialog", "F4 되돌리기 확인 창에 앱 이름");
check("f4_cancel_sends_nothing", "F4 취소하면 아무것도 보내지 않는다");
check("f4_post", "F4 확인하면 POST /api/ui/app-folder-archives/restore {name}");
check("f4_toast_reload", "F4 되돌린 결과 알림 · 다시 읽는다");
check("f3_disabled_when_none", "F3 아무것도 안 골랐으면 완전히 지우기 단추가 막혀 있다");
check("f3_one_picked", "F3 하나 고르면 열리고 «1개 고름»");
check("f3_dialog", "F3 확인 창에 앱 이름 · «되살릴 수 없습니다»");
check("f3_post", "F3 «완전히 지우기» → POST /api/ui/app-folder-archives/clear {names}");
check("f3_toast_reload", "F3 지운 결과 알림 · 다시 읽는다");
check("o1_card", "O1 앱 없이 남은 폴더 — 앱 이름 · 파일 · 크기 · 고르기 전엔 단추가 막혀 있다");
check("o2_picked", "O2 고르면 «보관함으로 옮기기» 가 열린다");
check("o2_dialog", "O2 확인 창 — 몇 개 · 어느 것 · 보관 기간");
check("o2_post", "O2 확인하면 POST /api/ui/app-folder-archives/orphans {app_ids}");
check("o2_toast_reload", "O2 옮긴 결과 알림 · 다시 읽는다");
check("f5_line", "F5 아무것도 없으면 한 줄은 «비어 있음»");
check("r5_empty", "5 보관한 표가 없으면 «없음»");
check("f5_empty", "F5 앱 폴더 · 앱 없이 남은 폴더가 없으면 «없음» · 훑기 실패 까닭");
check("r6_error", "6 목록을 못 읽으면 까닭을 보여 준다");
check("f6_error", "F6 앱 폴더 목록을 못 읽으면 까닭");
if (fails) console.log(JSON.stringify({ cells: R.cells, summary: R.summary, fcells: R.fcells, orows: R.orows }));
console.log(fails ? `\n${fails}건 실패` : `\n${total}건 통과`);
process.exit(fails ? 1 : 0);
