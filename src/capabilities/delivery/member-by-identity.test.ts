// 바깥 계정으로 구성원 찾기(`org_member_by_identity`) — 사양만 보고 쓴 단위 시험.
//  실행: npm run build && node dist/capabilities/delivery/member-by-identity.test.js
//
//  무엇을 재나: 바깥 서비스(예 슬랙)의 사용자 id 를 주면 그 구성원의 id · display_name 만 알려 주는 조회 능력의
//   «표면 · 입력 거절 · 행 → 답 · 질의에 건네는 값 · 앱 주체 판정» 이다. DB 는 가짜다 — itemsPool.query 를 바꿔 끼워
//   부른 횟수와 params 를 적고 준비한 행을 돌려준다(접속하지 않는다 · ITEMS_DATABASE_URL 없이 돈다).
//  무엇을 재지 않나: «확인된 신원인가 · 활성 구성원인가 · instance 가 맞는가» 가 실제 DB 에서 걸러지는지 —
//   그것은 실 Postgres 통합 시험의 몫이다. 여기서는 질의가 돌려준 행이 이미 그 조건을 통과했다고 친다.
//
//  엣지 표(행마다 시험 ≥1):
//   표면
//    S1 등록부에 `org_member_by_identity` 가 있다 · 구성원 읽기 능력 묶음에 하나만 있다
//    S2 REST 는 `GET /api/ui/org/member/by-identity` 하나 · MCP 로도 열려 있다
//    S3 조회다 — 바꾸는 기능이 아니다
//    S4 로그인만 하면 된다 — scope 없음 · 권한이 하나도 없는 구성원도 통과 · 권한 배정표에 적지 않는다(요구 없음)
//    S5 한 번에 받는 바깥 id 수는 50
//   앱 주체
//    A1 세션 배관 면제 도구가 아니다
//    A2 동의한 도구 목록에 이름이 있으면 부른다(앱 세션 토큰 · 앱 서버)
//    A3 목록에 이름이 없으면 못 부른다(앱 세션 토큰 · 앱 서버)
//    A4 동의가 사라졌으면 못 부른다(앱 세션 토큰 · 앱 서버)
//    A5 앱 토큰이 아닌 구성원은 그대로 부른다
//   입력
//    I1 system 이 없거나 비어 있으면(공백뿐 포함) 400
//    I2 system 앞뒤 공백은 버린다 — 답의 system · 질의에 건네는 값
//    I3 external_ids 0개(빈 배열 · 빈 글 · 없음 · 빈 조각뿐) → 400
//    I4 50개는 받고 51개는 400(배열 · 쉼표로 이은 글)
//    I5 글이 아닌 값(숫자 등) → 400
//    I6 REST 는 쉼표로 이은 글도 받는다 — 조각마다 앞뒤 공백을 버리고 빈 조각(끝의 쉼표 등)은 세지 않는다
//    I7 배열로 준 id 도 앞뒤 공백을 버린다
//    I8 instance — 주면 그 값 · 안 주거나 빈 글이면 null 을 질의에 건넨다 · 글이 아니면 400
//    I9 거절(400)은 DB 를 묻기 전에 한다 — I1 · I3 · I4 · I5 · I8 의 거절마다 가짜 호출 수 0
//    I10 MCP 입력 스키마(zod)도 같은 계약 — system 필수 · external_ids 1~50개 배열 · instance 생략 가능
//   출력
//    O1 한 명 → member { id, display_name } · 답의 열쇠는 system · matches / external_id · member 뿐
//    O2 matches 는 입력 차례 그대로 · 입력 하나에 답 하나(행이 뒤섞여 와도 · 묻지 않은 id 의 행이 와도)
//    O3 같은 id 를 두 번 적으면 두 번 답한다
//    O4 한 바깥 id 에 구성원이 둘 이상 → null(고르지 않는다)
//    O5 이어진 구성원이 없음 → null
//    O6 같은 (바깥 id, 구성원) 짝이 겹쳐 와도 한 명이다
//    O7 display_name 이 없는 구성원 → display_name 이 null
//    O8 member 의 열쇠는 id · display_name 뿐 — 이메일 · 다른 신원 · 권한은 어떤 경우에도 싣지 않는다
//    O9 한 번에 «한 명 · 둘 이상 · 없음» 이 섞여도 id 마다 따로 판정한다
//   DB 이음매
//    D1 조회 한 번에 질의는 한 번(id 가 여럿 · 겹쳐도)
//    D2 질의에 건네는 값은 [system, 겹침을 뺀 external_id 배열, instance 또는 null]
//    D3 REST 로 불러도 같은 값을 건넨다
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { membersReadCapabilities, MEMBER_BY_IDENTITY_MAX } from "./members.js";
import { registry, capAllowed, capMutates } from "../index.js";
import { isMapped, needFor } from "../permission-map.js";
import { APP_TOOL_EXEMPT, decideAppTool } from "../../apps/principal.js";
import { itemsPool } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import type { Capability, RestMount } from "../types.js";
import type { LivelyUser } from "../../context.js";

const NAME = "org_member_by_identity";
const REST_PATH = "/api/ui/org/member/by-identity";

// ── DB 가짜 — 질의 글은 모른다. 부른 횟수 · params 를 적고 준비한 행을 그대로 돌려준다. ──
type Row = { external_id: string; id: string; display_name: string | null } & Record<string, unknown>;
const db = {
  calls: [] as Array<{ sql: string; params: unknown[] }>,
  rows: [] as Row[],
};
(itemsPool as any).query = async (sql: unknown, params: unknown[] = []) => {
  db.calls.push({ sql: String(sql), params });
  return { rows: db.rows, rowCount: db.rows.length };
};
/** 가짜를 비우고 다음 질의가 돌려줄 행을 준비한다. */
const prepare = (rows: Row[] = []): void => {
  db.calls = [];
  db.rows = rows;
};
const row = (external_id: string, id: string, display_name: string | null): Row => ({ external_id, id, display_name });

// ── 부르는 길 둘 — MCP(핸들러에 입력 그대로) · REST(마운트의 parse 를 거쳐 핸들러로) ──
type Member = { id: string; display_name: string | null };
type Out = { system: string; matches: Array<{ external_id: string; member: Member | null }> };

const found: Capability[] = membersReadCapabilities.filter((c) => c.name === NAME);
const cap = found[0];
if (!cap) throw new Error(`구성원 읽기 능력 묶음에 ${NAME} 가 없다`);
const mounts: RestMount[] = Array.isArray(cap.expose.rest) ? cap.expose.rest : [];

// 권한이 하나도 없는 구성원 — 이 능력은 로그인만 하면 된다.
const caller: LivelyUser = { userId: "m-caller", email: "caller@example.com", scopes: [], projects: ["*"] };

const viaMcp = async (input: Record<string, unknown>): Promise<Out> =>
  (await cap.handler(input, caller, { source: "mcp" })) as Out;

const viaRest = async (query: Record<string, unknown>): Promise<Out> => {
  const mount = mounts[0];
  assert.ok(mount, "REST 마운트가 있어야 한다");
  const req = { query, params: {}, body: {} } as unknown as Parameters<RestMount["parse"]>[0];
  const input = mount.parse(req);
  return (await cap.handler(input, caller, { source: "web" })) as Out;
};

/** 400 으로 거절하고, DB 는 묻지 않았는지 본다. */
const rejects400 = async (label: string, run: () => Promise<unknown>): Promise<void> => {
  prepare([row("U1", "m1", "가나다")]);
  await assert.rejects(run, (e: unknown) => {
    assert.ok(e instanceof HttpError, `${label} — HttpError 를 던져야 한다(실제: ${String(e)})`);
    assert.equal(e.status, 400, `${label} — 400 이어야 한다`);
    return true;
  }, `${label} — 거절해야 한다`);
  assert.equal(db.calls.length, 0, `${label} — 거절한 입력은 DB 를 묻지 않는다`);
};

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `U${String(i + 1).padStart(3, "0")}`);
const sorted = (xs: unknown): string[] => [...(xs as string[])].sort();

// ───────────────────────────── 표면 ─────────────────────────────

test("S1 등록부에 있고, 구성원 읽기 능력 묶음에 하나만 있다", () => {
  assert.equal(found.length, 1, "묶음 안에 같은 이름이 하나만 있어야 한다");
  assert.ok(registry.has(NAME), "등록부에 이름이 있어야 한다");
  assert.equal(registry.get(NAME)?.name, NAME);
});

test("S2 REST 는 GET /api/ui/org/member/by-identity 하나 · MCP 로도 열려 있다", () => {
  assert.equal(cap.expose.mcp, true, "MCP 로 열려 있어야 한다");
  assert.ok(Array.isArray(cap.expose.rest), "REST 마운트가 있어야 한다");
  assert.equal(mounts.length, 1, "REST 마운트는 하나뿐이다");
  assert.equal(mounts[0]!.method, "GET", "조회이므로 GET 이다");
  assert.deepEqual(mounts[0]!.paths, [REST_PATH], "주소는 하나뿐이다");
});

test("S3 조회다 — 바꾸는 기능이 아니다", () => {
  assert.equal(capMutates(cap), false);
});

test("S4 로그인만 하면 된다 — scope 없음 · 권한 없는 구성원도 통과 · 권한 배정표에 적지 않는다", () => {
  assert.equal(cap.scope, null, "scope 가 없어야 한다");
  assert.equal(capAllowed(caller, cap), true, "권한이 하나도 없는 구성원도 부를 수 있다");
  assert.equal(isMapped(NAME), false, "scope 가 없는 능력은 권한 배정표에 적지 않는다");
  assert.equal(needFor(NAME, cap.scope, capMutates(cap)), null, "요구하는 권한이 없다(로그인만)");
});

test("S5 한 번에 받는 바깥 id 수는 50", () => {
  assert.equal(MEMBER_BY_IDENTITY_MAX, 50);
});

// ───────────────────────────── 앱 주체 ─────────────────────────────

test("A1 세션 배관 면제 도구가 아니다", () => {
  assert.equal(APP_TOOL_EXEMPT.has(NAME), false);
});

test("A2 동의한 도구 목록에 이름이 있으면 부른다(앱 세션 토큰 · 앱 서버)", () => {
  assert.equal(decideAppTool("some-app", [NAME], NAME), true, "앱 세션 토큰");
  assert.equal(decideAppTool("some-app", [NAME], NAME, false), true, "앱 서버");
  assert.equal(decideAppTool("some-app", ["other_tool", NAME], NAME), true, "다른 도구와 함께 동의해도 부른다");
});

test("A3 동의한 도구 목록에 이름이 없으면 못 부른다(앱 세션 토큰 · 앱 서버)", () => {
  assert.equal(decideAppTool("some-app", ["other_tool"], NAME), false, "앱 세션 토큰");
  assert.equal(decideAppTool("some-app", ["other_tool"], NAME, false), false, "앱 서버");
  assert.equal(decideAppTool("some-app", [], NAME), false, "빈 목록 — 앱 세션 토큰");
  assert.equal(decideAppTool("some-app", [], NAME, false), false, "빈 목록 — 앱 서버");
});

test("A4 동의가 사라졌으면 못 부른다(앱 세션 토큰 · 앱 서버)", () => {
  assert.equal(decideAppTool("some-app", null, NAME), false, "앱 세션 토큰");
  assert.equal(decideAppTool("some-app", null, NAME, false), false, "앱 서버");
});

test("A5 앱 토큰이 아닌 구성원은 그대로 부른다", () => {
  assert.equal(decideAppTool(undefined, null, NAME), true);
  assert.equal(decideAppTool(undefined, [], NAME), true);
});

// ───────────────────────────── 입력 ─────────────────────────────

test("I1 · I9 system 이 없거나 비어 있으면 400 — DB 를 묻지 않는다", async () => {
  await rejects400("MCP system 없음", () => viaMcp({ external_ids: ["U1"] }));
  await rejects400("MCP system 빈 글", () => viaMcp({ system: "", external_ids: ["U1"] }));
  await rejects400("MCP system 공백뿐", () => viaMcp({ system: "   ", external_ids: ["U1"] }));
  await rejects400("REST system 없음", () => viaRest({ external_ids: "U1" }));
  await rejects400("REST system 빈 글", () => viaRest({ system: "", external_ids: "U1" }));
  await rejects400("REST system 공백뿐", () => viaRest({ system: "  ", external_ids: "U1" }));
});

test("I2 system 앞뒤 공백은 버린다 — 답의 system 과 질의에 건네는 값", async () => {
  prepare([row("U1", "m1", "가나다")]);
  const a = await viaMcp({ system: "  slack ", external_ids: ["U1"] });
  assert.equal(a.system, "slack", "답의 system 은 공백을 버린 값");
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0]!.params[0], "slack", "질의에도 공백을 버린 값을 건넨다");

  prepare([row("U1", "m1", "가나다")]);
  const b = await viaRest({ system: " slack  ", external_ids: "U1" });
  assert.equal(b.system, "slack", "REST 도 같다");
  assert.equal(db.calls[0]!.params[0], "slack");
});

test("I3 · I9 external_ids 가 0개면 400 — 빈 배열 · 없음 · 빈 글 · 빈 조각뿐", async () => {
  await rejects400("MCP 빈 배열", () => viaMcp({ system: "slack", external_ids: [] }));
  await rejects400("MCP 없음", () => viaMcp({ system: "slack" }));
  await rejects400("MCP 빈 글뿐인 배열", () => viaMcp({ system: "slack", external_ids: ["", "  "] }));
  await rejects400("REST 없음", () => viaRest({ system: "slack" }));
  await rejects400("REST 빈 글", () => viaRest({ system: "slack", external_ids: "" }));
  await rejects400("REST 공백뿐", () => viaRest({ system: "slack", external_ids: "   " }));
  await rejects400("REST 쉼표뿐(빈 조각뿐)", () => viaRest({ system: "slack", external_ids: ", ,," }));
});

test("I4 50개는 받는다 — 배열 · 쉼표로 이은 글", async () => {
  const fifty = ids(MEMBER_BY_IDENTITY_MAX);
  assert.equal(fifty.length, 50);

  prepare([]);
  const a = await viaMcp({ system: "slack", external_ids: fifty });
  assert.equal(a.matches.length, 50, "50개에 답 50개");
  assert.deepEqual(a.matches.map((m) => m.external_id), fifty);

  prepare([]);
  const b = await viaRest({ system: "slack", external_ids: fifty.join(",") });
  assert.equal(b.matches.length, 50, "REST 도 50개를 받는다");
});

test("I4 · I9 51개는 400 — 배열 · 쉼표로 이은 글", async () => {
  const over = ids(MEMBER_BY_IDENTITY_MAX + 1);
  await rejects400("MCP 51개", () => viaMcp({ system: "slack", external_ids: over }));
  await rejects400("REST 51개", () => viaRest({ system: "slack", external_ids: over.join(",") }));
});

test("I5 · I9 external_ids 에 글이 아닌 값이 있으면 400", async () => {
  await rejects400("숫자 배열", () => viaMcp({ system: "slack", external_ids: [1, 2] }));
  await rejects400("글과 숫자가 섞인 배열", () => viaMcp({ system: "slack", external_ids: ["U1", 2] }));
  await rejects400("배열이 아닌 숫자", () => viaMcp({ system: "slack", external_ids: 5 }));
});

test("I6 REST 는 쉼표로 이은 글을 받는다 — 조각마다 한 id", async () => {
  prepare([row("U1", "m1", "가나다"), row("U2", "m2", "라마바")]);
  const r = await viaRest({ system: "slack", external_ids: "U1,U2" });
  assert.deepEqual(r, {
    system: "slack",
    matches: [
      { external_id: "U1", member: { id: "m1", display_name: "가나다" } },
      { external_id: "U2", member: { id: "m2", display_name: "라마바" } },
    ],
  });
});

test("I6 REST 쉼표 글 — 조각의 앞뒤 공백을 버리고 빈 조각(끝의 쉼표 등)은 세지 않는다", async () => {
  prepare([row("U1", "m1", "가나다"), row("U2", "m2", "라마바")]);
  const r = await viaRest({ system: "slack", external_ids: " U1 , U2 ,, " });
  assert.deepEqual(r.matches.map((m) => m.external_id), ["U1", "U2"], "빈 조각은 답에 없다 · id 는 공백을 버린 값");
  assert.deepEqual(r.matches.map((m) => m.member?.id ?? null), ["m1", "m2"], "공백을 버린 id 로 맞춘다");
  assert.equal(db.calls.length, 1);
  assert.deepEqual(sorted(db.calls[0]!.params[1]), ["U1", "U2"], "질의에도 공백 · 빈 조각을 뺀 id 만 건넨다");
});

test("I6 REST 쉼표 글 — 50개에 빈 조각이 끼어도 50개로 센다", async () => {
  const fifty = ids(MEMBER_BY_IDENTITY_MAX);
  prepare([]);
  const r = await viaRest({ system: "slack", external_ids: `,${fifty.join(", ,")},` });
  assert.equal(r.matches.length, 50, "빈 조각은 세지 않으므로 50개다");
  assert.deepEqual(r.matches.map((m) => m.external_id), fifty);
});

test("I7 배열로 준 id 도 앞뒤 공백을 버린다", async () => {
  prepare([row("U1", "m1", "가나다")]);
  const r = await viaMcp({ system: "slack", external_ids: ["  U1 "] });
  assert.deepEqual(r.matches, [{ external_id: "U1", member: { id: "m1", display_name: "가나다" } }]);
  assert.deepEqual(db.calls[0]!.params[1], ["U1"], "질의에도 공백을 버린 id 를 건넨다");
});

test("I8 instance 를 주면 그 값을 질의에 건넨다", async () => {
  prepare([row("U1", "m1", "가나다")]);
  await viaMcp({ system: "slack", external_ids: ["U1"], instance: "T0001" });
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0]!.params[2], "T0001");

  prepare([row("U1", "m1", "가나다")]);
  await viaRest({ system: "slack", external_ids: "U1", instance: "T0001" });
  assert.equal(db.calls[0]!.params[2], "T0001", "REST 도 같다");
});

test("I8 instance 를 안 주거나 빈 글이면 null 을 건넨다(가르지 않는다)", async () => {
  prepare([]);
  await viaMcp({ system: "slack", external_ids: ["U1"] });
  assert.equal(db.calls[0]!.params[2], null, "안 주면 null");

  prepare([]);
  await viaMcp({ system: "slack", external_ids: ["U1"], instance: "" });
  assert.equal(db.calls[0]!.params[2], null, "빈 글은 안 준 것과 같다");

  prepare([]);
  await viaRest({ system: "slack", external_ids: "U1" });
  assert.equal(db.calls[0]!.params[2], null, "REST — 안 주면 null");

  prepare([]);
  await viaRest({ system: "slack", external_ids: "U1", instance: "" });
  assert.equal(db.calls[0]!.params[2], null, "REST — 빈 글은 안 준 것과 같다");
});

test("I8 · I9 instance 가 글이 아니면 400", async () => {
  await rejects400("MCP 숫자 instance", () => viaMcp({ system: "slack", external_ids: ["U1"], instance: 7 }));
  await rejects400("MCP 배열 instance", () => viaMcp({ system: "slack", external_ids: ["U1"], instance: ["T1"] }));
  await rejects400("REST 되풀이한 instance(배열)", () => viaRest({ system: "slack", external_ids: "U1", instance: ["T1", "T2"] }));
});

test("I10 MCP 입력 스키마도 같은 계약 — system 필수 · external_ids 1~50개 배열 · instance 생략 가능", () => {
  const schema = z.object(cap.input);
  const okay = (v: unknown): boolean => schema.safeParse(v).success;

  assert.equal(okay({ system: "slack", external_ids: ["U1"] }), true, "instance 는 생략할 수 있다");
  assert.equal(okay({ system: "slack", external_ids: ["U1"], instance: "T0001" }), true, "instance 를 줄 수 있다");
  assert.equal(okay({ system: "slack", external_ids: ids(50) }), true, "50개는 받는다");

  assert.equal(okay({ external_ids: ["U1"] }), false, "system 은 필수다");
  assert.equal(okay({ system: 3, external_ids: ["U1"] }), false, "system 은 글이다");
  assert.equal(okay({ system: "slack" }), false, "external_ids 는 필수다");
  assert.equal(okay({ system: "slack", external_ids: [] }), false, "0개는 안 된다");
  assert.equal(okay({ system: "slack", external_ids: ids(51) }), false, "51개는 안 된다");
  assert.equal(okay({ system: "slack", external_ids: [1, 2] }), false, "글의 배열이어야 한다");
  assert.equal(okay({ system: "slack", external_ids: ["U1"], instance: 7 }), false, "instance 는 글이다");
});

// ───────────────────────────── 출력 ─────────────────────────────

test("O1 한 명이면 member { id, display_name } — 답의 열쇠는 사양의 것뿐", async () => {
  prepare([row("U1", "m1", "가나다")]);
  const r = await viaMcp({ system: "slack", external_ids: ["U1"] });
  assert.deepEqual(r, { system: "slack", matches: [{ external_id: "U1", member: { id: "m1", display_name: "가나다" } }] });
  assert.deepEqual(Object.keys(r).sort(), ["matches", "system"], "답의 열쇠는 system · matches 뿐");
  assert.deepEqual(Object.keys(r.matches[0]!).sort(), ["external_id", "member"], "match 의 열쇠는 external_id · member 뿐");
});

test("O2 matches 는 입력 차례 그대로 — 행이 뒤섞여 와도", async () => {
  prepare([row("U3", "m3", "셋"), row("U1", "m1", "하나"), row("U2", "m2", "둘")]);
  const r = await viaMcp({ system: "slack", external_ids: ["U2", "U3", "U1"] });
  assert.deepEqual(r.matches, [
    { external_id: "U2", member: { id: "m2", display_name: "둘" } },
    { external_id: "U3", member: { id: "m3", display_name: "셋" } },
    { external_id: "U1", member: { id: "m1", display_name: "하나" } },
  ]);
});

test("O2 입력 하나에 답 하나 — 묻지 않은 id 의 행이 와도 답에 끼지 않는다", async () => {
  prepare([row("U9", "m9", "아홉"), row("U1", "m1", "하나")]);
  const r = await viaMcp({ system: "slack", external_ids: ["U1"] });
  assert.deepEqual(r.matches, [{ external_id: "U1", member: { id: "m1", display_name: "하나" } }]);
});

test("O3 같은 id 를 두 번 적으면 두 번 답한다", async () => {
  prepare([row("U1", "m1", "하나"), row("U2", "m2", "둘")]);
  const r = await viaMcp({ system: "slack", external_ids: ["U1", "U2", "U1"] });
  assert.deepEqual(r.matches, [
    { external_id: "U1", member: { id: "m1", display_name: "하나" } },
    { external_id: "U2", member: { id: "m2", display_name: "둘" } },
    { external_id: "U1", member: { id: "m1", display_name: "하나" } },
  ]);

  prepare([row("U1", "m1", "하나")]);
  const viaComma = await viaRest({ system: "slack", external_ids: "U1,U1" });
  assert.equal(viaComma.matches.length, 2, "REST 쉼표 글도 두 번 답한다");
  assert.deepEqual(viaComma.matches[0], viaComma.matches[1]);
});

test("O4 한 바깥 id 에 구성원이 둘 이상이면 null — 누구인지 고르지 않는다", async () => {
  prepare([row("U1", "m1", "하나"), row("U1", "m2", "둘")]);
  const r = await viaMcp({ system: "slack", external_ids: ["U1"] });
  assert.deepEqual(r.matches, [{ external_id: "U1", member: null }]);

  prepare([row("U1", "m2", "둘"), row("U1", "m1", "하나"), row("U1", "m3", "셋")]);
  const three = await viaMcp({ system: "slack", external_ids: ["U1"] });
  assert.equal(three.matches[0]!.member, null, "셋이어도 null");
});

test("O5 이어진 구성원이 없으면 null", async () => {
  prepare([]);
  const r = await viaMcp({ system: "slack", external_ids: ["U404"] });
  assert.deepEqual(r, { system: "slack", matches: [{ external_id: "U404", member: null }] });
});

test("O6 같은 (바깥 id, 구성원) 짝이 겹쳐 와도 한 명이다", async () => {
  prepare([row("U1", "m1", "하나"), row("U1", "m1", "하나"), row("U1", "m1", "하나")]);
  const r = await viaMcp({ system: "slack", external_ids: ["U1"] });
  assert.deepEqual(r.matches, [{ external_id: "U1", member: { id: "m1", display_name: "하나" } }]);
});

test("O7 display_name 이 없는 구성원은 display_name 이 null", async () => {
  prepare([row("U1", "m1", null)]);
  const r = await viaMcp({ system: "slack", external_ids: ["U1"] });
  assert.deepEqual(r.matches, [{ external_id: "U1", member: { id: "m1", display_name: null } }]);
});

test("O8 member 의 열쇠는 id · display_name 뿐 — 이메일 · 다른 신원 · 권한은 싣지 않는다", async () => {
  // 행에 다른 것이 딸려 와도 답에는 나가지 않아야 한다.
  prepare([
    { ...row("U1", "m1", "하나"), email: "secret-one@example.com", scopes: ["admin"], identities: [{ system: "github", external_id: "gh-secret" }] },
    { ...row("U2", "m2", null), email: "secret-two@example.com", scopes: ["admin"], identities: [] },
  ]);
  const r = await viaMcp({ system: "slack", external_ids: ["U1", "U2", "U3"] });
  for (const m of r.matches) {
    assert.deepEqual(Object.keys(m).sort(), ["external_id", "member"], "match 의 열쇠");
    if (m.member) assert.deepEqual(Object.keys(m.member).sort(), ["display_name", "id"], `${m.external_id} — member 의 열쇠는 id · display_name 뿐`);
  }
  assert.ok(r.matches[0]!.member && r.matches[1]!.member, "두 구성원은 찾았다");
  const text = JSON.stringify(r);
  for (const leak of ["secret-one@example.com", "secret-two@example.com", "gh-secret", "admin", "email", "scopes", "identities"]) {
    assert.equal(text.includes(leak), false, `답에 «${leak}» 이 있으면 안 된다`);
  }
});

test("O9 한 번에 한 명 · 둘 이상 · 없음이 섞여도 id 마다 따로 판정한다", async () => {
  prepare([
    row("U-two", "m2", "둘"),
    row("U-one", "m1", "하나"),
    row("U-two", "m3", "셋"),
    row("U-dup", "m4", "넷"),
    row("U-dup", "m4", "넷"),
    row("U-noname", "m5", null),
    row("U-also-one", "m1", "하나"),
  ]);
  const r = await viaMcp({ system: "slack", external_ids: ["U-one", "U-two", "U-none", "U-dup", "U-noname", "U-also-one"] });
  assert.deepEqual(r, {
    system: "slack",
    matches: [
      { external_id: "U-one", member: { id: "m1", display_name: "하나" } },
      { external_id: "U-two", member: null },
      { external_id: "U-none", member: null },
      { external_id: "U-dup", member: { id: "m4", display_name: "넷" } },
      { external_id: "U-noname", member: { id: "m5", display_name: null } },
      { external_id: "U-also-one", member: { id: "m1", display_name: "하나" } },
    ],
  });
});

// ───────────────────────────── DB 이음매 ─────────────────────────────

test("D1 조회 한 번에 질의는 한 번 — id 가 여럿이고 겹쳐도", async () => {
  prepare([row("U1", "m1", "하나")]);
  await viaMcp({ system: "slack", external_ids: ["U1"] });
  assert.equal(db.calls.length, 1, "id 하나 — 질의 한 번");

  prepare([row("U1", "m1", "하나"), row("U2", "m2", "둘")]);
  await viaMcp({ system: "slack", external_ids: ["U1", "U2", "U3", "U1", "U2"] });
  assert.equal(db.calls.length, 1, "id 여럿 · 겹침 — 질의 한 번");

  prepare([]);
  await viaMcp({ system: "slack", external_ids: ids(MEMBER_BY_IDENTITY_MAX) });
  assert.equal(db.calls.length, 1, "50개 — 질의 한 번");
});

test("D2 질의에 건네는 값은 [system, 겹침을 뺀 external_id 배열, instance 또는 null]", async () => {
  prepare([]);
  await viaMcp({ system: "slack", external_ids: ["U1", "U2", "U1", "U3", "U2"], instance: "T0001" });
  assert.equal(db.calls.length, 1);
  const p = db.calls[0]!.params;
  assert.equal(p.length, 3, "값은 셋이다");
  assert.equal(p[0], "slack", "첫째는 system");
  assert.ok(Array.isArray(p[1]), "둘째는 배열");
  assert.equal((p[1] as unknown[]).length, 3, "겹침을 뺀 수만큼");
  assert.deepEqual(sorted(p[1]), ["U1", "U2", "U3"], "겹침을 뺀 external_id");
  assert.equal(p[2], "T0001", "셋째는 instance");

  prepare([]);
  await viaMcp({ system: "slack", external_ids: ["U1"] });
  assert.deepEqual(db.calls[0]!.params, ["slack", ["U1"], null], "instance 를 안 주면 셋째는 null");
});

test("D3 REST 로 불러도 같은 값을 건넨다", async () => {
  prepare([]);
  await viaRest({ system: "slack", external_ids: "U1,U2,U1", instance: "T0001" });
  assert.equal(db.calls.length, 1, "질의 한 번");
  const p = db.calls[0]!.params;
  assert.equal(p.length, 3);
  assert.equal(p[0], "slack");
  assert.deepEqual(sorted(p[1]), ["U1", "U2"], "겹침을 뺀 external_id");
  assert.equal((p[1] as unknown[]).length, 2);
  assert.equal(p[2], "T0001");

  prepare([]);
  await viaRest({ system: "slack", external_ids: "U1" });
  assert.deepEqual(db.calls[0]!.params, ["slack", ["U1"], null]);
});
