// 앱을 끄거나 지우면 멈추는 것을 종류별로 모은다. 볼 수 있는 항목은 이름을, 볼 수 없는 항목은 건수만 알린다.
// 앱을 시작하거나 권한을 바꾸지 않는다.
import { itemsPool } from "../db/client.js";
import type { OrgApp } from "../org/store/apps.js";
import { listCollectors } from "../org/store/collectors.js";
import { effectiveRequesters, personMayRequest } from "../v6/record/agent-spec.js";
import { agentWorkDenial } from "../v6/record/self-duty.js";
import { publishedSource } from "../v6/record/self-trigger.js";
import { sessionName, usingSessions } from "./app-access-history.js";
import { addProperty, type Group } from "./property-model.js";
import { PRODUCT_KEYS } from "./product-keys.js";
import { isBuiltinSource } from "./store-ddl.js";

/** 붙이지 않아도 모든 대화가 쓰는 기본 앱인가. 같은 이름으로 만든 웍스 앱은 아니다. */
export const isBasicApp = (app: Pick<OrgApp, "id" | "source">): boolean => isBuiltinSource(app.source) && PRODUCT_KEYS.includes(app.id);

/** agents — 담당 기능을 켰는가. 꺼 두면 담당과 업무는 이미 멈춰 있다. */
export interface ImpactViewer { member: string; admin: boolean; teams: readonly string[]; agents: boolean }
export interface Stopped { label: string; names: string[]; hidden: number }

interface AgentRow { key: string; name: string; requesters: unknown; sponsor_member: string }
const working = "a.stage IN ('learning','probation','working')";

/** 이 앱의 도구를 배정받았거나 이 앱의 요청을 받는 담당. 기본 앱은 제외하지 않은 담당이 모두 쓴다. */
async function agentsUsing(app: string, basic: boolean): Promise<AgentRow[]> {
  const { rows } = await itemsPool.query<AgentRow & { choice: { kind?: string; mode?: string } | null }>(`
    SELECT a.key, a.name, a.requesters, a.sponsor_member, g.agent_assignment AS choice
    FROM agent a LEFT JOIN org_agent_app_grant g ON g.tenant_id=a.tenant_id AND g.member_id=a.member_id AND g.app_id=$1 AND g.revoked_at IS NULL
    WHERE ${working} ORDER BY a.name, a.key`, [app]);
  return rows.filter(a => basic ? a.choice?.kind !== "product" || a.choice.mode === "limit"
    : !!a.choice || effectiveRequesters(a.requesters).some(r => r.kind === "app" && r.id === app));
}

export async function appImpact(app: Pick<OrgApp, "id" | "source">, who: ImpactViewer): Promise<Stopped[]> {
  const basic = isBasicApp(app), out: Stopped[] = [];
  const put = (label: string, all: { name: string; shown: boolean }[]) => {
    const names = all.filter(x => x.shown).map(x => x.name);
    if (all.length) out.push({ label, names, hidden: all.length - names.length });
  };
  const may = (a: Pick<AgentRow, "requesters" | "sponsor_member">) => who.admin
    || personMayRequest(effectiveRequesters(a.requesters), who.member, who.teams, a.sponsor_member);

  if (who.agents) {
    put("담당 에이전트", (await agentsUsing(app.id, basic)).map(a => ({ name: a.name, shown: may(a) })));

    const { rows: rules } = await itemsPool.query<AgentRow & { duty: string; title: string | null; signal: string }>(`
      SELECT a.key, a.name, a.requesters, a.sponsor_member, t.spec->>'duty' AS duty, t.spec->>'name' AS signal,
             (SELECT d->>'title' FROM jsonb_array_elements(a.routines) d WHERE d->>'key'=t.spec->>'duty' LIMIT 1) AS title
      FROM agent_work_trigger t JOIN agent a ON a.tenant_id=t.tenant_id AND a.key=t.agent_key
      WHERE t.spec->>'app'=$1 AND t.app_install=$2 AND NOT t.archived AND NOT t.locked AND t.spec->>'enabled'='true' AND ${working}
      ORDER BY a.name, a.key, t.key`, [app.id, (await publishedSource(app.id))?.installed_at ?? null]);
    const work = rules.map(r => ({ id: r.key + "/" + r.duty, name: r.name + "의 " + (r.title || r.duty), shown: !agentWorkDenial(who, r) }));
    put("업무", [...new Map(work.map(w => [w.id, w])).values()]);
    put("호출 규칙", work);
  }

  const { jobs } = await import("./providers/jobs.js");
  const actions = jobs.filter(j => j.owner === app.id || j.requires?.includes(app.id)).map(j => j.key);
  const { rows: crons } = await itemsPool.query<{ id: string; label: string | null; action: string }>(`
    SELECT id, label, action FROM org_cron WHERE enabled AND (starts_with(id, 'app:'||$1||':') OR action=ANY($2::text[])) ORDER BY sort, id`,
  [app.id, actions]);
  put("예약 작업", crons.map(c => ({ name: c.label?.trim() || jobs.find(j => j.key === c.action)?.label || "이름 없는 예약", shown: who.admin })));
  // 수집기는 구성원 누구나 목록을 보므로 이름을 가리지 않는다.
  if (basic && app.id === "connect") put("켜진 수집기", (await listCollectors()).filter(c => c.enabled).map(c => ({ name: c.label, shown: true })));

  const { rows: open } = await itemsPool.query<{ label: string | null; mine: boolean }>(`
    SELECT s.label, s.owner=$3 AS mine ${usingSessions} ORDER BY s.last_busy DESC NULLS LAST, s.id`, [app.id, basic, who.member]);
  put("열린 대화", open.map(s => ({ name: sessionName(s.label), shown: s.mine })));
  return out;
}

/** 이름은 다섯 개까지 적는다. 나머지와 볼 수 없는 항목은 건수로 적는다. */
export function impactText({ names, hidden }: Stopped): string {
  const rest = names.length - 5, same = new Map<string, number>();
  for (const name of names.slice(0, 5)) same.set(name, (same.get(name) ?? 0) + 1);
  const shown = [...same].map(([name, n]) => n > 1 ? name + " " + n + "건" : name).join(", ");
  return [shown + (rest > 0 ? " 외 " + rest + "건" : ""), hidden ? "볼 권한이 없는 항목 " + hidden + "건" : ""].filter(Boolean).join(", ");
}

export function addImpact(groups: Group[], stopped: readonly Stopped[]): void {
  for (const s of stopped) addProperty(groups, "impact", { name: s.label + " " + (s.names.length + s.hidden) + "건", reason: impactText(s) });
}
