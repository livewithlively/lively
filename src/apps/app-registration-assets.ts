import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { effectiveVisible, targetsMember } from "../org/asset-visibility.js";
import { rulesFor, ruleKey } from "../org/store/harness-rules.js";
import { listComponents } from "../org/store/apps.js";
import type { RegisteredComponent } from "./property-model.js";
import { approvedAppHooks } from "./app-hook-references.js";

/** 설치 기록에는 스킬·에이전트·명령이 모두 harness_asset으로 남는다.
 * 적용 가능한 이름과 판만 읽고, 자산 본문이나 실행 코드는 가져오지 않는다. */
export async function visibleInstalledComponents(
  appId: string, memberId: string,
): Promise<RegisteredComponent[]> {
  const [rowsByApp, hooks] = await Promise.all([
    listComponents(appId), approvedAppHooks([appId]),
  ]);
  // 과거 설치 기록에 훅 항목이 남아도 그 자체는 실행 허용의 증거가 아니다.
  const components: RegisteredComponent[] = rowsByApp.filter(c => c.kind !== "hook");
  if (hooks.length) {
    const [rules,rows]=await Promise.all([
      rulesFor({member:memberId},["hook"]),
      itemsPool.query(`SELECT h.id,h.target_members,p.state AS pref FROM org_hook h
        LEFT JOIN org_asset_pref p ON p.tenant_id=h.tenant_id AND p.target_kind='org_hook' AND p.ref_id=h.id AND p.member_id=$2
        WHERE h.app_id=$1 AND h.tenant_id=${TENANT_DEFAULT_EXPR}`,[appId,memberId]),
    ]);
    for (const hook of hooks) {
      const r=rows.rows.find(r=>r.id===hook.id);
      const rule=rules.get(ruleKey("hook",hook.id))??null;
      const permitted=!!r && targetsMember(r.target_members,memberId) && r.pref!==false && rule!=="off" && rule!=="forbid" && rule!=="require";
      components.push({ app_id:hook.appId, kind:"hook", ref:hook.id, orig_name:hook.title, fingerprint:hook.version, permitted });
    }
  }
  const refs = components.filter(c => c.kind === "harness_asset").map(c => c.ref);
  if (!refs.length) return components;
  const [rules, rows] = await Promise.all([
    rulesFor({ member: memberId }, ["skill", "subagent", "command"]),
    itemsPool.query(
      `SELECT a.id, a.kind, a.version, a.content_hash, a.target_members, p.state AS pref
         FROM org_harness_asset a
         JOIN org_app_component c ON c.tenant_id=a.tenant_id AND c.kind='harness_asset'
              AND c.app_id=$1 AND c.ref=a.id
         LEFT JOIN org_asset_pref p ON p.tenant_id=a.tenant_id AND p.target_kind='harness_asset'
              AND p.ref_id=a.id AND p.member_id=$2
        WHERE a.id=ANY($3::text[]) AND a.enabled
          AND (to_jsonb(a)->>'agent_key') IS NULL
          AND a.tenant_id=${TENANT_DEFAULT_EXPR}`, [appId, memberId, refs]),
  ]);
  const eligible = new Map(rows.rows.filter(r => effectiveVisible({
    enabled: true, targetMembers: Array.isArray(r.target_members) ? r.target_members : null,
    memberId, override: typeof r.pref === "boolean" ? r.pref : null,
    rule: rules.get(ruleKey(String(r.kind), String(r.id))) ?? null,
  })).map(r => [String(r.id), r]));
  const out: RegisteredComponent[] = [];
  for (const component of components) {
    if (component.kind !== "harness_asset") { out.push(component); continue; }
    const asset = eligible.get(component.ref);
    if (asset) out.push({ ...component, kind: String(asset.kind),
      fingerprint: String(asset.version) + ":" + (asset.content_hash ?? "") });
  }
  return out;
}
