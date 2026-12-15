// 데스크톱 e2e 시험용 게이트웨이의 터미널 왕복(nodeTerminal · controlModeOutput) — 사양 시험 (#6261).
//
// 사양: N4 «웹에서 이 컴퓨터로 터미널» 은 그 컴퓨터의 셸이 계산한 표지가 **터미널 출력 흐름(%output)으로** 돌아올 때만 통과한다.
//  · 출력이 알림 경계 · 바이너리 프레임 경계에서 쪼개져 와도(한글 같은 여러 바이트 글자 포함) 이어서 읽는다.
//  · 친 명령이 메아리친 것만으로는 통과하지 않는다. 제한 시간이 지난 뒤 진단으로 뜬 화면(cap)에 표지가 보여도 통과하지 않는다 —
//    출력 중계가 고장 나도 화면 뜨기만 되면 초록이 되는 구멍이다(격리 리뷰 지적).
//  · 도중에 노드 연결이 끊기면 제한 시간을 다 기다리지 않고 곧바로 «끊겼다» 로 끝난다. 세션 만들기가 실패하면 그 단계에서 멈춘다.
//
// 엣지 표(행마다 아래 시나리오 하나 이상)
//  | 출력 풀기 — 8진 탈출 \015\012 · 백슬래시 \134(두 개면 두 개) · %extended-output · CR 줄끝 · 제어 모드 시작 글 · 줄 끝 없는 꼬리
//  | 정상 — 표지가 %output 두 줄로 쪼개짐 · 한글이 바이너리 프레임 경계에서 쪼개짐 → 통과 · 꼬리에 한글 · 세션 지움
//  | 메아리만 · 늦은 화면(cap)과 늦은 %output 에만 표지 → 실패(timeout)
//  | 연 직후 연결 끊김 → 곧바로(제한 시간보다 훨씬 먼저) 실패 · 단계에 «ws-closed»
//  | 세션 만들기 실패 → 단계 create · 채널을 열지 않는다
//  가짜 에이전트는 진짜 /node/ws 로 붙는다(등록이 준 노드 토큰) — 시험용 게이트웨이의 문 · 요청 · 채널 길을 그대로 지난다.
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { startFixtureGateway, controlModeOutput } from "./fixture-gateway.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
let n = 0;
const ok = (name) => { n++; console.log(`ok  ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond, ms = 5000) => { const until = Date.now() + ms; while (Date.now() < until) { if (cond()) return true; await sleep(20); } return false; };

// ── 출력 풀기(순수) ──
{
  const r = controlModeOutput("\x1bP1000p%begin 1 1 0\n%end 1 1 0\n%output %0 echo hi\\015\\012\n%output %3 a\\134\\134b\\134101\r\n%extended-output %0 12 : ext\n%output %0 par");
  assert.equal(r.out, "echo hi\r\na\\\\b\\101ext", JSON.stringify(r.out));
  assert.equal(r.rest, "%output %0 par", "줄 끝이 아직 안 온 꼬리는 다음 조각으로 넘긴다");
  ok("D1 출력 풀기 — 8진 탈출 · 백슬래시 두 개(\\134\\134)는 두 개 · \\134 뒤 숫자는 글 · extended-output · CR · 시작 글 · 꼬리");
}
{
  const a = controlModeOutput("%output %0 LIVELY_E2E_\n");
  const b = controlModeOutput("%output %0 42_OK\\015\\012\n");
  assert.ok((a.out + b.out).includes("LIVELY_E2E_42_OK"));
  assert.ok(!controlModeOutput("%output %0 echo LIVELY_E2E_$((6*7))_OK\\015\\012\n").out.includes("LIVELY_E2E_42_OK"), "친 명령의 메아리엔 표지가 없다");
  ok("D2 알림 두 줄로 쪼개진 표지는 이어 붙여 찾는다 · 친 명령의 메아리엔 표지가 없다");
}

// ── 가짜 에이전트로 nodeTerminal ──
const frame = (chan, payload) => { const p = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8"); const h = Buffer.alloc(5); h[0] = 1; h.writeUInt32BE(chan, 1); return Buffer.concat([h, p]); };
const LINES = ["echo LIVELY_E2E_$((6*7))_OK"], EXPECT = "LIVELY_E2E_42_OK";
const TOKEN = "e2e-user-token";
const box = mkdtempSync(join(tmpdir(), "e2e-term-"));
const gw = await startFixtureGateway({ root: ROOT, box, token: TOKEN, page: { html: "<!doctype html>", css: [] }, nodeAgent: false });
try {
  const reg = await (await fetch(`${gw.url}/api/ui/nodes`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ id: "fake-node", name: "fake" }) })).json();
  assert.match(String(reg.token), /^lvk_/, "등록이 노드 토큰을 준다");

  /** 진짜 /node/ws 로 붙는 가짜 에이전트 — behave(m, ws) 가 게이트웨이의 요청에 답한다. */
  const agent = async (behave) => {
    const before = gw.nodeEvents.filter((e) => e.kind === "hello").length;
    const ws = new WebSocket(`${gw.url.replace(/^http/, "ws")}/node/ws`, { headers: { authorization: `Bearer ${reg.token}` } });
    await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
    const seen = [];
    ws.on("message", (raw, isBinary) => { if (isBinary) return; const m = JSON.parse(String(raw)); seen.push(m); behave(m, ws); });
    ws.send(JSON.stringify({ t: "hello", ver: 1, node: "fake-node", platform: process.platform, caps: [], harnesses: ["shell"] }));
    assert.ok(await waitFor(() => gw.nodeEvents.filter((e) => e.kind === "hello").length > before), "게이트웨이가 hello 를 받았다");
    const closes = () => gw.nodeEvents.filter((e) => e.kind === "ws-close").length;
    return { ws, seen, done: async () => { const c = closes(); try { ws.terminate(); } catch { /* 이미 닫힘 */ } await waitFor(() => closes() > c || ws.readyState === WebSocket.CLOSED); await sleep(50); } };
  };
  const res = (ws, m, data, okv = true, error) => ws.send(JSON.stringify({ t: "res", id: m.id, ok: okv, ...(okv ? { data } : { error }) }));

  // 정상 — 표지가 알림 두 줄로 · 한글이 프레임 경계에서 쪼개져 온다
  {
    const a = await agent((m, ws) => {
      if (m.t === "req" && m.op === "create") res(ws, m, { id: "s-good", label: "e2e-terminal" });
      else if (m.t === "open") ws.send(JSON.stringify({ t: "opened", chan: m.chan }));
      else if (m.t === "ctl" && m.m?.t === "i" && String(m.m.d).endsWith("\r")) {
        const chan = m.chan, typed = String(m.m.d).slice(0, -1);
        ws.send(frame(chan, `%output %0 ${typed}\\015\\012\n`));
        const han = Buffer.from("%output %0 한글 출력\n", "utf8"), cut = han.indexOf(Buffer.from("한", "utf8")) + 1;   // «한» 의 가운데를 자른다
        ws.send(frame(chan, han.subarray(0, cut)));
        ws.send(frame(chan, han.subarray(cut)));
        ws.send(frame(chan, "%output %0 LIVELY_E2E_\n"));
        ws.send(frame(chan, "%output %0 42_OK\\015\\012\n"));
      } else if (m.t === "req" && m.op === "kill") res(ws, m, { ok: true });
    });
    const r = await gw.nodeTerminal({ lines: LINES, expect: EXPECT, timeoutMs: 8000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.step, "found");
    assert.equal(r.killed, true);
    assert.ok(r.tail.includes("한글 출력"), `프레임 경계에서 쪼개진 한글도 온전히 — tail=${JSON.stringify(r.tail)}`);
    const input = a.seen.find((m) => m.t === "ctl" && m.m?.t === "i");
    assert.equal(input?.m.d, `${LINES[0]}\r`, "명령 한 줄을 Enter 와 함께 친다");
    assert.ok(a.seen.some((m) => m.t === "req" && m.op === "kill" && m.args?.id === "s-good"), "그 세션을 지운다");
    await a.done();
    ok("T1 정상 — 쪼개진 표지 · 쪼개진 한글을 이어 읽어 통과 · 친 명령 · 세션 지움");
  }

  // 메아리만 — 표지는 제한 시간 뒤의 화면 뜨기(cap)와 늦은 %output 에만 있다
  {
    const a = await agent((m, ws) => {
      if (m.t === "req" && m.op === "create") res(ws, m, { id: "s-echo" });
      else if (m.t === "open") ws.send(JSON.stringify({ t: "opened", chan: m.chan }));
      else if (m.t === "ctl" && m.m?.t === "i") ws.send(frame(m.chan, `%output %0 ${String(m.m.d).replace(/\r$/, "")}\n`));
      else if (m.t === "ctl" && m.m?.t === "cap") {
        ws.send(frame(m.chan, `%begin 9 9 0\n${EXPECT}\n%end 9 9 0\n`));
        ws.send(frame(m.chan, `%output %0 ${EXPECT}\\015\\012\n`));
      } else if (m.t === "req" && m.op === "kill") res(ws, m, { ok: true });
    });
    const r = await gw.nodeTerminal({ lines: LINES, expect: EXPECT, timeoutMs: 2500 });
    assert.equal(r.ok, false, `늦은 화면에 표지가 보여도 통과하면 안 된다 — ${JSON.stringify(r)}`);
    assert.equal(r.step, "timeout");
    assert.ok(a.seen.some((m) => m.t === "ctl" && m.m?.t === "cap"), "진단으로 화면은 떴다");
    await a.done();
    ok("T2 메아리만 → 실패(timeout) · 제한 시간 뒤 화면 뜨기 · 늦은 출력의 표지로 뒤집히지 않는다");
  }

  // 연 직후 연결 끊김 — 제한 시간(8초)을 다 기다리지 않는다
  {
    const a = await agent((m, ws) => {
      if (m.t === "req" && m.op === "create") res(ws, m, { id: "s-drop" });
      else if (m.t === "open") { ws.send(JSON.stringify({ t: "opened", chan: m.chan })); setTimeout(() => ws.terminate(), 100); }
    });
    const t0 = Date.now();
    const r = await gw.nodeTerminal({ lines: LINES, expect: EXPECT, timeoutMs: 8000 });
    const took = Date.now() - t0;
    assert.equal(r.ok, false);
    assert.match(String(r.step), /ws-closed/, JSON.stringify(r));
    assert.ok(took < 3000, `끊기면 곧바로 끝난다 — ${took}ms`);
    assert.equal(r.killed, false, "끊긴 노드의 세션은 못 지운다(그대로 알린다)");
    await a.done();
    ok(`T3 연 직후 연결 끊김 → ${took}ms 만에 «ws-closed» 로 끝난다(제한 시간 8초)`);
  }

  // 세션 만들기 실패
  {
    const a = await agent((m, ws) => { if (m.t === "req" && m.op === "create") res(ws, m, null, false, "디스크 공간이 부족합니다"); });
    const r = await gw.nodeTerminal({ lines: LINES, expect: EXPECT, timeoutMs: 3000 });
    assert.equal(r.ok, false);
    assert.equal(r.step, "create");
    assert.match(String(r.error), /디스크 공간/);
    assert.ok(!a.seen.some((m) => m.t === "open"), "채널을 열지 않는다");
    await a.done();
    ok("T4 세션 만들기 실패 → 단계 create · 그 사유 · 채널을 열지 않는다");
  }
} finally {
  await gw.close();
  rmSync(box, { recursive: true, force: true });
}
console.log(`ok  시험용 게이트웨이 터미널 왕복 — ${n}건`);
