import { strict as assert } from "node:assert";
import test from "node:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { pushAccounts, sendPush, resetPushAccountsCache, PUSH_ACCOUNTS_TTL_MS, PUSH_ACCOUNTS_RETRY_MS, PUSH_ACCOUNTS_PATH, PUSH_SEND_PATH } from "./relay.js";
import { pushPersonPage, PERSON_OVERLAP_MS } from "./dispatch.js";
import { pushAlertOf } from "../../kit/client-core/push.mjs";

// ── 휴대폰 푸시 (#6197) — 서버 쪽 사양 표 ────────────────────────────────────────
//  R(중계): 계정 서버 창구에 테넌트 머리줄로 · 목록은 기억하고 · 실패해도 사람의 일을 막지 않는다.
//  D(사람 알림 한 판): 데스크톱 피드와 같은 판정으로 새 것만 · 못 보낸 것은 다음 판에 다시 · 끈 종류는 보내지 않는다.
//  세션 전이 판정·문구 자체는 kit/client-core/client-core.test.mjs(P 표)가 본다 — 서버는 그 함수를 그대로 부른다.

const ACCT_A = "4f1c2b7e-0a1b-4c2d-8e3f-1234567890ab";
const ACCT_B = "5f1c2b7e-0a1b-4c2d-8e3f-1234567890ab";

interface Hit { path: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }

/** 가짜 계정 서버 — 받은 요청을 적어 두고, 정해 준 답을 준다. */
async function fakeCp(reply: (h: Hit) => { status: number; json?: unknown }) {
  const hits: Hit[] = [];
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const h: Hit = { path: req.url || "", headers: req.headers, body: raw ? JSON.parse(raw) : {} };
      hits.push(h);
      const r = reply(h);
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(r.json === undefined ? "" : JSON.stringify(r.json));
    });
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { hits, base, close: () => new Promise<void>((ok) => srv.close(() => ok())) };
}

test("R1 목록 — 테넌트 머리줄로 묻고(계정 id 없이) · 꼴이 맞는 계정만 소문자로 · 기억 시간 안에는 다시 묻지 않는다", async () => {
  resetPushAccountsCache();
  const cp = await fakeCp(() => ({ status: 200, json: { accounts: [ACCT_A.toUpperCase(), "not-an-id", 42, ACCT_B] } }));
  try {
    const t = { base: cp.base, secret: "s3cret", slug: "lively-46e3", tenantId: "tenant-a" };
    const now = 1_000_000;
    const a = await pushAccounts(t, now);
    assert.deepEqual([...a].sort(), [ACCT_A, ACCT_B]);
    assert.equal(cp.hits.length, 1);
    assert.equal(cp.hits[0].path, PUSH_ACCOUNTS_PATH);
    assert.equal(cp.hits[0].headers["x-lively-tenant-auth"], "s3cret");
    assert.equal(cp.hits[0].headers["x-lively-tenant"], "lively-46e3");
    assert.equal(cp.hits[0].headers["x-lively-tenant-id"], t.tenantId);
    assert.ok(!("account_id" in cp.hits[0].body), "목록은 특정 계정을 대신 묻는 창구가 아니다");
    await pushAccounts(t, now + PUSH_ACCOUNTS_TTL_MS - 1);
    assert.equal(cp.hits.length, 1, "기억 시간 안 — 다시 묻지 않는다(훅 보고마다 계정 서버를 두드리지 않게)");
    await pushAccounts(t, now + PUSH_ACCOUNTS_TTL_MS);
    assert.equal(cp.hits.length, 2, "기억 시간이 지나면 다시 묻는다(휴대폰에서 막 로그인한 사람이 곧 받게)");
    //  워크스페이스마다 따로 기억한다
    await pushAccounts({ ...t, slug: "other-ws" }, now + PUSH_ACCOUNTS_TTL_MS);
    assert.equal(cp.hits.length, 3);
  } finally { await cp.close(); }
});

test("R1a 같은 주소의 새 웍스는 계정 목록을 다시 묻고 폐기된 옛 번호의 목록을 재사용하지 않는다", async () => {
  resetPushAccountsCache();
  let retired = false;
  const cp = await fakeCp(h => {
    const id = h.headers["x-lively-tenant-id"];
    if (id === "old" && retired) return { status: 404 };
    return { status: 200, json: { accounts: [id === "old" ? ACCT_A : ACCT_B] } };
  });
  try {
    const old = { base: cp.base, secret: "s", slug: "reused", tenantId: "old" };
    const fresh = { ...old, tenantId: "new" };
    assert.deepEqual([...await pushAccounts(old, 0)], [ACCT_A]);
    retired = true;
    assert.deepEqual([...await pushAccounts(fresh, 1)], [ACCT_B]);
    assert.deepEqual([...await pushAccounts(old, PUSH_ACCOUNTS_TTL_MS)], []);
    assert.deepEqual([...await pushAccounts(fresh, PUSH_ACCOUNTS_TTL_MS)], [ACCT_B]);
    assert.deepEqual(cp.hits.map(h => h.headers["x-lively-tenant-id"]), ["old", "new", "old"]);
  } finally { await cp.close(); }
});

test("R2 목록 실패 — 받던 목록을 잠깐 더 쓰고(한 번 흔들림으로 끊지 않는다) · 다시 묻는 간격은 짧게 · 처음부터 실패면 빈 집합", async () => {
  resetPushAccountsCache();
  let fail = false;
  const cp = await fakeCp(() => (fail ? { status: 502 } : { status: 200, json: { accounts: [ACCT_A] } }));
  try {
    const t = { base: cp.base, secret: "s", slug: "ws-r2", tenantId: "tenant-b" };
    const now = 2_000_000;
    assert.deepEqual([...await pushAccounts(t, now)], [ACCT_A]);
    fail = true;
    const kept = await pushAccounts(t, now + PUSH_ACCOUNTS_TTL_MS);
    assert.deepEqual([...kept], [ACCT_A], "받던 목록을 지킨다");
    const hits = cp.hits.length;
    await pushAccounts(t, now + PUSH_ACCOUNTS_TTL_MS + PUSH_ACCOUNTS_RETRY_MS - 1);
    assert.equal(cp.hits.length, hits, "실패 뒤 다시 묻는 간격 안 — 두드리지 않는다");
    await pushAccounts(t, now + PUSH_ACCOUNTS_TTL_MS + PUSH_ACCOUNTS_RETRY_MS);
    assert.equal(cp.hits.length, hits + 1);
    const fresh = await pushAccounts({ ...t, slug: "never-ok" }, now);
    assert.equal(fresh.size, 0, "받은 적 없는 워크스페이스는 빈 집합(보낼 곳을 지어내지 않는다)");
  } finally { await cp.close(); }
});

test("R3 한 통 보내기 — {account_id, alert} 를 테넌트 머리줄로 · 계정 서버가 죽어 있어도 던지지 않는다", async () => {
  const alert = pushAlertOf({ kind: "session_done", id: "box-a-1", key: "s:box-a-1:idle:1", name: "결제", ws: { slug: "ws", name: "WS" } })!;
  const cp = await fakeCp(() => ({ status: 200, json: { ok: true, sent: 2 } }));
  try {
    const t = { base: cp.base, secret: "s", slug: "ws", tenantId: "tenant-c" };
    const r = await sendPush(t, ACCT_A, alert);
    assert.deepEqual(r, { ok: true, sent: 2, duplicate: undefined, reason: undefined });
    assert.equal(cp.hits[0].path, PUSH_SEND_PATH);
    assert.equal(cp.hits[0].headers["x-lively-tenant-id"], t.tenantId);
    assert.equal(cp.hits[0].body.account_id, ACCT_A);
    assert.deepEqual(cp.hits[0].body.alert, alert);
  } finally { await cp.close(); }
  const dead = await sendPush({ base: "http://127.0.0.1:9", secret: "s", slug: "ws", tenantId: "tenant-c" }, ACCT_A, alert);
  assert.equal(dead.ok, false, "못 닿으면 ok:false 로 — 던지지 않는다(푸시는 사람의 일을 막지 않는다)");
});

// ── D: 사람 알림 한 판 ──────────────────────────────────────────────────────────

const WS = { slug: "lively-46e3", name: "Lively", current: true, via: "same" };
const item = (key: string, link = "#/projects2/p/9") => ({ key, link, text: { title: `${key} 제목`, body: `${key} 본문` } });

test("D1 새 알림만 데스크톱 배너와 같은 문구로 보내고 · 본 것에 넣고 · 커서는 시작 시각에서 겹침만큼 앞으로", async () => {
  const sent: string[] = [];
  const cur = { since: "2026-12-14T00:00:00.000Z", seen: new Set<string>() };
  const startedAt = Date.parse("2026-12-14T00:05:00.000Z");
  const r = await pushPersonPage(cur, { items: [item("comment:1"), item("app:2")], prefs: {}, workspace: WS }, async (a) => { sent.push(a.key); return { ok: true }; }, startedAt);
  assert.deepEqual(sent, ["comment:1", "app:2"]);
  assert.equal(r.sent, 2);
  assert.ok(r.cursor.seen.has("comment:1") && r.cursor.seen.has("app:2"));
  assert.equal(r.cursor.since, new Date(startedAt - PERSON_OVERLAP_MS).toISOString());
});

test("D2 같은 판을 다시 받아도(겹친 커서) 다시 보내지 않는다", async () => {
  const sent: string[] = [];
  const cur = { since: "2026-12-14T00:00:00.000Z", seen: new Set<string>() };
  const page = { items: [item("comment:1")], prefs: {}, workspace: WS };
  const send = async (a: { key: string }) => { sent.push(a.key); return { ok: true }; };
  const r1 = await pushPersonPage(cur, page, send, Date.now());
  const r2 = await pushPersonPage(r1.cursor, page, send, Date.now());
  assert.deepEqual(sent, ["comment:1"]);
  assert.equal(r2.sent, 0);
});

test("D3 ★ 못 보낸 것은 본 것에 넣지 않고 커서도 그대로 — 다음 판에 그것만 다시 보낸다(알림이 영영 사라지지 않게)", async () => {
  const cur = { since: "2026-12-14T00:00:00.000Z", seen: new Set<string>() };
  const page = { items: [item("comment:1"), item("comment:2")], prefs: {}, workspace: WS };
  const r1 = await pushPersonPage(cur, page, async (a) => ({ ok: a.key !== "comment:2" }), Date.now());
  assert.equal(r1.sent, 1);
  assert.equal(r1.failed, 1);
  assert.equal(r1.cursor.since, "2026-12-14T00:00:00.000Z", "하나라도 못 보냈으면 커서를 옮기지 않는다");
  assert.ok(r1.cursor.seen.has("comment:1") && !r1.cursor.seen.has("comment:2"));
  const again: string[] = [];
  await pushPersonPage(r1.cursor, page, async (a) => { again.push(a.key); return { ok: true }; }, Date.now());
  assert.deepEqual(again, ["comment:2"], "다음 판엔 못 보낸 것만");
});

test("D4 사람 알림을 끈 사람에겐 보내지 않는다 — 그래도 커서는 옮긴다(켠 뒤에 지난 것이 쏟아지지 않게, 데스크톱과 같다)", async () => {
  const sent: string[] = [];
  const cur = { since: "2026-12-14T00:00:00.000Z", seen: new Set<string>() };
  const startedAt = Date.parse("2026-12-14T00:05:00.000Z");
  const r = await pushPersonPage(cur, { items: [item("comment:1")], prefs: { person: false }, workspace: WS }, async (a) => { sent.push(a.key); return { ok: true }; }, startedAt);
  assert.deepEqual(sent, []);
  assert.equal(r.cursor.since, new Date(startedAt - PERSON_OVERLAP_MS).toISOString());
});

test("D5 화면 해시가 아닌 링크의 알림도 간다 — 갈 곳만 비운다(앱은 그 워크스페이스를 연다)", async () => {
  const got: Array<{ key: string; target: string | null }> = [];
  await pushPersonPage({ since: "2026-12-14T00:00:00.000Z", seen: new Set() }, { items: [item("app:9", "https://evil.example/")], prefs: {}, workspace: WS },
    async (a) => { got.push({ key: a.key, target: a.target }); return { ok: true }; }, Date.now());
  assert.deepEqual(got, [{ key: "app:9", target: null }]);
});
