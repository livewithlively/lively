// #5962 그 컴퓨터의 codex 모델 목록 — 사양 기반 엣지 표 + 배선 가드.
//
//  원준 2026-12-06 «맥미니 기준 또 안뜬다 6.2sol». 카탈로그(손으로 적는 표)가 새 모델마다 뒤처졌다 — 그 컴퓨터의 codex 가 받아 둔
//   models_cache.json 을 쓴다(harness-models.ts 머리말). 이 판정이 틀렸을 때 나는 일:
//   🔴 고르는 모델이 빠진다(맥미니에 6.2-sol 이 있는데 칸에 없다) — 이번 신고 그대로.
//   🔴 숨은 모델(gpt-reserve · codex-auto-review)이나 셸 글자가 든 값이 칸에 뜨고 `--model <v>` argv 로 나간다.
//   🔴 그 컴퓨터의 codex 가 모르는 모델을 계속 보여 준다(11-06 중앙 0.157.1 · gpt-6.1-sol → 매 턴 400 model_not_found).
//
//  엣지 표
//   P1 실측 꼴(0.172.0) → list 만 · priority 순 · 강도 그대로 · identity 는 안 꺼낸다
//   P2 priority 없음 → 파일 순서 · 같은 priority → 파일 순서
//   P3 깨진 JSON · models 없음 · 다 hide → null
//   P4 슬러그에 셸 글자 · 공백 · 64자 넘음 · 중복 → 버린다 · 강도도 모양만
//   P5 받은 때(#6830) — fetched_at 을 ms 로 · 없거나 때가 아니면 싣지 않는다 · 다른 컴퓨터로 보낼 때(cleanModelMenu)는 뺀다
//   C1 남의 PC 보고 거르기 — 하네스 키 모양 · 빈 메뉴 · 배열/널 · 65개째부터 버림
//   W1 메뉴 입히기 — `--model` 선택지는 '' + 그 목록(카탈로그 바꿈) · 기본값은 같은 계열의 가장 새 것(#6830) · 강도는 덮기 · 다른 플래그 그대로 · 메뉴 없음/빈 메뉴 → 같은 객체
//   A1 강도 — 그 컴퓨터가 먼저, 다음은 카탈로그의 그 계열 · 둘 다 모르면 거르지 않는다(모델을 받는지는 catalog.test 의 knowsModel)
//   V1 넘길 이름(#6830) — 있으면 그대로 · 계열과 없어진 버전은 가장 새 것 · 목록을 모르면 계열은 빈 글 · 스스로 푸는 하네스(claude)는 그대로
//   F1 자리 — 홈을 주면 `<홈>/.codex/models_cache.json` · 안 주면 CODEX_HOME → HOME
//   A2 강도 값 — 카탈로그 강도 ∪ 그 컴퓨터가 그 모델에 말한 강도(모델을 모르면 카탈로그만)
//   R1 읽기 — read 가 던져도 null · 메뉴는 codex 키로
//   M1~M7 기억(makeMenuMemo) — 첫 읽기 · 기억 · 오래되면 지난 값을 주며 갱신 · 겹친 읽기 하나 · fresh(값 · 기억한 목록을 보고 정하는 함수) · 늦으면 지난 값+잠깐 기억 · 던지면 null
//   G1 배선 — 세션 만들기 · 떠 있는 세션 전환 · 노드 · 게이트웨이가 이 판정·기억을 부른다(부른다는 사실만 — 식은 위 표가 잰다)
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  cleanModelMenu, cleanModelMenus, codexModelsCacheFile, effortAllowed, exactModel, makeMenuMemo, modelEfforts, parseCodexModelsCache, readModelMenus, withModelMenu,
  resumeModelArg,
} from "./harness-models.js";

const ALL = ["low", "medium", "high", "xhigh", "max", "ultra"];
const lv = (xs: string[]) => xs.map((effort) => ({ effort, description: effort }));
//  맥미니 ~/.codex/models_cache.json(codex-cli 0.172.0, 2026-12-06) 의 꼴 — 값은 줄였다.
const REAL = JSON.stringify({
  fetched_at: "2026-12-06T10:30:22.782485Z", etag: "W/\"x\"", client_version: "0.172.0", identity: { account: "someone@example.com" },
  models: [
    { slug: "gpt-6.2-sol", visibility: "list", priority: 1, supported_reasoning_levels: lv(ALL), default_reasoning_level: "medium" },
    { slug: "gpt-6.1-terra", visibility: "list", priority: 3, supported_reasoning_levels: lv(ALL) },
    { slug: "gpt-reserve", visibility: "hide", priority: 5, supported_reasoning_levels: lv(ALL.slice(0, 5)) },
    { slug: "gpt-6.1-sol", visibility: "list", priority: 2, supported_reasoning_levels: lv(ALL) },
    { slug: "gpt-6-luna", visibility: "list", priority: 6, supported_reasoning_levels: lv(ALL.slice(0, 5)) },
    { slug: "codex-auto-review", visibility: "hide", priority: 10, supported_reasoning_levels: lv(ALL.slice(0, 5)) },
  ],
});

test("[P1] 실측 꼴 — 고르는 모델만 priority 순, 강도 그대로, 계정 값은 안 꺼낸다", () => {
  const m = parseCodexModelsCache(REAL)!;
  assert.deepEqual(m.models, ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"]);
  assert.deepEqual(m.efforts["gpt-6.2-sol"], ALL);
  assert.deepEqual(m.efforts["gpt-6-luna"], ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(m.efforts["gpt-reserve"], undefined);
  assert.doesNotMatch(JSON.stringify(m), /someone|example\.com|etag|0\.172/);
});

test("[P2] priority 가 없거나 같으면 파일 순서", () => {
  const j = (models: unknown[]) => JSON.stringify({ models });
  assert.deepEqual(parseCodexModelsCache(j([{ slug: "b", visibility: "list" }, { slug: "a", visibility: "list" }]))!.models, ["b", "a"]);
  assert.deepEqual(parseCodexModelsCache(j([{ slug: "b", visibility: "list", priority: 2 }, { slug: "a", visibility: "list", priority: 2 }, { slug: "c", visibility: "list", priority: 1 }]))!.models, ["c", "b", "a"]);
  assert.deepEqual(parseCodexModelsCache(j([{ slug: "x", visibility: "list" }, { slug: "y", visibility: "list", priority: 9 }]))!.models, ["y", "x"], "priority 없는 것은 뒤로");
});

test("[P3] 못 읽으면 null — 카탈로그로 물러난다", () => {
  for (const t of [null, undefined, "", "{", "[]", "null", JSON.stringify({}), JSON.stringify({ models: "x" }),
    JSON.stringify({ models: [{ slug: "gpt-reserve", visibility: "hide" }] }), JSON.stringify({ models: [{ visibility: "list" }] })]) {
    assert.equal(parseCodexModelsCache(t as string), null, String(t));
  }
});

test("[P4] 슬러그·강도는 모양만 믿는다 — argv 로 나가는 값이다", () => {
  const bad = ["gpt;rm -rf ~", "gpt 6", "$(id)", "-x", "a".repeat(65), "", "../x", "/etc/passwd"];
  const m = parseCodexModelsCache(JSON.stringify({ models: [
    ...bad.map((slug) => ({ slug, visibility: "list" })),
    { slug: "gpt-6.2-sol", visibility: "list", supported_reasoning_levels: [{ effort: "high" }, { effort: "UL TRA" }, { effort: 3 }, { effort: "high" }, null] },
    { slug: "gpt-6.2-sol", visibility: "list" },
  ] }))!;
  assert.deepEqual(m.models, ["gpt-6.2-sol"]);
  assert.deepEqual(m.efforts["gpt-6.2-sol"], ["high"]);
});

test("[P5] 받은 때를 함께 읽는다 — 때가 아니면 싣지 않고, 다른 컴퓨터로 보낼 때는 뺀다", () => {
  const at = (more: object) => parseCodexModelsCache(JSON.stringify({ ...more, models: [{ slug: "a", visibility: "list" }] }))!;
  assert.equal(parseCodexModelsCache(REAL)!.at, Date.UTC(2026, 11, 6, 10, 30, 22, 782));
  for (const more of [{}, { fetched_at: null }, { fetched_at: "" }, { fetched_at: "어제" }, { fetched_at: {} }]) assert.deepEqual(at(more), { models: ["a"], efforts: { } }, JSON.stringify(more));
  assert.deepEqual(cleanModelMenus({ codex: at({ fetched_at: "2026-12-30T00:00:00Z" }) }), { codex: { models: ["a"], efforts: {} } });
});

test("[C1] 남의 PC 가 보낸 묶음 거르기", () => {
  assert.equal(cleanModelMenus(null), null);
  assert.equal(cleanModelMenus([]), null);
  assert.equal(cleanModelMenus({ codex: { models: [] } }), null);
  //  JSON.parse 는 "__proto__" 를 제 키로 만든다(남의 PC 가 보낸 원문 그대로) — 키 모양에서 걸러야 한다.
  assert.deepEqual(cleanModelMenus(JSON.parse('{"codex":{"models":["gpt-6.2-sol"],"efforts":{"gpt-6.2-sol":["high"],"other":["low"]}},"Bad Key":{"models":["x"]},"__proto__":{"models":["y"]}}')),
    { codex: { models: ["gpt-6.2-sol"], efforts: { "gpt-6.2-sol": ["high"] } } });
  const many = cleanModelMenu({ models: Array.from({ length: 80 }, (_, i) => `m-${i}`) })!;
  assert.equal(many.models.length, 64);
  assert.deepEqual(cleanModelMenu({ models: ["a"], efforts: { a: "high" } }), { models: ["a"], efforts: {} }, "강도가 배열이 아니면 모른다");
  assert.deepEqual(cleanModelMenu({ models: ["opencode/big-pickle"] })?.models, ["opencode/big-pickle"], "OpenCode 의 이름에는 회사가 붙는다");
});

const CODEX = {
  key: "codex",
  flags: [
    { name: "--model", label: "모델", choices: ["", "gpt-6.1-sol", "gpt-6-sol"], default: "gpt-6-sol" },
    { name: "--effort", label: "추론강도", choices: ["", "low", "medium", "high", "xhigh", "max", "ultra"] },
  ],
  effortsByModel: { "gpt-6.1-sol": ALL, "gpt-6-sol": ALL },
};

test("[W1] 메뉴 입히기 — 모델 칸은 그 컴퓨터의 목록으로 바꾸고 강도는 덮는다", () => {
  const menu = { models: ["gpt-6.2-sol", "gpt-6.1-sol"], efforts: { "gpt-6.2-sol": ALL, "gpt-6.1-sol": ["low"] } };
  const h = withModelMenu(CODEX, menu);
  assert.deepEqual(h.flags[0].choices, ["", "gpt-6.2-sol", "gpt-6.1-sol"], "카탈로그에만 있는 gpt-6-sol 은 빠진다(그 컴퓨터가 모른다)");
  assert.equal(h.flags[0].default, "gpt-6.2-sol", "기본값은 그 컴퓨터가 아는 같은 계열의 가장 새 것이다");
  assert.equal(withModelMenu(CODEX, { models: ["gpt-6.1-terra"], efforts: {} }).flags[0].default, "gpt-6-sol", "같은 계열이 없으면 그대로 — 화면이 choices 에 없으면 안 고른다(flagDefault)");
  assert.equal("default" in withModelMenu({ key: "x", flags: [{ name: "--model", choices: ["", "a"] }] as { name: string; choices: string[]; default?: string }[] }, menu).flags[0]!, false, "기본값이 없는 하네스에 만들어 주지 않는다");
  assert.deepEqual(h.flags[1], CODEX.flags[1]);
  assert.deepEqual(h.effortsByModel, { "gpt-6.1-sol": ["low"], "gpt-6-sol": ALL, "gpt-6.2-sol": ALL });
  assert.deepEqual(CODEX.flags[0].choices, ["", "gpt-6.1-sol", "gpt-6-sol"], "카탈로그 원본은 안 바뀐다");
  for (const m of [null, undefined, { models: [], efforts: {} }]) assert.equal(withModelMenu(CODEX, m), CODEX);
  const noModel = { key: "x", flags: [{ name: "--effort", choices: ["", "low"] }] };
  assert.equal(withModelMenu(noModel, menu), noModel, "모델 칸이 없는 하네스는 그대로");
});

test("[A1] 강도 — 그 컴퓨터가 먼저, 다음은 카탈로그의 그 계열", () => {
  const menu = { models: ["gpt-6.2-sol"], efforts: { "gpt-6.2-sol": ["low", "high"] } }, cat = { "gpt-sol": ALL, "gpt-luna": ["low"] };
  assert.deepEqual(modelEfforts(cat, menu, "gpt-6.2-sol"), ["low", "high"]);
  assert.deepEqual(modelEfforts(cat, menu, "gpt-6.1-sol"), ALL, "그 컴퓨터가 말하지 않은 버전은 계열로 본다");
  assert.deepEqual(modelEfforts(cat, null, "gpt-sol"), ALL);
  assert.deepEqual(modelEfforts({ ...cat, "gpt-6-sol": ["max"] }, null, "gpt-6-sol"), ["max"], "그 이름이 표에 있으면 계열보다 먼저다");
  for (const [c, m, name] of [[cat, menu, "gpt-9"], [cat, null, ""], [undefined, null, "gpt-6-sol"], [undefined, undefined, "gpt-6-sol"]] as const) assert.equal(modelEfforts(c, m, name), undefined, `둘 다 모르면 거르지 않는다 — ${name}`);
});

test("[V1] ★ 넘길 이름 — 있으면 그대로, 계열과 없어진 버전은 그 컴퓨터의 가장 새 것", () => {
  const menu = { models: ["gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.1-terra"], efforts: {} };
  assert.equal(exactModel("codex", "gpt-6.1-sol", menu), "gpt-6.1-sol", "🔴 사람이 고른 버전을 바꿨다");
  assert.equal(exactModel("codex", "gpt-sol", menu), "gpt-6.2-sol");
  assert.equal(exactModel("codex", "gpt-5.6-sol", menu), "gpt-6.2-sol");
  assert.equal(exactModel("codex", "gpt-luna", menu), "", "그 계열이 없다");
  for (const none of [null, undefined, { models: [], efforts: {} }]) {
    assert.equal(exactModel("codex", "gpt-sol", none), "", "🔴 도구가 모르는 이름을 넘겼다");
    assert.equal(exactModel("codex", "gpt-6-sol", none), "gpt-6-sol", "버전이 든 이름은 도구가 까닭을 말한다");
  }
  assert.equal(exactModel("codex", "", menu), "", "정하지 않은 것은 정하지 않은 채로 둔다");
  assert.equal(exactModel("claude", "opus", null), "opus", "claude 는 별칭을 스스로 푼다");
  assert.equal(exactModel("constructor", "opus", null), "opus");
});

test("[A2] 강도 값 — 카탈로그 강도 ∪ 그 컴퓨터가 그 모델에 말한 강도", () => {
  const menu = { models: ["gpt-7"], efforts: { "gpt-7": ["low", "hyper"] } };
  const cat = CODEX.flags[1].choices;
  assert.equal(effortAllowed(cat, menu, "gpt-7", "hyper"), true, "새 강도 이름도 그 컴퓨터가 말하면 받는다");
  assert.equal(effortAllowed(cat, menu, "gpt-6-sol", "hyper"), false, "다른 모델의 강도로는 안 받는다");
  assert.equal(effortAllowed(cat, menu, undefined, "hyper"), false, "모델을 모르면 카탈로그만");
  assert.equal(effortAllowed(cat, null, "gpt-7", "high"), true);
  assert.equal(effortAllowed(cat, null, "gpt-7", "rm -rf"), false);
});

test("[F1] 목록 파일 자리 — 세션이 쓰는 홈과 같은 규칙", () => {
  assert.equal(codexModelsCacheFile("/home/box_a"), path.join("/home/box_a", ".codex", "models_cache.json"));
  assert.equal(codexModelsCacheFile(undefined, { CODEX_HOME: "/c", HOME: "/h" }), path.join("/c", "models_cache.json"));
  assert.equal(codexModelsCacheFile(undefined, { HOME: "/h" }), path.join("/h", ".codex", "models_cache.json"));
});

test("[R1] 읽기 — 그 홈의 파일을 codex 키로 · 못 읽으면 null", async () => {
  const seen: string[] = [];
  assert.deepEqual(await readModelMenus(async (f) => { seen.push(f); return REAL; }, "/home/box_a"),
    { codex: parseCodexModelsCache(REAL) });
  assert.deepEqual(seen, [path.join("/home/box_a", ".codex", "models_cache.json")]);
  assert.equal(await readModelMenus(async () => { throw new Error("EACCES"); }, "/h"), null);
  assert.equal(await readModelMenus(async () => null, "/h"), null);
});


//  기억 시험 — 시계는 손으로 돌리고, 읽기는 손으로 끝낸다(deferred).
const deferred = <T,>() => { let res!: (v: T) => void, rej!: (e: unknown) => void; const p = new Promise<T>((a, b) => { res = a; rej = b; }); return { p, res, rej }; };
const tick = () => new Promise((r) => setImmediate(r));
const A = { codex: { models: ["gpt-6.1-sol"], efforts: {} } }, B = { codex: { models: ["gpt-6.2-sol"], efforts: {} } };

test("[M1~M3] 첫 읽기는 기다리고 · 기억은 바로 · 오래되면 지난 값을 주며 뒤에서 하나만 다시 읽는다", async () => {
  let t = 0; const calls: string[] = []; let next = deferred<typeof A | null>();
  const memo = makeMenuMemo((k) => { calls.push(k); return next.p; }, { now: () => t, ttlMs: 100, timeoutMs: 1000 });
  const first = memo("box_a"); next.res(A);
  assert.deepEqual(await first, A); assert.deepEqual(calls, ["box_a"]);
  t = 50; assert.deepEqual(await memo("box_a"), A); assert.equal(calls.length, 1, "M1 ttl 안에서는 안 읽는다");
  t = 150; next = deferred();
  assert.deepEqual(await memo("box_a"), A, "M2 오래되면 지난 값을 바로 준다");
  assert.deepEqual(await memo("box_a"), A); assert.equal(calls.length, 2, "M3 겹친 갱신은 하나만 돈다");
  next.res(B); await tick(); await tick();
  assert.deepEqual(await memo("box_a"), B, "갱신이 끝나면 새 값");
  //  기억이 없을 때 겹친 첫 읽기도 하나
  next = deferred(); const x = memo("box_b"), y = memo("box_b"); next.res(B);
  assert.deepEqual([await x, await y], [B, B]); assert.deepEqual(calls.slice(2), ["box_b"], "키마다 따로 · 겹친 첫 읽기는 하나");
});

test("[M4] fresh 는 기억을 건너뛰고 새로 읽는다(카탈로그에 없는 모델 검사)", async () => {
  let n = 0; const memo = makeMenuMemo(async () => (++n === 1 ? A : B), { now: () => 0, ttlMs: 1e9 });
  assert.deepEqual(await memo("k"), A);
  assert.deepEqual(await memo("k", { fresh: true }), B);
  assert.deepEqual(await memo("k"), B, "새로 읽은 값이 기억된다");
});

test("[M4-1] fresh 에 함수를 주면 기억한 목록을 보고 정한다 — 볼 것이 있으면 왕복하지 않는다", async () => {
  let n = 0; const seen: unknown[] = [], memo = makeMenuMemo(async () => (++n === 1 ? A : B), { now: () => 0, ttlMs: 1e9 });
  const need = (name: string) => (known: typeof A | null) => { seen.push(known); return !known?.codex.models.includes(name); };
  assert.deepEqual(await memo("k", { fresh: need("gpt-6.1-sol") as never }), A); assert.deepEqual([n, seen], [1, []], "기억이 없으면 묻지 않고 읽는다");
  assert.deepEqual(await memo("k", { fresh: need("gpt-6.1-sol") as never }), A); assert.equal(n, 1, "🔴 있는 이름인데 다시 읽었다");
  assert.deepEqual(await memo("k", { fresh: need("gpt-6.2-sol") as never }), B); assert.equal(n, 2);
  assert.deepEqual(seen, [A, A]);
});

test("[M5] 늦으면 지난 값(없으면 null)을 주고 잠깐 기억 — 느린 동안 부를 때마다 기다리지 않는다", async () => {
  let t = 0; let calls = 0; const d = deferred<typeof A | null>();
  const memo = makeMenuMemo(() => { calls++; return d.p; }, { now: () => t, ttlMs: 100, timeoutMs: 20, retryMs: 50 });
  const t0 = Date.now();
  assert.equal(await memo("slow"), null);
  assert.ok(Date.now() - t0 < 1000);
  const t1 = Date.now();
  assert.equal(await memo("slow"), null, "두 번째는 기다리지 않고 바로");
  assert.ok(Date.now() - t1 < 15, "timeout 을 다시 치르지 않는다");
  assert.equal(calls, 1, "읽기는 하나만 계속 돈다");
  d.res(A); await tick(); await tick();
  assert.deepEqual(await memo("slow"), A, "늦게 끝난 읽기가 기억을 갈아 끼운다");
});

test("[M6~M7] 읽기가 던지면 null 을 기억 · 키끼리 안 섞인다", async () => {
  const memo = makeMenuMemo(async (k) => { if (k === "bad") throw new Error("EACCES"); return k === "a" ? A : B; }, { now: () => 0 });
  assert.equal(await memo("bad"), null);
  assert.deepEqual(await memo("a"), A);
  assert.deepEqual(await memo("b"), B);
});

const src = (p: string): string => readFileSync(path.join(process.cwd(), p), "utf8");

test("[G1] 배선 — 네 자리가 이 판정·기억을 부른다", () => {
  const s = src("src/terminal/sessions.ts"), r = src("src/terminal/routes.ts"), a = src("src/node/agent.ts"), g = src("src/node/registry.ts");
  for (const f of ["knownMenu(", "menuAtSeat(", "checkModel(", "settleModel("]) assert.ok(s.includes(f), `세션 만들기 — ${f}`);
  for (const f of ["sessionModelMenu(", "knowsModel(", "exactModel(", "effortAllowed(", "modelEfforts(", "centralModelsFor("]) assert.ok(r.includes(f), `전환·config — ${f}`);
  for (const f of ["nodeModelMenus(", "menuAtSeat("]) assert.ok(src("src/terminal/session-model-menu.ts").includes(f), `떠 있는 세션의 목록 — ${f}`);
  assert.ok(a.includes("reportNodeModels(ws,"), "노드 연결 시 모델 보고");
  const report = src("src/node/model-report.ts");
  for (const f of ["readModelMenus(", 't: "models"']) assert.ok(report.includes(f), `노드 — ${f}`);
  assert.equal((g.match(/cleanModelMenus\(m\.models\)/g) || []).length, 2, "게이트웨이 — hello · models 둘 다 거른다");
});

// ── #6782 옮겨 온 대화의 모델 ──
test("옮겨 온 클로드 대화는 쓰던 모델로 잇는다 — 이어 여는 것이 아니거나 이름을 믿을 수 없으면 세션의 설정대로다", () => {
  const ID = "dd17f75c-f920-4883-ad9a-7cbc2000bd50";
  const arg = (input: { resume?: string; resumeModel?: string }, harness = "claude", env = {}) => resumeModelArg(harness, { resume: ID, ...input }, env);
  assert.equal(arg({ resumeModel: "claude-opus-5-5" }), "claude-opus-5-5");
  assert.equal(arg({ resumeModel: "claude-haiku-5-5-20261001" }), "claude-haiku-5-5-20261001");
  assert.equal(arg({ resumeModel: "sonnet" }), "sonnet");
  assert.equal(arg({}), "");
  assert.equal(arg({ resumeModel: "claude-" + "a".repeat(60) }), "claude-" + "a".repeat(60), "가장 긴 이름");
  assert.equal(arg({ resumeModel: "claude-" + "a".repeat(61) }), "", "한 글자 더 길다");
  assert.equal(arg({ resumeModel: "claude-opus-5-5", resume: undefined }), "", "새 대화");
  assert.equal(arg({ resumeModel: "claude-opus-5-5" }, "codex"), "", "다른 하네스");
  for (const bad of ["--dangerously-skip-permissions", "claude-opus-5-5; rm -rf /", "claude-$(id)", "us.anthropic.claude-opus-5-5", "gpt-6.2-sol", ""]) assert.equal(arg({ resumeModel: bad }), "", bad);
  for (const via of ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]) assert.equal(arg({ resumeModel: "claude-opus-5-5" }, "claude", { [via]: "1" }), "", via);
});
