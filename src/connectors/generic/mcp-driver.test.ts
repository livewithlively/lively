// MCP 수집 드라이버(#5999) — 순수 판정 + 가짜 대리 호출로 본 흐름. 실제 벤더 MCP 응답 모양은 서버마다 재서 프리셋으로 정한다.
//
// 사양: 게이트웨이가 대리하는 MCP 서버의 도구를 그 구성원의 연결로 불러, 설정(목록 도구 · 쪽 넘기기 · 본문 도구 · 매핑)대로 자료를 만든다.
// 엣지 표:
//  A1 인자 치환 — {since} {cursor} {config.x} {item.경로} · 통째 치환이 비면 그 키를 뺀다 · 섞인 글은 빈 글로 채운다
//  P1 결과 풀기 — 글 블록 하나가 JSON 이면 그 값 · JSON 이 아니면 {text} · 블록마다 JSON 이면 배열 · 글 블록이 없으면 null
//  C1 token_source 가 구성원이 아니면 부르지 않고 «연결이 없습니다» 로 실패한다
//  F1 쪽 넘기기 — nextPath 가 빌 때까지 · 같은 커서가 돌아오면 멈춘다 · maxPages 를 넘지 않는다
//  F2 증분 — incremental 이면 {since} 가 들어가고, 꺼져 있으면 안 들어간다
//  F3 본문 도구 — 항목마다 한 번 부르고 결과가 _read 아래에 붙는다 · 부른 사람은 그 구성원이다
//  F4 고유 id 를 못 집은 항목은 버린다(적재하지 않는다)
//  E1 도구가 오류를 답하면(isError) 실패한다 — 빈 결과로 조용히 성공하지 않는다
//  E2 연결이 없거나 거절되면 «MCP 연결이 없습니다» 로 실패한다(수집 단위 표가 끊김으로 본다)
import test from "node:test";
import assert from "node:assert/strict";
import { fillArgs, makeMcpConnector, mcpCaller, parseToolResult, type McpCallFn, type McpDriverConfig } from "./mcp-driver.js";
import { collectorAuthFailed } from "../../org/collect/unit-plan.js";

const text = (v: unknown) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }], isError: false });
const drain = async (it: AsyncIterable<unknown>) => { const out: any[] = []; for await (const x of it) out.push(x); return out; };

test("A1 인자 치환", () => {
  const r = fillArgs({ q: "after:{since} team:{config.team}", cursor: "{cursor}", id: "{item.id}", nested: { a: "{item.meta.k}", b: 3 }, list: ["{cursor}", "x"] },
    { since: "2026-12-01T00:00:00Z", item: { id: "p1", meta: { k: "v" } } }, { team: "ENG" });
  assert.deepEqual(r, { q: "after:2026-12-01T00:00:00Z team:ENG", id: "p1", nested: { a: "v", b: 3 }, list: ["x"] });
  assert.deepEqual(fillArgs({ q: "x{cursor}y" }, {}, {}), { q: "xy" });
  assert.deepEqual(fillArgs(undefined, {}, {}), {});
});

test("P1 결과 풀기", () => {
  assert.deepEqual(parseToolResult([{ type: "text", text: '{"results":[1]}' }]), { results: [1] });
  assert.deepEqual(parseToolResult([{ type: "text", text: "그냥 글" }]), { text: "그냥 글" });
  assert.deepEqual(parseToolResult([{ type: "text", text: '{"id":1}' }, { type: "text", text: '{"id":2}' }]), [{ id: 1 }, { id: 2 }]);
  assert.equal(parseToolResult([{ type: "image", data: "…" }]), null);
  assert.deepEqual(parseToolResult([{ type: "text", text: "머리말" }, { type: "text", text: "꼬리말" }]), { text: "머리말\n꼬리말" });
});

test("C1 token_source 가 구성원이 아니면 부르지 않고 실패한다", async () => {
  assert.equal(mcpCaller({ token_source: "member:kim" }), "kim");
  assert.equal(mcpCaller({ token_source: "org" }), null);
  assert.equal(mcpCaller({}), null);
  let called = 0;
  const c = makeMcpConnector("x", { server: "notion", list: { tool: "search" } }, { token_source: "org" }, { call: async () => { called++; return text([]); } });
  await assert.rejects(() => drain(c.backfill()), (e: Error) => /연결이 없습니다/.test(e.message) && collectorAuthFailed(e.message));
  assert.equal(called, 0);
});

const CFG: McpDriverConfig = {
  server: "linear",
  list: { tool: "list_issues", args: { updatedAt: "{since}", after: "{cursor}", team: "{config.team}" }, itemsPath: "$.issues", nextPath: "$.next", maxPages: 5 },
  map: { external_id: "$.id", title: "$.title", body: "$._read.description", updated_at: "$.updatedAt", container_ref: "$.team" },
  incremental: true,
};

test("F1 쪽 넘기기 · F2 증분 · F3 본문 도구 · F4 id 없는 항목 버림", async () => {
  const calls: Array<{ server: string; tool: string; args: Record<string, unknown>; who: string | null }> = [];
  const call: McpCallFn = async (server, tool, args, who) => {
    calls.push({ server, tool, args, who });
    if (tool === "get_issue") return text({ description: `본문 ${String(args.id)}` });
    if (!args.after) return text({ issues: [{ id: "A-1", title: "하나", updatedAt: "2026-12-02T00:00:00Z", team: "ENG" }, { title: "id 없음" }], next: "c2" });
    if (args.after === "c2") return text({ issues: [{ id: "A-2", title: "둘", updatedAt: "2026-12-03T00:00:00Z", team: "ENG" }], next: "" });
    return text({ issues: [], next: "" });
  };
  const c = makeMcpConnector("linear-mcp", { ...CFG, read: { tool: "get_issue", args: { id: "{item.id}" } } }, { token_source: "member:kim", team: "ENG" }, { call });
  const items = await drain(c.backfill({ since: "2026-12-01T00:00:00Z" }));
  assert.deepEqual(items.map((i) => [i.provenance.external_id, i.title, i.body, i.container_ref]), [
    ["A-1", "하나", "본문 A-1", "ENG"], ["A-2", "둘", "본문 A-2", "ENG"]]);
  const lists = calls.filter((x) => x.tool === "list_issues");
  assert.equal(lists.length, 2, "next 가 비면 멈춘다");
  assert.deepEqual(lists[0].args, { updatedAt: "2026-12-01T00:00:00Z", team: "ENG" }, "첫 쪽에는 커서를 보내지 않는다");
  assert.deepEqual(lists[1].args, { updatedAt: "2026-12-01T00:00:00Z", after: "c2", team: "ENG" });
  assert.ok(calls.every((x) => x.who === "kim" && x.server === "linear"));
  assert.equal(calls.filter((x) => x.tool === "get_issue").length, 3, "본문은 항목마다 한 번(id 없는 항목도 읽은 뒤 매핑에서 버려진다)");
});

test("F1b 같은 커서가 돌아오면 멈춘다 · maxPages 를 넘지 않는다", async () => {
  let n = 0;
  const loop = makeMcpConnector("x", { ...CFG, list: { ...CFG.list, maxPages: 3 } }, { token_source: "member:kim" },
    { call: async () => { n++; return text({ issues: [{ id: `i${n}`, team: "T" }], next: `c${n}` }); } });
  await drain(loop.backfill());
  assert.equal(n, 3);
  let m = 0;
  const same = makeMcpConnector("x", CFG, { token_source: "member:kim" }, { call: async () => { m++; return text({ issues: [{ id: "i" }], next: "same" }); } });
  await drain(same.backfill());
  assert.equal(m, 2, "두 번째 쪽이 같은 커서를 돌려주면 거기서 멈춘다");
});

test("F2b incremental 이 꺼져 있으면 {since} 가 들어가지 않는다", async () => {
  const seen: Record<string, unknown>[] = [];
  const c = makeMcpConnector("x", { ...CFG, incremental: false }, { token_source: "member:kim" }, { call: async (_s, _t, args) => { seen.push(args); return text({ issues: [], next: "" }); } });
  await drain(c.backfill({ since: "2026-12-01T00:00:00Z" }));
  assert.deepEqual(seen[0], {});
});

test("E1 도구가 오류를 답하면 실패한다", async () => {
  const c = makeMcpConnector("x", CFG, { token_source: "member:kim" }, { call: async () => ({ content: [{ type: "text", text: "rate limited" }], isError: true }) });
  await assert.rejects(() => drain(c.backfill()), /list_issues 오류: rate limited/);
});

test("E1b 도구가 오류 답으로 인증 실패를 말해도 «MCP 연결이 없습니다» 로 맞춘다", async () => {
  const c = makeMcpConnector("x", CFG, { token_source: "member:kim" }, { call: async () => ({ content: [{ type: "text", text: "401 Unauthorized: token expired" }], isError: true }) });
  await assert.rejects(() => drain(c.backfill()), (e: Error) => /MCP 연결이 없습니다/.test(e.message) && collectorAuthFailed(e.message));
});

test("F5 본문 읽기 상한에 닿으면 실패로 끝낸다 — 조용히 멈추면 못 읽은 항목이 빠진 채 읽은 위치가 앞서 간다", async () => {
  let lists = 0;
  const call: McpCallFn = async (_s, tool) => {
    if (tool === "get_issue") return text({ description: "d" });
    lists++;
    return text({ issues: [{ id: `a${lists}` }, { id: `b${lists}` }], next: `c${lists}` });
  };
  const c = makeMcpConnector("x", { ...CFG, read: { tool: "get_issue", args: { id: "{item.id}" }, maxReads: 3 } }, { token_source: "member:kim" }, { call });
  const got: any[] = [];
  await assert.rejects(async () => { for await (const it of c.backfill()) got.push(it); }, /본문 읽기 상한\(3건\)/);
  assert.equal(got.length, 3, "상한까지 받은 것은 내보낸다(적재된다)");
  assert.equal(lists, 2, "상한에 닿은 뒤 목록을 더 넘기지 않는다");
});

test("E2 연결이 없거나 거절되면 «MCP 연결이 없습니다» — 수집 단위 표가 끊김으로 본다", async () => {
  for (const msg of ["'linear_oauth' OAuth 미연결 — me_oauth_connect 로 먼저 인증하세요.", "Unauthorized", "[HTTP 401] invalid_token"]) {
    const c = makeMcpConnector("x", CFG, { token_source: "member:kim" }, { call: async () => { throw new Error(msg); } });
    await assert.rejects(() => drain(c.backfill()), (e: Error) => /kim 의 linear MCP 연결이 없습니다/.test(e.message) && collectorAuthFailed(e.message), msg);
  }
  const other = makeMcpConnector("x", CFG, { token_source: "member:kim" }, { call: async () => { throw new Error("[HTTP 503] upstream down"); } });
  await assert.rejects(() => drain(other.backfill()), (e: Error) => /호출 실패/.test(e.message) && !collectorAuthFailed(e.message));
});
