// #6933. 담당을 바꾸고 아직 다시 열지 않은 대화의 터미널에 직접 친 글이 이전 담당에게 가지 않는지 본다. 말 접수(acceptPrompt)는 이미 거절한다.
// 화면이 여는 것과 같은 웹소켓으로 붙어, 게이트웨이가 직접 쥔 터미널 · 연결 워커가 쥔 터미널 · 구성원의 컴퓨터로 중계하는 터미널을 모두 지난다. 실제 Postgres를 쓴다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocket } from "ws";
if (!process.env.ITEMS_DATABASE_URL) throw Error("ITEMS_DATABASE_URL 필요");

// 연결 워커를 쓰는지는 프로세스가 뜰 때 정해진다. 두 배치를 따로 돌린다.
const K = process.env.LIVELY_ATTACH_WORKER_K;
if (!process.env.HELD_CHILD) {
  let bad = 0;
  for (const k of ["0", "1"]) bad += spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { stdio: "inherit", env: { ...process.env, HELD_CHILD: "1", LIVELY_ATTACH_WORKER_K: k } }).status ? 1 : 0;
  process.exit(bad ? 1 : 0);
}

const ROOT = mkdtempSync(join(tmpdir(), "held-"));
process.once("exit", () => rmSync(ROOT, { recursive: true, force: true }));
for (const d of ["shared", "box"]) mkdirSync(join(ROOT, d));
process.env.LIVELY_MEMBER_ISOLATION = "off";
process.env.TERMINAL_ROOT_SHARED = join(ROOT, "shared");
process.env.TERMINAL_ROOT_PERSONAL = join(ROOT, "box");
process.env.TMUX_BIN = join(ROOT, "tmux");
// 제어 모드로 붙으면 받은 명령을 세션마다 파일에 적는다.
writeFileSync(process.env.TMUX_BIN, `#!/bin/sh
case "$*" in
  *-CC*attach*) stty raw -echo 2>/dev/null; printf '\\033P1000p'; for a in "$@"; do last="$a"; case "$a" in box-*) id="$a" ;; esac; done; exec cat >> "${ROOT}/typed-$id" ;;
esac
exit 0
`, { mode: 0o700 });

const D = new URL("../../dist", import.meta.url).href;
const [{ itemsPool }, { registerTerminal }, { issueTicket, TICKET_COOKIE }, { nodeOfSession, setupNodeUpgrade }, nodes, { NODE_WS_PATH, PROTO_VER }, { attachWorkerHost }] = await Promise.all(
  ["/db/client.js", "/terminal/routes.js", "/terminal/ticket.js", "/node/registry.js", "/node/store.js", "/node/protocol.js", "/terminal/attach-worker-host.js"].map((p) => import(D + p)));

const P = `held${K}-${process.pid}`, sql = async (s, a = []) => (await itemsPool.query(s, a)).rows, wait = (ms) => new Promise((f) => setTimeout(f, ms));
const until = async (what, ok, ms = 12_000) => { for (const end = Date.now() + ms;; await wait(20)) { const v = await ok(); if (v) return v; if (Date.now() > end) throw Error("오지 않는 상태: " + what); } };
const app = express(), server = createServer(app), sockets = [];
registerTerminal(app, server, { verifyAccessToken: async (t) => ({ token: t, clientId: t, scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600, extra: { userId: t, scopes: [], projects: [] } }) });
setupNodeUpgrade(server);
server.listen(0, "127.0.0.1"); await once(server, "listening");
const at = (path, headers) => { const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${path}`, { headers }); sockets.push(ws); return ws; };

const PC = `pc-${P}`, relayed = new Map();
/** 구성원의 컴퓨터. 게이트웨이가 넘긴 입력을 세션마다 모은다. */
async function computer(ids) {
  const { token } = await nodes.createNode({ id: PC, owner: P, shared: true }), ws = at(NODE_WS_PATH, { authorization: "Bearer " + token }), seat = new Map();
  const sessions = ids.map((id) => ({ id, owner: P, invites: [], label: "일", harness: "claude", kind: "human" }));
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.t === "open") { seat.set(m.chan, m.session); ws.send(JSON.stringify({ t: "opened", chan: m.chan })); }
    if (m.t === "ctl" && m.m.t === "i") relayed.set(seat.get(m.chan), (relayed.get(seat.get(m.chan)) ?? "") + m.m.d);
    if (m.t === "req") ws.send(JSON.stringify({ t: "res", id: m.id, ok: true, data: m.op === "gone" ? false : m.op === "list" ? sessions : { ok: true } }));
  });
  await once(ws, "open");
  ws.send(JSON.stringify({ t: "hello", ver: PROTO_VER, node: PC, agentVer: "test", platform: "linux", caps: ["list", "gone"], harnesses: ["claude"] }));
  ws.send(JSON.stringify({ t: "state", sessions }));
  await until("컴퓨터 연결", () => ids.every((id) => nodeOfSession(id) === PC));
}
const typedHere = (id) => { const f = join(ROOT, "typed-" + id); return existsSync(f) ? Buffer.concat([...readFileSync(f, "utf8").matchAll(/send-keys -H ([0-9a-f ]+)/g)].map((m) => Buffer.from(m[1].replace(/ /g, ""), "hex"))).toString("utf8") : ""; };

let n = 0;
/** 대화 하나와 그 터미널을 연 화면. */
async function open(node, pending) {
  const id = `box-${P}-${String(++n).padStart(8, "0")}`;
  await sql("INSERT INTO org_session_state(id,owner,harness,label,root_key,subpath,created,node_id) VALUES ($1,$2,'claude','일','shared','',$3,$4)", [id, P, Math.floor(Date.now() / 1000), node ? PC : null]);
  await sql("INSERT INTO org_session_assets(session_id,member_id,run_id,revision,harness,selection,applied) VALUES ($1,$2,'run-1','1','claude','{}',$3)", [id, P, pending ? { agentHandoff: { from: null, audience: "a" } } : {}]);
  const box = {
    id, held: 0, typed: () => (node ? relayed.get(id) ?? "" : typedHere(id)),
    async attach() {
      box.ws = at(`/terminal/ws?session=${id}${node ? "&node=" + PC : ""}`, { cookie: `${TICKET_COOKIE}=${issueTicket(P)}` });
      box.ws.on("message", (raw, binary) => { if (!binary && JSON.parse(String(raw)).t === "held") box.held++; });
      await once(box.ws, "open");
      if (!node) await until("터미널 연결", () => existsSync(join(ROOT, "typed-" + id)));
    },
    keys: (...list) => { for (const d of list) box.ws.send(JSON.stringify({ t: "i", d })); },
    /** 보낸 입력이 하네스에 그대로 닿고, 보내지 않았다는 알림이 그만큼 왔다. */
    async sees(text, held, what) {
      await until(what + " " + JSON.stringify(box.typed()) + " " + box.held, () => box.typed() === text && box.held === held).catch((e) => { throw Error(e.message + " → " + JSON.stringify([box.typed(), box.held]) + " 기대 " + JSON.stringify([text, held])); });
      await wait(150); assert.deepEqual([box.typed(), box.held], [text, held], what);
    },
  };
  return box;
}

let failed = 0;
const where = K === "0" ? "게이트웨이가 쥔 터미널" : "연결 워커가 쥔 터미널";
const test = async (name, f) => { try { await f(); console.log("ok " + name); } catch (e) { failed++; console.error("not ok " + name, e); } };
try {
  await sql("INSERT INTO org_member(id,display_name) VALUES ($1,$1)", [P]);
  const paths = K === "0" ? [[where, false], ["구성원의 컴퓨터로 중계하는 터미널", true]] : [[where, false]];
  const boxes = {};
  for (const [, node] of paths) boxes[node] = { wait: await open(node, true), free: await open(node, false) };
  if (boxes.true) await computer(Object.values(boxes.true).map((b) => b.id));
  await Promise.all(paths.map(async ([name, node]) => {
    const { wait: b, free } = boxes[node];
    await Promise.all([b.attach(), free.attach()]);
    if (!node) assert.equal(attachWorkerHost.stats().workers > 0, K === "1", "시험하려는 자리에서 터미널을 쥐었다");
    await test(`${name}: 담당이 바뀌어 다시 열어야 하는 대화에는 Enter만 넘기지 않고 까닭을 알린다. 친 글은 입력칸에 남는다`, async () => {
      b.keys("장부를 ", "정리해", "\r");
      await b.sees("장부를 정리해", 1, "Enter를 뺐다");
      b.keys(" 줘\r");
      await b.sees("장부를 정리해 줘", 2, "글과 함께 온 Enter도 뺐다");
      b.keys("\x1b\r", "\x1b[200~첫 줄\r둘째 줄\x1b[201~", "\x1b", "\x03");
      await b.sees("장부를 정리해 줘\x1b\r\x1b[200~첫 줄\r둘째 줄\x1b[201~\x1b\x03", 2, "줄바꿈, 붙여넣은 글, 멈추는 키는 그대로다");
    });
    await test(`${name}: 이전 담당으로 되돌리면 다시 붙지 않고도 바로 보낸다`, async () => {
      const was = b.typed();
      await sql("UPDATE org_session_assets SET applied=applied-'agentHandoff' WHERE session_id=$1", [b.id]);
      b.keys("\r"); await b.sees(was + "\r", 2, "보냈다");
      await sql(`UPDATE org_session_assets SET applied='{"agentHandoff":{"from":null,"audience":"a"}}' WHERE session_id=$1`, [b.id]);
      b.keys("\r"); await b.sees(was + "\r", 3, "담당을 또 바꾸면 다시 막는다");
    });
    await test(`${name}: 담당을 바꾸지 않은 대화의 입력은 온 순서 그대로 넘긴다`, async () => {
      free.keys("가", "\r", "나", "\r", "다", "\r\r", "라");
      await free.sees("가\r나\r다\r\r라", 0, "하나도 빠지지 않았다");
    });
  }));
} finally {
  for (const s of sockets) s.terminate();
  await attachWorkerHost.shutdown();
  await sql("DELETE FROM org_session_assets WHERE session_id LIKE $1", [`box-${P}-%`]);
  await sql("DELETE FROM org_session_state WHERE owner=$1", [P]);
  await sql("DELETE FROM org_node WHERE id=$1", [PC]);
  await sql("DELETE FROM org_member WHERE id=$1", [P]);
  server.close();
}
console.log(failed ? `${failed}건 실패` : "종료 0");
process.exit(failed ? 1 : 0);
