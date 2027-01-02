// 에이전트의 실행(#5827 · 대표 결정 2026-12-01 «앱 판을 올리지 않고 에이전트 설정을 바꾼다 · 권한도») — 설정이 한 번의 실행이 되는 DB 쪽.
//  실제 Postgres 필요(run-tests --pg 가 자동 수집).   npm run build && ITEMS_DATABASE_URL=... node src/v6/record/agent-run.pg-test.mjs
//
//  진짜 Express(registerWebUi)와 진짜 토큰 검증기로 «지금 깨우기» 주소를 친다. 접수 · 정책 · 할 일 짓기는 진짜로 돌고(대화 실행 코어 · #6667),
//   이 시험 자리에는 작업 컨테이너가 없어 접수의 끝은 501(띄울 자리 없음)이다 — 그 앞의 판정(누가 · 동의 · 키 · 실행 행)을 잰다.
//  이게 틀리면: 남의 에이전트를 아무나 깨워 하루 상한을 쓰거나, 세션의 AI 가 «사람이 깨웠다» 로 돌리거나, 한 앱의 다른 에이전트의 금지 도구가 섞이거나,
//   실행 기록(«행동»)에 남의 실행이 보이거나, 띄우지 못한 실행이 피드백을 «전달됨» 으로 지운다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   P1 할 일 짓기 · 누가 부를 수 있나 — 없는 에이전트 · 멈춤 · 없는 리듬 · 부를 수 있는 앱이 아닌 앱은 까닭과 함께 거절한다(스위치 꺼짐은 C2)
//   P2 책임자가 넣은 앱만 부른다 — 앱을 정하지 않은 에이전트는 책임자의 부탁이어도 앱에서 부를 수 없다
//   P3 할 일 짓기 — 아직 전하지 않은 피드백만 들어온 차례로 실린다 · 리듬의 할 일 · 이름 · 일하는 방식은 지시에   P3b 말로 맡긴 일이면 그 말이 할 일이다
//   N1 지금 깨우기 — 스위치 꺼짐 404 · 없는 에이전트 404 · 책임자도 관리자도 아님 403 · 세션 토큰(사람의 화면이 아님) 403 · 앱 토큰 403
//   N2 지금 깨우기 — 앱 동의를 보지 않는다(#5827 1단계 — 에이전트는 자기 신원으로 돈다) · 접수(실행 행) → 작업 자리 없음 501 → 실행 행 실패 · 피드백은 그대로(전달되지 않음)
//   N3 지금 깨우기 — 누른 사람의 계정도 워크스페이스 계정도 없으면 409(실행 행 없음)
//   N4 지금 깨우기 — 관리자는 남의 에이전트를 깨운다(책임자가 아니어도)
//   C2 리듬 — 잡 id 가 리듬 앵커가 아니면 error · 스위치 꺼짐 · 멈춤 · 없는 에이전트 · 책임자 비활성은 skipped · 정상이면 접수까지(작업 자리 없음 → skipped 501)
//   C3 일반 크론 도구는 agent_routine 을 만들지 못한다(400)
//   C4 에이전트가 낸 리듬 변경 — 책임자가 확정하면 그 에이전트 자신의 일로 돈다(낸 쪽 «agent:<key>» 를 사람으로 읽어 거절하지 않는다)
//   J1 금지 도구 — 실행에 박힌 에이전트의 것만 · 미지정 앱 작업은 담당 권한을 합치지 않는다(종전) · 스위치 꺼짐은 빈 목록
//   H1 실행 기록 — 확정된 담당만 표시하고, 담당을 알 수 없는 실행은 원래 앱의 이력으로 보존
//   H2 회사 목표 — 볼 수 있는 목적만 · 잠긴 목적은 연결(위아래)로도 드러나지 않는다
//   K1 롤 창 — 칸 자료형을 마이그레이션 전에 읽어 둔 게이트웨이도, 마이그레이션 뒤에는 새 칸을 쓴다(한 번 다시 읽는다) · 칸이 정말 없으면 그대로 실패(되풀이하지 않는다)
//   K2 롤 창 — 피드백 표가 아직 없어도 깨어날 때 받는 글 · 한눈에 보기 · 실행 짓기가 선다(빈 피드백) · 정기 작업 제약에 agent_routine 이 없으면 리듬 저장은 503 not_ready
//   N4' 관리자가 깨우면 — 요청 관계 안이면 그 관리자가 요청자 · 관계 밖이면 요청자 = 에이전트 구성원(결과를 받지 않는다 · 격리 리뷰 R2 S3) · 이름표에 깨운 사람
//   C2' 앞 실행 검사는 에이전트까지 본다 — 기본 앱을 함께 쓰는 다른 에이전트의 같은 리듬 key 가 돌고 있어도 건너뛰지 않는다
//   S5 리듬 맞추기는 리듬 · 단계가 바뀔 때만 — 이름만 고친 저장은 운영자가 끈 행 · 멈춘 행을 건드리지 않는다 · 시각을 바꾸면 멈춘 행이 되살아난다
import "../../../scripts/test-apps-root.mjs";
import "../../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { fileURLToPath } from "node:url";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_agent_run_5827";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-run-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { mintToken } = await import(`${D}/org/store/tokens.js`);
const { BearerVerifier } = await import(`${D}/auth/bearer.js`);
const { registerWebUi } = await import(`${D}/web.js`);
const { buildToolCandidates } = await import(`${D}/capabilities/index.js`);
const { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`);
const { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
const { markFeedbackDelivered } = await import(`${D}/v6/record/agent-run.js`), { workBrief } = await import(`${D}/v6/record/work-brief.js`), { resolvePolicy } = await import(`${D}/v6/record/policy.js`), { currentWorkspaceId } = await import(`${D}/agent-runtime/ports.js`);
let runSeq = 0;
/** 그 에이전트가 이 부탁을 받나 — 받으면 정책, 아니면 까닭. */
const policyOf = (agentKey, requester, o = {}) => resolvePolicy({ workspaceId: currentWorkspaceId(), conversationId: null, runId: `pgt-${++runSeq}`, requester, agentKey, audience: { scope: "group", placeKey: `lively:work:${agentKey}`, memberId: null, hasExternal: false }, mode: "autonomous", ...o });
const personOf = (id) => ({ system: "lively", externalId: id, kind: "person", memberId: id, standing: "member", assurance: "matched" });
const byApp = (appId, id) => ({ actor: personOf(id), trigger: "app_call", createdBy: null, appId });
const { deniedToolsOfJob } = await import(`${D}/v6/record/denied-tools.js`);
const { runAgentRoutine } = await import(`${D}/scheduler/actions/agent-routine.js`);
const { seedBuiltinApps } = await import(`${D}/apps/seed.js`);
const { setBuiltinAppsRootForTest } = await import(`${D}/apps/builtin-root.js`);
const { setMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
const record = await import(`${D}/v6/record/index.js`);
setToolCandidates(buildToolCandidates());

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.code ?? e?.body?.code, msg: String(e?.message ?? e) }; } };
const OWNER = "ar-owner", SPONSOR = "ar-sponsor", OTHER = "ar-other";
let server;

try {
  const scopes = ["items", "context", "memory"], adminScopes = [...scopes, "admin", "runtime"];
  await upsertMember({ id: OWNER, display_name: "관리자", state: "active", scopes: adminScopes }, "pgt");
  await upsertMember({ id: SPONSOR, display_name: "책임자", state: "active", scopes }, "pgt");
  await upsertMember({ id: OTHER, display_name: "다른 사람", state: "active", scopes }, "pgt");
  const mint = async (member, label, sc, extra = {}) => (await mintToken({ userId: member, memberId: member, scopes: sc, label, ...extra }, "pgt")).token;
  const loginO = await mint(OWNER, "device-cli", adminScopes), loginS = await mint(SPONSOR, "device-cli", scopes), loginX = await mint(OTHER, "device-cli", scopes);
  const sessionS = await mint(SPONSOR, "session-mcp:box-ar-1", scopes);
  const appTokS = await mint(SPONSOR, "app:ar-app", scopes, { appId: "ar-app" });

  //  빌트인 「에이전트」 앱(실제 패키지) — 앱을 정하지 않은 에이전트가 이 앱으로 돈다.
  const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-run-builtin-"));
  fs.cpSync(path.join(REPO, "apps", "builtin", "agent-record"), path.join(FIX, "agent-record"), { recursive: true });
  setBuiltinAppsRootForTest(FIX);
  await setAgentRecordEnabled(true, "pgt", "pgt");
  await seedBuiltinApps(undefined, undefined, { only: ["agent-record"] });

  const web = { surface: "web", member: OWNER, admin: true };
  await record.call("agent_define", web, { key: "ar-solo", name: "혼자", sponsor_member: SPONSOR, charter_md: "가격을 맡는다", reason: "시험", apply: true,
    instructions_md: "숫자를 먼저 말한다", routines: [{ key: "daily", title: "아침 확인", cron: "0 9 * * 1-5", task_md: "어제 전환을 잰다" }] });
  //  한 앱에 묶인 에이전트 둘(1단계 전의 자료 — «돌리는 앱» 입력은 없어졌다). 요청 관계는 정하기 전(null = 모두 + 그 앱).
  await record.call("agent_define", web, { key: "ar-m1", name: "여럿 하나", sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true });
  await record.call("agent_define", web, { key: "ar-m2", name: "여럿 둘", sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true });
  await itemsPool.query(`UPDATE agent SET app_id = 'ar-app', requesters = NULL WHERE key IN ('ar-m1','ar-m2')`);
  await (await import(D+"/v6/schema/record.js")).migrateAgentRequesters(itemsPool);
  await record.call("agent_define", web, { key: "ar-paused", name: "멈춤", sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true });
  await record.call("agent_define", web, { key: "ar-paused", stage: "paused", reason: "멈춤", apply: true });

  // ── P1 · P2 · P3 할 일 짓기 · 누가 부를 수 있나 ──
  const briefOf = (agentKey, routine = null, trigger = "manual") => workBrief({ agentKey, routine, trigger, wokenBy: trigger === "manual" ? SPONSOR : null });
  const p1 = [await briefOf("ar-nope"), await briefOf("ar-paused"), await policyOf("ar-m1", byApp("ar-other-app", SPONSOR), { mode: "shared" }), await briefOf("ar-solo", "weekly")];
  chk("P1 없는 에이전트 · 멈춘 에이전트 · 부를 수 있는 앱이 아닌 앱 · 없는 리듬은 까닭과 함께 거절한다", p1.every((x) => x.ok === false) && p1[0].code === "policy_denied" && /멈춰/.test(p1[1].message) && p1[2].code === "not_allowed" && /부를 수 있는 앱이 아닙니다/.test(p1[2].message) && p1[3].code === "bad_input" && /daily/.test(p1[3].message), p1);
  const listed = await policyOf("ar-m1", byApp("ar-app", SPONSOR), { mode: "shared" }), soloAny = [await policyOf("ar-solo", byApp("ar-app", SPONSOR), { mode: "shared" }), await policyOf("ar-solo", byApp("agent-record", SPONSOR), { mode: "shared" })];
  chk("P2 책임자가 넣은 앱만 부른다 — 앱을 정하지 않은 에이전트는 책임자의 부탁이어도 앱에서 부를 수 없다", listed.ok === true && soloAny.every((x) => x.ok === false && x.code === "not_allowed" && /부를 수 있는 앱이 아닙니다/.test(x.message)), { listed: listed.ok || listed, soloAny });
  const f1 = await record.call("feedback_add", { surface: "web", member: SPONSOR }, { agent: "ar-solo", body_md: "보고를 짧게" });
  const f2 = await record.call("feedback_add", { surface: "web", member: OTHER }, { agent: "ar-solo", body_md: "숫자에 단위를" });
  const fOld = await record.call("feedback_add", { surface: "web", member: OTHER }, { agent: "ar-solo", body_md: "이미 전한 말" });
  await markFeedbackDelivered([fOld.feedback_id], 1);
  const withRoutine = (await briefOf("ar-solo", "daily", "schedule")).brief, how = await policyOf("ar-solo", { actor: { system: "lively", externalId: "agent:ar-solo", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy: SPONSOR, appId: null });
  const hint=(plan,tool)=>plan.ok && plan.policy.instructions.includes(tool+"(memory:true)");
  chk("P3a 독립 업무에만 허용한 기억 도구를 안내하고 앱 요청에는 개인 기억을 제안하지 않는다",
    how.ok && listed.ok && !hint(listed,"knowledge_search") && !hint(listed,"knowledge_save") &&
    hint(how,"knowledge_search")===how.policy.tools.includes("knowledge_search") &&
    hint(how,"knowledge_save")===["knowledge_search","knowledge_save"].every(t=>how.policy.tools.includes(t)));
  chk("P3 아직 전하지 않은 피드백만 들어온 차례로 · 리듬의 할 일 · 이름 · 일하는 방식",
    JSON.stringify(withRoutine.feedbackIds) === JSON.stringify([f1.feedback_id, f2.feedback_id]) && withRoutine.text.includes("어제 전환을 잰다") && withRoutine.text.indexOf("보고를 짧게") < withRoutine.text.indexOf("숫자에 단위를")
      && !withRoutine.text.includes("이미 전한 말") && withRoutine.title === "아침 확인" && how.ok && how.policy.instructions.includes("숫자를 먼저 말한다"), { withRoutine, how: how.ok ? how.policy.instructions.slice(0, 400) : how });
  const byWords = await workBrief({ agentKey: "ar-solo", routine: null, trigger: "manual", wokenBy: SPONSOR, asked: true }), justWake = await briefOf("ar-solo");
  chk("P3b 말로 맡긴 일이면 그 말이 할 일이다 — 밀린 것을 보라고 하지 않는다 · 말 없이 깨우면 밀린 것부터 · 업무를 골랐으면 그 업무", byWords.brief.title === "요청" && !/밀린 것/.test(byWords.brief.text) && justWake.brief.title === "지금 깨움" && /밀린 것/.test(justWake.brief.text) && (await workBrief({ agentKey: "ar-solo", routine: "daily", trigger: "manual", wokenBy: SPONSOR, asked: true })).brief.title === "아침 확인", { byWords, justWake });

  // 선택한 계정, 채널을 다시 확인하고 개인용 응답에 도구나 이전 대화가 실리지 않게 한다.
  const original=(await itemsPool.query("SELECT personal_liv_member,personal_liv_provider,personal_liv_channel FROM org_runtime_config WHERE id=1")).rows[0];
  const bind=async(member,provider,channel)=>itemsPool.query(
    "UPDATE org_runtime_config SET personal_liv_member=$1,personal_liv_provider=$2,personal_liv_channel=$3 WHERE id=1",
    [member,provider,channel]);
  try {
    for (const provider of ["anthropic","openai"]) {
      const channel="CQA", agentKey="ar-solo";
      await bind(SPONSOR,provider==="openai"?"chatgpt":"claude",channel);
      for (const scan of [false,true]) {
        const actor=scan
          ? {system:"lively",externalId:"agent:"+agentKey,kind:"automation",memberId:null,standing:"unknown",assurance:"none"}
          : {system:"slack",externalId:"UQA",kind:"person",memberId:SPONSOR,standing:"member",assurance:"matched"};
        const personalLiv={member:SPONSOR,channel,provider};
        const requester={actor,trigger:scan?"event":"manual",createdBy:scan?SPONSOR:null,appId:null,personalLiv};
        const audience={scope:"person",placeKey:"slack:channel:"+channel,memberId:SPONSOR,hasExternal:true};
        const evaluate=(r=requester,to=audience)=>policyOf(agentKey,r,{mode:scan?"autonomous":"shared",audience:to});
        const result=await evaluate(),policy=result.policy;
        const label="개인용 "+provider+" "+(scan?"선제 알림":"답변");
        chk(label+"은 도구와 컴퓨터 없이 매번 새로 실행한다",
          result.ok && !policy.tools.length && policy.setup?.builtin===false && policy.setup?.home==="fresh" && !policy.setup?.node,
          result.ok ? "실행 범위가 다르다" : result.message);
        const other=await evaluate(requester,{...audience,memberId:OTHER});
        const moved=await evaluate(requester,{...audience,placeKey:"slack:channel:COTHER"});
        const changed=await evaluate({...requester,personalLiv:{...personalLiv,provider:provider==="openai"?"anthropic":"openai"}});
        const edited=await evaluate({...requester,personalLiv:{...personalLiv,scopeId:"7a3d1e26-b0be-4f77-9df3-5500a0142186"}});
        chk(label+"은 수신자, 채널, 자료 동의, AI 제공자 중 하나만 달라도 거절한다",
          [other,moved,changed,edited].every(r=>!r.ok && r.code==="policy_denied"));
      }
    }
  } finally {
    await bind(original.personal_liv_member,original.personal_liv_provider,original.personal_liv_channel);
  }

  // ── 진짜 Express · 진짜 토큰 검증기 ──
  const app = express(); app.use(express.json());
  const verifier = new BearerVerifier();
  registerWebUi(app, verifier);
  server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const call = async (method, p, tok, body, { webUi = true } = {}) => {
    const headers = { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(webUi ? { "x-lively-client": "web-ui" } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* 본문이 JSON 이 아님 */ }
    return { status: res.status, json, text: text.slice(0, 300) };
  };
  const wake = (agent, tok, body = {}, o) => call("POST", `/api/ui/record/agents/${agent}/run`, tok, body, o);
  //  깨우기 · 정기 업무는 실행 코어로 간다(#6667 agent-runtime). 컨테이너 자리만 가짜다 — 접수 · 신원 · 계정 · 작업 행은 진짜로 돈다.
  const launched = []; (await import(`${D}/agent-jobs/surface.js`)).setJobSurfaceForTest({ kind: "docker", subscriptionTranscripts: true, available: async () => true, unavailableMessage: () => "", launch: async (j) => { launched.push(j.id); return { container: "x" }; }, kill: async () => {}, paneView: async (j) => ({ cwd: j.cwd, gateway: "http://127.0.0.1", workspace: null }) });
  await (await import(`${D}/agent-runtime/connect.js`)).connectAgentRuntime();
  const runRows = async () => (await itemsPool.query(`SELECT r.id, r.state, r.mode, r.asked_agent, r.work, r.requester, j.requester AS job_by, j.record_agent, j.account_kind, j.label FROM org_agent_run r LEFT JOIN org_agent_run_segment s ON s.run_id=r.id LEFT JOIN org_agent_job j ON j.run_segment=s.id ORDER BY r.id`)).rows;
  const oldRows = async () => Number((await itemsPool.query(`SELECT count(*)::int AS n FROM org_app_ai_run WHERE source IN ('schedule','web') OR record_agent IS NOT NULL`)).rows[0].n);
  const settled = async (f) => { for (let k = 0; k < 100; k++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } return null; };
  /** 그 실행이 끝난 것처럼 — 판이 하는 일(결과 보고)만 대신한다. */
  const finish = async (runId) => { const jobs = await import(`${D}/agent-jobs/store.js`), rt = await (await import(`${D}/agent-runtime/live.js`)).agentRuntime(); const id = (await settled(async () => (await itemsPool.query(`SELECT j.id FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment WHERE s.run_id=$1`, [runId])).rows[0]))?.id; await jobs.finishAgentJob(Number(id), { status: "done", error: null, from: ["queued", "starting", "running"] }); await rt.segmentEnded(String(id)); await settled(async () => (await itemsPool.query(`SELECT 1 FROM org_agent_run WHERE id=$1 AND ended_at IS NOT NULL`, [runId])).rowCount); };

  // ── N1 누가 깨우나 ──
  const n1 = {
    nope: await wake("ar-nope", loginS), other: await wake("ar-solo", loginX), session: await wake("ar-solo", sessionS, {}, { webUi: false }),
    sessionHdr: await wake("ar-solo", sessionS), app: await wake("ar-solo", appTokS),
  };
  //  앱 토큰은 핸들러에 닿기 전 앱 권한 문(requireAppTool — 앱이 동의받지 않은 능력)에서 먼저 막힌다. 어느 문이든 «사람이 깨웠다» 까지 가지 않는다(동의 표지가 아니다).
  chk("N1 없는 에이전트 404 · 책임자도 관리자도 아님 403 not_sponsor · 세션 토큰(표식이 있어도) 403 human_only · 앱 토큰은 앱 권한 문이나 human_only 로 403(책임자의 것이어도) — 실행 행 없음",
    n1.nope.status === 404 && n1.other.status === 403 && n1.other.json?.code === "not_sponsor" && [n1.session, n1.sessionHdr].every((x) => x.status === 403 && x.json?.code === "human_only")
      && n1.app.status === 403 && (n1.app.json?.code === "human_only" || /앱 권한 밖/.test(n1.app.json?.error ?? ""))
      && (await runRows()).length === 0, Object.fromEntries(Object.entries(n1).map(([k, v]) => [k, [v.status, v.json?.code]])));

  // ── N2 · N3 앱 동의를 보지 않는다 — 키가 없으면 409 ──
  const n3 = await wake("ar-solo", loginS);
  chk("N2 · N3 책임자의 앱 동의 없이도 깨운다(동의 표지가 아니다) — 쓸 AI 계정이 없으면 409 · 실행 행 없음",
    n3.status === 409 && n3.json?.code !== "consent_required" && /쓸 수 있는 AI 계정이 없어요/.test(n3.json?.error ?? n3.text) && (await runRows()).length === 0, [n3.status, n3.text]);

  // ── N2 접수 → 실행 코어의 실행 하나와 작업 하나 ──
  await setMemberSecret(GATEWAY_OWNER, "anthropic_api_key", "", { secret: "sk-ant-pgt-not-real" }, "pgt");
  const n2b = await wake("ar-solo", loginS, { routine: "daily" });
  const rows2 = await settled(async () => { const r = await runRows(); return r.length === 1 && r[0].record_agent ? r : null; }) ?? await runRows();
  chk("N2 접수된다 — 실행 하나(에이전트 · 리듬 · 누른 사람)와 작업 하나 · 옛 길의 실행 행은 생기지 않는다",
    n2b.status === 200 && n2b.json.run.ref === `conversation:r${rows2[0].id}` && rows2.length === 1 && rows2[0].asked_agent === "ar-solo" && rows2[0].work.routine === "daily" && rows2[0].work.title === "아침 확인" && rows2[0].mode === "autonomous"
      && rows2[0].requester.trigger === "manual" && rows2[0].requester.actor.memberId === SPONSOR && rows2[0].requester.actor.assurance === "proven" && rows2[0].record_agent === "ar-solo" && rows2[0].label === "혼자 · 아침 확인" && (await oldRows()) === 0, { n2b: [n2b.status, n2b.text], rows2 });
  const fb2 = await settled(async () => { const r = (await itemsPool.query(`SELECT id, delivered_run FROM agent_feedback WHERE id = ANY($1::bigint[]) ORDER BY id`, [[f1.feedback_id, f2.feedback_id]])).rows; return r.every((f) => f.delivered_run != null) ? r : null; });
  chk("N2 뜬 실행에 실은 피드백은 그 실행 번호로 «전했다» 가 된다 · 할 일에 피드백이 의견으로 실린다", fb2?.every((f) => Number(f.delivered_run) === Number(rows2[0].id)) && rows2[0].work.text.includes("어제 전환을 잰다") && rows2[0].work.text.includes("숫자에 단위를") && !rows2[0].work.text.includes("이미 전한 말"), { fb2, text: rows2[0].work.text });
  const again = await wake("ar-solo", loginS, { routine: "daily" });
  chk("N2 같은 리듬이 아직 돌면 새로 돌리지 않고 도는 실행을 가리킨다", again.status === 409 && again.json?.code === "busy" && again.json?.run?.ref === n2b.json.run.ref && (await runRows()).length === 1, [again.status, again.text]);
  await finish(rows2[0].id);

  // ── N4 관리자는 남의 에이전트를 깨운다 — 요청 관계 안이면 그 관리자가 맡긴 쪽 · 밖이면 그 에이전트 자신의 일 ──
  const n4b = await wake("ar-solo", loginO), lastRun = (await runRows()).at(-1);
  chk("N4 관리자가 깨운다(요청 관계 «모두» 안) — 맡긴 쪽은 그 관리자다", n4b.status === 200 && lastRun.requester.actor.memberId === OWNER && lastRun.requester.trigger === "manual" && lastRun.work.routine === null && /지금 깨우기/.test(lastRun.work.text), { n4b: [n4b.status, n4b.text], lastRun });
  await finish(lastRun.id);
  await record.call("agent_define", web, { key: "ar-narrow", name: "좁은", sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true,
    requesters: [{ kind: "member", id: SPONSOR }] });
  const n4c = await wake("ar-narrow", loginO), narrowRun = (await runRows()).at(-1); const runSeenBy = async (m) => (await (await import(`${D}/agent-runtime/store.js`)).seenRuns(m, { admin: m === OWNER, open: false, limit: 50 })).find((r) => String(r.id) === String(narrowRun.id));
  chk("N4'' ★ 그래도 깨운 관리자의 AI 계정부터 쓴다(#6745) — 권한은 그 에이전트의 것 그대로다", narrowRun.requester.asker === OWNER && narrowRun.requester.trigger === "schedule", narrowRun.requester);
  chk("N4' 요청 관계 밖 관리자가 깨우면 그 에이전트 자신의 일로 돈다 — 관리자는 내용을 받지 않고 책임자가 본다 · 깨운 사람이 적힌다",
    n4c.status === 200 && narrowRun.requester.actor.externalId === "agent:ar-narrow" && narrowRun.requester.actor.memberId === null && /관리자 .* 깨웠다/.test((await itemsPool.query(`SELECT prompt FROM org_agent_run WHERE id=$1`, [narrowRun.id])).rows[0].prompt) && (await runSeenBy(OWNER))?.mine === false && (await runSeenBy(SPONSOR))?.mine === true, { n4c: [n4c.status, n4c.text], narrowRun });
  await finish(narrowRun.id);

  // ── N6 앱 토큰 — 실행 접수 도구(app_ai_run)를 동의받지 않은 앱(빌트인 「에이전트」 앱 포함)의 토큰은 에이전트 실행을 보내지 못한다 ──
  const builtinTok = await mint(SPONSOR, "app:agent-record", scopes, { appId: "agent-record" });
  const before6 = (await runRows()).length + (await oldRows());
  const n6 = await call("POST", "/api/ui/ai-runs", builtinTok, { agent_key: "ar-solo", prompt: "돌아라" }, { webUi: false });
  chk("N6 빌트인 「에이전트」 앱의 토큰으로 에이전트 실행을 보내면 403(앱이 동의받은 도구에 app_ai_run 이 없다) · 실행 행 없음",
    n6.status === 403 && (await runRows()).length + (await oldRows()) === before6, [n6.status, n6.text]);

  // ── C2 리듬 ──
  const job = (id) => ({ id, action: "agent_routine", interval_sec: 600 });
  const c2 = {
    forged: await runAgentRoutine({ agent_key: "ar-solo", routine: "daily" }, job("my-own-id")),
    unknown: await runAgentRoutine({ agent_key: "ar-nope", routine: "daily" }, job("agent:ar-nope:daily")),
    paused: await runAgentRoutine({ agent_key: "ar-paused", routine: "daily" }, job("agent:ar-paused:daily")),
  };
  // C2' — 다른 에이전트(ar-twin)의 같은 리듬 key(daily)가 돌고 있어도 ar-solo 의 daily 는 건너뛰지 않는다
  await record.call("agent_define", web, { key: "ar-twin", name: "쌍둥이", sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true,
    routines: [{ key: "daily", title: "아침", cron: "0 9 * * 1-5", task_md: "잰다" }] });
  const twin1 = await runAgentRoutine({ agent_key: "ar-twin", routine: "daily" }, { ...job("agent:ar-twin:daily"), last_run_at: "2026-12-20T00:00:00Z" });
  const twinSkip = await runAgentRoutine({ agent_key: "ar-twin", routine: "daily" }, { ...job("agent:ar-twin:daily"), last_run_at: "2026-12-21T00:00:00Z" });
  const twinDup = await runAgentRoutine({ agent_key: "ar-twin", routine: "daily" }, { ...job("agent:ar-twin:daily"), last_run_at: "2026-12-20T00:00:00Z" });
  const before = (await runRows()).length;
  const ok2 = await runAgentRoutine({ agent_key: "ar-solo", routine: "daily" }, job("agent:ar-solo:daily"));
  chk("C2' 같은 에이전트의 앞 실행은 건너뛴다 · 같은 차례를 두 번 불러도 한 번 · 다른 에이전트의 같은 리듬 key 는 막지 않는다",
    twin1.status === "ok" && twinSkip.status === "skipped" && /앞 실행/.test(JSON.stringify(twinSkip.summary)) && twinDup.status === "ok" && twinDup.summary.run === twin1.summary.run && ok2.status === "ok", { twin1, twinSkip, twinDup, ok2 });
  const after = await runRows(); await finish(after.at(-1).id); await finish(Number(twin1.summary.run.split(":r")[1]));
  //  C2'' (#5827 2단계) — 신호 · 지금 깨우기로 돈 같은 리듬이 아직이어도 정기 실행은 건너뛴다(출처를 가리지 않는다)
  const byHand = await wake("ar-twin", loginS, { routine: "daily" }), bridgeSkip = await runAgentRoutine({ agent_key: "ar-twin", routine: "daily" }, { ...job("agent:ar-twin:daily"), last_run_at: "2026-12-22T00:00:00Z" });
  chk("C2'' 사람이 깨운 같은 리듬이 아직이어도 정기 실행은 건너뛴다(출처를 가리지 않는다)", byHand.status === 200 && bridgeSkip.status === "skipped" && /앞 실행/.test(JSON.stringify(bridgeSkip.summary)), { byHand: byHand.status, bridgeSkip });
  await finish((await runRows()).at(-1).id);
  await setAgentRecordEnabled(false, "pgt", "pgt");
  const off = await runAgentRoutine({ agent_key: "ar-solo", routine: "daily" }, job("agent:ar-solo:daily"));
  const offPlan = await briefOf("ar-solo");
  const offWake = await wake("ar-solo", loginS);
  const offDenied = await deniedToolsOfJob({ app_id: "ar-app", record_agent: "ar-m1" });
  await setAgentRecordEnabled(true, "pgt", "pgt");
  chk("C2 잡 id 가 리듬 앵커가 아니면 error · 없는 에이전트 · 멈춤 · 스위치 꺼짐은 skipped",
    c2.forged.status === "error" && c2.unknown.status === "skipped" && c2.paused.status === "skipped" && off.status === "skipped", { c2, off });
  chk("C2 정상 리듬은 그 에이전트 자신의 일로 돈다(실행 행 · 리듬 key · 출처 schedule) — 정기 작업에는 실행 번호가 남는다",
    ok2.status === "ok" && ok2.summary.run === `conversation:r${after.at(-1).id}` && after.length === before + 1 && after.at(-1).requester.actor.externalId === "agent:ar-solo" && after.at(-1).requester.trigger === "schedule" && after.at(-1).work.routine === "daily", { ok2, last: after.at(-1) });
  chk("P1 · N1 스위치가 꺼진 워크스페이스는 실행 짓기 404 not_enabled · 지금 깨우기 404 · 금지 도구 빈 목록",
    offPlan.ok === false && offPlan.code === "off" && offWake.status === 404 && offWake.json?.code === "not_enabled" && offDenied.length === 0, { offPlan, offWake: offWake.status, offDenied });

  // ── C4 에이전트가 스스로 바꾼 리듬 ──
  const at = (cron) => [{ key: "daily", title: "아침", cron, task_md: "잰다" }], asAgent = (key) => ({ surface: "mcp", member: `agent-${key}`, agent: key, agent_job_id: 1 });
  await record.call("agent_define", web, { key: "ar-self", name: "스스로", sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true, routines: at("0 9 * * 1-5") });
  const c4 = [];
  for (const [by, cron, turn] of [["ar-self", "0 8 * * 1-5", "2026-12-20T00:00:00Z"], ["ar-twin", "0 7 * * 1-5", "2026-12-21T00:00:00Z"]]) {
    const asked = await record.call("agent_define", asAgent(by), { key: "ar-self", routines: at(cron), reason: "이때가 낫다" });
    await record.call("change_review", { surface: "web", member: SPONSOR }, { id: asked.change_request_id, action: "approve", note: "좋습니다" });
    const row = (await itemsPool.query(`SELECT cron_expr, updated_by FROM org_cron WHERE id = 'agent:ar-self:daily'`)).rows[0];
    const out = await runAgentRoutine({ agent_key: "ar-self", routine: "daily" }, { ...job("agent:ar-self:daily"), last_run_at: turn }), id = Number(String(out.summary?.run ?? "").split(":r")[1]);
    const run = await settled(async () => (await itemsPool.query(`SELECT r.state, r.error_message, r.requester->>'createdBy' AS made_by, (SELECT count(*)::int FROM org_agent_run_segment s JOIN org_agent_job j ON j.run_segment = s.id WHERE s.run_id = r.id) AS jobs FROM org_agent_run r WHERE r.id = $1 AND (r.ended_at IS NOT NULL OR EXISTS (SELECT 1 FROM org_agent_run_segment s JOIN org_agent_job j ON j.run_segment = s.id WHERE s.run_id = r.id))`, [id])).rows[0]);
    c4.push({ asked: asked.status, row, out: out.status, run }); if (run?.jobs) await finish(id);
  }
  chk("C4 에이전트가 낸 리듬 변경을 책임자가 확정하면 그때부터 그 에이전트 자신의 일로 돈다 — 낸 쪽이 사람이 아니라고 거절하지 않는다(다른 에이전트가 낸 것도)",
    c4.every((x) => x.asked === "proposed" && x.out === "ok" && x.run?.jobs === 1 && x.run.error_message === null && x.run.made_by === null)
      && c4[0].row.cron_expr === "0 8 * * 1-5" && c4[0].row.updated_by === "agent:ar-self" && c4[1].row.cron_expr === "0 7 * * 1-5" && c4[1].row.updated_by === "agent:ar-twin", c4);

  // 시계는 예약을 잡은 뒤에 업무를 읽는다. 그 사이 시간이나 내용이 바뀌면 새 차례로 넘긴다.
  const { claimCron } = await import(`${D}/scheduler/cron-claim.js`);
  const pinned = (await itemsPool.query("SELECT * FROM org_cron WHERE id='agent:ar-self:daily'")).rows[0];
  const lease = await claimCron(pinned, false);
  if (!lease) throw new Error("실행 전 예약을 잡지 못했습니다.");
  try {
    const saved = await record.call("agent_define", web, { key: "ar-self", routines: at("0 13 * * 1-5"), reason: "오후로 변경", apply: true });
    const count = async () => (await itemsPool.query("SELECT count(*)::int AS n FROM org_agent_run WHERE work->>'agentKey'='ar-self'")).rows[0].n;
    const n = await count();
    const stale = await runAgentRoutine(pinned.params, { ...pinned, claimToken: lease.token });
    chk("C5 오전에 잡은 예약을 오후로 바꾸면 오전 차례에서 변경된 업무를 접수하지 않는다",
      saved.status === "applied" && stale.status === "skipped" && n === await count(), stale);
  } finally { await lease.release(); }

  const current = (await itemsPool.query("SELECT * FROM org_cron WHERE id=$1", [pinned.id])).rows[0];
  const fresh = await claimCron(current, false);
  if (!fresh) throw new Error("변경 뒤 예약을 다시 잡지 못했습니다.");
  let released = false;
  try {
    const params = current.params;
    const oldVersion = await runAgentRoutine(params, { ...current, version: pinned.version, claimToken: fresh.token });
    const expired = await runAgentRoutine(params, { ...current, claimToken: lease.token });
    const due = await runAgentRoutine(params, { ...current, claimToken: fresh.token });
    const runId = Number(String(due.summary?.run ?? "").split(":r")[1]);
    if (!Number.isSafeInteger(runId)) throw new Error("현재 예약이 접수되지 않았습니다. " + due.status);
    await fresh.release();
    released = true;
    const last = await settled(async () => (await itemsPool.query(
      `SELECT r.requester, r.work, EXISTS(SELECT 1 FROM org_agent_run_segment s JOIN org_agent_job j ON j.run_segment = s.id WHERE s.run_id = r.id) AS started
         FROM org_agent_run r WHERE r.id=$1`, [runId])).rows.find((x) => x.started));
    chk("C6 같은 시각이어도 이전 판이나 반환한 점유로는 접수하지 않고 유효한 차례는 한 번 실행한다",
      oldVersion.status === "skipped" && expired.status === "skipped" && due.status === "ok" && last?.started
      && !JSON.stringify(last).includes(fresh.token), [oldVersion.status, expired.status, due.status, last?.started]);
    if (last?.started) await finish(runId);
  } finally { if (!released) await fresh.release(); }

  // 이전 버전에서 지시 없이 남던 10분 간격 행도 점유 후 안전하게 정리한다.
  const empty = (await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled)
    VALUES ('agent:ar-self:obsolete', '옛 일정', 'agent_routine', '{"agent_key":"ar-self","routine":"obsolete"}', 600, true) RETURNING *`)).rows[0];
  const orphan = await claimCron(empty, false);
  if (!orphan) throw new Error("남은 예약을 잡지 못했습니다.");
  try {
    const skipped = await runAgentRoutine(empty.params, {...empty, claimToken:orphan.token});
    const remaining = await itemsPool.query("SELECT enabled FROM org_cron WHERE id=$1", [empty.id]);
    chk("C7 비어 있는 옛 예약은 다음 차례를 남기지 않고 끈다", skipped.status === "skipped" && remaining.rows[0]?.enabled === false);
  } finally { await orphan.release(); }

  // ── C3 일반 크론 도구는 agent_routine 을 만들지 못한다 ──
  const c3 = await call("POST", "/api/ui/cron", loginO, { id: "sneaky", action: "agent_routine", params: { agent_key: "ar-solo", routine: "daily" }, cron_expr: "0 9 * * *" });
  chk("C3 cron_set 으로 agent_routine 잡을 만들면 400", c3.status === 400 && /agent_routine/.test(c3.text) && !(await itemsPool.query(`SELECT 1 FROM org_cron WHERE id='sneaky'`)).rowCount, [c3.status, c3.text]);
  //  #5827 3단계 — 지표 계산법 실행기 잡(그 계산법을 정한 신원의 권한으로 도는 잡)도 일반 크론 도구로 만들지 못한다.
  const c3m = await call("POST", "/api/ui/cron", loginO, { id: "sneaky-measure", action: "metric_measure", params: {}, interval_sec: 3600 });
  chk("C3' cron_set 으로 metric_measure 잡을 만들면 400", c3m.status === 400 && /metric_measure/.test(c3m.text) && !(await itemsPool.query(`SELECT 1 FROM org_cron WHERE id='sneaky-measure'`)).rowCount, [c3m.status, c3m.text]);

  // ── J1 금지 도구 ──
  await record.call("right_propose", { surface: "web", member: SPONSOR }, { agent: "ar-m1", area: "refund", tier: "forbidden", limits: { tools: ["refund_issue"] }, basis_md: "환불은 재무가", reason: "시험", apply: true });
  await record.call("right_propose", { surface: "web", member: SPONSOR }, { agent: "ar-m2", area: "pricing", tier: "forbidden", limits: { tools: ["price_set"] }, basis_md: "가격은 대표가", reason: "시험", apply: true });
  const j1 = {
    m1: await deniedToolsOfJob({ app_id: "ar-app", record_agent: "ar-m1" }), m2: await deniedToolsOfJob({ app_id: "ar-app", record_agent: "ar-m2" }),
    old: (await deniedToolsOfJob({ app_id: "ar-app", record_agent: null })).sort(), none: await deniedToolsOfJob({ app_id: null, record_agent: null }),
  };
  chk("J1 금지 도구 — 박힌 에이전트의 것만 · 미지정 앱 작업은 담당 권한을 합치지 않는다 · 앱도 에이전트도 없으면 빈 목록",
    JSON.stringify(j1.m1) === '["refund_issue"]' && JSON.stringify(j1.m2) === '["price_set"]' && j1.old.length === 0 && j1.none.length === 0, j1);

  // ── H1 실행 기록 ──
  const ins = (appId, agent, label) => itemsPool.query(
    `INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, kind, account_kind, executor, prompt, label, record_agent) VALUES ('done', $1, $2, 'member', 'agent', 'api_key', 'job', 'p', $3, $4)`,
    [appId, SPONSOR, label, agent]);
  await ins("ar-app", "ar-m1", "m1 의 실행"); await ins("ar-app", "ar-m2", "m2 의 실행"); await ins("ar-app", null, "옛 실행(여럿인 앱)");
  await record.call("agent_define", web, { key: "ar-lone", name: "외톨이", sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true });
  await itemsPool.query(`UPDATE agent SET app_id = 'ar-lone-app' WHERE key = 'ar-lone'`);   // 1단계 전의 자료(앱에 묶인 에이전트)
  await ins("ar-lone-app", null, "옛 실행(하나인 앱)");
  await ins("ar-lone-app", "ar-lone", "확인된 실행");
  //  앱이 부른 일의 손잡이(#6667) — 실제 실행이 코어에 있으면 여기서 빠지고, 코어가 받지 않은 것만 이름표 없이 남는다(부탁한 사람의 말이 화면에 새지 않게).
  await itemsPool.query(`INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, kind, account_kind, executor, prompt, label, record_agent, agent_run) VALUES ('done','crm',$1,'member','agent','api_key','agent','p','비밀 부탁 하나','ar-m1',990001), ('failed','crm',$1,'member','agent','api_key','agent','p','비밀 부탁 둘','ar-m1',990002), ('queued','crm',$1,'member','agent','api_key','agent','p','비밀 부탁 셋','ar-m1',NULL), ('failed','crm',$1,'member','agent','api_key','agent','p','비밀 부탁 넷','ar-m1',NULL)`, [OTHER]);
  const runsOf = async (key) => (await record.call("agent_overview", { surface: "web", member: SPONSOR }, { agent: key })).runs.map((r) => r.label);
  const h1 = { m1: await runsOf("ar-m1"), lone: await runsOf("ar-lone"), solo: await runsOf("ar-solo") };
  chk("H1 앱의 단독 담당도 확정된 실행만 표시하고 기존 앱의 과거 행과 원래 열람 범위는 유지한다",
    JSON.stringify(h1.m1) === '["받지 못한 부탁","m1 의 실행"]' && JSON.stringify(h1.lone) === '["확인된 실행"]' && JSON.stringify(h1.solo) === '["아침 확인","지금 깨움","아침 확인"]'
    && Number((await itemsPool.query("SELECT count(*) AS n FROM org_app_ai_run WHERE record_agent IS NULL AND label LIKE '옛 실행%'")).rows[0].n)===2, h1);
  const list = await record.call("agent_list", { surface: "web", member: SPONSOR }, {});
  const soloRow = list.agents.find((a) => a.key === "ar-solo");
  chk("H1 목록에 마지막 실행 · 리듬 수", soloRow?.last_run?.label === "아침 확인" && soloRow.last_run.status === "done" && soloRow.routines === 1, soloRow);

  // ── H2 회사 목표 — 잠긴 목적은 연결로도 드러나지 않는다 ──
  const g = (o) => record.call("goal_propose", { surface: "web", member: SPONSOR }, { reason: "시험", apply: true, criteria_md: "잰다", ...o });
  const top = await g({ statement: "매출을 키운다", owner: { member: SPONSOR } });
  const open = await g({ statement: "전환을 올린다", owner: { agent: "ar-solo" }, links: [{ to_goal_id: top.goal_id, kind: "contributes" }] });
  const secret = await g({ statement: "인수 협상", owner: { member: SPONSOR }, visibility: "members", audience: [{ kind: "member", id: SPONSOR }], links: [{ to_goal_id: top.goal_id, kind: "contributes" }] });
  const underSecret = await g({ statement: "실사 자료를 모은다", owner: { member: SPONSOR }, links: [{ to_goal_id: secret.goal_id, kind: "derived" }] });
  const seenBy = async (m) => (await record.call("record_goals", { surface: "web", member: m }, { status: "all" })).goals;
  const forOther = await seenBy(OTHER), forSponsor = await seenBy(SPONSOR);
  const topForOther = forOther.find((x) => x.id === top.goal_id);
  chk("H2 회사 목표 — 잠긴 목적은 볼 수 있는 사람에게만 · 다른 사람에게는 위 목적의 아래 연결로도 드러나지 않는다",
    !forOther.some((x) => x.id === secret.goal_id) && forSponsor.some((x) => x.id === secret.goal_id)
      && JSON.stringify(topForOther?.children?.map((c) => c.id)) === JSON.stringify([open.goal_id])
      && forOther.find((x) => x.id === open.goal_id)?.owner?.key === "ar-solo"
      && JSON.stringify(forOther.find((x) => x.id === underSecret.goal_id)?.parents) === "[]"
      && JSON.stringify(forSponsor.find((x) => x.id === underSecret.goal_id)?.parents?.map((p) => p.id)) === JSON.stringify([secret.goal_id]),
    { top: topForOther, secret: secret.goal_id, under: forOther.find((x) => x.id === underSecret.goal_id), ids: forOther.map((x) => x.id) });

  // ── S5 리듬 맞추기의 범위 ──
  await itemsPool.query(`UPDATE org_cron SET enabled = false, fail_streak = 4, auto_disabled_at = now() WHERE id = 'agent:ar-twin:daily'`);
  await record.call("agent_define", web, { key: "ar-twin", name: "쌍둥이 담당", reason: "이름만", apply: true });
  const s5a = (await itemsPool.query(`SELECT enabled, fail_streak, auto_disabled_at IS NOT NULL AS stopped FROM org_cron WHERE id = 'agent:ar-twin:daily'`)).rows[0];
  await record.call("agent_define", web, { key: "ar-twin", routines: [{ key: "daily", title: "아침", cron: "30 9 * * 1-5", task_md: "잰다" }], reason: "시각", apply: true });
  const s5b = (await itemsPool.query(`SELECT enabled, fail_streak, auto_disabled_at IS NOT NULL AS stopped FROM org_cron WHERE id = 'agent:ar-twin:daily'`)).rows[0];
  chk("S5 이름만 고친 저장은 멈춘 리듬 행을 건드리지 않는다 · 시각을 바꾸면 되살아난다(브레이커 초기화)",
    s5a.enabled === false && s5a.fail_streak === 4 && s5a.stopped === true && s5b.enabled === true && s5b.fail_streak === 0 && s5b.stopped === false, { s5a, s5b });
  await itemsPool.query(`UPDATE org_cron SET fail_streak = 2 WHERE id = 'agent:ar-twin:daily'`);
  await record.call("agent_define", web, { key: "ar-twin", routines: [{ key: "daily", title: "아침", cron: "30 9 * * 1-5", task_md: "잰다 — 할 일만 고침" }], reason: "할 일", apply: true });
  const s5c = (await itemsPool.query(`SELECT enabled, fail_streak FROM org_cron WHERE id = 'agent:ar-twin:daily'`)).rows[0];
  chk("S5 켜져 있는 리듬의 할 일만 고친 저장은 실패 수를 지우지 않는다(브레이커는 시각이 바뀌거나 꺼진 것을 켤 때만)", s5c.enabled === true && s5c.fail_streak === 2, s5c);

  // ── K2 롤 창 — 피드백 표 · 정기 작업 제약 ──
  await itemsPool.query(`ALTER TABLE agent_feedback RENAME TO agent_feedback_gone`);
  const k2 = {
    brief: await attempt(() => record.call("agent_brief", { surface: "mcp", member: SPONSOR, agent: "ar-solo", agent_job_id: 1 }, {})),
    overview: await attempt(() => record.call("agent_overview", { surface: "web", member: SPONSOR }, { agent: "ar-solo" })),
    plan: await attempt(() => briefOf("ar-solo")),
  };
  await itemsPool.query(`ALTER TABLE agent_feedback_gone RENAME TO agent_feedback`);
  chk("K2 피드백 표가 아직 없어도 깨어날 때 받는 글 · 한눈에 보기 · 실행 짓기가 선다(피드백은 빈 목록)",
    !k2.brief.threw && Array.isArray(k2.brief.out.feedback) && k2.brief.out.feedback.length === 0 && !k2.overview.threw && k2.overview.out.feedback.length === 0
      && !k2.plan.threw && k2.plan.out.ok === true && k2.plan.out.brief.feedbackIds.length === 0, k2);
  const { CRON_ACTION_ALLOWLIST } = await import(`${D}/org/schema/sessions-infra.js`);
  await itemsPool.query(`ALTER TABLE org_cron DROP CONSTRAINT org_cron_action_chk`);
  await itemsPool.query(`ALTER TABLE org_cron ADD CONSTRAINT org_cron_action_chk CHECK (action IN (${CRON_ACTION_ALLOWLIST.filter((x) => x !== "agent_routine").map((x) => `'${x}'`).join(",")})) NOT VALID`);
  const k2c = await attempt(() => record.call("agent_define", web, { key: "ar-twin", routines: [{ key: "night", title: "밤", cron: "0 22 * * *", task_md: "정리한다" }], reason: "롤 창", apply: true }));
  await itemsPool.query(`ALTER TABLE org_cron DROP CONSTRAINT org_cron_action_chk`);
  await itemsPool.query(`ALTER TABLE org_cron ADD CONSTRAINT org_cron_action_chk CHECK (action IN (${CRON_ACTION_ALLOWLIST.map((x) => `'${x}'`).join(",")}))`);
  const twinRoutines = (await itemsPool.query(`SELECT routines FROM agent WHERE key='ar-twin'`)).rows[0].routines;
  chk("K2 정기 작업 제약에 agent_routine 이 아직 없으면 리듬 저장은 503 not_ready · 리듬도 행도 바뀌지 않는다",
    k2c.threw && k2c.status === 503 && k2c.code === "not_ready" && twinRoutines?.[0]?.key === "daily", { k2c, twinRoutines });

  // ── K1 롤 창의 칸 자료형. 지침은 이제 기억에서 쓰므로 에이전트 표의 역할 칸으로 자료형 갱신을 본다. ──
  await itemsPool.query(`ALTER TABLE agent DROP COLUMN charter_md`);
  record.resetRecordColTypes();
  await record.call("agent_list", { surface: "web", member: SPONSOR }, {});   // 이 자리에서 칸 자료형을 읽어 둔다(새 칸 없음)
  const k1a = await attempt(() => record.call("agent_define", web, { key: "ar-m1", charter_md: "마이그레이션 전", reason: "시험", apply: true }));
  await itemsPool.query(`ALTER TABLE agent ADD COLUMN IF NOT EXISTS charter_md text`);   // 마이그레이션
  const k1b = await attempt(() => record.call("agent_define", web, { key: "ar-m1", charter_md: "마이그레이션 뒤", reason: "시험", apply: true }));
  const k1row = (await itemsPool.query(`SELECT charter_md FROM agent WHERE key='ar-m1'`)).rows[0];
  chk("K1 칸이 정말 없으면 «스키마에 없는 칸» 으로 실패(되풀이하지 않는다) · 마이그레이션 뒤에는 읽어 둔 자료형을 한 번 다시 읽고 쓴다",
    k1a.threw && /스키마에 없는 칸/.test(k1a.msg) && !k1b.threw && k1b.out.status === "applied" && k1row?.charter_md === "마이그레이션 뒤", { k1a, k1b, k1row });

  // ── V1 판정함 카드의 한 줄 — 사람이 읽는 말(칸 이름 · 날 값 · «[object Object]» 없음). 판정 전이면 «전 → 뒤», 끝났으면 바뀐 뒤 값만 ──
  await record.call("agent_define", web, { key: "ar-card", name: "카드", sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true,
    routines: [{ key: "daily", title: "아침 확인", cron: "0 9 * * 1-5", task_md: "잰다" }] });
  const v1p = await call("POST", "/api/ui/record/agents/define", loginX, { key: "ar-card", reason: "시험", stage: "paused", tools: ["knowledge_search"],
    routines: [{ key: "daily", title: "아침 확인", cron: "0 9 * * 1-5", task_md: "잰다", enabled: false }, { key: "weekly", title: "주간 회고", cron: "0 10 * * 1", task_md: "돌아본다" }] });
  const v1c = await call("POST", "/api/ui/record/agents/define", loginX, { key: "ar-new", name: "새내기", sponsor_member: SPONSOR, charter_md: "시험", reason: "시험" });
  const v1a = await record.call("agent_define", web, { key: "ar-card", name: "카드2", reason: "시험", apply: true });
  const view = async (id, tok) => (await call("GET", `/api/ui/record/changes/${id}`, tok)).json?.effect;
  const v1 = { pending: await view(v1p.json?.change_request_id, loginS), create: await view(v1c.json?.change_request_id, loginO), applied: await view(v1a.change_request_id, loginO) };
  chk("V1 판정 한 줄 — 고치기는 «전 → 뒤» 와 손발 · 리듬을 사람의 말로, 만들기는 이름 · 책임자의 표시 이름으로, 판정이 끝난 것은 바뀐 뒤 값만",
    v1p.json?.status === "proposed" && v1c.json?.status === "proposed"
      && v1.pending === "에이전트를 고친다 — 단계 파악하는 중 → 멈춤 · 더한 손발 없음 → knowledge_search · 리듬 더함 «주간 회고» / 끔 «아침 확인»"
      && v1.create === "새 에이전트를 만든다: «새내기» — 책임자 책임자 · 단계 파악하는 중 · 요청 모두" && v1.applied === "에이전트를 고친다 — 이름 «카드2»",
    { v1p: [v1p.status, v1p.json?.status, v1p.json?.code], v1c: [v1c.status, v1c.json?.status], v1a: v1a.status, v1 });
} catch (e) {
  fail++;
  console.error("FAIL 예외 —", e?.stack || e);
} finally {
  await new Promise((r) => (server ? server.close(() => r()) : r()));
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
