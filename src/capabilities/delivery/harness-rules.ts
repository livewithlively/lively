// delivery ▸ 하네스 배정(#6666) — 시작 문구 · 스킬 · 서브에이전트 · 커맨드 · 훅 · 도구를 사람과 에이전트에 어떻게 배정하는가. 뜻과 우선순위는 org/asset-visibility.ts.
//  자산은 워크스페이스에 한 벌만 있고 배정만 신원마다 다르다 — 에이전트마다 같은 스킬 · 문구를 베껴 두지 않는다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "../types.js";
import type { LivelyUser } from "../../context.js";
import { HttpError } from "../rest-util.js";
import { isAdmin } from "../principal.js";
import { itemsPool } from "../../db/client.js";
import { isLockedSkill, lockedSkillMessage } from "../../org/delivery/connect-skills.js";
import { listHarnessRules, RULE_ASSET_KINDS, setHarnessRule, type RuleAssetKind } from "../../org/store/harness-rules.js";
import type { HarnessRule, RuleSubject } from "../../org/asset-visibility.js";
import { restRuntime, wctx } from "./shared.js";
import { currentToolName } from "../../mcp/tool-names.js";

const SUBJECTS: readonly RuleSubject[] = ["all", "people", "agents", "team", "member", "agent"];
const RULES: readonly HarnessRule[] = ["forbid", "require", "on", "off"];
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const kindOf = (v: unknown): RuleAssetKind => {
  if (!RULE_ASSET_KINDS.includes(text(v) as RuleAssetKind)) throw new HttpError(400, `asset_kind 는 ${RULE_ASSET_KINDS.join(" · ")} 가운데 하나입니다`);
  return text(v) as RuleAssetKind;
};
const exists = async (sql: string, params: unknown[]): Promise<boolean> => !!(await itemsPool.query(sql, params)).rows[0];

/** 배정하려는 자산이 실제로 있나 — 없는 것에 적어 두면 «막았다» · «켰다» 고 믿게 된다. */
async function assertAsset(kind: RuleAssetKind, id: string): Promise<void> {
  if (!id) throw new HttpError(400, "asset_id 가 필요합니다");
  let ok: boolean;
  if (kind === "opening") {
    const { isLockedSection } = await import("../../org/delivery/knowledge-index.js");
    ok = isLockedSection(id) || id === "desktop-browser-default" || await exists(`SELECT 1 FROM knowledge WHERE name = $1 AND injection = 'always' AND lifecycle = 'active'`, [id]);
  } else if (kind === "hook") ok = await exists(`SELECT 1 FROM org_hook h WHERE id = $1 AND (to_jsonb(h)->>'app_id') IS NULL`, [id]);
  else if (kind === "tool") {
    const { toolCandidates } = await import("../../mcp/mcp-surface.js");
    ok = toolCandidates().some((t) => t.name === currentToolName(id)) || id.startsWith("ext__") || await exists(`SELECT 1 FROM org_tool WHERE name = $1`, [id]);
  } else ok = await exists(`SELECT 1 FROM org_harness_asset WHERE id = $1 AND kind = $2`, [id, kind]);
  if (!ok) throw new HttpError(404, `배정할 항목이 없습니다: ${kind} '${id}'`);
}
async function assertSubject(kind: RuleSubject, id: string): Promise<void> {
  const wide = kind === "all" || kind === "people" || kind === "agents";
  if (wide !== (id === "")) throw new HttpError(400, wide ? `subject_kind '${kind}' 에는 subject_id 를 적지 않습니다` : "subject_id 가 필요합니다");
  if (wide) return;
  const ok = kind === "agent" ? await exists(`SELECT 1 FROM agent WHERE key = $1`, [id]) : kind === "team" ? await exists(`SELECT 1 FROM team WHERE id::text = $1`, [id]) : await exists(`SELECT 1 FROM org_member WHERE id = $1 AND kind = 'human'`, [id]);
  if (!ok) throw new HttpError(404, `배정받을 ${kind === "agent" ? "에이전트" : kind === "team" ? "팀" : "구성원"} '${id}' 가 없습니다`);
}

export const harnessRulesCapabilities: Capability[] = [
  { ...restRuntime("org_harness_rules", "하네스 배정 보기",
    "시작 문구 · 스킬 · 서브에이전트 · 커맨드 · 훅 · 도구를 사람과 에이전트에 배정한 규칙을 돌려준다. 규칙은 forbid(금지 — 본인도 못 켠다) · require(필수 — 본인도 못 끈다) · on(기본 켬) · off(기본 끔). "
      + "금지가 가장 앞서고, 그다음 필수, 본인이 고른 값, 더 좁게 적은 기본값 순이다. 규칙이 없으면 종전 배포 그대로다.",
    [{ method: "GET", paths: ["/api/ui/org/harness-rules"], parse: (req) => ({ asset_kind: req.query?.asset_kind, asset_id: req.query?.asset_id, subject_kind: req.query?.subject_kind, subject_id: req.query?.subject_id }) }],
    async (input: Record<string, unknown>) => {
      const sk = text(input.subject_kind) as RuleSubject;
      return { rules: await listHarnessRules({ kind: text(input.asset_kind) ? kindOf(input.asset_kind) : null, id: text(input.asset_id) || null, subject: SUBJECTS.includes(sk) ? { kind: sk, id: text(input.subject_id) } : null }) };
    }, {
      asset_kind: z.string().max(20).optional().describe("opening · skill · subagent · command · hook · tool"),
      asset_id: z.string().max(200).optional().describe("자산 id(시작 문구는 섹션 이름 · 도구는 도구 이름)"),
      subject_kind: z.string().max(20).optional().describe("all · people · agents · team · member · agent"),
      subject_id: z.string().max(200).optional().describe("팀 id · 구성원 id · 에이전트 key"),
    }), mutates: false },
  { ...restRuntime("org_harness_rule_set", "하네스 배정 정하기",
    "자산 하나를 신원 하나(모두 · 사람 전체 · 에이전트 전체 · 팀 · 구성원 · 에이전트)에 배정하거나(rule) 규칙을 지운다(rule 을 비움 — 종전 배포로 돌아간다). 시작 문구의 배정은 관리자만 바꾼다. "
      + "도구를 에이전트에게 켜는 것은 에이전트가 가질 수 있는 도구만 된다 — 관리 · 비밀번호 도구는 배정해도 열리지 않으므로 거절한다.",
    [{ method: "POST", paths: ["/api/ui/org/harness-rules"], parse: (req) => (req.body ?? {}) as Record<string, unknown> }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const kind = kindOf(input.asset_kind), id = text(input.asset_id);
      const subject = { kind: text(input.subject_kind) as RuleSubject, id: text(input.subject_id) };
      if (!SUBJECTS.includes(subject.kind)) throw new HttpError(400, `subject_kind 는 ${SUBJECTS.join(" · ")} 가운데 하나입니다`);
      const rule = input.rule === null || input.rule === undefined || input.rule === "" ? null : text(input.rule) as HarnessRule;
      if (rule !== null && !RULES.includes(rule)) throw new HttpError(400, `rule 은 ${RULES.join(" · ")} 가운데 하나이거나 비웁니다`);
      //  세션에 실리는 문구는 관리자만 바꾼다(#5801) — 싣고 빼는 것도 같다.
      if (kind === "opening" && !isAdmin(user)) throw new HttpError(403, "시작 문구의 배정은 관리자만 바꿉니다");
      if (rule !== null) {
        await assertAsset(kind, id);
        await assertSubject(subject.kind, subject.id);
        if (kind !== "opening" && kind !== "tool" && kind !== "hook" && isLockedSkill(id)) throw new HttpError(409, lockedSkillMessage(id));
        if (kind === "hook" && (rule === "forbid" || rule === "off")) {
          const users = (await itemsPool.query(`SELECT id FROM org_harness_asset WHERE paired_hook_id = $1 AND enabled ORDER BY id LIMIT 3`, [id])).rows as Array<{ id: string }>;
          if (users.length) throw new HttpError(400, `스킬 ${users.map((u) => u.id).join(" · ")}의 위험한 동작을 막는 훅이라 끌 수 없습니다. 그 스킬을 먼저 금지해 주세요.`);
        }
        if (kind === "tool" && (rule === "on" || rule === "require")) {
          if (subject.kind !== "agent" && subject.kind !== "agents") throw new HttpError(400, "도구를 켜는 규칙은 에이전트에게만 지정할 수 있습니다. 사람은 권한이 있는 도구를 모두 쓸 수 있으니, 막을 때만 금지로 지정해 주세요.");
          const { grantableTools } = await import("../../v6/record/ceiling.js");
          if (!(await grantableTools()).has(id)) throw new HttpError(400, `'${id}' 은(는) 에이전트가 가질 수 있는 도구가 아닙니다`);
        }
        if (kind === "tool" && rule === "off") throw new HttpError(400, "도구는 켬 · 필수 · 금지로만 배정합니다");
      }
      const note = text(input.note).slice(0, 300) || null;
      return { changed: await setHarnessRule({ kind, id, subject }, rule, note, wctx(user, ctx)), rules: await listHarnessRules({ kind, id }) };
    }, {
      asset_kind: z.string().max(20).optional().describe("opening · skill · subagent · command · hook · tool"),
      asset_id: z.string().max(200).optional().describe("자산 id(시작 문구는 섹션 이름 · 도구는 도구 이름)"),
      subject_kind: z.string().max(20).optional().describe("all · people · agents · team · member · agent"),
      subject_id: z.string().max(200).optional().describe("팀 id · 구성원 id · 에이전트 key(모두 · 사람 전체 · 에이전트 전체면 비운다)"),
      rule: z.string().max(20).nullable().optional().describe("forbid · require · on · off — 비우면 규칙을 지운다"),
      note: z.string().max(300).optional().describe("왜 이렇게 정했나"),
    }), mutates: true },
];
