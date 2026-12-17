// 가져오기 연결 도우미의 턴 끝 훅(시드 connect-turn-guard) — **훅 프로세스를 실제로 띄워** 가짜 게이트웨이에 붙이고, 출력(막기 여부)과
//  게이트웨이가 받은 요청(부른 주소 · 세션 · 인증)으로 본다. 판정 본체는 서버(src/sessions/connect-step.test.ts · connect-run.test.ts U1~U6).
//  ⚠ 훅을 import 하지 않는다 — 모듈 끝에서 process.exit(0) 을 불러 시험 프로세스를 먼저 죽인다(file-link-guard.test 머리말).
//
//  상민 2026-12-17: «postgres 하다가 여기서 멈출게요 눌렀는데 도우미가 끝나 버림 · 뒤에 앱 남았으면 정지 안 되게 · 스탑 훅 같은 걸로» ·
//   «선택지는 항상 유저에게 표시해 줘야 한다는 걸 인지시켜야».
//  이 훅이 틀렸을 때 나는 일:
//   🔴 막아야 할 때 못 막으면 — 도우미가 말로만 묻거나 멈추고 턴을 끝내, 창이 «확인이 필요해요» 에서 멈춘다(남은 앱으로 안 간다).
//   🔴 막지 말아야 할 때 막으면 — 카드를 걸고 기다리는 도우미 · 가져오기와 무관한 세션의 턴이 늘어난다.
//   🔴 이미 한 번 이어 간 턴을 또 막으면 — 턴이 끝나지 않는다.
//   🔴 모든 세션의 턴 끝마다 망에 나가면 — 가져오기와 무관한 세션이 느려진다.
//
//  엣지 표(사양 spec.md «스탑 훅»)
//   K1 이미 이어 간 턴(stop_hook_active) → 출력 없음 · 게이트웨이 0회
//   K2 ★ 도우미 자리(작업 폴더 liv)가 아니다 → 출력 없음 · 게이트웨이 0회
//   K4 ★ 서버가 hold → decision:block + 서버가 준 말 그대로
//   K5 서버 hold false · 500 · 404(옛 서버) · 시간 초과 · 깨진 응답 · 토큰 없음 · 세션 id 없음 → 출력 없음(모르면 막지 않는다)
//   K6 Stop 아닌 이벤트 → 출력 없음 · 0회
//   K7 ★ 배선 — 부른 주소(/api/ui/me/connect/turn?session_id=<LIVELY_SESSION_ID>) · Bearer 토큰 · 세션 · 워크스페이스 머리글 · /mcp 꼬리 걷기
//   K8 시드 등록 — default-content 의 훅 행이 예제 파일과 같고(Stop · all · 켜짐), sync 별칭 없이 제 파일을 쓴다
//  red 입증(mutation — 고친 뒤 되돌렸다): stop_hook_active 를 안 보면 K1 · 자리 게이트를 빼면 K2 · hold 를 안 보면 K5(hold false) 가 빨갛다.
//
// 실행: node kit/hooks/connect-turn-guard.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv, sandboxEnv } from "../testlib/os-sandbox.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(HERE, "examples", "connect-turn-guard.org-hook.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ctg-"));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ctg-home-"));   // ~/.lively 가 비어 있는 홈 — 실 토큰 파일을 읽지 않게
let pass = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };

/** 가짜 게이트웨이 — 받은 요청을 적고, reply(req) 가 준 대로 답한다(null = 답하지 않음 · 시간 초과용). */
const seen = [];
let reply = () => ({ status: 200, body: { hold: false, why: "no-step" } });
const server = http.createServer((req, res) => {
  seen.push({ url: req.url, auth: req.headers.authorization, session: req.headers["x-lively-session"], ws: req.headers["x-lively-workspace"] });
  const r = reply(req);
  if (r === null) return;   // 끝내 답하지 않는다
  res.writeHead(r.status, { "content-type": "application/json" });
  res.end(typeof r.body === "string" ? r.body : JSON.stringify(r.body));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const GW = `http://127.0.0.1:${server.address().port}`;

/** 훅을 한 번 띄운다 → { status, out(JSON|null), raw }. env 는 오프라인 조각 뒤에 덮어 쓴다(뒤 키가 이긴다). */
function hook(input, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [HOOK], {
      env: { ...process.env, ...sandboxEnv({ tmp: TMP, home: HOME }), ...offlineLivelyEnv(), LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", LVLY_TENANT_SLUG: "",
        LIVELY_HOME: HOME, LIVELY_TOKEN: "tok-ctg", LIVELY_GATEWAY_URL: GW, LIVELY_SESSION_ID: "box-u1-helper", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    p.stdout.on("data", (c) => { stdout += c; });
    const kill = setTimeout(() => p.kill("SIGKILL"), 15000);
    p.on("close", (status) => {
      clearTimeout(kill);
      const raw = stdout.trim();
      let out = null; try { out = raw ? JSON.parse(raw) : null; } catch { out = { unparsable: raw }; }
      resolve({ status, out, raw });
    });
    p.stdin.end(JSON.stringify(input));
  });
}
const STOP = (extra = {}) => ({ session_id: "conv-1", hook_event_name: "Stop", stop_hook_active: false, cwd: "/work/personal/liv", last_assistant_message: "여기서 멈췄어요.", ...extra });
const HOLD = { hold: true, why: "open-step", reason: "[라이블리 — 가져오기 연결 도우미] 이대로 턴을 끝내면 안 됩니다. …\n2. session_connect_step { app:\"PostgreSQL\", outcome:\"done\" }" };

try {
  {
    seen.length = 0; reply = () => ({ status: 200, body: HOLD });
    const r = await hook(STOP());
    assert.equal(r.status, 0);
    assert.equal(r.out?.decision, "block", `★ 서버가 붙들라는데 막지 않았다 — 창이 «확인이 필요해요» 에서 멈춘다: ${r.raw}`);
    assert.equal(r.out.reason, HOLD.reason, "서버가 준 말을 바꿨다");
    ok("K4 ★ 서버가 hold → decision:block + 서버가 준 말 그대로");
    // K7 배선
    assert.equal(seen.length, 1, "게이트웨이를 한 번만 불러야 한다");
    assert.equal(seen[0].url, "/api/ui/me/connect/turn?session_id=box-u1-helper", "★ 엉뚱한 문 · 다른 세션을 물었다");
    assert.equal(seen[0].auth, "Bearer tok-ctg");
    assert.equal(seen[0].session, "box-u1-helper");
    ok("K7 배선 — /api/ui/me/connect/turn?session_id=<LIVELY_SESSION_ID> · Bearer · x-lively-session");
  }
  {
    seen.length = 0; reply = () => ({ status: 200, body: HOLD });
    const r = await hook(STOP(), { LIVELY_GATEWAY_URL: `${GW}/mcp`, LVLY_TENANT_SLUG: "acme-1a2b" });
    assert.equal(r.out?.decision, "block", r.raw);
    assert.equal(seen[0]?.url, "/api/ui/me/connect/turn?session_id=box-u1-helper", "/mcp 꼬리를 걷지 않았다");
    assert.equal(seen[0]?.ws, "acme-1a2b", "워크스페이스 머리글이 없다 — 여러 워크스페이스 게이트웨이가 다른 곳의 칸을 본다");
    ok("K7b 게이트웨이 주소의 /mcp 꼬리를 걷고 · 워크스페이스 머리글을 싣는다");
  }
  {
    seen.length = 0; reply = () => ({ status: 200, body: HOLD });
    const r = await hook(STOP({ stop_hook_active: true }));
    assert.equal(r.raw, "", `★ 이미 이어 간 턴을 또 막았다 — 턴이 끝나지 않는다: ${r.raw}`);
    assert.equal(seen.length, 0, "이어 간 턴인데 게이트웨이를 불렀다");
    ok("K1 이미 이어 간 턴(stop_hook_active) → 출력 없음 · 게이트웨이 0회");
  }
  {
    seen.length = 0; reply = () => ({ status: 200, body: HOLD });
    for (const cwd of ["/work/shared/project/6527", "/Users/u/workspace/liv-notes", "/Users/u/liv/sub"]) {
      const r = await hook(STOP({ cwd }));
      assert.equal(r.raw, "", `도우미 자리가 아닌데(${cwd}) 막았다: ${r.raw}`);
    }
    assert.equal(seen.length, 0, "★ 도우미 자리가 아닌 세션의 턴 끝마다 게이트웨이에 나갔다");
    ok("K2 ★ 도우미 자리(작업 폴더 liv)가 아니면 출력 없음 · 게이트웨이 0회");
  }
  {
    seen.length = 0; reply = () => ({ status: 200, body: HOLD });
    for (const ev of ["UserPromptSubmit", "PostToolUse", "SubagentStop", ""]) {
      const r = await hook(STOP({ hook_event_name: ev }));
      assert.equal(r.raw, "", `${ev || "(빈 이벤트)"} 에서 출력했다: ${r.raw}`);
    }
    assert.equal(seen.length, 0);
    ok("K6 Stop 아닌 이벤트 → 출력 없음 · 게이트웨이 0회");
  }
  {
    const cases = [
      ["hold false", () => ({ status: 200, body: { hold: false, why: "ask-open" } })],
      ["hold false 인데 말이 실려 왔다", () => ({ status: 200, body: { hold: false, why: "ended", reason: HOLD.reason } })],
      ["hold true 인데 말이 비었다", () => ({ status: 200, body: { hold: true, reason: "  " } })],
      ["500", () => ({ status: 500, body: { error: "boom" } })],
      ["404(옛 서버 — 문이 없다)", () => ({ status: 404, body: { error: "not found" } })],
      ["깨진 응답", () => ({ status: 200, body: "{not json" })],
    ];
    for (const [name, fn] of cases) {
      seen.length = 0; reply = fn;
      const r = await hook(STOP());
      assert.equal(r.status, 0, name);
      assert.equal(r.raw, "", `★ ${name} 인데 막았다(모르면 막지 않는다): ${r.raw}`);
      assert.equal(seen.length, 1, `${name} — 게이트웨이를 묻지 않았다(배선)`);
    }
    seen.length = 0; reply = () => ({ status: 200, body: HOLD });
    const noTok = await hook(STOP(), { LIVELY_TOKEN: "" });
    assert.equal(noTok.raw, ""); assert.equal(seen.length, 0, "토큰 없이 게이트웨이에 나갔다");
    const noSid = await hook(STOP(), { LIVELY_SESSION_ID: "" });
    assert.equal(noSid.raw, ""); assert.equal(seen.length, 0, "세션 id 없이 게이트웨이에 나갔다");
    const badSid = await hook(STOP(), { LIVELY_SESSION_ID: "../../etc" });
    assert.equal(badSid.raw, ""); assert.equal(seen.length, 0, "세션 id 꼴이 아닌데 나갔다");
    seen.length = 0; reply = () => null;   // 답하지 않는다
    const t0 = Date.now();
    const slow = await hook(STOP());
    assert.equal(slow.raw, "", "시간 초과인데 막았다");
    assert.ok(Date.now() - t0 < 10_000, "시간 초과를 기다리느라 턴 끝을 오래 붙잡았다");
    ok("K5 hold false · 빈 말 · 500 · 404 · 깨진 응답 · 시간 초과 · 토큰 없음 · 세션 id 없음 → 출력 없음(모르면 막지 않는다)");
  }
  {
    //  K8 시드 등록 — default-content 의 훅 행(Stop · all · 켜짐)이 예제 파일과 바이트로 같다(sync-seed-hooks 가 굳힌 것).
    const dc = fs.readFileSync(path.join(HERE, "..", "..", "src", "org", "delivery", "default-content.ts"), "utf8");
    const at = dc.indexOf('"id": "connect-turn-guard"');
    assert.ok(at > 0, "★ 시드 훅 행이 없다 — 워크스페이스에 이 훅이 심기지 않는다");
    const row = dc.slice(at, dc.indexOf('\n  }', at));
    assert.match(row, /"event": "Stop"/);
    assert.match(row, /"harness": "all"/, "codex 도우미에도 걸려야 한다");
    assert.match(row, /"enabled": true/);
    const src = JSON.parse(row.slice(row.indexOf('"source_code": ') + '"source_code": '.length).trim());
    assert.equal(src, fs.readFileSync(HOOK, "utf8"), "시드 행의 본문이 예제 파일과 다르다 — node scripts/sync-seed-hooks.mjs");
    ok("K8 시드 등록 — Stop · all · 켜짐 · 본문 == 예제 파일");
  }
} finally {
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.rmSync(HOME, { recursive: true, force: true });
}
console.log(`\n${pass} passed`);
