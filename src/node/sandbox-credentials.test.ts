// 맥락 잡 샌드박스 판의 자격 — 빌려 주기·되받기 (#4012 T2) — 사양 spec-codex-parity 의 L·H 행.
import { strict as assert } from "node:assert";
import { SANDBOX_CREDS, sandboxLeaseFor, harvestSandboxReturn, gatedSessionLease, sandboxCredPresent, type HarvestDeps } from "./sandbox-credentials.js";
import { LEASE_SECRET } from "./task-scheduler.js";

// ── L: 빌려 주기 ────────────────────────────────────────────────────────────
{
  const calls: Array<[string, string, string]> = [];
  const lookup = (secret: string | null) => async (owner: string, kind: string, scope: string) => { calls.push([owner, kind, scope]); return { secret }; };
  const active = async () => "active";
  //  (#5999 «B 방식») 세션 로그인 빌리기 — 아래 L1~L3 은 «세션 로그인 없음» 으로 종전 계약을 잰다.
  const noSession = async () => null;

  assert.deepEqual(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup("sk-ant"), active, noSession), { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant" }, "L1");
  assert.deepEqual(calls.at(-1), ["member:sm", "claude_setup_token", ""], "L1 조회 좌표");
  assert.deepEqual(await sandboxLeaseFor({ requester: "sm", harness: "codex" }, lookup(' {"tokens":1} '), active, noSession), { CODEX_AUTH_JSON: '{"tokens":1}' }, "L2");
  assert.deepEqual(calls.at(-1), ["member:sm", "codex_auth_json", ""], "L2 조회 좌표");

  const n = calls.length;
  assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "grok" }, lookup("x"), active, noSession), undefined, "L3 표 밖 하네스");
  assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "toString" }, lookup("x"), active, noSession), undefined, "L3 프로토타입 이름");
  assert.equal(calls.length, n, "L3 표 밖이면 조회도 안 한다");
  assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup("x"), async () => "suspended", noSession), undefined, "L3 비활성");
  assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup("x"), async () => { throw new Error("db"); }, noSession), undefined, "L3 상태 조회 실패");
  assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup(null), active, noSession), undefined, "L3 시크릿 없음");
  assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup("   "), active, noSession), undefined, "L3 빈 값");
  assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, async () => { throw new Error("x"); }, active), undefined, "L3 조회 실패");
  assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, async () => null, active, noSession), undefined, "L3 행 없음");

  // ── L5(#5999 «B 방식») 자료 정리 승인이 없으면 Claude 세션 로그인에서 접근 토큰을 빌린다 ──
  //  엣지: 승인 있음 → 승인이 먼저(세션은 묻지도 않는다) · 승인 없음 + 세션 있음 → 세션 토큰 · 둘 다 없음 → 없음 ·
  //        codex 는 빌리지 않는다 · 비활성 구성원은 세션이 있어도 없음 · 세션 조회가 던져도 없음(던지지 않는다)
  {
    let asked = 0;
    const session = (tok: string | null) => async (id: string) => { asked++; assert.equal(id, "sm"); return tok; };
    assert.deepEqual(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup("sk-setup"), active, session("at-session")), { CLAUDE_CODE_OAUTH_TOKEN: "sk-setup" }, "L5 승인이 먼저");
    assert.equal(asked, 0, "L5 승인이 있으면 세션 로그인을 읽지 않는다");
    assert.deepEqual(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup(null), active, session(" at-session ")), { CLAUDE_CODE_OAUTH_TOKEN: "at-session" }, "★ L5 승인이 없으면 세션 로그인");
    assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup(null), active, session(null)), undefined, "L5 둘 다 없음");
    const before = asked;
    assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "codex" }, lookup(null), active, session("at-session")), undefined, "L5 codex 는 빌리지 않는다");
    assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup(null), async () => "inactive", session("at-session")), undefined, "L5 비활성 구성원");
    assert.equal(asked, before, "L5 codex · 비활성은 세션 로그인을 읽지도 않는다");
    assert.equal(await sandboxLeaseFor({ requester: "sm", harness: "claude" }, lookup(null), active, async () => { throw new Error("relay"); }), undefined, "L5 세션 조회 실패");
  }

  // ── L6(#5999) 워크스페이스 스위치 — 꺼져 있으면 세션 로그인을 읽지도 않는다 · 스위치를 못 읽어도 빌리지 않는다 ──
  {
    let read = 0;
    const lease = async () => { read++; return "at-session"; };
    assert.equal(await gatedSessionLease(async () => true, lease)("sm"), "at-session", "L6 켜짐");
    assert.equal(await gatedSessionLease(async () => false, lease)("sm"), null, "★ L6 꺼짐이면 빌리지 않는다");
    assert.equal(await gatedSessionLease(async () => { throw new Error("db"); }, lease)("sm"), null, "L6 스위치를 못 읽으면 빌리지 않는다(닫힌 쪽)");
    assert.equal(read, 1, "L6 꺼짐 · 못 읽음이면 세션 로그인을 읽지 않는다");
  }
  // ── L7(#5999) «있나» 확인 — 승인이 있으면 참 · 없으면 claude 만 세션 로그인 존재로 · 비활성 구성원은 거짓 ──
  {
    const yes = async () => true, no = async () => false;
    assert.equal(await sandboxCredPresent({ requester: "sm", harness: "claude" }, lookup("sk"), active, no), true, "L7 승인 있음");
    assert.equal(await sandboxCredPresent({ requester: "sm", harness: "claude" }, lookup(null), active, yes), true, "L7 세션 로그인 있음");
    assert.equal(await sandboxCredPresent({ requester: "sm", harness: "claude" }, lookup(null), active, no), false, "L7 둘 다 없음");
    assert.equal(await sandboxCredPresent({ requester: "sm", harness: "codex" }, lookup(null), active, yes), false, "L7 codex 는 세션 로그인으로 치지 않는다");
    assert.equal(await sandboxCredPresent({ requester: "sm", harness: "claude" }, lookup(null), async () => "inactive", yes), false, "L7 비활성 구성원");
    assert.equal(await sandboxCredPresent({ requester: "sm", harness: "claude" }, lookup(null), active, async () => { throw new Error("relay"); }), false, "L7 확인 실패는 없음");
  }

  //  ★ L4 — 원격 노드 리스 표에는 codex 가 없다(공유 노드가 노드 주인 로그인으로 codex 판을 도는 구멍).
  assert.deepEqual(Object.keys(LEASE_SECRET), ["claude"], "L4 원격 리스 표는 claude 만");
  assert.deepEqual(Object.keys(SANDBOX_CREDS).sort(), ["claude", "codex"], "L4 샌드박스 표는 둘");
  assert.equal(SANDBOX_CREDS.claude!.kind, LEASE_SECRET.claude!.kind, "L4 claude 는 두 표가 같은 종류");
}

// ── H: 되받기 ───────────────────────────────────────────────────────────────
{
  const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");
  const jwt = (acct: string): string => `${b64({})}.${b64({ "https://api.openai.com/auth": { chatgpt_account_id: acct } })}.s`;
  const file = (acct: string, at: string): string => JSON.stringify({ tokens: { id_token: jwt(acct), access_token: jwt(acct), refresh_token: at }, last_refresh: at });
  const STORED = file("acct-A", "2026-09-01T00:00:00Z");
  const NEWER = file("acct-A", "2026-09-10T00:00:00Z");
  const DIR = "/var/lib/lvly/tasks/acme/7-a1/out";

  interface Log { reads: string[]; stores: Array<[string, string, Record<string, unknown>]>; warns: string[] }
  const deps = (ret: string | null, stored: string | null = STORED, over: Partial<HarvestDeps> = {}): { d: HarvestDeps; log: Log } => {
    const log: Log = { reads: [], stores: [], warns: [] };
    return {
      log,
      d: {
        read: async (f) => { log.reads.push(f); return ret; },
        getStored: async () => stored,
        store: async (owner, secret, note) => { log.stores.push([owner, secret, note]); },
        warn: (msg) => { log.warns.push(msg); },
        ...over,
      },
    };
  };
  const task = (o: Partial<{ harness: string; task_dir: string | null }> = {}) => ({ id: 7, requester: "sm", harness: "codex", task_dir: DIR, ...o });

  const ok = deps("\n" + NEWER + "\n");
  assert.equal(await harvestSandboxReturn(task(), ok.d), "stored", "H1");
  assert.deepEqual(ok.log.reads, [`${DIR}/ret`], "H1 반환 채널 경로");
  assert.equal(ok.log.stores.length, 1, "H1 저장 1회");
  assert.equal(ok.log.stores[0]![0], "member:sm", "H1 실행 멤버 금고");
  assert.equal(ok.log.stores[0]![1], NEWER, "H1 내용 = 반환(앞뒤 공백 제거)");
  assert.equal(ok.log.stores[0]![2].refreshed_from_task, 7, "H1 갱신 흔적");

  for (const empty of [null, "", "   \n"]) {
    const e = deps(empty);
    assert.equal(await harvestSandboxReturn(task(), e.d), "none", `H2 ${JSON.stringify(empty)}`);
    assert.equal(e.log.stores.length, 0);
  }

  const evil = deps(file("acct-EVIL", "2026-09-10T00:00:00Z"));
  assert.equal(await harvestSandboxReturn(task(), evil.d), "rejected", "H3 다른 계정");
  assert.equal(evil.log.stores.length, 0, "H3 저장 0");
  assert.equal(evil.log.warns.length, 1, "H3 경고 1");
  const old = deps(file("acct-A", "2026-08-01T00:00:00Z"));
  assert.equal(await harvestSandboxReturn(task(), old.d), "rejected", "H3 옛것");
  //  H8(#6830) 갱신하지 않았거나 이미 거둔 판 — 돌아온 것이 저장본 그대로면 알릴 일이 아니다. 저장도 경고도 없다.
  for (const same of [STORED, `${STORED}\n`]) {
    const s = deps(same); assert.equal(await harvestSandboxReturn(task(), s.d), "none", "H8 저장본 그대로"); assert.deepEqual([s.log.stores.length, s.log.warns], [0, []], "H8 조용하다");
  }
  const noBase = deps(NEWER, null);
  assert.equal(await harvestSandboxReturn(task(), noBase.d), "rejected", "H3 저장본 없음");
  assert.equal(noBase.log.stores.length, 0);

  const claude = deps(NEWER);
  assert.equal(await harvestSandboxReturn(task({ harness: "claude" }), claude.d), "skipped", "H4 claude");
  //  H7(#6830) 남의 계정으로 돈 판 — 갱신 토큰을 주지 않았으므로, 그럴듯한 파일이 돌아와도 읽지도 저장하지도 않는다. 자기 계정을 고른 판은 종전대로 받는다.
  for (const ai_account of ["login:openai:kim", "login:openai:own-codex-000000000000000a", "모르는 글"]) {
    const lent = deps(NEWER); assert.equal(await harvestSandboxReturn({ ...task(), ai_account }, lent.d), "skipped", `H7 ${ai_account}`); assert.deepEqual([lent.log.reads, lent.log.stores.length], [[], 0], "H7 읽지도 않는다");
  }
  assert.equal(await harvestSandboxReturn({ ...task(), ai_account: `login:openai:${task().requester}` }, deps(NEWER).d), "stored", "H7 자기 계정");
  assert.equal(claude.log.reads.length, 0, "H4 읽지도 않는다");
  for (const dir of [null, "/work/shared/delegated/task-7/.lively-task/7", "/var/lib/lvly/tasks/acme/7-a1"]) {
    const x = deps(NEWER);
    assert.equal(await harvestSandboxReturn(task({ task_dir: dir }), x.d), "skipped", `H5 ${dir}`);
    assert.equal(x.log.reads.length, 0);
  }

  const boomRead = deps(NEWER, STORED, { read: async () => { throw new Error("EACCES"); } });
  assert.equal(await harvestSandboxReturn(task(), boomRead.d), "error", "H6 읽기 실패");
  assert.equal(boomRead.log.warns.length, 1);
  const boomStore = deps(NEWER, STORED, { store: async () => { throw new Error("db down"); } });
  assert.equal(await harvestSandboxReturn(task(), boomStore.d), "error", "H6 저장 실패도 던지지 않는다");
  const boomGet = deps(NEWER, STORED, { getStored: async () => { throw new Error("decrypt"); } });
  assert.equal(await harvestSandboxReturn(task(), boomGet.d), "error", "H6 조회 실패");
}

console.log("✓ sandbox-credentials — 샌드박스 자격 표·되받기 (L·H)");
process.exit(0);
