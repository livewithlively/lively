// 시험 전용 — 구성원의 컴퓨터(노드)와 그 위에 뜨는 위탁의 판 흉내(#6830). 진짜 레지스트리에 붙어 위탁을 받고, 무엇을 받았는지 적어 두고, 시험이 정한 글로 판을 끝낸다.
//  world = { at, inT, T1 } — 시험의 모듈 부르기 · 워크스페이스 안에서 부르기 · 그 워크스페이스(messenger/test-world 의 것).
//  talks = 판을 부탁받으면 첫 말까지 하고 답한다. 받은 일은 runs 로 읽고 end 로 끝낸다. 아니면 부탁만 적어 두고(works) 판의 말은 시험이 한다.
//  진짜로 하네스를 띄우고 스트림을 읽는 것은 agent-jobs/work-runner.test, 자리를 준비하고 판을 여는 것은 node/work-pane.test, 진짜 노드 프로그램까지 이은 것은 agent-runtime/delegated-e2e.pg-test 가 본다.
import http from "node:http";
import { WebSocket } from "ws";
import { J, until } from "../messenger/test-world.mjs";

export async function fakeComputers({ at, inT, T1 }, { talks = false } = {}) {
  const { setupNodeUpgrade } = await at("node/registry.js"), { NODE_WS_PATH, NODE_OPS, PROTO_VER, CODEX_LEASE_CAP } = await at("node/protocol.js"), nodes = await at("node/store.js");
  const svc = await at("agent-jobs/service.js"), { readTrace } = await at("node/headless.js"), deps = () => inT(() => at("agent-jobs/live.js").then((m) => m.liveAgentJobDeps()));
  const server = http.createServer(); setupNodeUpgrade(server); await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const OPS = [...NODE_OPS].filter((x) => x !== "runAction" && x !== "lendLogin"), all = [];
  /** 판의 첫 말. 받은 일을 적어 둔다 — 실어 준 자격은 env 한 곳에 모은다. 거절당하면 아무 일도 받지 못한 것이다(까닭은 refused). */
  const boot = async (n, p) => {
    try {
      const d = await deps(), { secret, work } = await inT(() => svc.onBoot(p.jobId, p.boot, d, { task_dir: `/w/${p.sessionId}`, workspace: "/w" })), { claude, codex, env, ...given } = work;
      n.ran.push({ ...p, ...given, secret, env: { ...env, ...(claude ? { CLAUDE_CODE_OAUTH_TOKEN: claude.token } : {}), ...(codex ? { CODEX_AUTH_JSON: codex.login } : {}) } });
    } catch (e) { n.refused.push({ taskId: p.taskId, status: e?.status ?? 500, message: String(e?.message ?? e) }); }
  };
  const join = async (n) => {
    n.ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`, { headers: { authorization: `Bearer ${n.token}`, "x-lvly-tenant": T1.slug, "x-lvly-tenant-id": T1.id, "x-lvly-tenant-auth": "relay-shared-secret" } });
    await new Promise((ok, no) => { n.ws.once("open", ok); n.ws.once("error", no); });
    n.ws.on("message", async (raw) => {
      const m = JSON.parse(String(raw)); if (m.t !== "req") return;
      if (m.op === "tailTask" && n.onTail) await n.onTail();
      // 세션 예약과 첫 지시를 검증하는 시험 전용이다. 발급한 인증값은 n.got에 남기지 않는다.
      if (m.op === "create" && n.onCreate) {
        try { n.ws.send(J({ t:"res", id:m.id, ok:true, data:await n.onCreate(m.args) })); }
        catch { n.ws.send(J({ t:"res", id:m.id, ok:false, error:"생성 거절" })); }
        return;
      }
      if (m.op === "runWork" && n.onWork) { const said = await n.onWork(m); if (said) { n.got.push(m); if (said.error) n.ws.send(J({ t: "res", id: m.id, ok: false, error: said.error })); return; } }
      if (m.op === "runAction" && n.onAction) { n.got.push(m); const said = await n.onAction(m); n.ws.send(J({ t: "res", id: m.id, ...(said.error ? { ok: false, error: said.error } : { ok: true, data: said }) })); return; }
      n.got.push(m);
      if (m.op === "runWork" && talks) await boot(n, m.args);
      n.ws.send(J({ t: "res", id: m.id, ok: true, data: m.op === "tailTask" ? n.tail : { ok: true } }));
    });
    n.ws.send(J({ t: "hello", ver: PROTO_VER, node: n.id, agentVer: "test", platform: n.platform, caps: n.caps, harnesses: ["claude", "codex", "grok", "antigravity"] }));
    n.ws.send(J({ t: "state", sessions: [], res: { cpus: 8, load1: 0, mem_total_mb: 32000, mem_free_mb: 16000, disk_total_mb: 900000, disk_free_mb: 500000 } }));
    if (!(await until(async () => (await inT(() => nodes.getNode(n.id)))?.agent_caps?.length === n.caps.length))) throw new Error("가짜 컴퓨터가 붙지 않았다");
  };
  const runs = (n, id) => n.ran.filter((r) => Number(r.taskId) === Number(id));
  return {
    OPS, join, runs,
    /**
     * 새 컴퓨터 — onWork = 판을 부탁받았을 때({error} 면 거절 · {} 면 답하지 않는다 · 없으면 받았다고 한다) · tail = 위탁의 로그를 물으면 줄 것.
     *  log = 하네스가 남긴 스트림(talks 일 때). 판은 끝날 때 여기서 대화의 번호와 끝내며 한 말을 읽는다. onAction = 노드 작업을 부탁받았을 때 줄 답({error} 면 거절).
     */
    add: async (id, owner, caps = [...OPS, CODEX_LEASE_CAP], platform = "darwin") => {
      const { token } = await inT(() => nodes.createNode({ id, owner, shared: true })), n = { id, token, caps, platform, got: [], ran: [], refused: [], log: "", tail: { chunk: "", next: 0, done: false, exit: null } };
      await join(n); all.push(n); return n;
    },
    /** 그 컴퓨터가 그 위탁으로 부탁받은 판들. */
    works: (n, id) => n.got.filter((m) => m.op === "runWork" && Number(m.args.taskId) === Number(id)).map((m) => m.args),
    /** 그 위탁의 마지막 판이 끝났다고 알린다(talks). o = 하네스가 남긴 것 — 적지 않으면 한 줄도 내지 못하고 실패한 것이다. */
    end: async (n, id, o = {}) => {
      const r = runs(n, id).at(-1); if (!r) throw new Error(`위탁 ${id} 의 판이 없다: ${J(n.refused)}`);
      const { conversation, stop } = readTrace({ head: n.log, tail: n.log }, r.harness), d = await deps();
      const work = { exit: 1, stop: null, summary: "", failure: "", said: stop, conversation, error: "", metrics: null, tz: null, ...o };
      return inT(() => svc.onResult(r.jobId, r.secret, { exit_code: work.exit, conversation_id: work.conversation, work }, d));
    },
    close: async () => { for (const n of all) n.ws.terminate(); await new Promise((ok) => server.close(ok)); },
  };
}
