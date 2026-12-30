// 앱이 제공하는 사건·요청과 지금 그 호출을 받는 업무를 구분한다.
// 업무 지시와 사건 조건은 속성 화면으로 읽어 오지 않는다.
import { currentWorkspaceId } from "../agent-runtime/ports.js";
import { itemsPool } from "../db/client.js";
import type { OrgApp } from "../org/store/apps.js";
import { appMayCall, effectiveRequesters, personMayRequest } from "../v6/record/agent-spec.js";
import { agentWorkDenial } from "../v6/record/self-duty.js";
import { publishedSource } from "../v6/record/self-trigger.js";
import type { RecordCallCtx } from "../v6/record/service.js";
import { resolveDeclarations } from "./app-contributions.js";
import { grantableOf } from "./grant.js";
import { addProperty, type Group } from "./property-model.js";
import { hasPendingDraft } from "./visibility.js";

interface Subscription {
  key: string; name: string; sponsor_member: string; requesters: unknown; app_id: string | null;
  rule: string; kind: "event" | "request"; signal: string; duty: string; title: string;
}

export async function addAppSubscriptions(groups: Group[], app: OrgApp, reader: RecordCallCtx, teams: readonly string[]) {
  if (!reader.member || (hasPendingDraft(app) && app.current_version_no !== app.published_version_no)) return;
  const source = await publishedSource(app.id);
  // 사건 선언이 남아 있어도 발신 도구를 없앤 판은 실제 접수 단계에서 거절된다.
  if (!source || source.version !== app.version || !grantableOf(source.manifest)?.tools.includes("app_signal")) return;
  const { events, requests } = resolveDeclarations(source.manifest);
  // 전체 설치 시각과 tenant_id를 함께 본다. 같은 이름과 버전으로 다시 설치해도 구독은 이어지지 않는다.
  const { rows } = await itemsPool.query<Subscription>(`
    SELECT a.key, a.name, a.sponsor_member, a.requesters, a.app_id, t.key AS rule,
           t.spec->>'kind' AS kind, t.spec->>'name' AS signal, d->>'key' AS duty, d->>'title' AS title
    FROM agent_work_trigger t
    JOIN agent a ON a.tenant_id=t.tenant_id AND a.key=t.agent_key
    CROSS JOIN LATERAL jsonb_array_elements(a.routines) d
    WHERE t.tenant_id=$1 AND t.spec->>'app'=$2 AND t.app_install=$3
      AND NOT t.archived AND NOT t.locked AND t.spec->>'enabled'='true'
      AND a.stage IN ('learning','probation','working')
      AND d->>'key'=t.spec->>'duty' AND d->>'enabled' IS DISTINCT FROM 'false'
    ORDER BY a.name, a.key, t.key`, [currentWorkspaceId(), app.id, source.installed_at]);
  const duties = new Set<string>();
  for (const r of rows) {
    if (agentWorkDenial(reader, r)) continue;
    const reqs = effectiveRequesters(r.requesters, r.app_id, "agent-record");
    if (!appMayCall(reqs, app.id) || !personMayRequest(reqs, reader.member, teams, r.sponsor_member)) continue;
    const event = r.kind === "event";
    const declaration = (event ? events : requests).find(item => item.key === r.signal);
    if (!declaration || (!event && r.kind !== "request")) continue;
    duties.add(JSON.stringify([r.key, r.duty]));
    addProperty(groups, "subscriptions", {
      name: r.title || r.duty, source: `${r.name} (${r.key}) · 호출 규칙 ${r.rule}`,
      reason: `${event ? "사건" : "업무 요청"} · ${declaration.title}`,
    });
  }
  const count = groups.find(g => g.kind === "subscriptions")?.items.length;
  if (count) addProperty(groups, "impact", {
    name: `앱을 중지하면 업무 ${duties.size}개의 호출 규칙 ${count}개가 작동하지 않습니다.`,
  });
}
