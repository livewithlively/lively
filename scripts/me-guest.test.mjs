#!/usr/bin/env node
// #6707 — 설정 «내 컴퓨터» 의 «이 컴퓨터에서 격리 실행» 칸과 새 컴퓨터에서 한 번 묻는 창(web/v2/me-guest.ts · web/lib/guest-rules.ts · web/lib/my-computers.ts).
//  앱이 준 상태를 읽고 무엇을 말할지(순수), 화면이 다리의 어떤 동작을 무슨 값으로 부르는지(헤드리스 크롬)를 본다.
//
// ── 엣지 표 ──
//  R. 상태 읽기 — 옛 앱(값 없음) · 리눅스(available 아님) · 모르는 상태 → null / 쓸 수 없는 기기는 까닭을 보이려고 읽는다 / 빠진 칸은 «아니다»
//  V. 말하기 — ★ 준비가 끝나지 않은 상태를 «바로 쓸 수 있다» 고 하지 않는다 · 쓸 수 없는 모든 상태가 중앙을 말한다 · 할 일이 있는 상태에만 단추
//  S. 스위치 — 허락하기 전에는 없다 · 껐으면 꺼짐 · 허락했으면 켜짐(준비 중 · 재시작 대기 · 실패도)
//  P. 먼저 묻기 — 쓸 수 있는 모든 컴퓨터에(쓰던 AI 도구가 있어도) · 이미 허락했거나 쓸 수 없으면 안 묻는다 · [나중에] 뒤 30일 · 앞날 값은 무시
//  L. 목록 줄 — 쉬는 중은 꺼진 것이 아니다 · 앱 소식이 끊기면 오프라인 · 연결 끊음이 먼저 · 들어 있는 컴퓨터 바로 아래
//  D. 칸(런타임) — D1 고른 도구만 enable 로 · 하나도 안 고르면 부르지 않는다 / D2 도는 동안 단추가 잠기고 한 번만 부른다 / D3 작업이 도는데 끄면 묻는다 ·
//     [취소] 면 부르지 않는다 / D4 폴더 해제는 그 번호로 / D5 그만둔 동작은 실패라고 하지 않는다 / D6 앱이 알려 온 변화로 다시 그린다 · 고른 도구는 남는다 /
//     D10 연결한 계정의 도구만 미리 고른다 / D11 나중에 연결한 계정을 앱에 알린다 / D7 다리가 없으면 숨는다 / D8 먼저 묻기 — 웹 창 없이 앱의 창 하나 · [나중에] 는 미룸을 적고 어디서 하는지 말한다 ·
//     보고 있지 않거나 글을 쓰는 중이면 기다린다 · 곧바로 닫힌 창은 답이 아니다(두 번까지 다시)
//  M. 메모리(#6824) — 앱이 준 값에서만 고른다 · 옛 앱이면 그 칸이 없다 · ★ 켜져 있는 크기와 고른 크기가 다르면 언제 바뀌는지 말하고, 작업이 도는데 지금 바꾸면 묻는다
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const HERE = path.resolve(import.meta.dirname, "..");
const out = mkdtempSync(path.join(tmpdir(), "guest-rules-"));
execFileSync(path.join(HERE, "node_modules/typescript/bin/tsc"), [path.join(HERE, "web/lib/guest-rules.ts"), path.join(HERE, "web/lib/my-computers.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"], { stdio: "inherit" });
const G = await import(path.join(out, "guest-rules.js")), MY = await import(path.join(out, "my-computers.js"));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log(`ok  ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); } };

const TOOLS = [{ id: "claude", name: "Claude Code", vendor: "Anthropic", bytes: 130e6, wanted: false, installing: false }, { id: "codex", name: "Codex", vendor: "OpenAI", bytes: 160e6, wanted: false, installing: false }];
const raw = (o = {}) => ({ available: true, state: "ready", reason: null, text: "", percent: null, enabled: true, lan: false, sessions: 0, bytes: 950e6, size: { cpus: 6, memoryMb: 6144 }, folders: [], harnesses: TOOLS, ...o });
const st = (o) => G.readGuestState(raw(o));

t("R0 고지 주소는 https 만 받는다", () => { assert.equal(st({ notices: "https://a.test/NOTICES.txt" }).notices, "https://a.test/NOTICES.txt"); for (const x of [undefined, "javascript:alert(1)", "http://a.test/", 3]) assert.equal(st({ notices: x }).notices, ""); });
t("R1 ★ 옛 앱 · 리눅스 · 모르는 상태는 null — 그 칸을 그리지 않는다", () => {
  for (const x of [null, undefined, "ready", [], {}, { available: false }, raw({ available: false }), raw({ state: "running" }), raw({ available: "true" })]) assert.equal(G.readGuestState(x), null, JSON.stringify(x));
  assert.equal(G.readGuestState(raw({ available: false, state: "unsupported" })).state, "unsupported", "쓸 수 없는 까닭은 보여야 한다");
});
t("R2 빠진 칸은 «아니다» — 허락했다 · 폴더가 열렸다고 지어내지 않는다", () => {
  const s = G.readGuestState({ available: true, state: "idle", enabled: "yes", lan: 1, sessions: "3", percent: 140, folders: [{ name: "번호 없음" }, { id: "a", write: "true" }], harnesses: "claude" });
  assert.deepEqual([s.enabled, s.lan, s.sessions, s.percent, s.size, s.tools], [false, false, 0, null, null, []]);
  assert.deepEqual(s.folders, [{ id: "a", name: "폴더", write: false, ok: true, reason: null }]);
});
const MEM = { usual: 8, gb: 8, choices: [4, 6, 8, 10, 12] };
t("M ★ 메모리 고르기 — 옛 앱이거나 이상한 값이면 없다 · 켜져 있는 크기와 다르면 언제 바뀌는지 말한다", () => {
  assert.deepEqual(st({ memory: MEM }).memory, MEM); for (const memory of [undefined, null, 8, {}, { ...MEM, gb: 7 }, { ...MEM, choices: "8" }, { gb: 8 }]) assert.equal(st({ memory }).memory, null, JSON.stringify(memory));
  const note = (o) => G.memoryNote(st({ memory: { ...MEM, gb: 12 }, size: { cpus: 6, memoryMb: 8192 }, ...o }));
  assert.deepEqual(note({}), { later: true, text: "지금은 8GB로 켜져 있습니다. 다음에 켤 때 12GB로 바뀝니다." });
  for (const o of [{ state: "idle", size: { cpus: 6, memoryMb: 12288 } }, { memory: MEM }, { memory: undefined }]) assert.equal(note(o).later, false, JSON.stringify(o));
});
const NOT_READY = [["needs-consent", "not-enabled", false], ["needs-consent", "platform-off", true], ["needs-reboot", null, true], ["preparing", "download", true], ["preparing", "starting", true], ["unsupported", "memory-low", false], ["off", "disabled", false], ["off", "start-failed", true], ["off", "download-failed", true], ["off", "cut", true], ["off", "quit", true]];
t("V1 ★ 준비가 끝나지 않은 상태를 쓸 수 있다고 하지 않는다", () => {
  for (const [state, reason, enabled] of NOT_READY) { const v = G.guestView(st({ state, reason, enabled, text: "까닭입니다." })); assert.notEqual(v.tone, "ok", `${state}/${reason}`); assert.doesNotMatch(v.text, /바로 쓸 수/, `${state}/${reason}`); }
  for (const state of ["ready", "idle"]) assert.equal(G.guestView(st({ state })).tone, "ok");
});
t("V2 ★ 쓸 수 없는 동안에는 언제나 중앙에서 일할 수 있다고 말한다", () => {
  for (const [state, reason, enabled] of NOT_READY) if (reason !== "not-enabled") assert.match(G.guestView(st({ state, reason, enabled, text: "까닭입니다." })).text, /중앙 컴퓨터/, `${state}/${reason}`);
});
t("V3 사람이 할 일이 있는 상태에만 단추가 있고, 하는 일이 맞다", () => {
  const act = (o) => G.guestView(st(o)).action;
  assert.equal(act({ state: "needs-consent", reason: "not-enabled", enabled: false }), "enable");
  assert.equal(act({ state: "needs-consent", reason: "platform-off", enabled: false }), "enable", "준비를 허락하기 전에는 Windows 기능부터 켜라고 하지 않는다");
  assert.equal(act({ state: "needs-consent", reason: "platform-off", enabled: true }), "platform");
  for (const reason of ["start-failed", "download-failed", "server-unreachable"]) assert.equal(act({ state: "off", reason }), "resume");
  for (const o of [{ state: "ready" }, { state: "idle" }, { state: "preparing", reason: "download" }, { state: "needs-reboot" }, { state: "unsupported", reason: "mac-intel", enabled: false }, { state: "off", reason: "cut" }, { state: "off", reason: "sleeping" }]) assert.equal(act(o), null, JSON.stringify(o));
});
t("V3b ★ 실패하면 무엇을 누르면 되는지 글로도 말한다 · 누를 단추가 없는 상태에는 말하지 않는다", () => {
  for (const reason of ["start-failed", "download-failed", "server-unreachable"]) assert.match(G.guestView(st({ state: "off", reason, text: "까닭입니다." })).text, /^까닭입니다\. 「다시 시도」를 눌러 주세요\./, reason);
  for (const o of [{ state: "off", reason: "disk-damaged" }, { state: "off", reason: "quit" }, { state: "preparing", reason: "download" }]) assert.doesNotMatch(G.guestView(st({ ...o, text: "까닭입니다." })).text, /다시 시도/, JSON.stringify(o));
});
t("V4 진행 막대 — 준비 중에만 · 퍼센트를 알면 그만큼 · 모르면 끝을 모르는 막대", () => {
  assert.equal(G.guestView(st({ state: "preparing", percent: 42 })).progress, 42);
  assert.equal(G.guestView(st({ state: "preparing" })).progress, null);
  const half = G.guestView(st({ state: "preparing", percent: 42, text: "까닭입니다." })); assert.equal(half.pill, "준비 중 42%"); assert.doesNotMatch(half.text, /%/, "«42% 작업은 중앙 컴퓨터에서» 로 잘못 읽힌다"); assert.equal(G.guestView(st({ state: "preparing" })).pill, "준비 중");
  assert.equal(G.guestView(st({ state: "ready" })).progress, undefined);
});
t("V2 다른 워크스페이스에서 쓰는 중이면 그렇게 말하고 스위치와 단추를 두지 않는다", () => {
  const s = st({ state: "off", reason: "elsewhere", enabled: false, text: "다른 워크스페이스의 작업을 하고 있습니다." }), v = G.guestView(s); assert.equal(v.pill, "다른 워크스페이스에서 사용 중"); assert.equal(v.action, null); assert.match(v.text, /중앙 컴퓨터에서/); assert.equal(G.guestSwitch(s), null);
});
t("S 스위치 — 허락 전에는 없다 · 껐으면 꺼짐 · 허락했으면 켜짐", () => {
  assert.equal(G.guestSwitch(st({ state: "needs-consent", reason: "not-enabled", enabled: false })), null);
  assert.equal(G.guestSwitch(st({ state: "off", reason: "disabled", enabled: false })), false);
  for (const o of [{ state: "ready" }, { state: "idle" }, { state: "preparing" }, { state: "needs-reboot" }, { state: "off", reason: "start-failed" }]) assert.equal(G.guestSwitch(st(o)), true, JSON.stringify(o));
});
const NOW = Date.parse("2026-12-22T05:00:00Z");
t("P ★ 먼저 묻기 — 쓸 수 있는 컴퓨터면 한 번, 미루면 30일 동안 묻지 않는다", () => {
  const ask = (o = {}) => G.shouldPromptGuest({ guest: st({ state: "needs-consent", reason: "not-enabled", enabled: false }), snoozedAt: null, now: NOW, ...o });
  assert.equal(ask(), true);
  assert.equal(ask({ guest: null }), false);
  for (const o of [{ state: "ready" }, { state: "unsupported", enabled: false }, { state: "needs-consent", reason: "platform-off", enabled: true }, { state: "off", reason: "disabled", enabled: false }]) assert.equal(ask({ guest: st(o) }), false, JSON.stringify(o));
  assert.equal(ask({ snoozedAt: NOW - G.GUEST_PROMPT_SNOOZE_MS + 1 }), false);
  assert.equal(ask({ snoozedAt: NOW - G.GUEST_PROMPT_SNOOZE_MS }), true);
  assert.equal(ask({ snoozedAt: NOW + 1 }), true, "시계가 뒤로 간 컴퓨터에서 영영 묻지 않는다");
  assert.equal(ask({ snoozedAt: NaN }), true);
  const later = (laterAt) => ask({ guest: st({ state: "needs-consent", reason: "not-enabled", enabled: false, laterAt }) });
  assert.equal(later(NOW - 1000), false, "★ 다른 워크스페이스에서 «나중에» 라고 답했는데 또 묻는다"); for (const at of [NOW - G.GUEST_PROMPT_SNOOZE_MS, null, undefined, "어제"]) assert.equal(later(at), true, String(at));
});
t("P2 ★ 묻지 않고 준비한 새 컴퓨터 — Windows 기능의 승인만 묻는다 · 미루면 그것도 30일 동안 묻지 않는다 · 준비하겠느냐고는 묻지 않는다", () => {
  const off = { state: "needs-consent", reason: "platform-off", enabled: true, quiet: true }, ask = (o = {}, at = null) => G.shouldPromptPlatform({ guest: st({ ...off, ...o }), snoozedAt: at, now: NOW });
  assert.equal(ask(), true); assert.equal(G.shouldPromptGuest({ guest: st(off), snoozedAt: null, now: NOW }), false);
  assert.equal(ask({ quiet: false }), true, "준비하기를 누르고 승인을 거절했던 컴퓨터도 때가 되면 묻는다");
  for (const o of [{ enabled: false }, { reason: "not-enabled" }, { state: "needs-reboot" }, { state: "preparing", reason: "download" }, { laterAt: NOW - 1000 }]) assert.equal(ask(o), false, JSON.stringify(o));
  assert.equal(ask({}, NOW - 1000), false); assert.equal(G.shouldPromptPlatform({ guest: null, snoozedAt: null, now: NOW }), false);
  assert.equal(st({ quiet: "yes" }).quiet, false, "옛 앱이나 이상한 값을 묻지 않은 준비로 읽는다");
  assert.equal(G.QUIET_TEXT.replace(/\u00a0/g, " "), "필요한 파일을 받고 있어요. 계속 쓰셔도 돼요.", "용량이나 기능 이름을 알림에 싣는다(원준 2026-12-24)");
  const began = (o) => G.quietStarted(st({ state: "preparing", reason: "download", quiet: true, ...o })); assert.equal(began({}), true);
  for (const o of [{ reason: "starting" }, { quiet: false }, { state: "needs-consent", reason: "platform-off" }, { state: "ready", reason: null }]) assert.equal(began(o), false, `받지 않는데 받는다고 알린다: ${JSON.stringify(o)}`);
});
t("P3 ★ 묻지 않고 준비한 컴퓨터에 AI 계정을 연결하면, 무엇을 어디서 받는지와 약관을 알린다 · 준비하기 창을 본 사람과 이미 있는 도구에는 말하지 않는다", () => {
  const say = (ids, o = {}, wanted = []) => G.followText(st({ quiet: true, harnesses: TOOLS.map((x) => ({ ...x, wanted: wanted.includes(x.id) })), ...o }), ids);
  assert.equal(say(["claude"]), "Claude Code 프로그램을 Anthropic에서 받아요. Anthropic의 약관이 적용돼요."); assert.equal(say(["claude"], {}, ["claude"]), ""); assert.equal(say(["claude"], { quiet: false }), ""); assert.equal(say(["grok"]), ""); assert.equal(say([]), "");
});
t("A ★ 미리 고를 도구 — 이미 고른 것 · 연결한 계정의 것 · 맞는 계정이 없거나 모르면 전부", () => {
  const pick = (connected, wanted = []) => G.defaultTools(st({ harnesses: TOOLS.map((x) => ({ ...x, wanted: wanted.includes(x.id) })) }), connected);
  assert.deepEqual(pick(["codex", "claude"]), ["claude", "codex"]); assert.deepEqual(pick(["codex", "grok"]), ["codex"]); for (const none of [[], ["grok"], null]) assert.deepEqual(pick(none), ["claude", "codex"]); assert.deepEqual(pick(["codex"], ["claude"]), ["claude"]);
});
const row = (o) => MY.readMyComputers({ nodes: [{ id: "guest-1", name: "맥북 (격리)", platform: "linux", enabled: true, online: false, last_seen: "2026-12-22T03:00:00Z", host_node: "mac", ...o, guest: { state: "idle", os: "darwin", at: "2026-12-22T04:59:30Z", ...o?.guest } }] })[0];
t("L1 ★ 목록 줄 — 쉬는 중은 꺼진 것이 아니다 · 소식이 끊기면 오프라인 · 연결 끊음이 먼저", () => {
  const v = (o) => MY.pcRowView(row(o), { thisId: null, now: NOW });
  assert.deepEqual(v({}), { pill: "쉬는 중", tone: "ok", meta: "macOS 안의 격리 실행", isThis: false });
  assert.equal(v({ online: true, guest: { state: "ready" } }).pill, "온라인");
  assert.deepEqual(v({ guest: { at: "2026-12-22T04:57:00Z" } }), { pill: "오프라인", tone: "off", meta: "macOS 안의 격리 실행 · 마지막 연결 2시간 전", isThis: false });
  assert.equal(v({ enabled: false, online: true }).pill, "연결 끊음");
  for (const [state, pill] of [["preparing", "준비 중"], ["needs-consent", "준비 필요"], ["needs-reboot", "준비 필요"], ["unsupported", "쓸 수 없음"], ["off", "꺼짐"]]) { assert.equal(v({ guest: { state } }).pill, pill); assert.notEqual(v({ guest: { state } }).tone, "ok"); }
});
t("L2 순서 — 들어 있는 컴퓨터 바로 아래 · 그 컴퓨터가 목록에 없으면 제자리", () => {
  const c = (id, o = {}) => ({ id, name: id, platform: null, awake: null, enabled: true, online: false, lastSeen: null, guest: null, hostNode: null, ...o });
  const g = (id, hostNode) => c(id, { guest: { state: "idle", os: null, at: null }, hostNode });
  assert.deepEqual(MY.sortMyComputers([g("g-mac", "mac"), c("win", { online: true }), c("mac")], "mac").map((x) => x.id), ["mac", "g-mac", "win"]);
  assert.deepEqual(MY.sortMyComputers([g("g-gone", "지워진 컴퓨터"), c("win", { online: true })], null).map((x) => x.id), ["win", "g-gone"]);
  assert.equal(MY.sortMyComputers([g("a", "b"), g("b", "a")], null).length, 2, "서로를 가리키는 줄이 사라진다");
});

// ── 런타임 ──
if (findChrome()) {
  const dir = mkdtempSync(path.join(tmpdir(), "guest-pane-")), entry = path.join(dir, "e.ts");
  writeFileSync(entry, `
import { followAccounts, guestSection, maybePromptGuest } from ${JSON.stringify(path.join(HERE, "web/v2/me-guest.ts"))};
import { connectedAi } from ${JSON.stringify(path.join(HERE, "web/v2/ai-connected.ts"))};
let accounts: string[] = [], slow: any = null, broken = true; const asked: string[] = [];
(window as any).fetch = async (u: any) => { asked.push(String(u)); if (broken) throw new Error('못 읽음'); if (slow) await slow; return new Response(JSON.stringify({ accounts: ['claude', 'codex', 'grok'].map((key) => ({ key, loggedIn: accounts.includes(key) })) }), { headers: { 'content-type': 'application/json' } }); };
const RAW = ${JSON.stringify(raw())}, TOOLS = ${JSON.stringify(TOOLS)}; const R: any = {}; const calls: any[] = []; let state: any = {}, push: any = null, answer: any = { ok: true }, hold: any = null;
const call = (m: string) => async (...a: any[]) => { calls.push([m, ...a]); if (hold) await hold; return answer; };
const guest: any = { state: async () => state, onChange: (cb: any) => { push = cb; return () => { push = null; calls.push(['off']); }; } };
for (const m of ['enable', 'platform', 'tool', 'disable', 'resume', 'remove', 'addFolder', 'removeFolder', 'setLan', 'setMemory']) guest[m] = call(m);
const wipe = () => document.body.replaceChildren(Object.assign(document.createElement('div'), { id: 'toasts' })); const said = () => (document.getElementById('toasts')!.textContent || '').replace(/\\u00a0/g, ' ');
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms)); const q = (s: string): any => document.querySelector(s); const took = () => calls.splice(0);
async function mount(s: any) { wipe(); (window as any).livelyDesktop = { guest, computer: { state: async () => pc } }; state = { ...RAW, ...s }; const sec = guestSection(); document.body.append(sec.node); sec.init(); await tick(); return sec.node; }
let pc: any = { tools: [] };
(async () => {
  await mount({ state: 'needs-consent', reason: 'not-enabled', enabled: false }); R.unread = [q('[data-guest-pick=claude]').checked, q('[data-guest-pick=codex]').checked]; q('[data-guest-pick=codex]').click(); q('[data-guest-act=enable]').click(); await tick(); R.enableUnread = took(); broken = false;
  let answerNow: any; slow = new Promise((r) => { answerNow = r; }); await mount({ state: 'needs-consent', reason: 'not-enabled', enabled: false }); R.waits = [!!q('[data-guest-pill]'), !!q('[data-guest-act=enable]')]; slow = null; answerNow(); await tick();
  q('[data-guest-pick=codex]').click(); push({ ...state, percent: null }); await tick(); R.keptPick = [q('[data-guest-pick=claude]').checked, q('[data-guest-pick=codex]').checked];
  q('[data-guest-act=enable]').click(); await tick(); R.enable = took();
  q('[data-guest-pick=claude]').click(); q('[data-guest-act=enable]').click(); await tick(); R.enableNone = took();
  R.noSwitch = !q('[data-guest-sw=power]');
  let free: any; hold = new Promise((r) => { free = r; }); await mount({ state: 'off', reason: 'start-failed', text: '켜지 못했습니다.' });
  const b = q('[data-guest-act=resume]'); b.click(); await tick(); b.click(); q('[data-guest-act=resume]').click(); R.locked = q('[data-guest-act=resume]').disabled; free(); hold = null; await tick(); R.once = took();
  await mount({ sessions: 2, folders: [{ id: 'aaaaaaaaaaaa', name: '거래처', write: false, ok: true }, { id: 'bbbbbbbbbbbb', name: 'usb', write: true, ok: false, reason: 'folder-unavailable' }], harnesses: [{ ...TOOLS[0], wanted: true, installed: true }, TOOLS[1]] });
  q('[data-guest-sw=power]').click(); await tick(); R.askedOff = !!q('.ov-confirm'); q('.ov-confirm .btn-ghost').click(); await tick(300); R.offCancelled = took(); R.stillOn = q('[data-guest-sw=power]').checked;
  q('[data-guest-sw=power]').click(); await tick(); q('.ov-confirm .btn-danger').click(); await tick(300); R.offYes = took();
  R.folderText = [...document.querySelectorAll('[data-guest-folder]')].map((x: any) => x.textContent);
  q('[data-guest-folder=bbbbbbbbbbbb] button').click(); await tick(); R.folderOff = took();
  q('[data-guest-tool=codex] button').click(); await tick(); R.tool = took(); R.noInstalled = !q('[data-guest-tool=claude] button');
  push({ ...RAW, harnesses: [{ ...TOOLS[0], wanted: true, installed: false }, { ...TOOLS[1], wanted: true, installing: true }] }); await tick(); R.toolText = [...document.querySelectorAll('[data-guest-tool]')].map((x) => x.lastElementChild.textContent); q('[data-guest-tool=claude] button').click(); await tick(); R.toolAgain = took();
  push({ ...RAW, state: 'needs-reboot', harnesses: [{ ...TOOLS[0], wanted: true, installed: false }] }); await tick(); R.toolSoon = [q('[data-guest-tool=claude]').lastElementChild.textContent, !q('[data-guest-tool=claude] button')]; push({ ...RAW, harnesses: [{ ...TOOLS[0], wanted: true, installed: true }, TOOLS[1]] }); await tick();
  q('[data-guest-sw=lan]').click(); await tick(); R.lan = took();
  const MEM = { usual: 8, gb: 8, choices: [4, 6, 8, 10, 12] }, sel = () => q('[data-guest-memory]'); R.memOld = !!sel();
  push({ ...RAW, sessions: 2, size: { cpus: 6, memoryMb: 8192 }, memory: MEM }); await tick(); R.memPick = [[...sel().options].map((o: any) => o.textContent), sel().value, !!q('[data-guest-act=memory]')];
  state = { ...RAW, sessions: 2, size: { cpus: 6, memoryMb: 8192 }, memory: { ...MEM, gb: 12 } }; sel().value = '12'; sel().onchange(); await tick(); R.memSet = [took(), sel().value, q('[data-guest-act=memory]')?.textContent];
  q('[data-guest-act=memory]').click(); await tick(); q('.ov-confirm .btn-ghost').click(); await tick(300); R.memKept = took(); q('[data-guest-act=memory]').click(); await tick(); q('.ov-confirm .btn-danger').click(); await tick(300); R.memNow = took();
  const old = guest.setMemory; delete guest.setMemory; push(state); await tick(); R.memNoBridge = !!sel(); guest.setMemory = old;
  document.getElementById('toasts')!.replaceChildren(); answer = { ok: false, cancelled: true }; q('[data-guest-act=folder-add]').click(); await tick(); took(); R.cancelQuiet = said() === '';
  answer = { ok: false, text: '홈 폴더나 드라이브 전체는 연결할 수 없습니다.' }; q('[data-guest-act=folder-add]').click(); await tick(); took(); R.failSaid = /드라이브 전체는/.test(said()); answer = { ok: true };
  push({ ...RAW, notices: 'https://a.test/NOTICES.txt' }); await tick(); R.notices = [q('.v2mg-foot a')?.href, q('.v2mg-foot a')?.target];
  push({ ...RAW, state: 'preparing', reason: 'download', percent: 40, text: '필요한 파일을 받고 있습니다.' }); await tick(); R.repaint = q('[data-guest-pill]').dataset.guestPill; R.bar = q('.v2mc-prog-bar i').style.width;
  wipe(); push(RAW); await tick(); R.unsub = took();
  (window as any).livelyDesktop = {}; const none = guestSection(); document.body.append(none.node); none.init(); await tick(); R.hidden = none.node.hidden;
  wipe(); localStorage.clear(); (window as any).livelyDesktop = { guest, computer: { state: async () => pc } }; state = { ...RAW, state: 'needs-consent', reason: 'not-enabled', enabled: false }; took();
  let looking = true; document.hasFocus = () => looking;
  const NO = { ok: false, cancelled: true }, YES = { ok: true }, slowly = (ms: number) => { hold = tick(ms); }, reset = () => { localStorage.clear(); hold = null; took(); document.getElementById('toasts')?.replaceChildren(); };
  const w = { waitFree: async () => true, pollMs: 20 }; let p: Promise<any>;
  reset(); answer = NO; slowly(900); p = maybePromptGuest(w); await tick(60); R.webWindow = !!q('.ov-confirm'); R.later = await p; R.laterCalls = took(); R.laterSaid = said(); R.again = [await maybePromptGuest(w), took().length];
  reset(); answer = YES; R.started = await maybePromptGuest(w); R.startCalls = took(); R.startSaid = said();
  reset(); pc = { tools: [{ id: 'claude', detected: true, installed: true }] }; R.hasTools = [await maybePromptGuest(w), took().length]; pc = { tools: [] };
  reset(); looking = false; p = maybePromptGuest(w); await tick(300); R.notLooking = took().length; looking = true; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ㄱ' })); await tick(2000); R.typing = took().length; R.afterTyping = [await p, took().length];
  reset(); answer = NO; p = maybePromptGuest(w); await tick(5); answer = YES; R.glance = [await p, localStorage.getItem('lively.guestPrompt.snoozedAt')];
  reset(); answer = NO; R.glances = [await maybePromptGuest(w), took().length]; reset(); answer = YES;
  //  로그인 직후: 앱이 아직 계정을 따라오지 못해 «꺼짐» 이다. 앱이 다른 설치를 하는 동안도 기다린다.
  const quick = { ...w, pollMs: 20 }; pc = { tools: [], busy: 'setup' }; const asking = { ...state }; state = { ...asking, state: 'off', reason: 'signed-out' };
  p = maybePromptGuest(quick); await tick(120); R.earlyOff = took().length; state = asking; await tick(120); R.earlyBusy = took().length; pc = { tools: [] }; await p; R.asksAfter = took().length;
  localStorage.clear(); state = { ...asking, state: 'off', reason: 'signed-out' }; R.givesUp = await maybePromptGuest({ ...quick, maxWaitMs: 80 }); state = { ...asking, state: 'unsupported', reason: 'mac-intel' }; R.cannot = await maybePromptGuest(quick);
  //  라이블리를 처음 설치한 컴퓨터: 앱이 묻지 않고 준비를 시작했다. 한 번 알리고, Windows 기능의 승인이 남았으면 그것만 묻는다.
  const quiet = { ...RAW, state: 'preparing', reason: 'download', percent: 3, enabled: true, quiet: true, bytes: 715e6 }; let opened = 0; const open = { ...quick, openComputer: () => { opened++; } };
  reset(); answer = YES; state = quiet; p = maybePromptGuest(open); await tick(120); state = { ...quiet, state: 'ready', reason: null }; R.quiet = [await p, took().length, said()]; (document.querySelector('#toasts button') as any)?.click(); R.quietOpen = opened; document.getElementById('toasts')?.replaceChildren(); R.quietAgain = [await maybePromptGuest(open), said()];
  //  앱은 Windows 의 승인이 필요한지 확인하기 전에도 «준비 중» 이라고 답한다. 그 답에 끝내면 승인을 묻지 못한다.
  reset(); state = { ...quiet, reason: 'starting', percent: null }; p = maybePromptGuest(quick); await tick(120); const early = [took().length, said()]; state = { ...quiet, state: 'needs-consent', reason: 'platform-off' }; R.lateOff = [...early, await p, took()];
  reset(); state = { ...quiet, state: 'needs-consent', reason: 'platform-off' }; R.platform = [await maybePromptGuest(quick), took()]; answer = NO; reset(); slowly(900); R.platformNo = [await maybePromptGuest(quick), took(), await maybePromptGuest(quick), took()]; hold = null; answer = YES;
  reset(); state = { ...quiet, quiet: false }; R.loud = [await maybePromptGuest(quick), took().length, said()];
  reset(); state = { ...asking }; guest.enable = async () => { state = { ...asking, state: 'needs-reboot', reason: null, enabled: true }; return YES; }; await maybePromptGuest(open); R.reboot = said();
  reset(); state = { ...asking }; guest.enable = async () => ({ ok: false }); await maybePromptGuest(open); R.notStarted = said(); guest.enable = call('enable'); reset();
  //  연결한 AI 계정
  const again = async (list: string[]) => { accounts = list; await connectedAi({ fresh: true }); };
  took(); await again(['claude', 'grok']); await mount({ state: 'needs-consent', reason: 'not-enabled', enabled: false }); R.byAccount = [q('[data-guest-pick=claude]').checked, q('[data-guest-pick=codex]').checked]; q('[data-guest-act=enable]').click(); await tick(); R.enableBy = took();
  localStorage.clear(); wipe(); state = { ...asking }; await maybePromptGuest(quick); R.promptBy = took();
  state = { ...asking, state: 'off', reason: 'signed-out' }; followAccounts(); await tick(); R.oldApp = took(); guest.accounts = call('accounts'); followAccounts(); await tick(); R.beforeReady = took();
  push({ ...RAW, state: 'idle' }); await tick(); push({ ...RAW, state: 'ready' }); await tick(); R.follow = took(); await again(['claude', 'codex']); await tick(); R.followMore = took(); await again(['claude', 'codex']); await tick(); R.followSame = took(); R.followSaid = said();
  done(R);
})().catch((e) => done({ error: String(e && e.stack || e), ...R }));
function done(v: any) { const pre = document.createElement('pre'); pre.id = 'out'; pre.textContent = JSON.stringify(v) + 'ENDRESULT'; document.body.replaceChildren(pre); }
`);
  const js = buildSync({ entryPoints: [entry], bundle: true, write: false, format: "iife", target: "es2022", logLevel: "silent", nodePaths: [path.join(HERE, "node_modules")] }).outputFiles[0].text;
  const page = `<!doctype html><meta charset="utf-8"><body><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`;
  const got = readOut(await dumpDom(findChrome(), { html: page, serve: true, prefix: "me-guest-", virtualTimeBudget: 30000, timeoutMs: 90000, args: ["--window-size=1200,900"] }));
  const R = got.text ? JSON.parse(got.text) : { error: `결과가 없다: ${got.out}` };
  if (R.error) console.log(R.error);
  t("D1 ★ 고른 도구만 넘긴다 · 다시 그려도 고른 것이 남는다 · 하나도 없으면 부르지 않는다", () => { assert.deepEqual(R.keptPick, [true, false]); assert.deepEqual(R.enable, [["enable", { harnesses: ["claude"], accounts: [] }]]); assert.deepEqual(R.enableNone, []); assert.equal(R.noSwitch, true); });
  t("D2 도는 동안 잠기고 한 번만 부른다", () => { assert.equal(R.locked, true); assert.deepEqual(R.once, [["resume"]]); });
  t("D3 ★ 작업이 도는데 끄면 묻는다 · 그만두면 부르지 않고 켜짐 그대로", () => { assert.equal(R.askedOff, true); assert.deepEqual(R.offCancelled, []); assert.equal(R.stillOn, true); assert.deepEqual(R.offYes, [["disable"]]); });
  t("D4 폴더 해제는 그 번호로 · 열리지 않는 폴더는 까닭을 말한다", () => { assert.deepEqual(R.folderOff, [["removeFolder", "bbbbbbbbbbbb"]]); assert.match(R.folderText[0], /읽기만/); assert.match(R.folderText[1], /장치/); });
  t("D4b 도구 설치 · 사내망", () => { assert.deepEqual(R.tool, [["tool", "codex"]]); assert.equal(R.noInstalled, true); assert.deepEqual(R.toolText, ["다시 받기", "설치 중"], "받지 못한 도구를 «사용» 으로 보인다"); assert.deepEqual(R.toolAgain, [["tool", "claude"]]); assert.deepEqual(R.toolSoon, ["설치 예정", true], "한 번도 켜지 않았는데 다시 받으라고 한다"); assert.deepEqual(R.lan, [["setLan", true]]); });
  t("M2 ★ 고르면 앱에 넘기고, 켜져 있으면 다시 켜야 바뀐다고 말한다 · 지금 바꾸기는 도는 작업이 멈춘다고 묻는다 · 옛 앱에는 칸이 없다", () => {
    assert.deepEqual([R.memOld, R.memNoBridge], [false, false]); assert.deepEqual(R.memPick, [["4GB", "6GB", "8GB (기본)", "10GB", "12GB"], "8", false]);
    assert.deepEqual(R.memSet, [[["setMemory", 12]], "12", "지금 바꾸기"]); assert.deepEqual(R.memKept, []); assert.deepEqual(R.memNow, [["setMemory", 12, true]]);
  });
  t("D5 그만둔 동작은 조용히 · 실패는 까닭을 말한다", () => { assert.equal(R.cancelQuiet, true); assert.equal(R.failSaid, true); });
  t("D6 앱이 알려 온 변화로 다시 그린다 · 닫힌 창은 구독을 푼다", () => { assert.equal(R.repaint, "preparing"); assert.equal(R.bar, "40%"); assert.deepEqual(R.unsub, [["off"]]); });
  t("D6b 오픈소스 고지를 새 창으로 연다", () => assert.deepEqual(R.notices, ["https://a.test/NOTICES.txt", "_blank"]));
  t("D7 다리가 없으면 숨는다", () => assert.equal(R.hidden, true));
  const ENABLE = [["enable", { harnesses: ["claude", "codex"], accounts: [] }]];
  t("D8 ★ 먼저 묻기 — 웹 창 없이 앱의 창 하나로 묻는다 · 쓰던 AI 도구가 있는 컴퓨터에도 묻는다", () => {
    assert.equal(R.webWindow, false, "웹 창과 앱 창으로 두 번 묻는다"); assert.deepEqual([R.started, R.startCalls], ["started", ENABLE]); assert.match(R.startSaid, /^준비하고 있어요\. 계속 쓰셔도 돼요\./); assert.deepEqual(R.hasTools, ["started", 1]);
  });
  t("D8b ★ [나중에] — 미루고 어디서 준비하는지 말한다 · 다시 묻지 않는다", () => { assert.deepEqual([R.later, R.laterCalls, R.again], ["later", ENABLE, ["none", 0]]); assert.match(R.laterSaid, /^설정의 내 컴퓨터에서 언제든 준비할 수 있어요\./); });
  t("D8c ★ 창을 보고 있지 않거나 글을 쓰는 중이면 묻지 않고 기다린다", () => { assert.deepEqual([R.notLooking, R.typing], [0, 0]); assert.deepEqual(R.afterTyping, ["started", 1]); });
  t("D8d ★ 곧바로 닫힌 창은 답이 아니다 — 미루지 않고 다시 묻는다 · 그래도 되풀이하지는 않는다", () => { assert.deepEqual(R.glance, ["started", null]); assert.deepEqual(R.glances, ["later", 3]); });
  t("D9 ★ 로그인 직후의 «꺼짐» 으로 정하지 않는다 · 앱이 바쁘면 기다린다 · 끝내 모르거나 못 쓰는 컴퓨터면 묻지 않는다", () => {
    assert.deepEqual([R.earlyOff, R.earlyBusy, R.asksAfter], [0, 0, 1]); assert.deepEqual([R.givesUp, R.cannot], ["none", "none"]);
  });
  t("D9b ★ 묻지 않고 시작한 준비 — 받고 있다고 한 번 알리고 진행을 볼 수 있다 · 앱의 창을 띄우지 않는다 · 사람이 시작한 준비는 알리지 않는다", () => {
    assert.deepEqual(R.quiet.slice(0, 2), ["told", 0]); assert.match(R.quiet[2], /^필요한 파일을 받고 있어요\. 계속 쓰셔도 돼요\.진행 보기/); assert.doesNotMatch(R.quiet[2], /격리|MB|GB/); assert.equal(R.quietOpen, 1); assert.deepEqual(R.quietAgain, ["none", ""]); assert.deepEqual(R.loud, ["none", 0, ""]);
  });
  t("D9d ★ 사람이 할 일이 있으면 무엇을 하면 되는지 말한다 — 다시 시작 · 시작하지 못함", () => {
    assert.match(R.reboot, /^컴퓨터를 다시 시작해 주세요\. 그 전까지 계속 쓰셔도 돼요\./); assert.match(R.notStarted, /^준비를 시작하지 못했어요\. 진행 보기에서 다시 해 주세요\./);
  });
  t("D9c ★ Windows 기능의 승인이 남았으면 그것만 묻는다 · 미루면 다시 묻지 않는다 · 승인이 필요한 것이 늦게 드러나도 묻는다", () => {
    assert.deepEqual(R.platform, ["started", [["platform"]]]); assert.deepEqual(R.platformNo, ["later", [["platform"]], "none", []]); assert.deepEqual(R.lateOff, [0, "", "started", [["platform"]]]);
  });
  t("D10 ★ 연결한 계정의 도구만 미리 고른다(칸 · 먼저 묻기) · 계정을 읽기 전에는 준비 단추가 없다", () => {
    assert.deepEqual(R.waits, [true, false]); assert.deepEqual(R.byAccount, [true, false]);
    const once = [["enable", { harnesses: ["claude"], accounts: ["claude"] }]]; assert.deepEqual([R.enableBy, R.promptBy], [once, once]);
  });
  t("D10b ★ 계정을 읽지 못했으면 전부 골라 두고, 앱에 «없다» 가 아니라 «모른다» 고 넘긴다", () => { assert.deepEqual(R.unread, [true, true]); assert.deepEqual(R.enableUnread, [["enable", { harnesses: ["claude"], accounts: null }]]); });
  t("D11 ★ 준비한 컴퓨터의 앱에 연결한 계정을 알린다 · 앱이 계정을 따라오기 전에는 말하지 않고 기다린다 · 달라졌을 때만 · 옛 앱에는 부르지 않는다", () => {
    assert.deepEqual([R.oldApp, R.beforeReady], [[], []]); assert.deepEqual(R.follow, [["accounts", ["claude"]]]); assert.deepEqual(R.followMore, [["accounts", ["claude", "codex"]]]); assert.deepEqual(R.followSame, []); assert.doesNotMatch(R.followSaid, /약관/, "준비하기 창에서 들은 말을 또 한다");
  });
} else console.log("skip  D — 크롬이 없다");
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
