// 설치만으로 신원을 만들거나 기존 담당의 요청 범위를 변경하지 않는다.
// 추천한 앱은 변경 이력에만 남는다. 그 앱을 제거해도 일반 에이전트와 그 기록이 유지된다.
import { agentRecommendations } from "../../apps/app-contributions.js";
import { appMayCall, effectiveRequesters, normalizeRequesters } from "./agent-spec.js";
import { managedAgent } from "./self-duty.js";
import { publishedSource } from "./self-trigger.js";
import { fail, propose, sha256, type Def, type Q, type Row } from "./service.js";

const existing = (a: Row) => effectiveRequesters(a.requesters, a.app_id ?? null, "agent-record");
const fingerprint = (a: Row) => sha256(JSON.stringify([a.id, a.key, a.stage, a.sponsor_member, existing(a)]));
const allowed = (a: Row, app: string) => !["retired","paused"].includes(a.stage) && !appMayCall(existing(a), app);
const text = (s: unknown) => typeof s === "string" ? s.trim() : "";

async function recommendations(q: Q, app: string, lock = false) {
  if (!app) return fail("incomplete", "추천안을 확인할 앱을 지정해 주세요.");
  if (lock) await q.one("SELECT id FROM org_app WHERE id=$1 FOR SHARE", [app]);
  const source = await publishedSource(app, q);
  return source ? agentRecommendations(source) : [];
}

async function choice(q: Q, input: Row) {
  const list = await recommendations(q, text(input.app), true);
  return list.find(r => r.key === input.template && r.revision === input.revision)
    ?? fail("stale", "추천안을 다시 확인해 주세요. 앱을 사용할 수 없거나 추천안이 바뀌었습니다.");
}

async function checkNew(q: Q, key: string, sponsor: string) {
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(key) || key === "inbox") fail("invalid", "담당의 고정 이름을 확인해 주세요.");
  if (!sponsor || !(await q.one("SELECT 1 FROM org_member WHERE id=$1 AND kind='human' AND state='active' FOR SHARE", [sponsor])))
    fail("invalid", "활동 중인 사람을 책임자로 정해 주세요.");
  if (await q.one("SELECT 1 FROM agent WHERE key=$1", [key])) fail("exists", "이 이름을 쓰는 에이전트가 이미 있습니다.");
}

// 판정함에 머무는 동안 앱과 요청 관계가 달라질 수 있다. 실제로 바꾸는 트랜잭션에서 한 번 더 확인한다.
export async function checkRecommendation(q: Q, cr: Row) {
  const {recommendation: rec, create} = cr.payload;
  const offer = await choice(q, rec);
  if (create) {
    if (create.name !== offer.title || create.charter_md !== offer.role) fail("stale", "추천 이름이나 역할이 바뀌었습니다.");
    await checkNew(q, create.key, create.sponsor_member);
    return;
  }
  const a = await q.one("SELECT * FROM agent WHERE id=$1 FOR NO KEY UPDATE", [cr.target_id]);
  if (!a || !allowed(a, offer.app) || fingerprint(a) !== rec.before)
    fail("stale", "담당이나 요청 관계가 바뀌었습니다. 새 설정에서 다시 확인해 주세요.");
}

export function registerRecommendations(def: Def) {
  const surfaces = ["mcp", "web"] as const;
  def("agent_recommendations", {kind:"read",surfaces}, async (q,c,i) => {
    const app = text(i.app);
    const list = await recommendations(q, app);
    if (!list.length || (!c.member && !c.agent)) return {recommendations:list,agents:[]};
    const rows = await q.all(`SELECT id,key,name,stage,requesters,app_id FROM agent
      WHERE CASE WHEN $1::bigint IS NOT NULL THEN id=$1 ELSE $2::boolean OR sponsor_member=$3 END ORDER BY name,key`,
      [c.agent?.id ?? null, c.admin, c.member]);
    return {recommendations:list, agents:rows.filter(a => allowed(a, app)).map(({key,name}) => ({key,name}))};
  });
  def("agent_from_app", {kind:"write",surfaces}, async (q,c,i) => {
    const key = text(i.agent);
    if (typeof i.create !== "boolean" || !key || !text(i.reason)) return fail("incomplete","기존 담당 연결 또는 새 담당 생성 중 하나를 고르고 담당과 이유를 적어 주세요.");
    const {app, key:template, revision, title, role} = await choice(q, i);
    const recommendation = {app, template, revision};
    const change = { kind:"agent_change", reason:text(i.reason), apply:i.apply === true, noAuto:true };
    if (i.create) {
      const sponsor = text(i.sponsor_member);
      await checkNew(q, key, sponsor);
      return propose(q,c,{...change, payload:{ recommendation, create:{
        key, name:title, charter_md:role, sponsor_member:sponsor, stage:"learning", requesters:[{kind:"app",id:app}],
      }}});
    }
    if (i.sponsor_member !== undefined) return fail("invalid","기존 담당을 연결할 때는 책임자를 바꿀 수 없습니다.");
    const a = await managedAgent(q,c,key,"write");
    if (!allowed(a,app)) return fail("bad_state", "이 담당이 이미 연결되어 있거나 지금은 일할 수 없습니다.");
    const next = normalizeRequesters([...existing(a), {kind:"app",id:app}]);
    if (next.errors.length) return fail("invalid",next.errors.join(" "));
    return propose(q,c,{...change, target_kind:"agent",target_id:a.id, agent:a,
      payload:{recommendation:{...recommendation,before:fingerprint(a)},agent_id:a.id,patch:{requesters:next.requesters}}});
  });
}
