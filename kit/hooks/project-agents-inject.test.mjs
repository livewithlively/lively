// 실행 세션 DB 바인딩 기반 AGENTS 주입 E2E — 가짜 게이트웨이 + 실제 훅 프로세스.
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.resolve(process.argv[2] || process.env.PROJECT_AGENTS_HOOK || path.join(here, "examples", "project-agents-inject.org-hook.mjs"));
const AGENTS = { 11: "# 프로젝트 11 규칙\n- 커밋 전 빌드\n", 22: "# 프로젝트 22 규칙\n- 다른 규칙\n", 33: "X".repeat(40 * 1024) };
let pass = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };

async function startGateway() {
  const hits = [];
  const acks = [];
  const states = new Map();
  let fail = false;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://test");
    hits.push({ url: req.url, session: req.headers["x-lively-session"] });
    const ack = /^\/api\/ui\/execution-sessions\/([^/]+)\/project-context\/applied$/.exec(u.pathname);
    if (ack && req.method === "POST") {
      let raw = "";
      req.setEncoding("utf8"); req.on("data", (c) => { raw += c; }); req.on("end", () => {
        const sid = decodeURIComponent(ack[1]);
        let revision = -1; try { revision = Number(JSON.parse(raw || "{}").revision); } catch { /* 400 below */ }
        const state = states.get(sid);
        if (!state || !Number.isSafeInteger(revision) || revision < 0 || revision > state.revision) {
          res.writeHead(400); res.end(); return;
        }
        state.applied_revision = Math.max(Number(state.applied_revision || 0), revision);
        acks.push({ sid, revision, session: req.headers["x-lively-session"] });
        res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    const m = /^\/api\/ui\/execution-sessions\/([^/]+)\/project-context$/.exec(u.pathname);
    if (!m) { res.writeHead(404); res.end(); return; }
    if (fail) { res.writeHead(500); res.end(); return; }
    const sid = decodeURIComponent(m[1]);
    const state = states.get(sid) || { found: false, project_id: null, revision: 0, binding_epoch: 0 };
    const known = Number(u.searchParams.get("knownRevision"));
    const changed = known !== state.revision;
    const content = state.content ?? (state.project_id ? AGENTS[state.project_id] : undefined);
    res.writeHead(200, { "content-type": "application/json" });
    const view = { ...state, session_id: sid, changed, ...(changed && content !== undefined ? { content } : {}) };
    if (!state.found && view.run_guide?.revision === u.searchParams.get("knownGuideRevision")) delete view.run_guide;
    res.end(JSON.stringify(view));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}`, hits, acks, states, setFail: (v) => { fail = v; } };
}

async function runHook(cwd, base, env = {}, input = {}) {
  const child = spawn(process.execPath, [HOOK], {
    cwd,
    env: { ...process.env, ...offlineLivelyEnv(), LIVELY_TOKEN: "test-token", LIVELY_GATEWAY_URL: base, LIVELY_HOME: cwd,
      LIVELY_SESSION_ID: "", CODEX_THREAD_ID: "", CODEX_SESSION_ID: "", CLAUDE_SESSION_ID: "",
      LIVELY_RUN_NESTED: "", LIVELY_SESSION_KIND: "human", LVLY_TENANT_SLUG: "", LIVELY_HOOK_TURN_FILE: "", ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.end(JSON.stringify({ cwd, prompt: "이 프로젝트 어떻게 되고 있어?", ...input }));
  let out = ""; child.stdout.on("data", (c) => { out += c; });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 0, `훅은 항상 exit 0 — 실제 ${code}`);
  return out;
}
const statePathOf = (sid, base) => path.join(os.tmpdir(), "lively-hooks",
  createHash("sha256").update(JSON.stringify([base, "", sid])).digest("hex") + ".projagents");
const namingPathOf = (sid) => path.join(os.tmpdir(), "lively-hooks", `${sid}.naming`);   // #5552

async function main() {
  const gw = await startGateway();
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "lively-agentsinject-"));
  const sids = [];
  // run-tests가 파일 단위를 병렬 실행해도 tmp 상태파일이 서로 충돌하지 않게 프로세스별 id를 쓴다.
  const sid = (n) => { const id = `box-test-${process.pid}-${n}`; sids.push(id); return id; };
  try {
    {
      const id = sid("scope");
      const dir = path.join(root, "lively-hooks");
      await fsp.mkdir(dir, { recursive: true });
      const legacy = path.join(dir, `${id}.projagents`);
      const old = JSON.stringify({ revision: 0, guide: "8", project_id: 9822, agent: true });
      await fsp.writeFile(legacy, old);
      const prompt = async (gateway, slug, body) => {
        gateway.states.set(id, { found: false, project_id: null, revision: 0, run_guide: { revision: "8", body } });
        return (await runHook(root, gateway.base, { LIVELY_SESSION_ID: id, LVLY_TENANT_SLUG: slug,
          TMPDIR: root, TMP: root, TEMP: root })).trim();
      };
      const other = await startGateway();
      try {
        assert.equal(await prompt(gw, "alpha-private", "가 웍스 안내"), "가 웍스 안내");
        assert.equal(await prompt(gw, "beta-private", "나 웍스 안내"), "나 웍스 안내");
        assert.equal(await prompt(other, "alpha-private", "다 웍스 안내"), "다 웍스 안내");
        assert.equal(await prompt(gw, "alpha-private", "가 웍스 안내"), "");
        assert.equal(await fsp.readFile(legacy, "utf8"), old);
        for (const name of await fsp.readdir(dir)) {
          assert.doesNotMatch(name + await fsp.readFile(path.join(dir, name), "utf8"), /웍스 안내|private|test-token|127\.0\.0\.1/);
        }
      } finally { other.server.close(); }
      ok("같은 홈·세션 번호라도 게이트웨이·웍스별로 첫 안내를 받으며 출처가 없는 옛 판은 건드리지 않는다");
    }
    {
      const id = sid("unbound");
      const prompt = () => runHook(root, gw.base, { LIVELY_SESSION_ID: id });
      const set = (revision, body) => gw.states.set(id, {
        found: false, project_id: null, revision: 0, run_guide: { revision, body },
      });
      set("0", "첫 대화의 공통 지시");
      assert.equal((await prompt()).trim(), "첫 대화의 공통 지시");
      assert.equal((await prompt()).trim(), "");
      assert.equal(new URL(gw.hits.at(-1).url, gw.base).searchParams.get("knownGuideRevision"), "0");
      assert.doesNotMatch(await fsp.readFile(statePathOf(id, gw.base), "utf8"), /공통 지시/);
      set("1", "변경한 공통 지시");
      assert.equal((await prompt()).trim(), "변경한 공통 지시");
      assert.equal((await prompt()).trim(), "");
      assert.equal(gw.acks.some(x => x.sid === id), false, "소속이 생기기 전에는 소속 변경 확인을 보내지 않는다");
      gw.states.set(id, { found: true, project_id: 11, revision: 1, run_guide: { revision: "1", body: "변경한 공통 지시" } });
      const bound = await prompt();
      assert.match(bound, /프로젝트 11 규칙/);
      assert.doesNotMatch(bound, /공통 지시/);
      ok("미지정인 대화도 안내문을 새 판마다 한 번만 받고 나중에 프로젝트에 붙인다");
    }
    {
      const a = sid("role-a"), b = sid("role-b");
      gw.states.set(a, { found: true, project_id: null, revision: 1, agent_context: "문장 점검 담당" });
      gw.states.set(b, { found: true, project_id: null, revision: 1, agent_context: "자료 조사 담당" });
      const talk = s => runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      const [left, right] = await Promise.all([talk(a), talk(b)]);
      assert.equal(left.trim(), "문장 점검 담당");
      assert.equal(right.trim(), "자료 조사 담당");
      assert.equal((await talk(a)).trim(), "");
      gw.states.set(a, { found: true, project_id: null, revision: 2 });
      assert.match(await talk(a), /담당.*해제/);
      assert.equal((await talk(b)).trim(), "");
      ok("프로젝트 없는 같은 홈의 두 대화도 각각 지정한 담당만 주입하고 해제한다");
    }
    {
      const id = sid("guide");
      const prompt = () => runHook(root, gw.base, { LIVELY_SESSION_ID: id });
      const state = (revision, project_id, version, body) => gw.states.set(id, {
        found: true, project_id, revision, run_guide: { revision: version, body },
      });
      state(1, null, "0", "웍스 안내 첫 판");
      assert.equal((await prompt()).trim(), "웍스 안내 첫 판");
      assert.equal((await prompt()).trim(), "");
      state(2, 11, "0", "웍스 안내 첫 판");
      const changed = await prompt();
      assert.match(changed, /프로젝트 11 규칙/);
      assert.doesNotMatch(changed, /웍스 안내/);
      state(3, 11, "1", "웍스 안내 둘째 판");
      const second = await prompt();
      assert.equal(second.split("웍스 안내 둘째 판").length, 2);
      state(4, null, "2", "");
      assert.match(await prompt(), /안내문을 해제/);
      ok("공통 안내는 새 판마다 한 번만 받으며 프로젝트 이동으로 반복되지 않는다");
    }
    {
      const s = sid("f1"); gw.states.set(s, { found: true, project_id: 11, revision: 1, binding_epoch: 1 });
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.ok(out.includes("# 프로젝트 11 규칙") && out.includes("#11"));
      assert.equal(gw.hits.at(-1).session, s);
      assert.deepEqual(gw.acks.at(-1), { sid: s, revision: 1, session: s });
      ok("B1 관리 세션 → DB 프로젝트 본문 주입");
    }
    {
      const s = sid("f2"); gw.states.set(s, { found: true, project_id: 11, revision: 1, binding_epoch: 1 });
      await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.equal(out.trim(), "");
      assert.equal(gw.hits.length - before, 1, "매 턴 revision 조회는 한 번, 본문은 생략");
      assert.match(gw.hits.at(-1).url, /knownRevision=1/);
      ok("같은 revision → 본문 재주입 없음");
    }
    {
      const s = sid("f3"); gw.states.set(s, { found: true, project_id: 11, revision: 1, binding_epoch: 1 });
      await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      gw.states.set(s, { found: true, project_id: 22, revision: 2, binding_epoch: 2 });
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.ok(out.includes("# 프로젝트 22 규칙") && out.includes("#11") && out.includes("더 이상 적용되지 않습니다"));
      ok("B4 전환 → 이전 규칙 무효화 + 새 본문");
    }
    {
      const s = sid("f4"); gw.states.set(s, { found: true, project_id: 11, revision: 1, binding_epoch: 1 });
      await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      gw.states.set(s, { found: true, project_id: null, revision: 2, binding_epoch: 2 });
      const out1 = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      const out2 = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.ok(out1.includes("#11") && out1.includes("더 이상 적용되지 않습니다"));
      assert.equal(out2.trim(), "");
      assert.deepEqual(gw.acks.at(-1), { sid: s, revision: 2, session: s });
      ok("B5 해제 → 무효화 한 번");
    }
    {
      const cwd = path.join(root, "shared-cwd"); await fsp.mkdir(cwd);
      const marker = path.join(cwd, "sentinel.txt"); await fsp.writeFile(marker, "keep");
      const a = sid("f5a"), b = sid("f5b");
      gw.states.set(a, { found: true, project_id: 11, revision: 1, binding_epoch: 1 });
      gw.states.set(b, { found: true, project_id: 22, revision: 1, binding_epoch: 1 });
      const [oa, ob] = await Promise.all([runHook(cwd, gw.base, { LIVELY_SESSION_ID: a }), runHook(cwd, gw.base, { LIVELY_SESSION_ID: b })]);
      assert.ok(oa.includes("프로젝트 11") && !oa.includes("프로젝트 22"));
      assert.ok(ob.includes("프로젝트 22") && !ob.includes("프로젝트 11"));
      assert.deepEqual((await fsp.readdir(cwd)).sort(), ["sentinel.txt"]);
      assert.equal(await fsp.readFile(marker, "utf8"), "keep");
      ok("B3 같은 cwd·서로 다른 실행 세션 → 격리 + cwd 무변형");
    }
    {
      const native = `thread-${process.pid}-abcdef`;
      const execution = `codex-${native}`; sids.push(execution);
      gw.states.set(execution, { found: true, project_id: 11, revision: 1, binding_epoch: 1 });
      const out = await runHook(root, gw.base, { LIVELY_HARNESS: "codex" }, { session_id: native });
      assert.ok(out.includes("프로젝트 11"));
      assert.equal(gw.hits.at(-1).session, execution);
      ok("B2 외부 Codex stdin session_id → codex-* 실행 ID");
    }
    {
      // 외부 Claude Code(러너가 --harness 를 못 받은 설치) — 러너 규약상 하네스 미지정=claude. 실행 ID 가 없어 no-op 이 되면
      //  안 된다(그러면 임의 cwd 에서 연 세션은 영영 프로젝트 맥락을 못 받는다).
      const native = `thread-${process.pid}-claude`;
      const execution = `claude-${native}`; sids.push(execution);
      gw.states.set(execution, { found: true, project_id: 22, revision: 1, binding_epoch: 1 });
      const out = await runHook(root, gw.base, {}, { session_id: native });
      assert.ok(out.includes("프로젝트 22"));
      assert.equal(gw.hits.at(-1).session, execution);
      ok("B2' 하네스 미지정 + stdin session_id → claude-* 실행 ID(러너 기본값 규약)");
    }
    {
      const s = sid("f7"); gw.states.set(s, { found: true, project_id: 11, revision: 1, binding_epoch: 1 });
      gw.setFail(true); const out1 = await runHook(root, gw.base, { LIVELY_SESSION_ID: s }); gw.setFail(false);
      assert.equal(out1.trim(), ""); assert.equal(fs.existsSync(statePathOf(s, gw.base)), false);
      assert.ok(!gw.acks.some((a) => a.sid === s), "조회 실패를 applied로 오인하면 안 된다");
      const out2 = await runHook(root, gw.base, { LIVELY_SESSION_ID: s }); assert.ok(out2.includes("프로젝트 11"));
      assert.ok(fs.existsSync(statePathOf(s, gw.base)), "재시도에 성공해야 이 게이트웨이의 적용 상태를 남긴다");
      ok("B11 조회 실패 → 무출력·다음 턴 재시도");
    }
    {
      const s = sid("f8"); gw.states.set(s, { found: true, project_id: 33, revision: 1, binding_epoch: 1 });
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.ok(out.length < AGENTS[33].length && out.includes("project_get_v6(33)"));
      ok("B12 상한 초과 → 절단 + 전문 안내");
    }
    {
      // Claude Code 와 Cursor 는 훅의 글이 1만 자 안팎을 넘으면 앞부분만 싣는다. 이 훅은 8,300자까지 쓰고 나머지는 다른 훅에 남긴다.
      //  서버에 그 길이를 알려 맞춰 받고, 길이를 모르는 서버가 긴 글을 주면 이 훅이 자른다.
      for (const [harness, room] of [["", 8300], ["claude", 8300], ["cursor", 8300], ["codex", 24576]]) {
        const s = sid(`room-${harness || "none"}`); gw.states.set(s, { found: true, project_id: 33, revision: 1, binding_epoch: 1 });
        const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_HARNESS: harness });
        const asked = gw.hits.filter((h) => h.session === s && !h.url.includes("/applied"));
        assert.deepEqual(asked.map((h) => new URL(h.url, gw.base).searchParams.get("room")), [String(room)], harness);
        const sent = out.slice(out.indexOf("\n\n") + 2).trimEnd();
        assert.equal(sent.length, room, `${harness} 에 실은 글자 수`);
        assert.match(out, /가운데 생략 — 전문은 프로젝트 폴더의 AGENTS\.md, `project_get_v6\(33\)`, session_agent, session_task 로 읽는다/);
      }
      ok("하네스가 전달할 수 있는 길이를 서버에 알리고, 더 긴 글을 받으면 그 길이에 맞춘다");
    }
    {
      // 길이를 모르는 앞 판의 서버 — 앞의 역할과 뒤의 규칙 · 태스크가 모두 남고, 뺀 것이 있다고 적는다. 역할만 있는 글은 뒤의 기억을 뺀다(소환이 다시 싣는다).
      const long = (first, last) => `${first}\n${"중간에 있는 글이다.\n".repeat(1500)}${last}`;
      const role = sid("long-role"), whole = sid("long-whole"), brief = sid("long-brief"), native = "3f1b2c4d-0000-4000-8000-000000000001";
      const pins = { length: 12, receipts: ["a".repeat(64)] }, saved = (s) => JSON.parse(fs.readFileSync(statePathOf(s, gw.base), "utf8")).pins;
      gw.states.set(brief, { found: true, project_id: 11, revision: 1, binding_epoch: 1, content: "맡은 역할과 고정한 기억이다.", agent_pins: pins });
      await runHook(root, gw.base, { LIVELY_SESSION_ID: brief, LIVELY_HARNESS: "claude" }, { session_id: native });
      assert.deepEqual(saved(brief)?.ids, pins.receipts, "배선: 모두 실은 글의 기억은 전했다고 적는다");
      gw.states.set(role, { found: true, project_id: null, revision: 1, binding_epoch: 1, agent_context: long("맡은 역할이다.", "고정한 기억이다."), agent_pins: pins });
      gw.states.set(whole, { found: true, project_id: 11, revision: 1, binding_epoch: 1, content: long("맡은 역할이다.", "## 규칙\n- 먼저 확인한다.\n## 이 세션의 태스크"), agent_pins: pins });
      for (const [s, kept, where] of [[role, ["맡은 역할이다."], "이하 생략 — 전문은 session_agent 로 읽는다"], [whole, ["맡은 역할이다.", "- 먼저 확인한다.", "## 이 세션의 태스크"], "가운데 생략 — 전문은 프로젝트 폴더의 AGENTS.md"]]) {
        const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_HARNESS: "claude" }, { session_id: native });
        for (const k of [...kept, where]) assert.ok(out.includes(k), `${k} 가 빠졌다`);
        assert.ok(out.length <= 8300 + 220, String(out.length));
        assert.equal(saved(s), undefined, "줄인 글의 기억을 전했다고 적지 않는다");
      }
      ok("긴 글을 받아도 역할 · 규칙 · 맡은 태스크가 남고 뺀 자리를 알린다");
    }
    {
      const turn = path.join(root, "turn.json");
      const viaTurn = async (n, content) => {
        const s = sid(n); gw.states.set(s, { found: true, project_id: 11, revision: 1, binding_epoch: 1 });
        const scope = createHash("sha256").update(JSON.stringify([gw.base, "", s])).digest("hex");
        await fsp.writeFile(turn, JSON.stringify({ scope, exec: s, node: "", known: -1, body: { found: true, changed: true, session_id: s, project_id: 11, revision: 1, content } }));
        const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_HOOK_TURN_FILE: turn });
        return { out, asked: gw.hits.filter((h) => h.session === s && !h.url.includes("/applied")).length };
      };
      const fits = await viaTurn("turn-fits", "가".repeat(8300));
      assert.deepEqual([fits.asked, fits.out.split("가").length - 1], [0, 8300], "앞 훅이 받은 답을 그대로 쓴다");
      const long = await viaTurn("turn-long", "가".repeat(8301));
      assert.equal(long.asked, 1, "길이를 알리지 않고 받은 답이면 다시 묻는다");
      assert.ok(long.out.includes("# 프로젝트 11 규칙") && !long.out.includes("가가"), long.out.slice(0, 200));
      ok("앞 훅이 받아 둔 답은 전달할 수 있는 길이일 때만 쓴다");
    }
    {
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, {});
      assert.equal(out.trim(), ""); assert.equal(gw.hits.length, before);
      ok("B7·B17 실행 ID 없음 → no-op");
    }
    {
      const cwd = path.join(root, "marker-ignored"); await fsp.mkdir(path.join(cwd, ".lively"), { recursive: true });
      await fsp.writeFile(path.join(cwd, ".lively", "project.json"), JSON.stringify({ kind: "session", project_id: 11 }));
      const s = sid("f10"); gw.states.set(s, { found: false, project_id: null, revision: 0, binding_epoch: 0 });
      const out = await runHook(cwd, gw.base, { LIVELY_SESSION_ID: s });
      assert.equal(out.trim(), "");
      ok("cwd의 구 session project.json은 소속으로 읽지 않음");
    }
    // ── 첨부 좌표 해석(#3787) ─────────────────────────────────────────────
    //  컴포저는 `- <이름>  [lively:<ref>]` 를 적는다. 이 훅이 그 좌표를 **이 컴퓨터의 절대경로**로 펴 준다.
    //  이 계열이 없으면 #3787 이 조용히 재발한다: 경로가 틀려도 화면엔 아무 표시가 없고, AI 만 엉뚱한 파일을 읽는다.
    {
      const proj = path.join(root, "p11"); await fsp.mkdir(proj, { recursive: true });
      await fsp.writeFile(path.join(proj, "shot.png"), "PNG");
      const s = sid("a1");
      gw.states.set(s, { found: true, project_id: 11, revision: 1, binding_epoch: 1, folder: "project/11", folder_abs_path: proj });
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s },
        { prompt: "이거 봐줘\n\n첨부한 자료:\n- shot.png  [lively:project:11/shot.png]" });
      assert.ok(out.includes(path.join(proj, "shot.png")), "프로젝트 좌표를 이 노드 절대경로로 펴야 한다");
      assert.ok(out.includes("이 컴퓨터 경로"), "있는 파일은 «여기 있다» 로 말해야 한다");
      ok("A1 [lively:project:<id>/…] → 이 노드 절대경로");
    }
    {
      const proj = path.join(root, "p11b"); await fsp.mkdir(proj, { recursive: true });
      const s = sid("a2");
      gw.states.set(s, { found: true, project_id: 11, revision: 1, binding_epoch: 1, folder: "project/11", folder_abs_path: proj });
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s },
        { prompt: "이거 봐줘\n\n첨부한 자료:\n- 없는파일.png  [lively:project:11/없는파일.png]" });
      assert.ok(out.includes("이 컴퓨터에 없습니다"), "없으면 **크게** 말해야 한다");
      assert.ok(out.includes("근처의 다른 파일을 대신 읽지 마세요"), "무음 오답 금지 문구가 이 버그의 핵심 처방이다");
      ok("A2 실물 없음 → 없다고 크게 말한다");
    }
    {
      // 프로젝트 없는 세션(개인 폴더) — cwd 가 곧 개인 루트라 `<cwd>/<rel>` 이 **구성상** 그 자리다.
      const home = path.join(root, "personal-cwd"); await fsp.mkdir(path.join(home, "uploads"), { recursive: true });
      await fsp.writeFile(path.join(home, "uploads", "y.png"), "PNG");
      const s = sid("a3");
      gw.states.set(s, { found: true, project_id: null, revision: 0, binding_epoch: 0 });
      const out = await runHook(home, gw.base, { LIVELY_SESSION_ID: s },
        { prompt: "이거\n\n첨부한 자료:\n- y.png  [lively:personal:m1/uploads/y.png]" });
      assert.ok(out.includes(path.join(home, "uploads", "y.png")), "개인 좌표는 cwd 기준으로 편다");
      ok("A3 프로젝트 없는 세션의 개인 좌표 → cwd 기준");
    }
    {
      // 구 클라이언트(브라우저 캐시) — 헤더에 괄호가 붙고 좌표 표기가 없다. 그래도 접혀야 한다.
      const proj = path.join(root, "p11c"); await fsp.mkdir(proj, { recursive: true });
      await fsp.writeFile(path.join(proj, "old.md"), "#");
      const s = sid("a4");
      gw.states.set(s, { found: true, project_id: 11, revision: 1, binding_epoch: 1, folder: "project/11", folder_abs_path: proj });
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s },
        { prompt: "이거\n\n첨부한 자료(프로젝트 #11 공유 폴더):\n- old.md" });
      assert.ok(out.includes(path.join(proj, "old.md")), "구 판 헤더·맨 상대경로도 계속 접어야 한다");
      ok("A4 구 클라이언트 표기 하위호환");
    }
    {
      // ── #5552 — 서버가 답한 «이 세션에 세션 이름짓기가 지금 먹히나»(naming_open)를 로컬에 받아 둔다. ──
      //  읽는 쪽은 뒤 묶음의 이름짓기 안내 훅이다(그 훅은 네트워크를 안 쓴다). 이어 돌린 시험은 session-name-ask.test.mjs.
      //  🔴 없으면: 안내 훅이 pane env(세션을 연 순간의 값)로만 판정해, 이미 이름이 정해진 세션에 세션 이름짓기를 다시 안내한다.
      const namingOf = (id) => { try { return fs.readFileSync(namingPathOf(id), "utf8"); } catch { return null; } };
      const bound = { found: true, project_id: 11, revision: 1, binding_epoch: 1 };
      const a = sid("n1"); gw.states.set(a, { ...bound, naming_open: false });
      await runHook(root, gw.base, { LIVELY_SESSION_ID: a });
      assert.equal(namingOf(a), "closed", "naming_open:false → closed");
      const b = sid("n2"); gw.states.set(b, { ...bound, naming_open: true });
      await runHook(root, gw.base, { LIVELY_SESSION_ID: b });
      assert.equal(namingOf(b), "open", "naming_open:true → open");
      // ★ 본문이 안 바뀐 턴에도 받는다 — 이름은 AGENTS.md 와 무관하게 바뀐다(첫 턴 뒤 AI 가 이름을 지은 세션이 바로 이 경우다).
      gw.states.set(b, { ...bound, naming_open: false });
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: b });
      assert.equal(out.trim(), "", "같은 revision 이라 본문은 다시 안 나간다");
      assert.equal(namingOf(b), "closed", "본문이 안 바뀐 턴에 값이 안 따라왔다 — open 으로 남으면 세션 이름짓기가 다시 안내된다");
      // 프로젝트에서 떼어진 세션(project_id null)도 서버가 값을 주면 받는다.
      const d = sid("n3"); gw.states.set(d, { found: true, project_id: null, revision: 1, binding_epoch: 1, naming_open: false });
      await runHook(root, gw.base, { LIVELY_SESSION_ID: d });
      assert.equal(namingOf(d), "closed");
      // 서버가 모르면(값 없음 · null · 옛 게이트웨이) 아무것도 안 쓴다 — 안내 훅이 종전 판정(pane env)으로 물러난다.
      for (const [n, v] of [["n4", undefined], ["n5", null], ["n6", "false"], ["n7", 0]]) {
        const c = sid(n); gw.states.set(c, { ...bound, ...(v === undefined ? {} : { naming_open: v }) });
        await runHook(root, gw.base, { LIVELY_SESSION_ID: c });
        assert.equal(namingOf(c), null, `naming_open=${JSON.stringify(v)} 인데 값을 적었다 — 불리언만 믿는다`);
      }
      // 서버가 실패한 턴에는 앞서 받은 값을 지우지 않는다(닫힌 것이 다시 열리는 일은 없다).
      gw.setFail(true);
      await runHook(root, gw.base, { LIVELY_SESSION_ID: a });
      gw.setFail(false);
      assert.equal(namingOf(a), "closed", "서버 실패 턴에 받아 둔 값이 사라졌다");
      // 외부 실행 세션은 자기 실행 id(`claude-<대화 id>`)로 적는다 — 안내 훅이 같은 id 로 읽는다.
      const native = `test-${process.pid}-n8`; sids.push(`claude-${native}`);
      gw.states.set(`claude-${native}`, { ...bound, naming_open: false });
      await runHook(root, gw.base, {}, { session_id: native });
      assert.equal(namingOf(`claude-${native}`), "closed", "외부 실행 세션의 값이 그 실행 id 로 안 적혔다");
      ok("★이름짓기 가능 여부(naming_open) → <세션>.naming 에 open·closed · 본문이 안 바뀐 턴에도 · 불리언만 · 실패 턴엔 유지 · 외부 실행 id");
    }
    assert.ok(gw.hits.length > 0 && gw.hits.every((h) => h.url.includes("/execution-sessions/")));
    console.log(`\n${pass} passed`);
  } finally {
    gw.server.close();
    for (const s of sids) await fsp.rm(statePathOf(s, gw.base), { force: true }).catch(() => {});
    for (const s of sids) await fsp.rm(namingPathOf(s), { force: true }).catch(() => {});
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

await main();
