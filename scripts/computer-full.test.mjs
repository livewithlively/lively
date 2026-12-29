#!/usr/bin/env node
// #6824 — 고른 컴퓨터의 격리 실행에 메모리가 남지 않아 세션을 열지 못했을 때의 창(web/v2/computer-full.ts).
//  종전에는 서버의 오류 글만 토스트로 보였다. 쉬고 있는 세션을 종료하고 다시 열거나 중앙 컴퓨터에서 열도록 고르게 한다.
//
// ── 엣지 표 ──
//  F. 알아보기 — 서버의 code 와 노드 번호가 다 있을 때만. 같은 503 이라도 다른 실패면 아니다
//  R. 고를 세션 — 그 컴퓨터의 쉬고 있는 내 세션만, 오래 쉰 것부터 · ★ 일하는 중 · 답을 기다림 · 예약한 일 · 뜨는 중 · 모르는 상태 · 이미 꺼진 것 · 남의 것 · 다른 컴퓨터의 것은 보이지 않는다
//  C. 말하기 — 종료할 것이 없으면 종료하라고 하지 않는다 · 설정 안내는 더 늘릴 수 있을 때만
//  D. 창(런타임) — D1 고른 세션만 종료하고 같은 자리에서 다시 연다 · D2 종료한 메모리가 늦게 돌아와도 또 묻지 않고 기다린다 · 끝내 모자라면 하나 더 묻는다 · D3 중앙은 '' 로 다시 연다 ·
//     D4 ★ 그만두면 아무것도 종료하지 않는다(취소 · Esc · 곧바로 친 엔터) · D5 다른 실패는 창 없이 그대로 던진다 · D6 쉬는 세션이 없으면 중앙만 권한다
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const HERE = path.resolve(import.meta.dirname, "..");
globalThis.window = globalThis;
globalThis.location = { href: "http://localhost/", hash: "", search: "", pathname: "/", origin: "http://localhost" };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.document = { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }), addEventListener() {}, documentElement: {}, body: {} };
const { fullCopy, fullNode, restingOn } = await import(path.join(HERE, "public/app/v2/computer-full.js"));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 6).join("\n     ")}`); } };

const NOW = Date.parse("2026-12-24T09:00:00Z"), S = NOW / 1000;
const row = (id, o = {}) => ({ id, label: id, owned: true, node: { id: "guest-1" }, agentState: "offline", harness: "claude", lastActive: S - 3600, lastViewed: S - 1800, ...o });

t("F 서버가 code 와 노드 번호로 말했을 때만 «꽉 찼다» 로 본다", () => {
  assert.equal(fullNode({ status: 503, body: { code: "computer-full", node: "guest-1" } }), "guest-1");
  for (const e of [null, undefined, new Error("x"), { status: 503 }, { body: { code: "computer-full" } }, { body: { code: "computer-full", node: 3 } }, { status: 503, body: { code: "other", node: "guest-1" } }, { body: null }]) assert.equal(fullNode(e), "", JSON.stringify(e));
});
t("R1 ★ 쉬고 있는 내 세션만, 오래 쉰 것부터", () => {
  const rows = [row("새것", { lastViewed: S - 60 }), row("오래된것", { lastActive: S - 9 * 3600, lastViewed: S - 8 * 3600 }), row("셸", { agentState: "shell", harness: "shell", lastViewed: S - 7200, lastActive: S - 7200 })];
  assert.deepEqual(restingOn(rows, "guest-1", NOW).map((x) => [x.id, x.tag]), [["오래된것", "8시간 전"], ["셸", "2시간 전"], ["새것", "1분 전"]]);
});
t("R1b ★ 일을 시킨 적 없는 세션은 연 때부터 쉰 것으로 센다", () => {
  const rows = [row("방금 연 것", { lastActive: undefined, lastViewed: 0, created: S - 120 }), row("쓰던 것", { created: S - 9 * 3600 }), row("열어만 둔 것", { lastActive: undefined, lastViewed: 0, created: S - 5 * 3600 })];
  assert.deepEqual(restingOn(rows, "guest-1", NOW).map((x) => [x.id, x.tag]), [["열어만 둔 것", "5시간 전"], ["쓰던 것", "30분 전"], ["방금 연 것", "2분 전"]]);
});
t("R2 ★ 종료하면 일이 끊기거나 종료해도 메모리가 돌아오지 않는 세션은 보이지 않는다", () => {
  const no = { "일하는 중": { working: true }, "답을 기다림": { awaiting: true }, "뒤에서 도는 작업": { background: true }, "돌고 있는 셸": { agentState: "shell", harness: "shell", working: true }, "예약 깨움": { lastReport: { wake: S + 600, cron: 0 } },
    "반복 예약": { lastReport: { wake: 0, cron: 1 } }, "뜨는 중": { starting: true }, "보지 못한 상태": { observed: false }, "이미 꺼짐": { restorable: true }, "메모리로 꺼짐": { restorable: true, oomKilled: true }, "휴지통": { trashedAt: "2026-12-24" },
    "남의 세션": { owned: false }, "주인을 모름": { owned: undefined }, "다른 컴퓨터": { node: { id: "guest-2" } }, "중앙": { node: null } };
  for (const [why, o] of Object.entries(no)) assert.deepEqual(restingOn([row("a", o)], "guest-1", NOW), [], why);
  assert.equal(restingOn([row("a", { lastReport: { wake: 0, cron: 0 } })], "guest-1", NOW).length, 1);
});
t("R3 아직 보지 않은 결과가 있으면 그렇게 적는다 · 시각을 모르면 지어내지 않는다", () => {
  assert.equal(restingOn([row("a", { lastActive: S - 300, lastViewed: S - 900 })], "guest-1", NOW)[0].tag, "결과를 아직 안 봄 · 5분 전");
  assert.equal(restingOn([row("a", { lastActive: 0, lastViewed: 0 })], "guest-1", NOW)[0].tag, "");
});
t("C 종료할 세션이 없으면 종료하라고 하지 않는다 · 메모리 설정은 더 늘릴 수 있을 때만 말한다", () => {
  const say = (o) => fullCopy({ name: "맥북 (분리된 공간에서 실행)", rows: 2, again: false, more: false, ...o });
  assert.match(say().msg, /맥북 \(분리된 공간에서 실행\)에서 쉬고 있는 세션을 하나 종료하면/); assert.match(say().msg, /목록에 남고/); assert.equal(say().line, "");
  assert.match(say({ again: true }).msg, /하나 더 종료하면/); assert.match(say({ more: true }).line, /내 컴퓨터/);
  assert.match(say({ rows: 0 }).msg, /모두 작업 중입니다\. 중앙 컴퓨터에서/); assert.doesNotMatch(say({ rows: 0 }).msg, /종료하면/);
});

// ── 런타임 ──
if (findChrome()) {
  const entry = path.join(mkdtempSync(path.join(tmpdir(), "computer-full-")), "e.ts");
  writeFileSync(entry, `
import { openWithRoom } from ${JSON.stringify(path.join(HERE, "web/v2/computer-full.ts"))};
const now = Date.now() / 1000, row = (id: string, o: any = {}) => ({ id, label: id + ' 정리', owned: true, node: { id: 'guest-1' }, agentState: 'offline', harness: 'claude', lastActive: now - 3600, lastViewed: now - 1800, ...o });
let rows: any[] = []; const ended: string[] = [], R: any = {};
(window as any).fetch = async (u: any, o: any = {}) => {
  const p = new URL(String(u), location.href), say = (v: any) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
  if (o.method === 'DELETE') { const id = decodeURIComponent(p.pathname.split('/').pop()!); ended.push(id + p.search); rows = rows.filter((r) => r.id !== id); return say({ ok: true }); }
  if (p.pathname.endsWith('/terminal/sessions')) return say({ sessions: rows });
  if (p.pathname.endsWith('/terminal/config')) return say({ nodes: [{ id: 'guest-1', name: '맥북 (격리)', online: true, mine: true, guest: true, host: 'mac' }, { id: 'mac', name: '맥북', online: true, mine: true }] });
  return say({});
};
const FULL = () => Object.assign(new Error('메모리 없음'), { status: 503, body: { code: 'computer-full', node: 'guest-1' } });
const q = (s: string): any => document.querySelector(s), tick = (ms = 60) => new Promise((r) => setTimeout(r, ms)), quick = { waitMs: 20 };
/** 앞의 n 번은 꽉 찼다고 답한다. 부른 자리를 at 에 남긴다. */
const opener = (n: number) => { const at: any[] = []; return { at, open: async (node?: '') => { at.push(node === undefined ? '같은 자리' : node); if (node !== '' && at.length <= n) throw FULL(); return '열림'; } }; };
(async () => {
  rows = [row('a'), row('b', { lastActive: now - 9000, lastViewed: now - 9000 }), row('c', { working: true })];
  let x = opener(3), p: Promise<any> = openWithRoom(x.open, quick); await tick(); R.names = [...document.querySelectorAll('.cf-opts .nkp-name')].map((e) => e.textContent); R.msg = q('.ov-confirm-msg').textContent; R.first = q('.cf-opts input:checked').value;
  R.focus = document.activeElement?.textContent; q('.cf-opts input[value=a]').click(); q('[data-act=end]').click(); R.late = [await p, x.at, ended.splice(0), !!q('.cf-opts')];
  x = opener(8); p = openWithRoom(x.open, quick); await tick(); q('[data-act=end]').click(); await tick(400); R.more = [q('#cfTitle')?.textContent, ended.splice(0), !!q('[data-act=end]')]; q('[data-act=central]').click(); R.central = [await p, x.at.at(-1), ended.length];
  rows = [row('a')]; for (const how of ['취소', 'Esc', '바깥', '엔터']) {
    x = opener(9); p = openWithRoom(x.open, quick); await tick();
    if (how === 'Esc') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); else if (how === '바깥') q('.ov-confirm-back').click(); else if (how === '엔터') (document.activeElement as any).click(); else q('.ov-confirm-acts .btn-ghost').click();
    (R.stop ??= []).push([how, await p, x.at.length, ended.length]);
  }
  await tick(400); R.other = await openWithRoom(async () => { throw Object.assign(new Error('노드가 오프라인입니다'), { status: 409 }); }).catch((e) => [e.message, !!q('.ov-confirm')]);
  rows = [row('c', { working: true })]; x = opener(9); p = openWithRoom(x.open, quick); await tick(); R.none = [!!q('[data-act=end]'), q('[data-act=central]').className, q('.ov-confirm-msg').textContent]; q('[data-act=central]').click(); R.noneOpen = await p;
  done(R);
})().catch((e) => done({ error: String(e && e.stack || e), ...R }));
function done(v: any) { const pre = document.createElement('pre'); pre.id = 'out'; pre.textContent = JSON.stringify(v) + 'ENDRESULT'; document.body.replaceChildren(pre); }
`);
  const js = buildSync({ entryPoints: [entry], bundle: true, write: false, format: "iife", target: "es2022", logLevel: "silent", nodePaths: [path.join(HERE, "node_modules")] }).outputFiles[0].text;
  const page = `<!doctype html><meta charset="utf-8"><body><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`;
  const got = readOut(await dumpDom(findChrome(), { html: page, serve: true, prefix: "computer-full-", virtualTimeBudget: 20000, timeoutMs: 90000, args: ["--window-size=1200,900"] }));
  const R = got.text ? JSON.parse(got.text) : { error: `결과가 없다: ${got.out}` };
  if (R.error) console.log(R.error);
  t("D1 · D2 ★ 고른 세션만 종료하고 같은 자리에서 다시 연다 · 메모리가 늦게 돌아와도 또 묻지 않는다", () => {
    assert.deepEqual(R.names, ["b 정리", "a 정리"]); assert.equal(R.first, "b", "가장 오래 쉰 세션이 골라져 있지 않다"); assert.match(R.msg, /맥북/);
    assert.deepEqual(R.late, ["열림", ["같은 자리", "같은 자리", "같은 자리", "같은 자리"], ["a?reclaim=1&node=guest-1"], false]);
  });
  t("D2b 끝내 모자라면 하나 더 묻는다 · D3 중앙은 '' 로 다시 연다", () => { assert.deepEqual(R.more, ["메모리가 아직 부족합니다", ["b?reclaim=1&node=guest-1"], false]); assert.deepEqual(R.central, ["열림", "", 0]); });
  t("D4 ★ 그만두면 아무것도 종료하지 않고 null 을 돌려준다 · 곧바로 친 엔터도 취소다", () => { assert.equal(R.focus, "취소"); assert.deepEqual(R.stop, ["취소", "Esc", "바깥", "엔터"].map((how) => [how, null, 1, 0])); });
  t("D5 다른 실패는 창 없이 그대로 던진다", () => assert.deepEqual(R.other, ["노드가 오프라인입니다", false]));
  t("D6 쉬는 세션이 없으면 중앙만 권한다", () => { assert.equal(R.none[0], false); assert.match(R.none[1], /btn-primary/); assert.match(R.none[2], /모두 작업 중/); assert.equal(R.noneOpen, "열림"); });
} else console.log("skip  D — 크롬이 없다");
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
