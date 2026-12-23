#!/usr/bin/env node
// #6015 앱의 브라우저 로그인으로 ChatGPT 를 잇는다(원준 2026-12-09 «지피티 그 방식으로 바꾸자») —
//  규칙은 web/lib/app-ai-login.ts(순수), 칸은 web/ai-login-panel.ts 의 runApp, 줄은 web/v2/onboarding-ai.ts.
//
//  여기서는 ① 규칙(어느 길 · 답 읽기 · 자료 정리용을 받나 · 다리를 어떤 순서로 몇 번 부르나)을 표로,
//  ② 처음 설정 1단계에서 [연결]을 눌렀을 때 화면이 **다리와 서버를 무엇으로 몇 번 부르는지**를 헤드리스 크롬으로 잰다.
//  단언은 부른 기록(다리의 인자 · 서버 경로)과 화면의 상태(줄 · 단계)로 한다. 문구는 사람이 할 일을 적은 몇 줄만 본다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  순수
//   W1  어느 길 — appLogin 이 참 · 다리 있음 · 코드로 고르지 않음일 때만 app / 하나라도 아니면 server(참이 아닌 값 "true" · 1 도 server)
//   B1  다리 읽기 — aiLogin 이 함수가 아니면 null / 있으면 그 객체에 묶어 부른다
//   R1  답 읽기 — ok === true 만 성공 / 객체 아님 · 칸 빠짐 → 실패 / 취소 두 꼴 / 사유는 200자까지
//   H1  자료 정리용을 받나 — 필요(참) · 그 AI 가 아직 없음 또는 깨짐일 때만 / 못 읽음 · 줄 없음 → 아니다
//   F1  내 세션용만(withHeadless 거짓) → 다리 1번 {codex, login} · 현황을 읽지 않는다
//   F2  ★ 자료 정리용이 필요 → headless 먼저, 그다음 login(순서) · 걸음 알림 (1/2) · (2/2)
//   F3  필요 없음 · 이미 있음 · 현황을 못 읽음(던짐) → login 1번
//   F4  ★ 자료 정리용에서 취소 → 거기서 끝(login 을 부르지 않는다)
//   F5  자료 정리용에서 «넘겨받지 않음» → unsupported(login 을 부르지 않는다) / login 에서도 같다
//   F6  ★ 자료 정리용이 저장에서만 실패(upload) → login 은 그대로 받고 done(headless: failed)
//   F7  자료 정리용이 그 밖의 이유로 실패(도구 없음 · 시간 초과 · 끝내지 않음) → 거기서 끝 · 그 사유
//   F8  login 실패 → 그 사유 / 사유가 비면 기본 문장
//   F9  ★ 새로 들인 값이 비었을 때 — 다리가 던짐 · 답이 객체가 아님 → 던지지 않고 실패
//   F10 화면이 사라졌다 — 시작 전이면 0번 · 자료 정리용 뒤면 login 을 부르지 않는다
//   F11 다리에 넘기는 값은 두 칸(harness · purpose)뿐
//   P1  진행 알림 읽기 — { step, text } 꼴만
//  화면(크롬)
//   D1  ★ 앱 + appLogin → ChatGPT [연결] → 2걸음 안내 · 다리 {codex, headless} 1번 · 서버 로그인 시작 0번 · 코드 칸 없음 · [코드로 로그인] 있음
//   D2  ★ 첫 허용이 끝나면 다리 {codex, login} · 아직 1단계 · 줄은 아직 연결 전
//   D3  ★ 둘째가 끝나면 줄이 연결됨 → 잠깐 뒤 2단계
//   D4  실패(도구 없음) → 칸 유지 · 사유가 보인다 · login 은 안 부름 · [다시 시도] 가 다시 부른다
//   D5  취소 → 칸 유지 · «취소했어요.» 한 줄 · 알림(토스트) 없음 · 기기 코드로 넘어가지 않는다
//   D6  ★ [코드로 로그인] → 다리 취소 1번 · 서버 로그인 시작(codex) · 코드가 보인다
//   D7  ★ 다리가 «넘겨받지 않음» → 스스로 서버 로그인으로(시작 1번)
//   D8  appLogin 이 없는 서버 · aiLogin 이 없는 앱 → 종전 길(서버 시작 · 다리 0번)
//   D9  Claude 는 앱 안에서도 종전 길
//   D10 진행 알림 — 설치는 막대 하나 · 알림이 없어도 조금씩 찬다(#6205) · 브라우저를 띄운 뒤 잠깐 지나면 [브라우저 다시 열기] → 다리 다시 열기 1번
//   D11 자료 정리용이 필요 없는 서버 → 다리 {codex, login} 1번 · «두 번» 말 없음
//   D12 ★ [다시 시도] 로 밀린 앞 로그인의 늦은 답(실패 사유)은 칸에 칠하지 않는다
//   D14 도는 중의 [다시 시도] 는 앱에 취소를 먼저 보내고 새 로그인을 부른다(앞 브라우저 탭에서 끝낸 결과가 버려지지 않게)
//  (#6173 윈도우 피드백 2026-12-13)
//   O5  ★ 처음 설정 — [연결] 뒤에도 AI 걸음에 머문다(파일로 넘어가지 않는다) · 말풍선이 진행(준비 · 설치 % · 브라우저 로그인 1/2)을 말하고 단추는 [다음으로]
//   O6  ★ 로그인이 사람을 기다리는데 앱으로 돌아오면(창 focus) 그 AI 줄만 밝고 로그인 걸음에 고리 · 다음 로그인 준비로 넘어가면 걷힌다 · 줄 밖을 누르면 걷힌다
//   O7  ★ 둘째 로그인(2/2) — «열어 둔 창으로 돌아가 한 번 더» 안내 판 하나(#6205 빨간 띠 아님)가 단추 위에 하나만(검은 같은 말 0) · 걸음 제목 크기
//   O8  ★ 연결이 끝나면 저절로 2 파일로 · [다음으로] 를 누르면 «연결은 뒤에서 계속돼요» 를 말하며 넘어간다
//  (#6220 상민 2026-12-14 «가져오기에서 클로드 누르면 그때 클로드코드 깔게») 연결할 때 도구만 까는 길 — 규칙은 lib/app-ai-login.ts 의 aiTool 절, 칸은 runTool
//   TB1 다리 읽기 · TR1 어느 길(claude · 다리 · 건너뜀) · TF1 답 읽기(ready · 취소 · 실패 · 던짐) · TF2 떠난 화면은 부르지 않는다 · 넘기는 값 한 칸
//   CL1 ★ 이미 있음 → 다리 1번 뒤에야 서버 로그인 · CL2 ★ 설치 막대 · Windows 안내 → 서버 로그인 · CL3 ★ 취소 · [다시 시도]
//   CL4 ★ 실패 · [설치 없이 로그인] · CL5(=D9) 구 앱은 종전 · CL6 브라우저는 종전 · CL7 ChatGPT 는 aiTool 을 안 부른다 · CL9 밀린 앞 답
//   CL10 까는 중 [설치 없이 로그인] → 서버 로그인 1번 · 늦은 설치 답이 다시 시작하지 않는다 · ([다시 시도] 는 끝난 뒤에만 — CL1 · CL2 · CL3 · CL4)
//  크롬이 없는 면에서는 화면 행(D)을 건너뛴다 — 순수 행은 늘 돈다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { CONNECT_CSS, livelyNames } from "./app-ui-load.mjs";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const HERE = path.resolve(import.meta.dirname, "..");
const ROOT = process.env.SRC_ROOT || HERE;
const out = mkdtempSync(path.join(tmpdir(), "app-ai-login-"));
execFileSync(path.join(HERE, "node_modules/typescript/bin/tsc"),
  [path.join(ROOT, "web/lib/app-ai-login.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const { appLoginRoute, readAppLoginBridge, readAppLoginReply, headlessWanted, runAppAiLogin, readAppLoginProgress, APP_LOGIN_STEP } = await import(path.join(out, "app-ai-login.js"));
const { APP_TOOL_KEYS, readAppToolBridge, appToolRoute, runAppTool } = await import(path.join(out, "app-ai-login.js"));   // #6220
const { APP_PC_KEYS, readAppPcBridge, appPcRoute } = await import(path.join(out, "app-ai-login.js"));   // #6237

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

// ── 순수 ────────────────────────────────────────────────────────────────────
await t("W1 어느 길 — 세 조건이 다 맞을 때만 app", () => {
  const B = { aiLogin() {} };
  assert.equal(appLoginRoute({ appLogin: true, bridge: B, forced: false }), "app");
  for (const appLogin of [false, undefined, null, "true", 1, {}, []]) assert.equal(appLoginRoute({ appLogin, bridge: B, forced: false }), "server", `appLogin=${JSON.stringify(appLogin)}`);
  for (const bridge of [null, undefined, 0, ""]) assert.equal(appLoginRoute({ appLogin: true, bridge, forced: false }), "server");
  assert.equal(appLoginRoute({ appLogin: true, bridge: B, forced: true }), "server", "코드로 고른 뒤에도 앱 길로 간다");
});

await t("B1 다리 읽기 — aiLogin 이 함수가 아니면 null, 있으면 그 객체에 묶어 부른다", async () => {
  for (const c of [null, undefined, "x", 1, {}, { aiLogin: "fn" }, { state() {} }]) assert.equal(readAppLoginBridge(c), null, JSON.stringify(c));
  const computer = { tag: "bridge", seen: [], aiLogin(o) { this.seen.push(["login", this.tag, o]); return Promise.resolve({ ok: true }); }, aiLoginCancel() { this.seen.push(["cancel", this.tag]); return Promise.resolve({ ok: true }); } };
  const b = readAppLoginBridge(computer);
  await b.aiLogin({ harness: "codex", purpose: "login" });
  await b.aiLoginCancel();
  assert.deepEqual(computer.seen, [["login", "bridge", { harness: "codex", purpose: "login" }], ["cancel", "bridge"]], "떼어 낸 함수가 제 객체를 잃었다");
  assert.equal(b.aiLoginReopen, undefined, "없는 함수를 만들어 냈다");
  assert.equal(b.onProgress, undefined);
});

await t("R1 답 읽기 — ok === true 만 성공, 취소 두 꼴, 사유는 200자까지", () => {
  assert.deepEqual(readAppLoginReply({ ok: true, auth: "secret", token: "x" }), { ok: true }, "답의 다른 칸을 실었다");
  for (const raw of [null, undefined, "ok", 1, [], [{ ok: true }], {}, { ok: "true" }, { ok: 1 }]) {
    const r = readAppLoginReply(raw);
    assert.equal(r.ok, false, `성공으로 읽었다: ${JSON.stringify(raw)}`);
    assert.equal(r.cancelled, false);
  }
  assert.equal(readAppLoginReply({ ok: false, cancelled: true, error: "취소했습니다." }).cancelled, true);
  assert.equal(readAppLoginReply({ ok: false, reason: "cancelled" }).cancelled, true);
  assert.equal(readAppLoginReply({ ok: false, cancelled: "yes", reason: "failed" }).cancelled, false, "참이 아닌 값을 취소로 읽었다");
  const long = readAppLoginReply({ ok: false, reason: "upload", error: "가".repeat(500) });
  assert.equal(long.error.length, 200); assert.equal(long.reason, "upload");
  assert.equal(readAppLoginReply({ ok: false, error: { m: 1 } }).error, "");
  assert.equal(readAppLoginReply({ ok: false, reason: 12 }).reason, "failed");
});

await t("H1 자료 정리용을 받나 — 필요하고 아직 없거나 깨졌을 때만", () => {
  const st = (needed, row) => ({ needed, harnesses: [{ key: "claude", connected: true }, ...(row ? [{ key: "codex", ...row }] : [])] });
  assert.equal(headlessWanted(st(true, { connected: false }), "codex"), true);
  assert.equal(headlessWanted(st(true, {}), "codex"), true, "connected 칸이 빠진 줄");
  assert.equal(headlessWanted(st(true, { connected: true, failure: "만료됨" }), "codex"), true, "깨진 자격을 있는 것으로 읽었다");
  assert.equal(headlessWanted(st(true, { connected: true }), "codex"), false);
  assert.equal(headlessWanted(st(true, { connected: true, failure: null }), "codex"), false);
  assert.equal(headlessWanted(st(true, { connected: "yes" }), "codex"), true, "참이 아닌 값을 연결됨으로 읽었다");
  assert.equal(headlessWanted(st(false, { connected: false }), "codex"), false, "필요 없는 서버에서 받는다");
  assert.equal(headlessWanted(st("true", { connected: false }), "codex"), false);
  assert.equal(headlessWanted(st(true, null), "codex"), false, "그 AI 줄이 없는데 받는다");
  assert.equal(headlessWanted(st(true, { connected: false, needed: false }), "codex"), false, "★ (#5999) 서버가 이 사람에게 필요 없다고 했는데 한 번 더 로그인시킨다");
  assert.equal(headlessWanted(st(true, { connected: false, needed: true }), "codex"), true);
  for (const raw of [null, undefined, "x", [], {}, { needed: true }, { needed: true, harnesses: "codex" }, { needed: true, harnesses: [null, "codex", 3] }]) assert.equal(headlessWanted(raw, "codex"), false, JSON.stringify(raw));
});

/** 가짜 다리 — 부른 기록을 남기고, 용도별로 정한 답을 준다(함수면 불러서). */
function fake({ replies = {}, headless = { needed: true, harnesses: [{ key: "codex", connected: false }] }, headlessThrows = false } = {}) {
  const w = { calls: [], stages: [], reads: 0 };
  w.bridge = { aiLogin: async (o) => { w.calls.push(o); const r = replies[o.purpose]; if (typeof r === "function") return r(w); return r === undefined ? { ok: true } : r; } };
  w.run = (over = {}) => runAppAiLogin({
    key: "codex", bridge: w.bridge, withHeadless: true,
    readHeadless: async () => { w.reads++; if (headlessThrows) throw new Error("502"); return headless; },
    onStage: (s) => w.stages.push([s.purpose, s.index, s.total]), ...over,
  });
  return w;
}
const purposes = (w) => w.calls.map((c) => c.purpose);

await t("F1 내 세션용만 — 다리 1번 {codex, login}, 현황을 읽지 않는다", async () => {
  const w = fake();
  assert.deepEqual(await w.run({ withHeadless: false }), { state: "done", headless: "skipped" });
  assert.deepEqual(w.calls, [{ harness: "codex", purpose: "login" }]);
  assert.equal(w.reads, 0, "받지도 않을 자료 정리 현황을 읽었다");
  assert.deepEqual(w.stages, [["login", 1, 1]]);
});

await t("F2 ★ 자료 정리용이 필요 — headless 먼저, 그다음 login", async () => {
  const w = fake();
  assert.deepEqual(await w.run(), { state: "done", headless: "done" });
  assert.deepEqual(purposes(w), ["headless", "login"], "순서가 틀렸다(줄이 먼저 연결됨이 되면 화면이 중간에 넘어간다)");
  assert.deepEqual(w.stages, [["headless", 1, 2], ["login", 2, 2]]);
  assert.equal(w.reads, 1);
});

await t("F3 필요 없음 · 이미 있음 · 현황을 못 읽음 → login 1번", async () => {
  for (const o of [
    { headless: { needed: false, harnesses: [{ key: "codex", connected: false }] } },
    { headless: { needed: true, harnesses: [{ key: "codex", connected: true }] } },
    { headless: null },
    { headlessThrows: true },
  ]) {
    const w = fake(o);
    assert.deepEqual(await w.run(), { state: "done", headless: "skipped" }, JSON.stringify(o));
    assert.deepEqual(purposes(w), ["login"], JSON.stringify(o));
    assert.deepEqual(w.stages, [["login", 1, 1]]);
  }
});

await t("F4 ★ 자료 정리용에서 취소 → 거기서 끝, login 을 부르지 않는다", async () => {
  for (const reply of [{ ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." }, { ok: false, reason: "cancelled" }, { ok: false, cancelled: true }]) {
    const w = fake({ replies: { headless: reply } });
    assert.deepEqual(await w.run(), { state: "cancelled" });
    assert.deepEqual(purposes(w), ["headless"], "취소했는데 브라우저를 한 번 더 연다");
  }
  const w = fake({ replies: { login: { ok: false, reason: "cancelled", cancelled: true } } });
  assert.deepEqual(await w.run(), { state: "cancelled" });
});

await t("F5 넘겨받지 않는 서버 → unsupported", async () => {
  const a = fake({ replies: { headless: { ok: false, reason: "unsupported", error: "이 워크스페이스는 코드로 로그인해야 합니다." } } });
  assert.deepEqual(await a.run(), { state: "unsupported" });
  assert.deepEqual(purposes(a), ["headless"]);
  const b = fake({ replies: { login: { ok: false, reason: "unsupported" } } });
  assert.deepEqual(await b.run({ withHeadless: false }), { state: "unsupported" });
});

await t("F6 ★ 자료 정리용이 저장에서만 실패 → login 은 그대로, done(headless: failed)", async () => {
  const w = fake({ replies: { headless: { ok: false, reason: "upload", error: "자격을 저장하지 못했어요" } } });
  assert.deepEqual(await w.run(), { state: "done", headless: "failed" });
  assert.deepEqual(purposes(w), ["headless", "login"]);
});

await t("F7 자료 정리용이 그 밖의 이유로 실패 → 거기서 끝, 그 사유", async () => {
  for (const reason of ["no-tool", "timeout", "failed", "busy", "target", "input", "something-new"]) {
    const w = fake({ replies: { headless: { ok: false, reason, error: `사유-${reason}` } } });
    assert.deepEqual(await w.run(), { state: "failed", error: `사유-${reason}` });
    assert.deepEqual(purposes(w), ["headless"], `${reason}: 실패했는데 브라우저를 한 번 더 연다`);
  }
});

await t("F8 login 실패 → 그 사유, 사유가 비면 기본 문장", async () => {
  const a = fake({ replies: { login: { ok: false, reason: "upload", error: "서버에 연결하지 못했습니다." } } });
  assert.deepEqual(await a.run({ withHeadless: false }), { state: "failed", error: "서버에 연결하지 못했습니다." });
  const b = fake({ replies: { login: { ok: false } } });
  const out = await b.run({ withHeadless: false });
  assert.equal(out.state, "failed");
  assert.ok(typeof out.error === "string" && out.error.length > 0, "빈 사유를 그대로 돌려줬다");
});

await t("F9 ★ 다리가 던지거나 답이 객체가 아니면 — 던지지 않고 실패", async () => {
  for (const bad of [() => { throw new Error("이 화면은 그 동작을 요청할 수 없습니다."); }, () => undefined, () => null, () => "ok", () => [], () => 1]) {
    const w = fake({ replies: { login: bad } });
    const out = await w.run({ withHeadless: false });
    assert.equal(out.state, "failed");
    assert.ok(out.error.length > 0);
  }
  //  걸음 알림 · 살아 있나 함수가 없어도 돈다.
  const w = fake();
  assert.deepEqual(await runAppAiLogin({ key: "codex", bridge: w.bridge, withHeadless: false, readHeadless: async () => null }), { state: "done", headless: "skipped" });
});

await t("F10 화면이 사라졌다 — 시작 전이면 0번, 자료 정리용 뒤면 login 을 부르지 않는다", async () => {
  const a = fake();
  assert.deepEqual(await a.run({ alive: () => false }), { state: "cancelled" });
  assert.deepEqual(a.calls, []);
  let live = true;
  const b = fake({ replies: { headless: () => { live = false; return { ok: true }; } } });
  assert.deepEqual(await b.run({ alive: () => live }), { state: "cancelled" });
  assert.deepEqual(purposes(b), ["headless"], "떠난 화면이 브라우저를 한 번 더 연다");
});

await t("F11 다리에 넘기는 값은 두 칸뿐", async () => {
  const w = fake();
  await w.run();
  for (const c of w.calls) assert.deepEqual(Object.keys(c).sort(), ["harness", "purpose"]);
  assert.ok(w.calls.every((c) => c.harness === "codex"));
});

await t("P1 진행 알림 읽기 — { step, text } 꼴만", () => {
  assert.deepEqual(readAppLoginProgress({ step: "install:codex", text: "Codex 설치 — 진행 중" }), { step: "install:codex", text: "Codex 설치 — 진행 중" });
  assert.equal(readAppLoginProgress({ step: "x", text: "가".repeat(300) }).text.length, 200);
  for (const raw of [null, "x", [], {}, { step: "x" }, { text: "x" }, { step: 1, text: "x" }, { step: "x", text: "  " }]) assert.equal(readAppLoginProgress(raw), null, JSON.stringify(raw));
  assert.equal(APP_LOGIN_STEP, "ai-login");
});

// ── #6220 연결할 때 도구만 까는 길(aiTool) — 순수 ─────────────────────────────────────────
//  상민 2026-12-14 «디폴트로 하네스 그냥 깔지말고, 가져오기에서 클로드 누르면 그때 클로드코드 깔게».
//   TB1 다리 읽기 — aiTool 이 함수가 아니면 null / 있으면 그 객체에 묶어 부른다 · onProgress 는 있으면만
//   TR1 어느 길 — 표의 AI(claude) · 다리 있음 · 건너뛰지 않음일 때만 ensure / codex · 다리 없음 · 건너뜀 → none
//   TF1 답 읽기 — ok === true 만 ready(installed 는 참일 때만 참) / 취소 두 꼴 / 실패 사유 · 비면 기본 글 / 던짐 · 객체 아님 → failed
//   TF2 화면이 사라졌으면 부르지 않는다 · 다리에 넘기는 값은 한 칸(harness)
await t("TB1 다리 읽기 — aiTool 이 함수가 아니면 null, 있으면 그 객체에 묶어 부른다", async () => {
  for (const c of [null, undefined, "x", 1, {}, { aiTool: "fn" }, { aiLogin() {} }]) assert.equal(readAppToolBridge(c), null, JSON.stringify(c));
  const computer = { tag: "bridge", seen: [], aiTool(o) { this.seen.push([this.tag, o]); return Promise.resolve({ ok: true }); } };
  const b = readAppToolBridge(computer);
  await b.aiTool({ harness: "claude" });
  assert.deepEqual(computer.seen, [["bridge", { harness: "claude" }]], "떼어 낸 함수가 제 객체를 잃었다");
  assert.equal(b.onProgress, undefined, "없는 함수를 만들어 냈다");
  const withProg = readAppToolBridge({ aiTool() {}, onProgress() { return () => {}; } });
  assert.equal(typeof withProg.onProgress, "function");
});
await t("TR1 어느 길 — 표의 AI · 다리 있음 · 건너뛰지 않음일 때만 ensure", () => {
  const B = { aiTool() {} };
  assert.deepEqual([...APP_TOOL_KEYS], ["claude"]);
  assert.equal(appToolRoute({ key: "claude", bridge: B }), "ensure");
  assert.equal(appToolRoute({ key: "claude", bridge: B, skipped: false }), "ensure");
  for (const key of ["codex", "grok", "cursor", "Claude", "", "claude "]) assert.equal(appToolRoute({ key, bridge: B }), "none", key);
  for (const bridge of [null, undefined, 0, ""]) assert.equal(appToolRoute({ key: "claude", bridge }), "none");
  assert.equal(appToolRoute({ key: "claude", bridge: B, skipped: true }), "none", "«설치 없이 로그인» 을 골랐는데 또 도구를 청한다");
});
//  (#6237) 이 PC 에 로그인하는 다리 — 내 세션용(login)은 이 PC 로그인, 자료 정리용(headless)은 종전 올리는 로그인.
await t("PB1 다리 읽기 — aiPcLogin 이 함수가 아니면 null · login 은 aiPcLogin(AI id 한 칸) · headless 는 aiLogin · aiLogin 이 없으면 unsupported", async () => {
  for (const c of [null, undefined, "x", 1, {}, { aiPcLogin: "fn" }, { aiLogin() {} }, { aiTool() {} }]) assert.equal(readAppPcBridge(c), null, JSON.stringify(c));
  const computer = { tag: "bridge", seen: [],
    aiPcLogin(o) { this.seen.push([this.tag, "pc", o]); return Promise.resolve({ ok: true, already: false }); },
    aiLogin(o) { this.seen.push([this.tag, "up", o]); return Promise.resolve({ ok: true }); },
    aiLoginCancel() { this.seen.push([this.tag, "cancel"]); return Promise.resolve({ ok: true }); } };
  const b = readAppPcBridge(computer);
  await b.aiLogin({ harness: "codex", purpose: "login" });
  await b.aiLogin({ harness: "codex", purpose: "headless" });
  await b.aiLoginCancel();
  assert.deepEqual(computer.seen, [["bridge", "pc", { harness: "codex" }], ["bridge", "up", { harness: "codex", purpose: "headless" }], ["bridge", "cancel"]],
    "★ 내 세션용이 이 PC 로그인으로 가지 않았거나 · 넘기는 값이 AI id 한 칸이 아니다");
  assert.equal(b.aiLoginReopen, undefined, "없는 함수를 만들어 냈다");
  const only = readAppPcBridge({ aiPcLogin: () => Promise.resolve({ ok: true }) });
  const r = await only.aiLogin({ harness: "codex", purpose: "headless" });
  assert.equal(r.ok, false); assert.equal(r.reason, "unsupported");
});
await t("PR1 어느 길 — 표의 AI(claude · codex) · 다리 있음 · 중앙 로그인 자리 아님 · 중앙을 고르지 않음일 때만 pc", () => {
  const B = { aiPcLogin() {} };
  assert.deepEqual([...APP_PC_KEYS], ["claude", "codex"]);
  for (const key of ["claude", "codex"]) assert.equal(appPcRoute({ key, bridge: B }), "pc", key);
  for (const key of ["grok", "cursor", "Claude", "", "codex "]) assert.equal(appPcRoute({ key, bridge: B }), "other", key);
  for (const bridge of [null, undefined, 0, ""]) assert.equal(appPcRoute({ key: "claude", bridge }), "other");
  assert.equal(appPcRoute({ key: "claude", bridge: B, central: true }), "other", "★ 중앙 로그인 자리에서 이 PC 에 로그인한다");
  assert.equal(appPcRoute({ key: "claude", bridge: B, forced: true }), "other", "[중앙 컴퓨터에 로그인] 을 골랐는데 또 이 PC 로그인");
});
await t("TF1 답 읽기 — ok === true 만 ready, 취소 두 꼴, 실패 사유(비면 기본 글), 던짐 · 객체 아님은 실패", async () => {
  const run = (reply) => runAppTool({ key: "claude", bridge: { aiTool: async () => (typeof reply === "function" ? reply() : reply) } });
  assert.deepEqual(await run({ ok: true, installed: false }), { state: "ready", installed: false });
  assert.deepEqual(await run({ ok: true, installed: true }), { state: "ready", installed: true });
  assert.deepEqual(await run({ ok: true, installed: "yes" }), { state: "ready", installed: false }, "참이 아닌 값을 «깔았다» 로 읽었다");
  assert.deepEqual(await run({ ok: true, bin: "/x/claude" }), { state: "ready", installed: false }, "답의 다른 칸을 실었다");
  assert.deepEqual(await run({ ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." }), { state: "cancelled" });
  assert.deepEqual(await run({ ok: false, reason: "cancelled" }), { state: "cancelled" });
  assert.deepEqual(await run({ ok: false, reason: "no-tool", error: "Claude Code를 설치했지만 찾지 못했습니다." }), { state: "failed", error: "Claude Code를 설치했지만 찾지 못했습니다." });
  for (const bad of [{ ok: false }, { ok: "true" }, { ok: 1 }, null, undefined, "ok", [], () => { throw new Error("이 화면은 그 동작을 요청할 수 없습니다."); }]) {
    const r = await run(bad);
    assert.equal(r.state, "failed", `준비됐다고 읽었다: ${String(bad)}`);
    assert.ok(typeof r.error === "string" && r.error.length > 0, "빈 사유");
  }
});
await t("TF2 화면이 사라졌으면 부르지 않는다 · 다리에 넘기는 값은 harness 한 칸", async () => {
  const seen = [];
  const bridge = { aiTool: async (o) => { seen.push(o); return { ok: true }; } };
  assert.deepEqual(await runAppTool({ key: "claude", bridge, alive: () => false }), { state: "cancelled" });
  assert.deepEqual(seen, [], "떠난 화면이 설치를 청했다");
  await runAppTool({ key: "claude", bridge, alive: () => true });
  assert.deepEqual(seen, [{ harness: "claude" }]);
});

// ── 화면(크롬) ───────────────────────────────────────────────────────────────
const chrome = findChrome();
if (!chrome) {
  console.log("skip  크롬을 못 찾아 화면 행(D)을 건너뜁니다(CHROME_BIN 으로 지정)");
} else {
  const CSS = ["01-base.css", "03-components.css", "06-learn.css", "41-onboarding.css", CONNECT_CSS].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
  const bundle = buildSync({
    stdin: { contents: "import * as H from './apps/builtin/connect/ui/app.ts'; export { mountAiList } from './web/v2/onboarding-ai.ts'; export const renderConnectHub = H.renderConnectHub, resetHubRun = H.resetHubRun; export { state } from './web/core.ts';", resolveDir: ROOT, loader: "ts" },
    bundle: true, format: "iife", globalName: "HUB", alias: livelyNames(ROOT), write: false, platform: "browser", target: "es2020", logLevel: "silent",
  }).outputFiles[0].text;

  async function PAGE_MAIN() {
    const R = { errors: [] };
    window.addEventListener("error", (e) => R.errors.push(String(e.message || e)));
    window.addEventListener("unhandledrejection", (e) => R.errors.push("rej: " + String(e.reason && e.reason.message || e.reason)));
    const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
    const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json" } });
    const srv = { codex: false, starts: [], appLogin: true, hlNeeded: true };
    window.fetch = async (url, init) => {
      const u = new URL(String(url), location.href); const p = u.pathname; const post = !!(init && init.method === "POST");
      let body = {}; if (post) { try { body = JSON.parse(String(init.body || "{}")); } catch (_) { /* 빈 몸 */ } }
      if (p === "/api/ui/me/ai-accounts") return J({ accounts: [
        { key: "claude", label: "Claude Code", scope: "member", installed: true, loggedIn: false, how: "file", ...(srv.claudePc ? { pc: { loggedIn: true, node: "MacBook-Pro" } } : {}) },
        { key: "codex", label: "Codex", scope: "member", installed: true, loggedIn: srv.codex, how: "file", ...(srv.appLogin ? { appLogin: true } : {}) },
      ], devices: [{ id: "testpc", name: "MacBook-Pro", online: true, harnesses: ["claude", "codex"], logins: { claude: !!srv.claudePc, codex: !!srv.codexPc } }] });
      if (p === "/api/ui/me/ai-login/prepare") return J({ ok: true, state: "none" });
      if (p === "/api/ui/me/ai-login/start") { srv.starts.push(String(body.harness || "")); return J({ ok: true }); }
      if (p === "/api/ui/me/ai-login/state") {
        const h = u.searchParams.get("harness");
        if (h === "codex") return J({ loggedIn: srv.codex, url: "https://auth.openai.com/codex/device", code: "GTMY-691A5", step: "open-url" });
        return J({ loggedIn: false, url: "https://claude.ai/oauth/authorize?code=true", needsPaste: true, step: "paste-code" });
      }
      //  (#6324) codexSeat — 앱이 자료 정리용 로그인을 올렸다(서버가 그 자격을 저장했다) → 그 AI 는 승인됨.
      if (p === "/api/ui/me/headless") return J({ needed: srv.hlNeeded, harnesses: [{ key: "claude", label: "Claude Code", connected: false }, { key: "codex", label: "Codex", connected: srv.codexSeat === true }] });
      if (p === "/api/ui/org/connect-status") return J({ prereq: { vault_ready: true, callback_url: null }, can_collect: true, gateway_url: null, apps: [] });
      if (p === "/api/ui/repos") return J({ repos: [] });
      if (p === "/api/ui/me/welcome") return J({ done: false, progress: null });
      return J({ ok: true });
    };
    window.confirm = () => true; window.alert = () => {}; window.open = () => null;
    localStorage.setItem("lively_ui_token", "t");

    //  가짜 앱 다리 — 부른 기록을 남기고, aiLogin 의 답은 시험이 쥐고 있다가 준다.
    let br = null;
    const bridge = ({ withAiLogin = true, withAiTool = false, withPc = false } = {}) => {
      br = { calls: [], pending: [], cancels: 0, reopens: 0, progress: null, events: [], toolCalls: [], toolPending: [], pcCalls: [], pcPending: [] };
      const computer = {
        state: async () => ({ tools: [], node: {id:"testpc", connected:true}, gatewayUrl: location.origin }),
        onChange: () => () => {},
        onProgress: (cb) => { br.progress = cb; return () => { br.progress = null; }; },
        aiLoginCancel: async () => { br.cancels++; br.events.push("cancel"); return { ok: true }; },
        aiLoginReopen: async () => { br.reopens++; return { ok: true }; },
      };
      if (withAiLogin) computer.aiLogin = (o) => { br.calls.push(o); br.events.push("aiLogin"); return new Promise((res) => br.pending.push(res)); };
      //  (#6220) 연결할 때 도구만 까는 다리 — 답은 시험이 쥐고 있다가 준다(toolAnswer).
      if (withAiTool) computer.aiTool = (o) => { br.toolCalls.push(o); br.events.push("aiTool"); return new Promise((res) => br.toolPending.push(res)); };
      //  (#6237) 이 PC 에 로그인하는 다리 — 답은 시험이 쥐고 있다가 준다(pcAnswer).
      if (withPc) computer.aiPcLogin = (o) => { br.pcCalls.push(o); br.events.push("aiPcLogin"); return new Promise((res) => br.pcPending.push(res)); };
      window.livelyDesktop = { computer };
    };
    const answer = (v) => { const f = br.pending.shift(); if (f) f(v); };
    const toolAnswer = (v) => { const f = br.toolPending.shift(); if (f) f(v); };
    const pcAnswer = (v) => { const f = br.pcPending.shift(); if (f) f(v); };

    const HUB = (new Function(document.getElementById("src").textContent + "\n;return HUB;"))();
    HUB.state.me = { email: "me@example.test", display_name: "김하나", first_run: true, welcome_pending: true, scopes: ["read", "write"], workspace: { kind: "team", hub_url: "https://app.example.test" } };
    let cur = null; let host = null; let deviceHub = false;
    const mount = async () => {
      if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } } if (host) host.remove();
      if (HUB.resetHubRun) HUB.resetHubRun();
      document.getElementById("toasts").replaceChildren();
      srv.codex = false; srv.starts = []; srv.claudePc = false; srv.codexPc = false; srv.codexSeat = false;
      location.hash = "#/welcome"; await sleep(10);
      host = document.createElement("div"); document.getElementById("root").append(host);
      if (deviceHub) cur = HUB.renderConnectHub(host, { mode: "onboarding", pane: null, drive: null, onDone: () => {} });
      else {
        // Legacy installer/auth primitives remain exercised independently of device routing.
        // Device routing, online/ownership and placement are covered by import-device-ai-runtime.
        host.innerHTML = '<div class="cnh"><section class="cnh-panel" data-sec="ai"><span class="cnh-chip-need">먼저</span><div class="ob-root cnh-ai"><div class="ob-opt-cards ob-ai" id="cnhAiList"></div></div></section></div>';
        HUB.mountAiList(host.querySelector('#cnhAiList'), { esc: s=>String(s), noneText: '', alive:()=>host.isConnected,
          onRows: ready=>{ host.querySelector('.cnh-chip-need').hidden=ready; },onEmpty(){} });
        cur = { destroy(){} };
      }
      for (let i = 0; i < 80; i++) { if (host.querySelector("#cnhAiList .ob-ai-go, #cnhAiList .ob-ai-ok")) break; await sleep(25); }
      await sleep(100);
    };
    const q = (s) => host.querySelector(s);
    //  (#6065) 가져오기는 한 페이지다 — 단계 대신 «AI 칸이 보이나 · 먼저 표시가 있나» 를 본다. 연결해도 화면이 다른 곳으로 넘어가지 않는다.
    const stage = () => { const p = q('.cnh-panel[data-sec="ai"]'); return p && p.getClientRects().length ? (p.querySelector(".cnh-chip-need") && !p.querySelector(".cnh-chip-need").hidden ? "ai" : "ai-ok") : null; };
    const item = (re) => Array.from(host.querySelectorAll("#cnhAiList .ob-ai-item")).find((x) => !x.closest("[hidden]") && re.test(x.querySelector(".ob-oc-t") ? x.querySelector(".ob-oc-t").textContent : ""));
    const shown = (n) => !!n && !n.hidden && n.getClientRects().length > 0;
    const view = (it) => {
      const g = it && it.querySelector(".aiacct-login");
      return {
        steps: g ? Array.from(g.querySelectorAll(".ob-gs")).map((s) => (s.querySelector(".ob-gs-t") || s).textContent.trim()) : [],
        states: g ? Array.from(g.querySelectorAll(".ob-gs")).map((s) => s.dataset.state || "") : [],
        win: g && shown(g.querySelector(".ob-gs-win")) ? g.querySelector(".ob-gs-win").textContent.trim() : null,
        text: g ? g.innerText.replace(/\s+/g, " ") : "",
        note: g && g.querySelector(".aiacct-note") ? g.querySelector(".aiacct-note").textContent.trim() : "",
        code: shown(g && g.querySelector(".aiacct-coderow")) ? g.querySelector(".aiacct-code").textContent.trim() : null,
        toCode: shown(g && g.querySelector(".aiacct-code-login")),
        reopen: shown(g && g.querySelector(".ob-gs-reopen")),
        wait: g && shown(g.querySelector(".ob-gs-wait:not(.ob-gs-twice)")) ? g.querySelector(".ob-gs-wait:not(.ob-gs-twice)").textContent.trim() : null,
        panel: !!g,
        //  (#6324) 로그인 뒤 같은 칸에서 잇는 둘째 걸음의 머리 줄(마친 것 + 남은 것).
        next: g && g.querySelector(".aiacct-next") ? g.querySelector(".aiacct-next").textContent.trim() : null,
        //  (#6173) 로그인 걸음(2번)의 검은 기다리는 말 — 둘째 로그인에서는 빨간 한 줄만 남아야 한다.
        loginWait: g && shown(g.querySelector('.ob-gs[data-step="2"] .ob-gs-wait:not(.ob-gs-twice)')) ? g.querySelector('.ob-gs[data-step="2"] .ob-gs-wait:not(.ob-gs-twice)').textContent.trim() : null,
        //  설치 막대(#6065) — 설치 도구의 걸음 글 · 글줄은 비추지 않고 막대 하나만
        inst: g && shown(g.querySelector(".ob-gs-inst")) ? { t: g.querySelector(".ob-gs-inst-t > span").textContent.trim(), p: (g.querySelector(".ob-gs-inst-p") || {}).textContent || "", w: g.querySelector(".ob-gs-bar i").style.width } : null,
        //  허용을 두 번 요청한다는 말 · 끝나지 않은 사유 — 글과 보이는 모습(색 · 크기).
        twice: shown(g && g.querySelector(".ob-gs-twice")) ? (() => { const x = g.querySelector(".ob-gs-twice"), cs = getComputedStyle(x);
          return { text: x.textContent.trim(), color: cs.color, bg: cs.backgroundColor, bl: cs.borderLeftWidth, br: cs.borderRightWidth, icon: !!x.querySelector(".ob-gs-note-i svg") }; })() : null,
        fail: shown(g && g.querySelector(".ob-gs-fail")) ? { text: g.querySelector(".ob-gs-fail").textContent.trim(), color: getComputedStyle(g.querySelector(".ob-gs-fail")).color, size: getComputedStyle(g.querySelector(".ob-gs-fail")).fontSize, inFoot: !!g.querySelector(".aiacct-foot .ob-gs-fail") } : null,
        stepSize: g && g.querySelector(".ob-gs-t") ? getComputedStyle(g.querySelector(".ob-gs-t")).fontSize : null,
        connected: !!(it && it.querySelector(".ob-ai-ok")),
        calls: br ? br.calls.map((c) => ({ ...c })) : null, cancels: br ? br.cancels : null, reopens: br ? br.reopens : null,
        //  (#6220) 도구 다리를 부른 기록 · [설치 없이 로그인] · 붙여넣기 칸(서버 로그인이 섰다는 표시).
        toolCalls: br ? br.toolCalls.map((c) => ({ ...c })) : null,
        pcCalls: br ? br.pcCalls.map((c) => ({ ...c })) : null,
        ok: g && g.querySelector(".aiacct-ok") ? g.querySelector(".aiacct-ok").textContent.trim() : null,
        codeLink: shown(g && g.querySelector(".aiacct-code-login")) ? g.querySelector(".aiacct-code-login").textContent.trim() : null,
        skip: shown(g && g.querySelector(".aiacct-tool-skip")),
        retry: shown(g && Array.from(g.querySelectorAll(".aiacct-foot .ob-linkbtn")).find((b) => /다시 시도/.test(b.textContent))),
        paste: shown(g && g.querySelector(".ob-gs-paste, .aiacct-paste")),
        events: br ? [...br.events] : null,
        starts: srv.starts.slice(), stage: stage(), toast: document.getElementById("toasts").textContent,
      };
    };
    const gpt = () => item(/ChatGPT|Codex/);
    const press = async (it, sel) => { const b = it && it.querySelector(sel); if (b) b.click(); await sleep(80); return !!b; };
    const step = async (k, fn) => { try { R[k] = await fn(); } catch (e) { R[k] = { threw: String((e && e.stack) || e).slice(0, 400) }; } };

    /* D1~D3 — 두 번 허용해서 끝까지 */
    bridge(); srv.appLogin = true; srv.hlNeeded = true;
    await mount();
    await step("d1", async () => { await press(gpt(), ".ob-ai-go"); await sleep(150); return view(gpt()); });
    await step("d2", async () => { answer({ ok: true }); await sleep(150); return view(gpt()); });
    await step("d3", async () => {
      srv.codex = true; answer({ ok: true });
      for (let i = 0; i < 200; i++) { if (gpt() && gpt().querySelector(".ob-ai-ok")) break; await sleep(25); }
      await sleep(200);
      const at = view(gpt());
      await sleep(1500);
      return { ...at, later: stage() };
    });

    /* D4 — 실패(도구 없음) · [다시 시도] */
    bridge(); await mount();
    await step("d4", async () => {
      await press(gpt(), ".ob-ai-go"); await sleep(150);
      answer({ ok: false, reason: "no-tool", error: "Codex를 이 컴퓨터에서 찾지 못했습니다." });
      await sleep(150);
      const failed = view(gpt());
      const retry = Array.from(gpt().querySelectorAll(".aiacct-foot .ob-linkbtn")).find((b) => /다시 시도/.test(b.textContent));
      if (retry) retry.click();
      await sleep(200);
      return { failed, after: view(gpt()) };
    });

    /* D5 — 취소 */
    bridge(); await mount();
    await step("d5", async () => {
      await press(gpt(), ".ob-ai-go"); await sleep(150);
      answer({ ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." });
      await sleep(150);
      return view(gpt());
    });

    /* D6 — [코드로 로그인] */
    bridge(); await mount();
    await step("d6", async () => {
      await press(gpt(), ".ob-ai-go"); await sleep(150);
      const before = view(gpt());
      await press(gpt(), ".aiacct-code-login");
      await sleep(2600);
      const after = view(gpt());
      //  밀린 앞 로그인의 늦은 답(취소)은 칸을 바꾸지 않는다.
      answer({ ok: false, reason: "cancelled", cancelled: true });
      await sleep(150);
      return { before, after, late: view(gpt()) };
    });

    /* D7 — 다리가 «넘겨받지 않음» */
    bridge(); await mount();
    await step("d7", async () => {
      await press(gpt(), ".ob-ai-go"); await sleep(150);
      answer({ ok: false, reason: "unsupported", error: "이 워크스페이스는 코드로 로그인해야 합니다." });
      await sleep(2600);
      return view(gpt());
    });

    /* D8 — 구 서버(appLogin 없음) · 구 앱(aiLogin 없음) */
    bridge(); srv.appLogin = false; await mount();
    await step("d8a", async () => { await press(gpt(), ".ob-ai-go"); await sleep(2600); return view(gpt()); });
    bridge({ withAiLogin: false }); srv.appLogin = true; await mount();
    await step("d8b", async () => { await press(gpt(), ".ob-ai-go"); await sleep(2600); return view(gpt()); });
    //  브라우저(다리 자체가 없다).
    br = null; delete window.livelyDesktop; await mount();
    await step("d8c", async () => { await press(gpt(), ".ob-ai-go"); await sleep(2600); return view(gpt()); });

    /* D9 — Claude 는 앱 안에서도 종전 길 */
    bridge(); srv.appLogin = true; await mount();
    await step("d9", async () => { const it = item(/Claude/); await press(it, ".ob-ai-go"); await sleep(300); return view(it); });

    /* CL1~CL9 (#6220) — 앱이 도구 다리(aiTool)를 주면 Claude [연결] 은 먼저 이 PC 에 Claude Code 가 있게 하고 종전 로그인으로 잇는다 */
    const claude = () => item(/Claude/);
    //  CL1 — 이미 있다(installed:false) → 곧바로 서버 로그인
    bridge({ withAiTool: true }); srv.appLogin = true; await mount();
    await step("w1", async () => {
      await press(claude(), ".ob-ai-go"); await sleep(150);
      const asked = view(claude());
      toolAnswer({ ok: true, installed: false }); await sleep(400);
      return { asked, after: view(claude()) };
    });
    //  CL2 — 없다 → 설치 진행 알림 → 깔림 → 서버 로그인
    bridge({ withAiTool: true }); await mount();
    await step("w2", async () => {
      const ua = Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent");
      Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Lively" });
      await press(claude(), ".ob-ai-go"); await sleep(150);
      delete navigator.userAgent; void ua;
      if (br.progress) br.progress({ step: "install:claude", text: "Claude Code 설치 — 진행 중" });
      if (br.progress) br.progress({ step: "log", text: "curl: downloading…" });
      await sleep(80);
      const installing = view(claude());
      if (br.progress) br.progress({ step: "install:claude", text: "Claude Code 설치 — 완료" });
      await sleep(60);
      const installed = view(claude());
      toolAnswer({ ok: true, installed: true }); await sleep(400);
      return { installing, installed, after: view(claude()) };
    });
    //  CL3 — [취소] → 서버 로그인 없음 · «취소했어요.» · [다시 시도] 가 다시 청한다
    bridge({ withAiTool: true }); await mount();
    await step("w3", async () => {
      await press(claude(), ".ob-ai-go"); await sleep(150);
      toolAnswer({ ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." }); await sleep(200);
      const cancelled = view(claude());
      const retry = Array.from(claude().querySelectorAll(".aiacct-foot .ob-linkbtn")).find((b) => /다시 시도/.test(b.textContent));
      if (retry) retry.click();
      await sleep(200);
      return { cancelled, retried: view(claude()) };
    });
    //  CL4 — 실패 → 사유 · 서버 로그인 없음 · [설치 없이 로그인] → 서버 로그인(그 뒤 [다시 시도] 는 도구를 다시 청하지 않는다)
    bridge({ withAiTool: true }); await mount();
    await step("w4", async () => {
      await press(claude(), ".ob-ai-go"); await sleep(150);
      toolAnswer({ ok: false, reason: "no-tool", error: "Claude Code를 설치했지만 찾지 못했습니다. 앱을 다시 연 뒤 시도하세요." }); await sleep(200);
      const failed = view(claude());
      await press(claude(), ".aiacct-tool-skip"); await sleep(400);
      const skipped = view(claude());
      const retry = Array.from(claude().querySelectorAll(".aiacct-foot .ob-linkbtn")).find((b) => /다시 시도/.test(b.textContent));
      if (retry) retry.click();
      await sleep(300);
      return { failed, skipped, again: view(claude()) };
    });
    //  CL7 — 도구 다리가 있어도 ChatGPT 는 종전 앱 로그인 길(aiTool 0번)
    bridge({ withAiTool: true }); srv.appLogin = true; await mount();
    await step("w7", async () => { await press(gpt(), ".ob-ai-go"); await sleep(150); return view(gpt()); });
    //  CL9 — 다시 부르기(run)로 밀린 앞 답들은 칸을 바꾸지 않는다: 늦게 온 «준비됨» 이 서버 로그인을 먼저 열지 않고,
    //   늦게 온 «취소» 가 새 칸에 «취소했어요.» 를 적지 않는다. 새 답만 서버 로그인을 연다.
    //   다시 부르기는 [내 설정 ▸ AI 계정] 의 [로그인] 이 누를 때마다 한다(me-ai.ts). 이 화면에선 [다시 시도] 가 도는 동안 숨어 있어 그 단추를 직접 눌러 흉내 낸다.
    bridge({ withAiTool: true }); await mount();
    await step("w9", async () => {
      const retry = () => { const b = Array.from(claude().querySelectorAll(".aiacct-foot .ob-linkbtn")).find((x) => /다시 시도/.test(x.textContent)); if (b) b.click(); };
      await press(claude(), ".ob-ai-go"); await sleep(150);   // 1번째 청함
      retry(); await sleep(150);                               // 2번째
      retry(); await sleep(150);                               // 3번째 — 지금 칸
      toolAnswer({ ok: true, installed: false }); await sleep(250);                              // 1번째의 늦은 «준비됨»
      toolAnswer({ ok: false, reason: "cancelled", cancelled: true, error: "취소했습니다." }); await sleep(250);   // 2번째의 늦은 «취소»
      const late = view(claude());
      toolAnswer({ ok: true, installed: false }); await sleep(400);                              // 지금 칸의 답
      return { late, after: view(claude()) };
    });
    //  CL10 — 까는 중에 [설치 없이 로그인] → 곧바로 서버 로그인 1번 · 늦게 온 설치의 «준비됨» 은 서버 로그인을 다시 시작하지 않는다
    bridge({ withAiTool: true }); await mount();
    await step("w10", async () => {
      await press(claude(), ".ob-ai-go"); await sleep(150);
      const before = view(claude());
      if (br.progress) br.progress({ step: "install:claude", text: "Claude Code 설치 — 진행 중" });
      await sleep(80);
      const installing = view(claude());
      await press(claude(), ".aiacct-tool-skip"); await sleep(400);
      const skipped = view(claude());
      toolAnswer({ ok: true, installed: true }); await sleep(400);   // 뒤에서 마저 끝난 설치의 답
      return { before, installing, skipped, late: view(claude()) };
    });
    //  CL5 — 구 앱(aiTool 없음)은 D9 · CL6 — 브라우저(다리 없음)는 아래 w6
    br = null; delete window.livelyDesktop; await mount();
    await step("w6", async () => { await press(claude(), ".ob-ai-go"); await sleep(300); return view(claude()); });

    /* T1 (#6065) — 안내는 한 번에 하나: ChatGPT 를 연 채로 Claude 를 열면 ChatGPT 안내는 숨고(걷지 않는다) «진행 중» · 그 칸을 누르면 다시 편다 */
    bridge(); srv.appLogin = true; await mount();
    await step("t1", async () => {
      const vis = () => ({ gpt: shown(gpt().querySelector(".aiacct-login")), claude: shown(item(/Claude/).querySelector(".aiacct-login")),
        open: Array.from(document.querySelectorAll(".ob-ai-item.ob-ai-open .ob-oc-t")).map((x) => x.textContent.trim()),
        busy: Array.from(document.querySelectorAll(".ob-ai-busy")).map((x) => x.closest(".ob-ai-item").querySelector(".ob-oc-t").textContent.trim()) });
      await press(gpt(), ".ob-ai-go"); await sleep(150);
      const a = vis();
      await press(item(/Claude/), ".ob-ai-go"); await sleep(300);
      const b = { ...vis(), kept: !!gpt().querySelector(".aiacct-login"), calls: br.calls.length };
      gpt().querySelector(".ob-ai-card").click(); await sleep(80);
      const c = vis();
      return { a, b, c };
    });

    /* D10 — 진행 알림 · [브라우저 다시 열기] */
    bridge(); await mount();
    await step("d10", async () => {
      //  Windows 에서 — 설치 중 확인 창(UAC)이 뜬다는 말이 막대 아래에 선다.
      const ua = Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent");
      Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Lively" });
      await press(gpt(), ".ob-ai-go"); await sleep(150);
      delete navigator.userAgent; void ua;
      const start = view(gpt());
      if (br.progress) br.progress({ step: "install:codex", text: "Codex 설치 — 진행 중" });
      if (br.progress) br.progress({ step: "log", text: "npm WARN deprecated foo@1.0.0" });
      if (br.progress) br.progress({ step: "notice", text: "PATH 에 추가했습니다" });
      await sleep(60);
      const installing = view(gpt());
      await sleep(3000);
      const crept = view(gpt());   // (#6205) 새 알림 없이 3초 — 막대가 서 있지 않고 조금 더 찬다
      if (br.progress) br.progress({ step: "install:codex", text: "Codex 설치 — 완료" });
      await sleep(60);
      const installed = view(gpt());
      if (br.progress) br.progress({ step: "ai-login", text: "브라우저에서 로그인을 기다리는 중입니다." });
      await sleep(60);
      const opening = view(gpt());
      await sleep(4300);
      const waited = view(gpt());
      await press(gpt(), ".ob-gs-reopen");
      return { start, installing, crept, installed, opening, waited, after: view(gpt()), subscribed: !!br.progress };
    });

    /* D11 — 자료 정리용이 필요 없는 서버 */
    bridge(); srv.hlNeeded = false; await mount();
    await step("d11", async () => { await press(gpt(), ".ob-ai-go"); await sleep(150); return view(gpt()); });

    /* D12 — 밀린 앞 로그인의 늦은 답 */
    bridge(); srv.hlNeeded = true; await mount();
    await step("d12", async () => {
      await press(gpt(), ".ob-ai-go"); await sleep(150);
      const retry = Array.from(gpt().querySelectorAll(".aiacct-foot .ob-linkbtn")).find((b) => /다시 시도/.test(b.textContent));
      if (retry) retry.click();
      await sleep(200);
      const second = view(gpt());
      answer({ ok: false, reason: "failed", error: "늦게 온 앞 로그인의 사유" });   // 첫 호출의 답
      await sleep(150);
      return { second, late: view(gpt()) };
    });

    deviceHub = true;
    /* O5~O8 (#6173) — 처음 설정 말풍선 · 로그인 칸 밝히기 · 둘째 로그인의 한 줄 */
    const coach = () => {
      const c = document.querySelector(".cnh-coach");
      if (!c || c.hidden) return null;
      const sub = c.querySelector(".cnh-coach-s");
      return { t: c.querySelector(".cnh-coach-t").textContent, s: sub.hidden ? "" : sub.textContent, btn: c.querySelector(".cnh-coach-later").textContent, lit: (document.querySelector(".cnh-lit") || {}).dataset?.sec ?? null };
    };
    const lspot = () => ({ on: gpt().classList.contains("cnh-lspot"), root: !!document.querySelector(".cnh.cnh-lspotting"), step: (gpt().querySelector(".cnh-lspot-step .ob-gs-t") || {}).textContent ?? null, others: document.querySelectorAll(".cnh-lspot").length });
    bridge({withPc:true}); srv.hlNeeded = true; await mount();
    await step("o5", async () => {
      const a = coach();
      await press(gpt(), ".ob-ai-go"); await sleep(600);   // 종전에는 여기서(설치 막대를 보면) 곧바로 2 파일로 넘어갔다
      const b = coach();
      br.progress({ step: "install:codex", text: "Codex 설치 — 진행 중" }); await sleep(600);
      const c = coach();
      br.progress({ step: "ai-login", text: "브라우저에서 로그인을 기다리는 중입니다." }); await sleep(80);
      const d = coach();
      const before = lspot();
      window.dispatchEvent(new Event("focus")); await sleep(150);
      const focused = lspot();
      answer({ ok: true }); await sleep(150);   // 첫 로그인 끝 → 둘째 로그인 준비(2/2)
      const second = { coach: coach(), lspot: lspot(), view: view(gpt()) };
      br.progress({ step: "ai-login", text: "브라우저에서 로그인을 기다리는 중입니다." }); await sleep(4400);
      const g = gpt().querySelector(".aiacct-login");
      const tw = g.querySelector(".ob-gs-twice");
      const waitingAt = { coach: coach(), view: view(gpt()), aboveBtn: !!tw && tw.nextElementSibling && tw.nextElementSibling.classList.contains("ob-gs-row"), size: tw ? getComputedStyle(tw).fontSize : null,
        said: (g.innerText.match(/한 번 더 로그인해 주세요/g) || []).length };
      window.dispatchEvent(new Event("focus")); await sleep(150);
      const back = lspot();
      document.querySelector(".cnh-hd").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); await sleep(60);
      const out = lspot();
      srv.codex = true; srv.codexPc = true; pcAnswer({ ok: true });
      for (let i = 0; i < 200; i++) { if (gpt() && gpt().querySelector(".ob-ai-ok")) break; await sleep(25); }
      await sleep(1600);
      const done = coach();
      return { a, b, c, d, before, focused, second, waitingAt, back, out, done };
    });
    bridge({withPc:true}); srv.hlNeeded = true; await mount();
    await step("o8", async () => {
      await press(gpt(), ".ob-ai-go"); await sleep(150);
      br.progress({ step: "install:codex", text: "Codex 설치 — 진행 중" }); await sleep(80);
      const btn = document.querySelector(".cnh-coach-later"); if (btn) btn.click(); await sleep(150);
      return { coach: coach(), panel: view(gpt()).panel, calls: br.calls.length };
    });

    /* PC1~PC6 (#6237) — 이 PC 에 로그인하는 다리(aiPcLogin)가 있는 앱: [연결] 은 이 PC 에 로그인한다(서버로 올리지 않는다) */
    //  PC1 — Claude: aiPcLogin {claude} 1번 · 도구 다리 · 서버 로그인 0번 · 링크는 [중앙 컴퓨터에 로그인] → 끝 → 노드가 알려 줄로 «연결됨»
    bridge({ withAiTool: true, withPc: true }); srv.appLogin = true; srv.hlNeeded = true; await mount();
    await step("pc1", async () => {
      await press(claude(), ".ob-ai-go"); await sleep(200);
      const asked = view(claude());
      srv.claudePc = true;   // 앱이 노드에 알렸고 노드가 다시 재서 알렸다
      pcAnswer({ ok: true, already: false }); await sleep(300);
      const done = view(claude());
      for (let i = 0; i < 200; i++) { if (claude().querySelector(".ob-ai-ok")) break; await sleep(25); }
      return { asked, done, after: view(claude()) };
    });
    //  PC2 — ChatGPT · 이 서버가 앱의 로그인을 넘겨받는다 · 자료 정리용이 필요 → 자료 정리용(올리기) 먼저 → 이 PC 로그인
    bridge({ withAiTool: true, withPc: true }); srv.appLogin = true; srv.hlNeeded = true; await mount();
    await step("pc2", async () => {
      await press(gpt(), ".ob-ai-go"); await sleep(200);
      const first = view(gpt());
      answer({ ok: true }); await sleep(300);   // 앱이 자료 정리용을 올렸다 — 서버의 판정은 아직 그대로(늦게 안다)
      const second = view(gpt());
      pcAnswer({ ok: true, already: false }); await sleep(300);
      return { first, second, done: view(gpt()) };
    });
    //  PC2F — (#6324 격리 리뷰 2) PC2 인데 앱의 자료 정리용 올리기가 실패했다 → 이 PC 로그인 뒤 같은 칸에서 승인(2/2)을 잇는다(처음 설정 끝의 창이 다시 묻지 않게)
    bridge({ withAiTool: true, withPc: true }); srv.appLogin = true; srv.hlNeeded = true; await mount();
    await step("pc2f", async () => {
      await press(gpt(), ".ob-ai-go"); await sleep(200);
      answer({ ok: false, reason: "upload", error: "저장 실패" }); await sleep(300);
      pcAnswer({ ok: true, already: false }); await sleep(300);
      return { done: view(gpt()) };
    });
    //  PC3 — ChatGPT · 이 서버가 넘겨받지 않는다 → 올리는 로그인 없이 이 PC 로그인만(중앙으로 밀려나지 않는다)
    bridge({ withAiTool: true, withPc: true }); srv.appLogin = false; srv.hlNeeded = true; await mount();
    await step("pc3", async () => {
      await press(gpt(), ".ob-ai-go"); await sleep(250);
      const asked = view(gpt());
      pcAnswer({ ok: true, already: true }); await sleep(300);
      return { asked, done: view(gpt()) };
    });
    //  PC4 — [중앙 컴퓨터에 로그인] → 도는 이 PC 로그인을 멈추고 종전 길(Claude: 도구 확인 → 서버 로그인)
    bridge({ withAiTool: true, withPc: true }); srv.appLogin = true; await mount();
    await step("pc4", async () => {
      await press(claude(), ".ob-ai-go"); await sleep(200);
      await press(claude(), ".aiacct-code-login"); await sleep(250);
      const moved = view(claude());
      toolAnswer({ ok: true, installed: false }); await sleep(400);
      return { moved, after: view(claude()) };
    });
    //  PC5 — 실패 → 사유 한 줄 · 서버 로그인 없음
    bridge({ withAiTool: true, withPc: true }); await mount();
    await step("pc5", async () => {
      await press(claude(), ".ob-ai-go"); await sleep(200);
      pcAnswer({ ok: false, reason: "failed", error: "로그인이 끝나지 않았습니다. 브라우저에서 허용을 누른 뒤 다시 시도하세요." }); await sleep(300);
      return view(claude());
    });
    //  PC6 — 중앙 로그인 자리(가져오기 #/connect/_ai?login=claude) → 이 PC 다리가 있어도 서버 로그인(중앙 컴퓨터에)
    bridge({ withAiTool: true, withPc: true }); await mount();
    await step("pc6", async () => {
      if (cur) { try { cur.destroy(); } catch (_) { /* 앞 판 */ } } host.remove();
      if (HUB.resetHubRun) HUB.resetHubRun();
      srv.starts = [];
      location.hash = "#/connect/_ai"; await sleep(10);
      host = document.createElement("div"); document.getElementById("root").append(host);
      cur = HUB.renderConnectHub(host, { mode: "normal", pane: "_ai", central: { ai: "claude", back: "#/p/7" } });
      for (let i = 0; i < 120; i++) { if (srv.starts.length) break; await sleep(25); }
      await sleep(200);
      return view(claude());
    });

    document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
  }

  const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0;height:100%}#root{height:100vh}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;

  const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "app-ai-login-", virtualTimeBudget: 180000, timeoutMs: 180000, args: ["--window-size=1400,900"], copy: CSS });
  const res = readOut(dom);
  assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
  const R = JSON.parse(res.text);
  assert.ok(!R.fatal, `장면이 죽었다: ${R.fatal}`);
  const ok = (k) => { assert.ok(R[k] && !R[k].threw, `${k} 단계가 죽었다: ${R[k] && R[k].threw}`); return R[k]; };
  const GUILLEMET = /[«»]/;
  const RED = "rgb(229, 72, 77)";   // --danger(#E5484D) — 밝은 테마에서 계산된 값
  //  (#6205 원준 2026-12-14 «빨간 줄 카드 · 노란 박스 디자인 너무 짜침») 걸음 안의 안내는 빨간 글 · 왼쪽 색 띠 없이 아이콘 줄이다.
  const notRedLine = (tw, what) => {
    assert.notEqual(tw.color, RED, `${what}: 아직 빨간 글이다`);
    assert.equal(tw.icon, true, `${what}: 아이콘이 없다`);
    assert.equal(tw.bl, tw.br, `${what}: 왼쪽에만 색 띠가 있다(${tw.bl} / ${tw.br})`);
  };
  const HL = { harness: "codex", purpose: "headless" }, LG = { harness: "codex", purpose: "login" };

  await t("D1 ★ 앱 + appLogin → [연결] → 3걸음 안내(설치 · 브라우저 로그인 1/2 · 허용) · 다리 {codex, headless} 1번 · 서버 로그인 시작 0번 · 코드 칸 없음", () => {
    const d = ok("d1");
    assert.deepEqual(d.calls, [HL], `★ 다리를 부르지 않았다(또는 순서가 다르다): ${JSON.stringify(d.calls)}`);
    assert.deepEqual(d.starts, [], `★ 기기 코드 로그인을 시작했다: ${JSON.stringify(d.starts)}`);
    //  #6065 원준 «윈도우 확인 창이 뜬 줄 몰랐다 · 브라우저 로그인 안내가 없다 · 로그인 창이 한 번 더 뜬다» — 지금 할 걸음을 끝까지 알린다.
    assert.deepEqual(d.steps, ["이 컴퓨터에 설치", "브라우저에서 ChatGPT 로그인 (1/2)", "권한 허용"]);
    assert.equal(d.code, null, "코드 칸이 보인다");
    assert.equal(d.toCode, true, "[코드로 로그인] 이 없다");
    //  (#6173) «첫 로그인을 마치면 저희가 한 번 더 띄워 드린다» 가 느껴지게.
    assert.equal(d.twice && d.twice.text, "로그인은 두 번이에요. 첫 로그인을 마치면 저희가 브라우저에 로그인 창을 한 번 더 띄워 드려요.", `로그인을 두 번 한다는 말이 다르다: ${JSON.stringify(d.twice)}`);
    notRedLine(d.twice, "로그인 두 번 안내(1/2)");
    assert.equal(d.twice.bg, "rgba(0, 0, 0, 0)", `1/2 안내가 상자로 섰다: ${d.twice.bg}`);
    assert.doesNotMatch(d.text, GUILLEMET, `안내에 겹화살괄호: ${d.text}`);
    assert.equal(d.stage, "ai"); assert.equal(d.connected, false);
  });
  await t("D2 ★ 첫 허용이 끝나면 다리 {codex, login} · 줄은 연결 전", () => {
    const d = ok("d2");
    assert.deepEqual(d.calls, [HL, LG]);
    assert.deepEqual(d.starts, []);
    assert.equal(d.connected, false, "둘째가 끝나기 전에 연결됨이 됐다");
    assert.equal(d.stage, "ai", "★ 둘째 허용 전에 다음 단계로 넘어갔다");
    assert.equal(d.panel, true);
    //  (#6173) 둘째 탭은 이미 브라우저에 열려 있다 — «거기로 돌아가 한 번 더» · 검은 같은 말은 걷는다(위 검정 · 아래 빨강 두 줄이었다).
    assert.equal(d.twice && d.twice.text, "브라우저에 로그인 창을 하나 더 열어 두었어요. 브라우저로 돌아가 같은 ChatGPT 계정으로 한 번 더 로그인해 주세요.", `둘째 로그인의 말이 다르다: ${JSON.stringify(d.twice)}`);
    notRedLine(d.twice, "둘째 로그인(2/2)");
    assert.equal(d.loginWait, null, `둘째 로그인에 검은 기다리는 말이 남았다: ${d.loginWait}`);
    assert.deepEqual(d.steps, ["이 컴퓨터에 설치", "브라우저에서 ChatGPT 로그인 (2/2)", "권한 허용"]);
  });
  await t("D3 ★ 둘째가 끝나면 줄이 연결됨 · 같은 페이지에 남고 AI 칸의 «먼저» 가 걷힌다", () => {
    const d = ok("d3");
    assert.equal(d.connected, true, `줄이 연결됨이 되지 않았다: ${d.text}`);
    assert.deepEqual(d.calls, [HL, LG], "끝났는데 다리를 더 불렀다");
    assert.deepEqual(d.starts, []);
    assert.equal(d.later, "ai-ok", `연결했는데 AI 칸이 그대로 «먼저» 이거나 화면이 넘어갔다: ${d.later}`);
  });
  await t("D4 실패(도구 없음) → 칸 유지 · 사유가 보인다 · login 은 안 부름 · [다시 시도] 가 다시 부른다", () => {
    const d = ok("d4");
    assert.equal(d.failed.panel, true, "실패했는데 칸이 사라졌다");
    assert.match(d.failed.fail ? d.failed.fail.text : "", /Codex를 이 컴퓨터에서 찾지 못했습니다/, `사유가 안 보인다: ${JSON.stringify(d.failed.fail)}`);
    //  사유는 바닥줄의 작은 글씨가 아니다 — 걸음 제목과 같은 크기로, 걸음 아래에.
    assert.equal(d.failed.fail.inFoot, false, "사유가 바닥줄에 있다");
    assert.equal(d.failed.fail.size, d.failed.stepSize, `사유 글이 걸음 제목보다 작다: ${d.failed.fail.size} vs ${d.failed.stepSize}`);
    assert.equal(d.failed.stepSize, "14px", "배선 — 걸음 제목 크기를 못 읽었다(스타일이 안 실렸다)");
    assert.equal(d.failed.fail.color, RED);
    assert.equal(d.failed.note, "", "같은 사유를 바닥줄에도 적는다");
    assert.equal(d.failed.twice, null, "끝난 로그인에 허용 안내가 남았다");
    assert.deepEqual(d.failed.calls, [HL], "실패했는데 브라우저를 한 번 더 연다");
    assert.equal(d.failed.connected, false); assert.equal(d.failed.stage, "ai");
    assert.equal(d.failed.reopen, false, "끝난 로그인에 [브라우저 다시 열기] 가 남았다");
    assert.deepEqual(d.after.calls, [HL, HL], `[다시 시도] 가 다리를 다시 부르지 않았다: ${JSON.stringify(d.after.calls)}`);
    assert.equal(d.after.note, "", "다시 시도했는데 앞 사유가 남았다");
    assert.equal(d.after.fail, null, "다시 시도했는데 앞 사유가 남았다");
    assert.deepEqual(d.after.starts, []);
  });
  await t("D5 취소 → 칸 유지 · «취소했어요.» 한 줄 · 알림 없음", () => {
    const d = ok("d5");
    assert.equal(d.fail, null, "취소를 오류로 말한다");
    assert.equal(d.panel, true); assert.equal(d.note, "취소했어요.", `멈춘 칸에 아무 말이 없거나 오류로 말한다: ${d.note}`);
    assert.equal(d.wait, null, "멈췄는데 기다리는 글이 남았다"); assert.equal(d.reopen, false);
    assert.equal(d.toast, ""); assert.deepEqual(d.calls, [HL]);
    assert.deepEqual(d.starts, [], "취소했는데 기기 코드 로그인으로 넘어갔다");
  });
  await t("D6 ★ [코드로 로그인] → 다리 취소 1번 · 서버 로그인 시작(codex) · 코드가 보인다", () => {
    const d = ok("d6");
    assert.deepEqual(d.before.starts, []);
    assert.equal(d.after.cancels, 1, "도는 앱 로그인을 멈추지 않았다");
    assert.deepEqual(d.after.starts, ["codex"], `서버 로그인을 시작하지 않았다: ${JSON.stringify(d.after.starts)}`);
    assert.equal(d.after.code, "GTMY-691A5", "기기 코드가 안 보인다");
    assert.deepEqual(d.after.calls, [HL], "코드로 옮긴 뒤에도 다리를 불렀다");
    assert.deepEqual(d.after.steps, ["브라우저에서 로그인", "아래 코드 입력", "권한 허용"]);
    assert.equal(d.late.code, "GTMY-691A5", "밀린 앞 로그인의 늦은 답이 칸을 바꿨다");
    assert.deepEqual(d.late.starts, ["codex"]);
  });
  await t("D7 ★ 다리가 «넘겨받지 않음» → 스스로 서버 로그인으로", () => {
    const d = ok("d7");
    assert.deepEqual(d.starts, ["codex"], `종전 길로 옮기지 않았다: ${JSON.stringify(d.starts)}`);
    assert.deepEqual(d.calls, [HL]);
    assert.equal(d.code, "GTMY-691A5");
  });
  await t("D8 appLogin 이 없는 서버 · aiLogin 이 없는 앱 · 브라우저 → 종전 길(다리 0번)", () => {
    const a = ok("d8a");
    assert.deepEqual(a.starts, ["codex"]); assert.deepEqual(a.calls, [], "넘겨받지 않는 서버인데 다리를 불렀다");
    const b = ok("d8b");
    assert.deepEqual(b.starts, ["codex"]); assert.deepEqual(b.calls, []);
    const c = ok("d8c");
    assert.deepEqual(c.starts, ["codex"]); assert.equal(c.code, "GTMY-691A5");
  });
  await t("T1 ★ 안내는 한 번에 하나 — 다른 AI 를 열면 앞 안내는 숨고 «진행 중» · 그 칸을 누르면 다시 편다 · 앞 로그인은 그대로", () => {
    const d = ok("t1");
    assert.deepEqual(d.a, { gpt: true, claude: false, open: ["ChatGPT"], busy: [] });
    assert.deepEqual({ gpt: d.b.gpt, claude: d.b.claude, open: d.b.open, busy: d.b.busy }, { gpt: false, claude: true, open: ["Claude"], busy: ["ChatGPT"] });
    assert.equal(d.b.kept, true, "다른 AI 를 열었더니 앞 로그인을 걷었다"); assert.equal(d.b.calls, 1, "앞 로그인을 다시 불렀다");
    assert.deepEqual(d.c, { gpt: true, claude: false, open: ["ChatGPT"], busy: ["Claude"] });
  });
  await t("D9 Claude 는 앱 안에서도 종전 길", () => {
    const d = ok("d9");
    assert.deepEqual(d.starts, ["claude"]); assert.deepEqual(d.calls, []);
  });
  //  ── #6220 도구 다리(aiTool)가 있는 앱의 Claude [연결] ──
  const CT = { harness: "claude" };
  await t("CL1 ★ 앱(aiTool) · Claude [연결] · 이미 있음 — 다리 {claude} 1번 → 그 뒤에야 서버 로그인 1번 · 붙여넣기 칸", () => {
    const d = ok("w1");
    assert.deepEqual(d.asked.toolCalls, [CT], `도구 다리를 안 불렀다(또는 다른 값): ${JSON.stringify(d.asked.toolCalls)}`);
    assert.deepEqual(d.asked.starts, [], "★ 이 PC 를 확인하기도 전에 서버 로그인을 시작했다");
    assert.deepEqual(d.asked.steps, ["이 컴퓨터에 설치"], JSON.stringify(d.asked.steps));
    assert.equal(d.asked.retry, false, "도구를 확인하는 중에 [다시 시도] 가 보인다(누르면 앱이 «작업 중» 으로 거절한다)");
    assert.equal(d.asked.skip, false, "있는지 모르는 동안 [설치 없이 로그인] 이 깜빡인다");
    assert.deepEqual(d.after.starts, ["claude"], `준비됐는데 서버 로그인을 시작하지 않았다: ${JSON.stringify(d.after.starts)}`);
    assert.deepEqual(d.after.toolCalls, [CT], "도구를 두 번 청했다");
    assert.equal(d.after.paste, true, "서버 로그인의 붙여넣기 칸이 없다");
    assert.deepEqual(d.after.calls, [], "Claude 인데 앱 로그인(aiLogin)을 불렀다");
  });
  await t("CL2 ★ 없음 → 설치 막대(%)와 Windows 안내 → 깔리면 서버 로그인", () => {
    const d = ok("w2");
    assert.deepEqual(d.installing.starts, [], "까는 중에 서버 로그인을 시작했다");
    assert.ok(d.installing.inst && d.installing.inst.t === "설치하는 중", `설치 막대가 없다: ${JSON.stringify(d.installing.inst)}`);
    assert.match(d.installing.inst.p, /^\d+%$/);
    assert.ok(!/curl|downloading/.test(d.installing.text), `설치 도구의 글줄이 보인다: ${d.installing.text}`);
    assert.ok(d.installing.win && /Windows 확인 창/.test(d.installing.win), `Windows 확인 창 안내가 없다: ${d.installing.win}`);
    assert.equal(d.installing.retry, false, "까는 중에 [다시 시도] 가 보인다");
    assert.equal(d.installing.skip, true, "까는 동안 기다리지 않고 로그인으로 갈 길이 없다");
    assert.ok(parseFloat(d.installed.inst.w) > parseFloat(d.installing.inst.w), `막대가 차지 않는다: ${d.installing.inst.w} → ${d.installed.inst.w}`);
    assert.deepEqual(d.after.starts, ["claude"]);
    assert.equal(d.after.inst, null, "서버 로그인으로 넘어갔는데 설치 막대가 남았다");
  });
  await t("CL3 ★ [취소] — 서버 로그인 0 · «취소했어요.» · 오류 줄 없음 · [다시 시도] 는 도구를 다시 청한다", () => {
    const d = ok("w3");
    assert.deepEqual(d.cancelled.starts, [], "취소했는데 서버 로그인을 시작했다");
    assert.equal(d.cancelled.note, "취소했어요.");
    assert.equal(d.cancelled.fail, null, "취소를 오류로 보인다");
    assert.equal(d.cancelled.skip, true, "[설치 없이 로그인] 이 없다(막다른 칸)");
    assert.equal(d.cancelled.retry, true, "끝났는데 [다시 시도] 가 없다");
    assert.equal(d.cancelled.toast, "", "취소에 알림(토스트)을 띄웠다");
    assert.deepEqual(d.retried.toolCalls, [CT, CT], `[다시 시도] 가 도구를 다시 청하지 않는다: ${JSON.stringify(d.retried.toolCalls)}`);
    assert.deepEqual(d.retried.starts, []);
  });
  await t("CL4 ★ 실패 — 사유를 걸음 크기로 · 서버 로그인 0 · [설치 없이 로그인] → 서버 로그인 1 · 그 뒤 [다시 시도] 는 도구를 다시 청하지 않는다", () => {
    const d = ok("w4");
    assert.deepEqual(d.failed.starts, []);
    assert.ok(d.failed.fail && /Claude Code를 설치했지만 찾지 못했습니다/.test(d.failed.fail.text), `사유가 안 보인다: ${JSON.stringify(d.failed.fail)}`);
    assert.equal(d.failed.skip, true);
    assert.equal(d.failed.retry, true, "실패했는데 [다시 시도] 가 없다");
    assert.deepEqual(d.skipped.starts, ["claude"], `[설치 없이 로그인] 이 서버 로그인으로 안 간다: ${JSON.stringify(d.skipped.starts)}`);
    assert.equal(d.skipped.fail, null, "서버 로그인으로 넘어갔는데 앞 사유가 남았다");
    assert.deepEqual(d.again.toolCalls, [CT], `설치 없이 로그인을 고른 뒤에도 도구를 또 청한다: ${JSON.stringify(d.again.toolCalls)}`);
    assert.deepEqual(d.again.starts, ["claude", "claude"], "[다시 시도] 가 서버 로그인을 다시 시작하지 않는다");
  });
  await t("CL7 도구 다리가 있어도 ChatGPT 는 종전 앱 로그인 길 — aiTool 0번", () => {
    const d = ok("w7");
    assert.deepEqual(d.toolCalls, [], "ChatGPT 가 도구 다리를 불렀다(그쪽은 aiLogin 이 도구를 깐다)");
    assert.deepEqual(d.calls, [HL]);
  });
  await t("CL9 [다시 시도] 로 밀린 앞 답(늦은 «준비됨» · «취소»)은 칸을 바꾸지 않는다 · 지금 칸의 답만 서버 로그인을 연다", () => {
    const d = ok("w9");
    assert.deepEqual(d.late.toolCalls, [CT, CT, CT], JSON.stringify(d.late.toolCalls));
    assert.deepEqual(d.late.starts, [], `밀린 앞 답이 서버 로그인을 먼저 열었다: ${JSON.stringify(d.late.starts)}`);
    assert.notEqual(d.late.note, "취소했어요.", "밀린 앞 답의 «취소» 를 지금 칸에 적었다");
    assert.deepEqual(d.late.steps, ["이 컴퓨터에 설치"], "지금 칸이 아직 도구를 기다리는데 다른 화면으로 바뀌었다");
    assert.deepEqual(d.after.starts, ["claude"]);
  });
  await t("CL10 까는 중에 [설치 없이 로그인] → 곧바로 서버 로그인 1번 · 늦게 온 설치의 «준비됨» 이 서버 로그인을 다시 시작하지 않는다", () => {
    const d = ok("w10");
    assert.equal(d.before.skip, false);
    assert.equal(d.installing.skip, true, "까는 중에 [설치 없이 로그인] 이 없다");
    assert.deepEqual(d.skipped.starts, ["claude"], JSON.stringify(d.skipped.starts));
    assert.equal(d.skipped.paste, true);
    assert.deepEqual(d.late.starts, ["claude"], `늦게 온 설치의 답이 서버 로그인을 다시 시작했다: ${JSON.stringify(d.late.starts)}`);
    assert.equal(d.late.paste, true, "늦게 온 답이 서버 로그인 칸을 걷었다");
  });
  await t("CL6 브라우저(다리 없음) · Claude — 종전 길(서버 로그인 곧바로)", () => {
    const d = ok("w6");
    assert.deepEqual(d.starts, ["claude"]); assert.equal(d.toolCalls, null);
  });
  await t("D10 진행 알림 — 설치는 막대 하나(설치 글 없음) · 브라우저를 띄운 뒤 잠깐 지나면 [브라우저 다시 열기] → 다리 다시 열기 1번", () => {
    const d = ok("d10");
    assert.equal(d.start.reopen, false, "브라우저를 띄우기도 전에 다시 열기를 준다");
    //  #6065 — 설치 도구의 글(걸음 이름 · 글줄 · 알림)은 화면에 나오지 않는다. «설치하는 중» 막대 하나가 걸음이 끝날 때마다 찬다.
    assert.equal(d.installing.wait, null, `설치 글이 보인다: ${d.installing.wait}`);
    assert.ok(d.installing.inst && d.installing.inst.t === "설치하는 중", JSON.stringify(d.installing.inst));
    assert.match(d.installing.inst.p, /^\d+%$/, `막대 옆에 % 가 없다: ${d.installing.inst.p}`);
    //  (#6205 원준 «설치 중 막대가 가만히 멈춰 있다») 새 알림이 없어도 막대가 조금씩 찬다 — 다음 눈금은 넘지 않는다.
    assert.ok(parseFloat(d.crept.inst.w) > parseFloat(d.installing.inst.w), `★ 알림이 없는 동안 막대가 서 있다: ${d.installing.inst.w} → ${d.crept.inst.w}`);
    assert.ok(parseFloat(d.crept.inst.w) < parseFloat(d.installed.inst.w), `기어가다 다음 눈금을 넘었다: ${d.crept.inst.w} ≥ ${d.installed.inst.w}`);
    assert.ok(!/npm|PATH|Codex 설치/.test(d.installing.text), d.installing.text);
    assert.ok(parseFloat(d.installed.inst.w) > parseFloat(d.installing.inst.w), `막대가 차지 않는다: ${d.installing.inst.w} → ${d.installed.inst.w}`);
    assert.equal(d.opening.inst, null, "브라우저를 띄웠는데 설치 막대가 남았다");
    assert.equal(d.installing.reopen, false);
    assert.equal(d.opening.reopen, false, "띄우자마자 다시 열기를 준다");
    assert.equal(d.waited.reopen, true, "잠깐 지나도 다시 열 길이 없다");
    assert.equal(d.after.reopens, 1);
    assert.equal(d.subscribed, true);
    //  #6065 — 지금 할 걸음: 설치 중엔 1번, 브라우저가 뜨면 1번 체크 · 2 · 3번. Windows 면 확인 창 안내가 설치 막대와 함께.
    assert.deepEqual(d.installing.states, ["on", "", ""]);
    assert.deepEqual(d.opening.states, ["done", "on", "on"]);
    assert.equal(d.installing.win, "Windows 확인 창이 뜨면 [예]를 눌러 주세요. 안 보이면 작업 표시줄에서 찾아 주세요.");
    assert.equal(d.opening.win, null, "설치가 끝났는데 확인 창 안내가 남았다");
    assert.match(d.waited.text, /열린 브라우저에서 ChatGPT 계정으로 로그인해 주세요/, d.waited.text);
  });
  await t("D11 자료 정리용이 필요 없는 서버 → 다리 {codex, login} 1번 · «두 번» 말 없음", () => {
    const d = ok("d11");
    assert.deepEqual(d.calls, [LG]);
    assert.doesNotMatch(d.text, /두 번|한 번 더/);
  });
  await t("D12 ★ 밀린 앞 로그인의 늦은 답은 칸에 칠하지 않는다", () => {
    const d = ok("d12");
    assert.deepEqual(d.second.calls, [HL, HL], "배선 — [다시 시도] 가 다시 부르지 않았다");
    assert.equal(d.late.note, "", `앞 로그인의 사유가 새 로그인 칸에 보인다: ${d.late.note}`);
    assert.equal(d.late.fail, null, `앞 로그인의 사유가 새 로그인 칸에 보인다: ${JSON.stringify(d.late.fail)}`);
    assert.equal(d.late.panel, true);
    assert.deepEqual(d.late.calls, [HL, HL], "늦은 답에 다리를 더 불렀다");
  });
  await t("D14 도는 중의 [다시 시도] 는 취소를 먼저 보내고 새 로그인을 부른다", () => {
    const d = ok("d12");
    assert.deepEqual(d.second.events, ["aiLogin", "cancel", "aiLogin"], `순서: ${JSON.stringify(d.second.events)}`);
    assert.equal(d.second.cancels, 1);
  });
  await t("O5 ★ 처음 설정 — [연결] 뒤에도 AI 걸음에 머물며 진행(준비 · 설치 % · 브라우저 로그인 1/2)을 말한다 · 단추는 [다음으로]", () => {
    const d = ok("o5");
    assert.deepEqual(d.a, { t: "AI 계정부터 연결하세요", s: "", btn: "나중에", lit: "ai" });
    assert.deepEqual(d.b, { t: "ChatGPT 연결하는 중이에요", s: "준비하는 중이에요", btn: "다음으로", lit: "ai" }, `★ [연결] 을 누르자 AI 걸음을 떠났거나 진행을 안 말한다: ${JSON.stringify(d.b)}`);
    assert.equal(d.c.lit, "ai", `★ 설치가 시작되자 AI 걸음을 떠났다(종전 동작): ${JSON.stringify(d.c)}`);
    assert.match(d.c.s, /^이 컴퓨터에 설치하는 중 · \d+%$/, `설치 진행(%)을 안 말한다: ${d.c.s}`);
    assert.deepEqual(d.d, { t: "ChatGPT 연결하는 중이에요", s: "열린 브라우저에서 로그인해 주세요 (1/2)", btn: "다음으로", lit: "ai" });
    assert.equal(d.second.coach.lit, "ai", "첫 로그인을 마쳤는데 AI 걸음을 떠났다");
  });
  await t("O6 ★ 앱으로 돌아와도 로그인 창이 전체 화면을 가리지 않는다", () => {
    const d = ok("o5");
    assert.deepEqual(d.before, { on: false, root: false, step: null, others: 0 }, "돌아오기 전에 이미 밝혔다");
    assert.deepEqual(d.focused, { on: false, root: false, step: null, others: 0 }, `★ 앱으로 돌아왔는데 로그인 칸을 안 밝혔다: ${JSON.stringify(d.focused)}`);
    assert.deepEqual(d.second.lspot, { on: false, root: false, step: null, others: 0 }, "사람 차례가 끝났는데(둘째 준비) 밝힘이 남았다");
    assert.deepEqual(d.back, { on: false, root: false, step: null, others: 0 }, `★ 둘째 로그인을 기다리는데 돌아와도 안 밝힌다: ${JSON.stringify(d.back)}`);
    assert.equal(d.out.on, false, "줄 밖을 눌러도 밝힘이 안 걷힌다");
    assert.equal(d.out.root, false);
  });
  await t("O7 ★ 둘째 로그인(2/2) — 안내 판 하나가 단추 위에 하나만(빨간 띠 아님) · 걸음 제목 크기 · 말풍선은 «돌아가 한 번 더»", () => {
    const d = ok("o5").waitingAt;
    assert.equal(d.said, 1, `★ «한 번 더 로그인해 주세요» 가 ${d.said}번 보인다(위 검정 · 아래 빨강)`);
    assert.equal(d.view.loginWait, null, `검은 기다리는 말이 남았다: ${d.view.loginWait}`);
    assert.ok(d.view.twice, "둘째 로그인 안내가 없다"); notRedLine(d.view.twice, "둘째 로그인(2/2)");
    assert.notEqual(d.view.twice.bg, "rgba(0, 0, 0, 0)", "둘째 로그인 안내가 판으로 서지 않았다");
    assert.equal(d.aboveBtn, true, "안내 판이 [브라우저 다시 열기] 위에 있지 않다");
    assert.equal(d.size, "14px", `둘째 로그인의 말이 걸음 제목보다 작다: ${d.size}`);
    assert.equal(d.view.reopen, true, "둘째 로그인에 [브라우저 다시 열기] 가 없다");
    assert.equal(d.coach.s, "브라우저로 돌아가 한 번 더 로그인해 주세요 (2/2)");
  });
  await t("O8 ★ 연결 뒤에는 AI 안내만 끝나고 [다음으로]를 눌러도 로그인은 계속된다", () => {
    const d = ok("o5");
    assert.equal(d.done, null, `연결이 끝났는데 2 파일로 안 넘어갔다: ${JSON.stringify(d.done)}`);

    const e = ok("o8");
    assert.equal(e.coach, null);

    assert.equal(e.panel, true, "넘어가면서 로그인 칸을 걷었다"); assert.equal(e.calls, 1);
  });
  //  ── #6237 이 PC 에 로그인하는 다리(aiPcLogin)가 있는 앱의 [연결] ──
  const PCC = { harness: "claude" }, PCX = { harness: "codex" };
  //  (#6324 2026-12-20 원준 «로그인 한 번에 그 팝업에서 다 되게 … 그 다음 아예 모달 띄워서 첫번째가 클로드 연결을 한 번 더») 처음 설정의 Claude 는
  //   이 PC 로그인을 마치면 같은 칸에서 라이블리 서버 로그인(2/2)을 잇는다 — 종전엔 «이 컴퓨터에 연결됐어요» 로 끝나고 나중에 다른 창이 다시 물었다.
  await t("PC1 ★ 앱(aiPcLogin) · Claude [연결] — 이 PC 로그인 1번 · 도구 다리 · 올리는 로그인 0번 · 끝나면 같은 칸에서 서버 로그인(2/2) → 노드가 알려 «연결됨»", () => {
    const d = ok("pc1");
    assert.deepEqual(d.asked.pcCalls, [PCC], `★ 이 PC 로그인을 부르지 않았다: ${JSON.stringify(d.asked.pcCalls)}`);
    assert.deepEqual([d.asked.toolCalls, d.asked.calls, d.asked.starts], [[], [], []], "★ 이 PC 로그인 말고 다른 길(도구 다리 · 올리는 로그인 · 서버 로그인)도 탔다");
    assert.deepEqual(d.asked.steps.slice(0, 1), ["이 컴퓨터에 설치"]);
    assert.equal(d.asked.codeLink, "중앙 컴퓨터에 로그인", "이 PC 로그인 칸의 다른 길이 «코드로 로그인» 이다");
    assert.equal(d.done.next, "✓ 이 컴퓨터에 로그인했어요라이블리 서버에도 한 번 로그인하면 끝나요. (2/2)", JSON.stringify(d.done));
    assert.deepEqual([d.done.calls, d.done.starts], [[], ["claude"]], "★ 둘째 걸음이 이 PC 로그인을 서버로 올렸거나 서버 로그인을 시작하지 않았다");
    assert.equal(d.after.connected, true, "노드가 알린 뒤에도 줄이 «연결됨» 이 아니다(다시 읽지 않았다)");
  });
  await t("PC2 앱(aiPcLogin) · ChatGPT · 이 서버가 넘겨받음 · 자료 정리용 필요 — 올리는 로그인(자료 정리용) 1번 → 이 PC 로그인 1번(내 세션용을 올리지 않는다)", () => {
    const d = ok("pc2");
    assert.deepEqual([d.first.calls, d.first.pcCalls], [[HL], []]);
    assert.deepEqual([d.second.calls, d.second.pcCalls], [[HL], [PCX]], "자료 정리용 다음에 이 PC 로그인으로 가지 않았다");
    assert.ok(!d.done.calls.some((c) => c.purpose === "login"), "★ 내 세션용 로그인을 서버로 올렸다");
    assert.deepEqual(d.done.starts, []);
    assert.equal(d.done.ok, "✓ 이 컴퓨터에 연결됐어요");
    //  (#6324) 이 칸이 자료 정리용을 이미 올렸다 — 서버 판정이 아직 «필요» 여도 같은 승인을 둘째 걸음으로 다시 묻지 않는다.
    assert.equal(d.done.next, null, `★ 방금 올린 자료 정리용을 또 물었다: ${JSON.stringify(d.done)}`);
  });
  await t("PC2F ★ 앱의 자료 정리용 올리기가 실패했다 — 이 PC 로그인 뒤 같은 칸에서 승인(2/2)을 잇는다(올리려 했다는 것만으로 «했다» 고 보지 않는다)", () => {
    const d = ok("pc2f");
    assert.equal(d.done.next, "✓ 로그인했어요자료 정리용으로 한 번만 더 허용하면 끝나요. (2/2)", JSON.stringify(d.done));
  });
  await t("PC3 ★ 앱(aiPcLogin) · ChatGPT · 이 서버가 넘겨받지 않음 — 올리는 로그인 없이 이 PC 로그인만 · 중앙(코드 로그인)으로 밀려나지 않는다", () => {
    const d = ok("pc3");
    assert.deepEqual([d.asked.calls, d.asked.pcCalls, d.asked.starts], [[], [PCX], []]);
    //  (#6324) 자료 정리용을 앱이 올리지 못하는 서버 — 그 승인은 같은 칸에서 둘째 걸음으로 받는다(처음 설정 끝의 창이 다시 묻지 않게).
    assert.equal(d.done.next, "✓ 로그인했어요자료 정리용으로 한 번만 더 허용하면 끝나요. (2/2)", JSON.stringify(d.done));
    assert.deepEqual(d.done.starts, [], "중앙 로그인으로 밀려났다");
  });
  await t("PC4 [중앙 컴퓨터에 로그인] — PC 로그인을 멈추고 기기를 중앙으로 바꿔 서버 로그인만 시작한다", () => {
    const d = ok("pc4");
    assert.equal(d.moved.cancels, 1, "도는 이 PC 로그인을 멈추지 않았다");
    assert.deepEqual(d.moved.toolCalls, []); // Central selection never installs on this PC.
    assert.deepEqual(d.after.starts, ["claude"], "서버 로그인을 시작하지 않았다");
    assert.deepEqual(d.after.pcCalls, [PCC], "이 PC 로그인을 또 불렀다");
  });
  await t("PC5 이 PC 로그인 실패 — 사유 한 줄 · 서버 로그인을 시작하지 않는다", () => {
    const d = ok("pc5");
    assert.match(d.fail ? d.fail.text : "", /허용을 누른 뒤/, JSON.stringify(d.fail));
    assert.deepEqual(d.starts, []);
  });
  await t("PC6 ★ 중앙 로그인 자리 — 이 PC 다리가 있어도 서버 로그인(중앙 컴퓨터)이다 · 이 PC 로그인 · 도구 다리 0번", () => {
    const d = ok("pc6");
    assert.deepEqual(d.starts, ["claude"], `중앙 로그인을 시작하지 않았다: ${JSON.stringify(d.starts)}`);
    assert.deepEqual([d.pcCalls, d.toolCalls, d.calls], [[], [], []]);
  });
  await t("화면 오류 없음", () => { assert.deepEqual(R.errors, []); });
}

console.log(`\napp-ai-login: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
