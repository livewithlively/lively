// 시험 전용 — 구성원의 컴퓨터(노드) 흉내(#6830). 진짜 레지스트리에 붙어 위탁을 받고, 무엇을 받았는지 적어 두고, 시험이 정한 글로 판을 끝낸다.
//  world = { at, inT, T1 } — 시험의 모듈 부르기 · 워크스페이스 안에서 부르기 · 그 워크스페이스(messenger/test-world 의 것).
import http from "node:http";
import { WebSocket } from "ws";
import { J, until } from "../messenger/test-world.mjs";

const CHUNK = 256 * 1024;   // node/tasks.TAIL_CHUNK
/** 판이 남긴 기록(글)을 진짜 tailTask 처럼 잘라 준다 — 파일보다 뒤를 물으면 끝의 자리를 준다. */
const cut = (text, from) => { const b = Buffer.from(text), at = Math.min(from, b.length), part = b.subarray(at, at + CHUNK); return { chunk: part.toString("utf8"), next: at + part.length, done: at + part.length >= b.length, exit: 1 }; };

export async function fakeComputers({ at, inT, T1 }) {
  const { setupNodeUpgrade } = await at("node/registry.js"), { NODE_WS_PATH, NODE_OPS, PROTO_VER, CODEX_LEASE_CAP } = await at("node/protocol.js"), nodes = await at("node/store.js");
  const server = http.createServer(); setupNodeUpgrade(server); await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const OPS = [...NODE_OPS].filter((x) => x !== "runAction" && x !== "lendLogin"), all = [];
  const join = async (n) => {
    n.ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${NODE_WS_PATH}`, { headers: { authorization: `Bearer ${n.token}`, "x-lvly-tenant": T1.slug, "x-lvly-tenant-id": T1.id, "x-lvly-tenant-auth": "relay-shared-secret" } });
    await new Promise((ok, no) => { n.ws.once("open", ok); n.ws.once("error", no); });
    n.ws.on("message", async (raw) => {
      const m = JSON.parse(String(raw)); if (m.t !== "req") return;
      if (m.op === "tailTask" && n.onTail) await n.onTail();
      if (m.op === "kill" && n.onKill) await n.onKill(m);
      // 세션 예약과 첫 지시를 검증하는 시험 전용이다. 발급한 인증값은 n.got에 남기지 않는다.
      if (m.op === "create" && n.onCreate) {
        try { n.ws.send(J({ t:"res", id:m.id, ok:true, data:await n.onCreate(m.args) })); }
        catch { n.ws.send(J({ t:"res", id:m.id, ok:false, error:"생성 거절" })); }
        return;
      }
      if (m.op === "runWork" && n.onWork) { const said = await n.onWork(m); if (said) { n.got.push(m); if (said.error) n.ws.send(J({ t: "res", id: m.id, ok: false, error: said.error })); return; } }
      n.got.push(m); const k = n.got.filter((x) => x.op === "runTask").length;
      if (m.op === "tailTask" && n.log === null) { n.ws.send(J({ t: "res", id: m.id, ok: false, error: "읽지 못했다" })); return; }
      const data = m.op === "runTask" ? { sessionId: `box-${n.id}-${k}`, taskDir: `/w/${n.id}/t${m.args.taskId}`, workspace: "/w" } : m.op === "tailTask" ? n.log ? cut(n.log, m.args.from) : n.tail : { ok: true };
      n.ws.send(J({ t: "res", id: m.id, ok: true, data }));
    });
    n.ws.send(J({ t: "hello", ver: PROTO_VER, node: n.id, agentVer: "test", platform: n.platform, caps: n.caps, harnesses: ["claude", "codex", "grok", "antigravity"] }));
    n.ws.send(J({ t: "state", sessions: [], res: { cpus: 8, load1: 0, mem_total_mb: 32000, mem_free_mb: 16000, disk_total_mb: 900000, disk_free_mb: 500000 } }));
    if (!(await until(async () => (await inT(() => nodes.getNode(n.id)))?.agent_caps?.length === n.caps.length))) throw new Error("가짜 컴퓨터가 붙지 않았다");
  };
  return {
    OPS, join,
    /** 새 컴퓨터 — onWork = 에이전트의 실행으로 도는 위탁을 부탁받았을 때({error} 면 거절 · {} 면 답하지 않는다 · 없으면 받았다고 한다) · log = 판이 남긴 기록(글이면 진짜처럼 잘라 주고, null 이면 읽지 못한다). 비워 두면 tail 을 그대로 준다. */
    add: async (id, owner, caps = [...OPS, CODEX_LEASE_CAP], platform = "darwin") => {
      const { token } = await inT(() => nodes.createNode({ id, owner, shared: true })), n = { id, token, caps, platform, got: [], log: undefined, tail: { chunk: "", next: 0, done: false, exit: null } };
      await join(n); all.push(n); return n;
    },
    /** 그 컴퓨터가 그 위탁으로 받은 판들 — 에이전트의 실행으로 도는 것(agent-runtime/delegated-live). */
    works: (n, id) => n.got.filter((m) => m.op === "runWork" && Number(m.args.taskId) === Number(id)).map((m) => m.args),
    /** 그 컴퓨터가 그 위탁으로 받은 판들. */
    runs: (n, id) => n.got.filter((m) => m.op === "runTask" && Number(m.args.taskId) === Number(id)).map((m) => m.args),
    close: async () => { for (const n of all) n.ws.terminate(); await new Promise((ok) => server.close(ok)); },
  };
}
