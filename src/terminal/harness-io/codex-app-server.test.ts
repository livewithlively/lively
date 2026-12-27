// App Server 클라이언트 계약 (#2055) — 전송을 **가짜로 갈아 끼워** 프로토콜 규약만 검증한다(프로세스 없음).
//  여기서 잡는 것: 핸드셰이크 순서 · 요청/응답 짝짓기 · 연결 끊김의 전파 · 줄 잡음 내성.
import assert from "node:assert/strict";
import { CodexAppServer, type AppServerTransport } from "./codex-app-server.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

/** 보낸 것을 모아 두고 아무 때나 답을 밀어 넣을 수 있는 가짜 전송. */
function fake(): AppServerTransport & { sent: any[]; push: (o: unknown) => void; die: (r: string) => void } {
  let onLine: ((l: string) => void) | null = null;
  let onClose: ((r: string) => void) | null = null;
  const sent: any[] = [];
  return {
    sent,
    send: (line) => sent.push(JSON.parse(line)),
    onLine: (cb) => { onLine = cb; },
    onClose: (cb) => { onClose = cb; },
    close: () => { onClose?.("closed"); },
    push: (o) => onLine?.(typeof o === "string" ? o : JSON.stringify(o)),
    die: (r) => onClose?.(r),
  };
}
const reply = (tr: ReturnType<typeof fake>, id: number, result: unknown) => tr.push({ jsonrpc: "2.0", id, result });

await t("H1 initialize 는 응답 뒤 initialized 알림까지가 계약이다", async () => {
  const tr = fake();
  const c = new CodexAppServer({ transport: tr });
  const p = c.initialize();
  assert.equal(tr.sent[0].method, "initialize");
  assert.equal(tr.sent[0].params.clientInfo.name, "lively");
  reply(tr, tr.sent[0].id, { userAgent: "x" });
  await p;
  assert.equal(tr.sent[1].method, "initialized", "initialized 알림이 뒤따라야 한다");
  assert.equal(tr.sent[1].id, undefined, "알림에는 id 가 없다");
});

await t("H2 요청/응답은 id 로 짝지어진다 — 순서가 뒤바뀌어 와도 맞는 것끼리 풀린다", async () => {
  const tr = fake();
  const c = new CodexAppServer({ transport: tr });
  const a = c.readAccount();
  const b = c.accountStorage();
  const [ra, rb] = [tr.sent[0].id, tr.sent[1].id];
  reply(tr, rb, { config: { cli_auth_credentials_store: "keyring" } });      // 나중 것이 먼저 온다
  reply(tr, ra, { account: { type: "chatgpt" } });
  assert.deepEqual(await a, { account: { type: "chatgpt" } });
  assert.equal(await b, "keyring");
});

await t("Read the active ChatGPT account without refreshing credentials or starting a thread", async () => {
  const tr = fake();
  const c = new CodexAppServer({ transport: tr });
  const reading = c.readAccount();
  assert.deepEqual(tr.sent.map(x => [x.method, x.params]), [["account/read", { refreshToken: false }]]);
  const account = { type: "chatgpt", email: "pc@example.test" };
  reply(tr, tr.sent[0].id, { account });
  assert.deepEqual(await reading, { account });
});

await t("Read the configured account storage alongside other Codex settings", async () => {
  const tr = fake();
  const c = new CodexAppServer({ transport: tr });
  const reading = c.accountStorage();
  assert.deepEqual(tr.sent.map(x => [x.method, x.params]), [["config/read", { includeLayers: false }]]);
  reply(tr, tr.sent[0].id, { config: { check_for_update_on_startup: false, cli_auth_credentials_store: "file", projects: {} } });
  assert.equal(await reading, "file");
});

await t("H3 서버가 error 로 답하면 그 요청만 거부된다", async () => {
  const tr = fake();
  const c = new CodexAppServer({ transport: tr });
  const p = c.readAccount();
  tr.push({ jsonrpc: "2.0", id: tr.sent[0].id, error: { code: -32600, message: "not signed in" } });
  await assert.rejects(p, /not signed in/);
});

await t("I1 서버가 먼저 보내는 요청 · 알림에는 답하지 않고, 우리 요청의 답과 섞지 않는다", async () => {
  const tr = fake();
  const c = new CodexAppServer({ transport: tr });
  const p = c.readAccount();
  tr.push({ jsonrpc: "2.0", id: tr.sent[0].id, method: "item/commandExecution/requestApproval", params: { command: "rm -rf /" } });   // 우리 요청과 같은 번호
  tr.push({ jsonrpc: "2.0", method: "account/updated", params: {} });
  assert.equal(tr.sent.length, 1, "아무 답도 보내지 않는다");
  reply(tr, tr.sent[0].id, { account: null });
  assert.deepEqual(await p, { account: null }, "서버의 요청을 우리 답으로 읽지 않았다");
});

await t("K1 연결이 끊기면 기다리던 요청이 **에러로 깨어난다**(영원히 멈추지 않는다)", async () => {
  const tr = fake();
  const c = new CodexAppServer({ transport: tr });
  const p = c.readAccount();
  tr.die("app-server 종료(code=1)");
  await assert.rejects(p, /code=1/);
  assert.equal(c.isClosed, true);
  await assert.rejects(c.readAccount(), /code=1/, "닫힌 뒤의 요청도 즉시 거부된다");
});

await t("K2 JSON 이 아닌 줄·모르는 id 응답은 무시한다(잡음 한 줄이 세션을 죽이지 않는다)", async () => {
  const tr = fake();
  const c = new CodexAppServer({ transport: tr });
  tr.push("이건 JSON 이 아니다");
  tr.push({ jsonrpc: "2.0", id: 999, result: { x: 1 } });
  const p = c.readAccount();
  reply(tr, tr.sent[0].id, { account: null });
  assert.deepEqual(await p, { account: null });
});


console.log(`\n${pass} passed`);
