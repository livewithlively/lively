// #6126 가벼운 증류 시험 모드 — PG 통합 시험(**실제 Postgres 필요**, 기본 유닛 체인 밖).
//  실행: npm run build && ITEMS_DATABASE_URL=… node src/org/distill/lean/trial.pg-test.mjs
//
//  왜 PG 통합인가: 이 일의 약속은 «시험 모드는 아무것도 저장하지 않는다» 다. 순수 실행기 시험(run.test.ts)은 저장 수단을 받지 않는다는
//   것만 보인다 — 실제 배선(live.ts)이 들머리에서 끝까지 돌고 난 뒤 지식 · 자료↔지식 연결 · 판정 기록 · 감사 기록의 행 수가 그대로인지는
//   DB 를 되읽어야 보인다. 접수(자격 · 대상 확인) → 뒤에서 실행 → 조회, 검색 · 지식 읽기 · 카테고리 · 스레드 지식 SQL 도 여기서만 돈다.
//   모델은 가짜 서버(LIVELY_ANTHROPIC_BASE_URL)가 답한다 — 실제 Anthropic 을 부르지 않는다.
//
//  사양 엣지 표(행마다 단언):
//   T1 워크스페이스 API 키 없음 → 409 + 등록 안내(입력이 비어도 키 안내가 먼저) · 실행 행이 안 생김 · 모델을 안 부름
//   T2 key 도 source_ids 도 없음 → 400
//   T3 없는 자료 id → 404(어느 id 인지 말한다) · 없는 증류기 key → 404 · 없는 모델 꼴 → 400 · 41건 → 400
//   T4 source_ids 실행: 접수 응답은 queued + id → 뒤에서 돌아 done · 단위별 판정 · 초안 · 호출 기록 · saved 0
//   T5 ★ 저장 0: 지식 · 지식 판 · 자료↔지식 연결 · 판정 기록 · 지식 감사 기록의 행 수와 기존 지식 본문이 실행 전후로 같다
//   T6 모델 호출의 모양: x-api-key 는 금고 값 · 구조화 출력 스키마 · 추론 강도 · 기본 모델은 하이쿠
//   T7 서버 검색이 실제로 돈다: 1단계 검색어로 찾은 기존 지식의 본문이 2단계 프롬프트에 실린다
//   T8 이미 증류된 자료 다시 돌리기(source_ids 기본): 그 자료에서 나온 지식은 후보에 없다 · exclude_derived=false 면 있다
//   T9 서버 검증이 DB 를 본다: 이미 있는 이름의 create → name_exists · 없는 카테고리 → category_unknown · 대상 본문에 없는 edit → edit_not_found
//   T10 조회 들머리: id → 그 실행 · id 없음 → 최근 목록(결과 본문 없음) · 없는 id → 404
//   T11 증류기 인박스 실행: 인박스가 비면 409 · 있으면 그 자료를 돌리고 판정 기록(org_distiller_seen)을 남기지 않는다
//   T12 끊긴 실행: 30분 넘게 running 이면 조회가 stale 로 알린다
//   T13 모델이 오류를 내면 실행은 done 으로 끝나고 호출 기록 · problems 에 남는다(실행 자체가 깨지지 않는다)
//   T14 새 표에 tenant_id 가 붙는다(테넌트 격리 규약 — ensureTenantColumn 이 자동으로)
//   T15 두 들머리는 관리자 전용이고 권한 지도에 있다
//   T16 구조화 출력이 400 으로 거절되면 스키마를 글로 실어 한 번만 다시 부른다(호출 기록에 사정이 남는다)
import crypto from "node:crypto";
import http from "node:http";
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_distill_trial_6126";
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER"]) delete process.env[k];

// ── 가짜 모델 서버 — 요청을 적어 두고, 스키마(units · items)로 단계를 가려 답한다. ──
const seen = [];
let stage1 = () => ({ units: [] });
let stage2 = () => ({ items: [] });
let failWith = null;
let rejectSchema = false;
const fake = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const body = JSON.parse(raw);
    const stage = (body.output_config?.format?.schema?.properties?.units || /\[1단계 절차/.test(String(body.messages?.[0]?.content ?? ""))) ? "stage1" : "stage2";
    const prompt = String(body.messages?.[0]?.content ?? "");
    seen.push({ stage, body, prompt, key: req.headers["x-api-key"] });
    if (rejectSchema && body.output_config?.format) { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "output_config.format.schema: unsupported" } })); return; }
    if (failWith) { res.writeHead(failWith, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } })); return; }
    const out = stage === "stage1" ? stage1(prompt) : stage2(prompt);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: body.model, stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content: [{ type: "text", text: JSON.stringify(out) }] }));
  });
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
process.env.LIVELY_ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.address().port}`;

const D = new URL("../../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { setMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
const { ingestDistillersCapabilities } = await import(`${D}/capabilities/delivery/ingest-distillers.js`);
const { TRIAL_MAX_SOURCES } = await import(`${D}/org/distill/lean/live.js`);
const { upsertDistiller } = await import(`${D}/org/store/ingest.js`).catch(() => ({}));

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const chk = (n, c, why) => (c ? ok(n) : bad(n, typeof why === "function" ? why() : (why || "")));

const TAG = `dt${crypto.randomBytes(3).toString("hex")}`;
const A = `__${TAG}_admin`;
const cap = (name) => ingestDistillersCapabilities.find((c) => c.name === name);
const START = cap("org_distill_trial_start"), GET = cap("org_distill_trial_get");
const attempt = async (fn) => { try { return { ok: true, v: await fn() }; } catch (e) { return { ok: false, status: e?.status ?? 500, msg: String(e?.message ?? e) }; } };
const start = (input) => attempt(() => START.handler(input, { userId: A, scopes: ["admin"] }, { actor: A, source: "mcp", viewer: null }));
const get = (input) => attempt(() => GET.handler(input, { userId: A, scopes: ["admin"] }, { actor: A, source: "mcp", viewer: null }));
const n = async (sql, params = []) => Number((await itemsPool.query(sql, params)).rows[0].n);
const waitDone = async (id) => {
  for (let i = 0; i < 300; i++) {
    const r = await get({ id });
    if (r.ok && (r.v.status === "done" || r.v.status === "failed")) return r.v;
    await new Promise((r2) => setTimeout(r2, 50));
  }
  throw new Error(`시험 실행 ${id} 가 15초 안에 끝나지 않았다`);
};
//  «저장 0» 의 잣대 — 시험이 건드리면 안 되는 표의 행 수와 기존 지식 본문의 지문.
const footprint = async () => ({
  knowledge: await n(`SELECT count(*)::int n FROM knowledge`),
  versions: await n(`SELECT COALESCE(sum(version),0)::int n FROM knowledge`),
  links: await n(`SELECT count(*)::int n FROM knowledge_source`),
  cats: await n(`SELECT count(*)::int n FROM knowledge_category`),
  seen: await n(`SELECT count(*)::int n FROM org_distiller_seen`),
  audit: await n(`SELECT count(*)::int n FROM org_content_audit WHERE entity='knowledge'`),
  bodies: (await itemsPool.query(`SELECT md5(string_agg(name || ':' || body_md, '|' ORDER BY name)) h FROM knowledge`)).rows[0].h,
});
const mkSource = async (title, body, fields = {}) => Number((await itemsPool.query(
  `INSERT INTO source(kind, title, body_md, fields, provenance, external_system, external_instance, external_id, visibility, occurred_at)
   VALUES('slack_message', $1, $2, $3::jsonb, 'observed', $4, 'default', $5, 'open', now() - interval '1 hour') RETURNING id`,
  [title, body, JSON.stringify(fields), `${TAG}sys`, `${TAG}-${crypto.randomBytes(4).toString("hex")}`])).rows[0].id);
const mkKnowledge = (name, body) => itemsPool.query(
  `INSERT INTO knowledge(name, title, body_md, provenance, lifecycle, visibility, type, updated_by)
   VALUES($1, $2, $3, 'authored', 'active', 'open', 'decision', 'someone')`, [name, `${name} 제목`, body]);
const createItem = (name, ids, o = {}) => ({ action: "create", target_name: "", name, title: `결정: ${name}`, type: "decision", category: "", lifecycle: "active", body_md: "결론 문장이다.\n\n## 내용\n본문", edits: [], derived_from: ids, reason: "새 주제", ...o });
const unit = (ids, o = {}) => ({ source_ids: ids, verdict: "write", confident: true, update_target: "", queries: [], reason: "근거", ...o });

try {
  await itemsPool.query(`INSERT INTO org_member(id, email, display_name) VALUES($1,$2,$1) ON CONFLICT DO NOTHING`, [A, `${A}@dt.test`]);
  await itemsPool.query(`INSERT INTO category(key, name, should, origin) VALUES($1,'시험 분류','시험 분류의 정의 문장','human')`, [`${TAG}-cat`]);
  await mkKnowledge(`${TAG}-zorptak-rule`, "zorptak 정책의 기존 본문이다.\n값은 30일이다\n끝.");
  await mkKnowledge(`${TAG}-from-s1`, "S1 에서 이미 나온 지식의 본문 quibblex 이다.");
  const S1 = await mkSource("zorptak 결정 스레드", "zorptak 값을 7일로 바꾸기로 했다. quibblex 도 같이 본다.", { container_name: "제품", thread_ts: "100.1", author_name: "원준" });
  const S2 = await mkSource("잡담", "점심 뭐 먹지", { container_name: "잡담", thread_ts: "200.1" });
  await itemsPool.query(`INSERT INTO knowledge_source(name, source_id, relation) VALUES($1,$2,'derived_from')`, [`${TAG}-from-s1`, S1]);

  // ── T15 · T14 ──
  chk("T15 두 들머리가 있고 관리자 전용이다", START?.scope === "admin" && GET?.scope === "admin", () => `scopes ${START?.scope} · ${GET?.scope}`);
  const pm = await import(`${D}/capabilities/permission-map.js`);
  chk("T15 권한 지도에 두 이름이 있다(관리 묶음 — 조직 API 키를 쓴다)", pm.isMapped("org_distill_trial_start") && pm.isMapped("org_distill_trial_get") && pm.permissionOf("org_distill_trial_start", "admin") === "admin" && pm.permissionOf("org_distill_trial_get", "admin") === "admin", () => String(pm.permissionOf("org_distill_trial_start", "admin")));
  chk("T14 org_distill_trial 에 tenant_id 가 붙었다", await n(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='org_distill_trial' AND column_name='tenant_id'`) === 1, "tenant_id 칸이 없다");

  // ── T1 키 없음 ──
  const t1 = await start({ source_ids: [S1] });
  chk("T1 키 없음 → 409", !t1.ok && t1.status === 409, () => JSON.stringify(t1));
  chk("T1 안내가 등록 방법을 말한다", /org_credential_set kind=anthropic_api_key/.test(t1.msg ?? ""), t1.msg);
  const t1b = await start({});
  chk("T1 키가 없으면 입력이 비어도 키 안내가 먼저다(대상 확인보다 앞)", !t1b.ok && t1b.status === 409 && /anthropic_api_key/.test(t1b.msg ?? ""), () => JSON.stringify(t1b));
  chk("T1 실행 행이 안 생긴다 · 모델을 안 부른다", await n(`SELECT count(*)::int n FROM org_distill_trial`) === 0 && seen.length === 0, `rows · calls ${seen.length}`);

  await setMemberSecret(GATEWAY_OWNER, "anthropic_api_key", "", { secret: "sk-ant-pgt-not-real" }, "pgt");

  // ── T2 · T3 입력 거절 ──
  const t2 = await start({});
  chk("T2 key 도 source_ids 도 없음 → 400", !t2.ok && t2.status === 400, () => JSON.stringify(t2));
  const t3a = await start({ source_ids: [S1, 999999991] });
  chk("T3 없는 자료 id → 404 + 없는 id 만 말한다", !t3a.ok && t3a.status === 404 && /: 999999991$/.test(t3a.msg), () => JSON.stringify(t3a));
  const t3b = await start({ key: `${TAG}-nope`, source_ids: [S1] });
  chk("T3 없는 증류기 key → 404", !t3b.ok && t3b.status === 404, () => JSON.stringify(t3b));
  const t3c = await start({ source_ids: [S1], model: "Claude Haiku!!" });
  chk("T3 모델 id 꼴이 아니면 400", !t3c.ok && t3c.status === 400, () => JSON.stringify(t3c));
  const t3d = await start({ source_ids: Array.from({ length: TRIAL_MAX_SOURCES + 1 }, (_, i) => i + 1) });
  chk("T3 상한을 넘는 자료 수 → 400", !t3d.ok && t3d.status === 400, () => JSON.stringify(t3d));
  chk("T2·T3 거절은 실행 행을 만들지 않는다", await n(`SELECT count(*)::int n FROM org_distill_trial`) === 0 && seen.length === 0, `calls ${seen.length}`);

  // ── T4~T9 source_ids 실행 ──
  stage1 = () => ({ units: [unit([S1], { queries: ["zorptak", "quibblex"] }), unit([S2], { verdict: "skip" })] });
  stage2 = () => ({ items: [
    createItem(`${TAG}-new-decision`, [S1], { category: `${TAG}-cat` }),
    createItem(`${TAG}-zorptak-rule`, [S1], { category: "no-such-category" }),
    { ...createItem("", [S1]), action: "edit", target_name: `${TAG}-zorptak-rule`, body_md: "", edits: [{ old: "값은 30일이다", new: "값은 7일이다" }] },
    { ...createItem("", [S1]), action: "edit", target_name: `${TAG}-zorptak-rule`, body_md: "", edits: [{ old: "본문에 없는 문장", new: "x" }] },
  ] });
  const before = await footprint();
  const t4 = await start({ source_ids: [S1, S2] });
  chk("T4 접수 응답: queued + id", t4.ok && t4.v.status === "queued" && Number.isInteger(t4.v.id) && t4.v.result === null, () => JSON.stringify(t4).slice(0, 300));
  const r4 = await waitDone(t4.v.id);
  const res = r4.result;
  chk("T4 뒤에서 돌아 done", r4.status === "done" && r4.error === null && !!r4.started_at && !!r4.ended_at, () => JSON.stringify({ s: r4.status, e: r4.error }));
  chk("T4 결과: 시험 모드 · saved 0", res?.mode === "trial" && res?.saved === 0, () => JSON.stringify({ mode: res?.mode, saved: res?.saved }));
  chk("T4 단위별 판정", res.units.length === 2 && res.units[0].verdict === "write" && res.units[1].verdict === "skip" && res.unassigned.length === 0, () => JSON.stringify(res.units.map((u) => [u.source_ids, u.verdict])));
  chk("T4 초안 네 건이 그대로 남는다(본문 포함)", res.units[0].items.length === 4 && res.units[0].items[0].body_md.includes("결론 문장이다"), () => JSON.stringify(res.units[0].items.map((i) => i.action)));
  chk("T4 호출 기록: 단계 · 모델 · 토큰 · 시간", res.calls.length === 2 && res.calls[0].stage === "stage1" && res.calls[1].stage === "stage2" && res.calls.every((c) => c.input_tokens === 100 && c.output_tokens === 20 && typeof c.ms === "number" && c.error === null) && res.totals.calls === 2 && res.totals.input_tokens === 200, () => JSON.stringify(res.calls));
  chk("T4 입력이 기록된다(무엇을 돌렸나)", r4.input.from === "source_ids" && r4.input.model === "claude-haiku-5-5" && r4.input.escalate_model === "claude-sonnet-5-5" && r4.input.exclude_derived === true && r4.requester === A, () => JSON.stringify(r4.input));

  const after = await footprint();
  chk("T5 ★ 저장 0 — 지식 · 판 · 연결 · 분류 · 판정 기록 · 감사 기록 · 본문이 실행 전후로 같다", JSON.stringify(before) === JSON.stringify(after), () => `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  chk("T5 초안의 새 지식 이름은 DB 에 없다", await n(`SELECT count(*)::int n FROM knowledge WHERE name=$1`, [`${TAG}-new-decision`]) === 0, "초안이 저장됐다");

  const c1 = seen.find((c) => c.stage === "stage1"), c2 = seen.find((c) => c.stage === "stage2");
  chk("T6 x-api-key 는 금고 값", c1.key === "sk-ant-pgt-not-real" && c2.key === "sk-ant-pgt-not-real", "키가 다르다");
  chk("T6 구조화 출력 스키마 · 추론 강도 · 기본 모델", c1.body.model === "claude-haiku-5-5" && c1.body.output_config.format.type === "json_schema" && c1.body.output_config.effort === "high" && !!c2.body.output_config.format.schema.properties.items, () => JSON.stringify(c1.body.output_config).slice(0, 200));
  chk("T6 도구 · 사고 설정을 싣지 않는다(단발 호출)", !("tools" in c1.body) && !("thinking" in c1.body) && !("temperature" in c1.body), () => Object.keys(c1.body).join(","));

  chk("T7 검색으로 찾은 기존 지식의 본문이 2단계에 실린다", c2.prompt.includes(`### ${TAG}-zorptak-rule`) && c2.prompt.includes("zorptak 정책의 기존 본문이다."), () => c2.prompt.slice(c2.prompt.indexOf("[기존 지식 후보"), c2.prompt.indexOf("[기존 지식 후보") + 300));
  chk("T7 카테고리 목록(key · 이름 · 정의)과 자료 전문이 2단계에 실린다", c2.prompt.includes(`\`${TAG}-cat\` 시험 분류 — 시험 분류의 정의 문장`) && c2.prompt.includes("zorptak 값을 7일로 바꾸기로 했다."), "카테고리 줄 또는 자료 본문이 없다");
  chk("T7 2단계는 그 단위의 자료만 받는다", !c2.prompt.includes("점심 뭐 먹지"), "skip 단위의 자료가 2단계에 실렸다");

  const names4 = res.units[0].candidates.map((c) => c.name);
  chk("T8 그 자료에서 나온 지식은 후보에 없다(source_ids 기본)", names4.includes(`${TAG}-zorptak-rule`) && !names4.includes(`${TAG}-from-s1`) && !c2.prompt.includes("quibblex 이다"), () => names4.join(","));

  const iss = res.units[0].items.map((i) => i.issues.map((x) => x.code));
  chk("T9 새 이름의 create 는 문제 없음", iss[0].length === 0, () => JSON.stringify(iss[0]));
  chk("T9 이미 있는 이름 → name_exists · 없는 카테고리 → category_unknown", iss[1].includes("name_exists") && iss[1].includes("category_unknown"), () => JSON.stringify(iss[1]));
  chk("T9 맞는 edit 는 문제 없음 · 안 맞는 edit → edit_not_found", iss[2].length === 0 && iss[3].includes("edit_not_found"), () => JSON.stringify([iss[2], iss[3]]));

  // T8 반대쪽 — 옵션을 끄면 자기 산출 지식이 후보에 선다.
  seen.length = 0;
  stage2 = () => ({ items: [{ ...createItem("", [S1]), action: "link_only", target_name: `${TAG}-from-s1`, body_md: "" }] });
  const t8 = await start({ source_ids: [S1], exclude_derived: false });
  const r8 = await waitDone(t8.v.id);
  const names8 = r8.result.units[0].candidates.map((c) => c.name);
  chk("T8 exclude_derived=false 면 그 지식이 후보에 선다(스레드에 연결된 지식으로 고정)", names8.includes(`${TAG}-from-s1`) && r8.result.units[0].candidates.find((c) => c.name === `${TAG}-from-s1`).pinned === true, () => JSON.stringify(r8.result.units[0].candidates));
  chk("T8 1단계에 스레드 지식 절이 실린다", seen.find((c) => c.stage === "stage1").prompt.includes(`· ${TAG}-from-s1`), "스레드 지식 절이 없다");

  // ── T10 조회 ──
  const list = await get({});
  chk("T10 id 없이 → 최근 목록(결과 본문 없음)", list.ok && list.v.trials.length === 2 && list.v.trials[0].id === t8.v.id && !("result" in list.v.trials[0]), () => JSON.stringify(list).slice(0, 200));
  const none = await get({ id: 999999 });
  chk("T10 없는 id → 404", !none.ok && none.status === 404, () => JSON.stringify(none));

  // ── T11 증류기 인박스 ──
  if (typeof upsertDistiller !== "function") bad("T11 준비", "upsertDistiller 를 찾지 못했다");
  else {
    await upsertDistiller({ key: `${TAG}-lane`, label: "시험 레인", enabled: true, match_system: `${TAG}sys`, include_channels: ["없는채널"], criteria_md: "레인 고유 기준 frobnicate" }, A);
    const empty = await start({ key: `${TAG}-lane` });
    chk("T11 인박스가 비면 409", !empty.ok && empty.status === 409 && /인박스가 비어/.test(empty.msg), () => JSON.stringify(empty));
    await upsertDistiller({ key: `${TAG}-lane`, label: "시험 레인", enabled: true, match_system: `${TAG}sys`, include_channels: ["잡담"], criteria_md: "레인 고유 기준 frobnicate" }, A);
    seen.length = 0;
    stage1 = () => ({ units: [unit([S2], { verdict: "skip" })] });
    const seenBefore = await n(`SELECT count(*)::int n FROM org_distiller_seen`);
    const t11 = await start({ key: `${TAG}-lane` });
    chk("T11 인박스 실행 접수", t11.ok, () => JSON.stringify(t11));
    if (t11.ok) {
      const r11 = await waitDone(t11.v.id);
      chk("T11 인박스의 자료를 그 증류기 기준으로 돌린다", r11.input.from === "inbox" && JSON.stringify(r11.input.source_ids) === JSON.stringify([S2]) && seen[0].prompt.includes("레인 고유 기준 frobnicate"), () => JSON.stringify(r11.input));
      chk("T11 인박스 실행은 자기 산출 지식을 빼지 않는다(기본)", r11.input.exclude_derived === false, () => JSON.stringify(r11.input));
      chk("T11 판정 기록을 남기지 않는다 — 다음 운영 배치가 그 자료를 그대로 집는다", await n(`SELECT count(*)::int n FROM org_distiller_seen`) === seenBefore, "org_distiller_seen 이 늘었다");
    }
  }

  // ── T12 끊긴 실행 ──
  const { rows: [st] } = await itemsPool.query(`INSERT INTO org_distill_trial(requester, input, status, started_at) VALUES($1,'{}'::jsonb,'running', now() - interval '31 minutes') RETURNING id`, [A]);
  const { rows: [fr] } = await itemsPool.query(`INSERT INTO org_distill_trial(requester, input, status, started_at) VALUES($1,'{}'::jsonb,'running', now() - interval '5 minutes') RETURNING id`, [A]);
  const stale = await get({ id: Number(st.id) }), fresh = await get({ id: Number(fr.id) });
  chk("T12 30분 넘게 running → stale 로 알린다", stale.ok && stale.v.stale === true && /다시 시작/.test(stale.v.note), () => JSON.stringify(stale).slice(0, 200));
  chk("T12 5분째 running 은 stale 이 아니다", fresh.ok && !("stale" in fresh.v), () => JSON.stringify(fresh).slice(0, 200));

  // ── T13 모델 오류 ──
  failWith = 529;
  const t13 = await start({ source_ids: [S1], escalate_model: "none" });
  const r13 = await waitDone(t13.v.id);
  failWith = null;
  chk("T13 모델 오류에도 실행은 done 으로 끝난다", r13.status === "done" && r13.result.units.length === 0, () => JSON.stringify({ s: r13.status, e: r13.error }));
  chk("T13 호출 기록과 problems 에 남는다", /overloaded_error/.test(r13.result.calls[0].error ?? "") && r13.result.problems.some((p) => p.includes("1단계 답을 받지 못했다")), () => JSON.stringify(r13.result.calls));
  chk("T13 escalate_model='none' 은 다시 보는 모델 없음으로 기록된다", r13.input.escalate_model === null && r13.result.escalate_model === null, () => JSON.stringify(r13.input));

  // ── T16 구조화 출력 거절 → 스키마를 글로 실어 한 번 다시 ──
  seen.length = 0; rejectSchema = true;
  stage1 = () => ({ units: [unit([S2], { verdict: "skip" })] });
  const t16 = await start({ source_ids: [S2], escalate_model: "none" });
  const r16 = await waitDone(t16.v.id);
  rejectSchema = false;
  chk("T16 구조화 출력이 400 으로 거절되면 스키마를 글로 실어 한 번 다시 부른다", seen.length === 2 && !!seen[0].body.output_config.format && !seen[1].body.output_config?.format && seen[1].prompt.includes("[출력 형식]") && seen[1].body.output_config?.effort === "high", () => JSON.stringify(seen.map((c) => Object.keys(c.body.output_config ?? {}))));
  chk("T16 다시 부른 답으로 판정이 나오고 호출 기록에 사정이 남는다", r16.status === "done" && r16.result.units.length === 1 && r16.result.units[0].verdict === "skip" && /구조화 출력이 거절돼/.test(r16.result.calls[0].note ?? "") && r16.result.calls[0].error === null, () => JSON.stringify(r16.result.calls));

  const final = await footprint();
  chk("T5 ★ 모든 실행이 끝난 뒤에도 저장 0", JSON.stringify(before) === JSON.stringify(final), () => `${JSON.stringify(before)} → ${JSON.stringify(final)}`);
} catch (e) {
  bad("예외", e?.stack ?? String(e));
} finally {
  await itemsPool.end().catch(() => {});
  await new Promise((r) => fake.close(r));
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
