// delivery ▸ harness-assets — 스킬·서브에이전트·슬래시커맨드 CRUD + 개인 오버라이드(runtime 권한).
import { dataStores } from "../../db/data-stores.js";
import type { Capability, CapabilityCtx } from "../types.js";
import { z } from "zod";
import { HttpError } from "../rest-util.js";
import type { LivelyUser } from "../../context.js";
import { withProvider } from "../../apps/provider.js";
import { MEANING } from "../../org/delivery/meaning.js";
import path from "node:path";
import { DEFAULT_SKILLS } from "../../org/delivery/default-content.js"; // #878 시딩 스킬 편집 경고(seed_warning)
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { assertHookId, assertAssetId } from "../../org/asset-id.js";
import { assertNoHardSecrets } from "../../org/ingest/redact.js";
import { decideHarnessAssetRisk, parseRiskAck, scanHarnessAssetRisks, type HarnessAssetRiskFinding } from "../../org/harness-asset-risk.js";
import {
  listMembers, listOrgHarnessAssets, listEnabledAssets, listAssetFiles, upsertOrgHarnessAsset, removeOrgHarnessAsset, listAssetPrefs, setAssetPref,
  clearAssetPref, clearAssetPrefs, getOrgHook, getOrgHarnessAsset, harnessAssetRiskPolicy, setHarnessAssetRiskBlock,
  recordHarnessAssetRiskAck, type AssetPrefKind, type HookHarness, type AssetKind, type OrgHarnessAsset, type WriteCtx
} from "../../org/store.js";
import { workspacePersonIds, listAssetObservations } from "../../org/store/members.js";
import { listAssetVersionMarks } from "../../org/store/harness-assets.js";
import { deliveriesOf } from "../../org/asset-delivery.js";
import { permits } from "../../auth/permissions.js";
import { isAdmin } from "../principal.js";
import { managedMode } from "../../org/tenancy/state.js";
import { effectiveVisible, resolveRule } from "../../org/asset-visibility.js"; // #699 per-member 유효 가시성 규칙(SoT)
import { listHarnessRules, teamsByMember, type RuleAssetKind } from "../../org/store/harness-rules.js"; // #6666 신원별 배정
import { effectiveAssets, isLockedSkill, lockedSkillIds, lockedSkillMessage, withLockedAssets } from "../../org/delivery/connect-skills.js"; // #4970 잠긴 연결 스킬
import { audit } from "../../org/store/audit.js";
import { HARNESS_ASSET_KINDS, HOOK_HARNESSES, HOOK_HARNESSES_MSG, assertPrefKind, parseAssetFrontmatter, parseTargetMembers, restRead, restRuntime, slug, str, wctx } from "./shared.js";

// ── 시딩 스킬 편집 경고(#878) — 지식 seedSyncWarning(knowledge.ts)과 대칭. 시딩되는 스킬(org_harness_asset)을
//  이 게이트웨이에서 고치면, 고객이 받는 본문의 SoT 는 이 DB 가 아니라 src/org/delivery/default-content.ts(capture 스냅샷)다.
//  시딩이 "손 안 댄 것 갱신"(#878)이라 canonical 에서 capture 후 릴리스하면 고객에 전파되지만, capture 를 빠뜨리면
//  반영되지 않는다 → 그 리마인더. 경고는 seed 소스(src/)가 있는 canonical 체크아웃에서만 뜬다(고객 릴리스 번들엔
//  src/ 없음 — 내부 경로 노출 방지, 지식 경고와 동일 스코핑).
const SEEDED_SKILL_IDS = new Set(DEFAULT_SKILLS.map((s) => s.id));
const SEED_ASSET_SOURCE_PRESENT = fs.existsSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src", "org", "delivery", "default-content.ts"));
function seedAssetSyncWarning(id: string | null | undefined): { seed_warning?: string } {
  if (!SEED_ASSET_SOURCE_PRESENT || !id || !SEEDED_SKILL_IDS.has(id)) return {};
  return { seed_warning: `⚠ '${id}' 은 신규 고객 게이트웨이에 시딩되는 스킬입니다(#713). 고객이 받는 본문의 SoT 는 이 게이트웨이 DB 가 아니라 src/org/delivery/default-content.ts(capture 스냅샷)입니다 — 이 편집을 고객 배포에 반영하려면 canonical 게이트웨이에서 \`node --env-file=.env scripts/capture-default-content.mjs\` 로 default-content.ts 를 재생성·릴리스하세요(내부 [[링크]]·이슈번호·사내 명칭·타 고객사명은 빼고 고객 맥락으로 — CI 가드가 잡습니다). 미갱신 시 신규 고객은 옛 본문을 받습니다.` };
}

// ── 저장 시점 위험 패턴 검사(org/harness-asset-risk.ts) ──
//  검사 대상 = 이번에 보낸 내용 칸. 다만 꺼져 있던 자산을 켜는 저장은 배포가 시작되는 순간이라, 보내지 않은 칸을
//  켜지는 자산(enablingStored)의 저장값으로 채워 검사한다 — 멤버 초안 id 에 enabled:true 만 보내 승격 검사를 건너뛰는 길을 막는다.
//  summary·label 은 검사하지 않는다: 관리 화면 표시용이고 구성원 디스크로 materialize 되지 않는다(kit/hooks/sync-harness-assets.mjs).
//  앱 설치(apps/deploy.ts)도 같은 표에 쓰지만 여기서 검사하지 않는다 — 앱 번들은 설치 시점에 따로 검토되는 경로다.
//  정책 칸은 검사 결과가 있을 때만 읽는다(깨끗한 저장엔 정책 조회가 없다).
type RiskContent = { description?: string; body?: string; frontmatter?: Record<string, unknown> };
type RiskGateResult = { findings: HarnessAssetRiskFinding[]; acked: boolean };

function riskScanFields(c: RiskContent): Array<{ field: string; text: string | undefined }> {
  // frontmatter 는 키마다 따로 본다 — 통째 JSON 한 줄로 보면 위치가 항상 «1행» 이라 어느 키인지 알 수 없다.
  const fm = Object.entries(c.frontmatter ?? {}).map(([k, v]) =>
    ({ field: `frontmatter.${k}`, text: typeof v === "string" ? v : JSON.stringify(v) }));
  return [{ field: "description", text: c.description }, { field: "body", text: c.body }, ...fm];
}

/** 막으면 400 을 던진다(저장 전이라 행은 그대로). risk_ack 로 넘기면 저장 **전에** 감사를 남긴다 —
 *  저장 뒤에 쓰면 감사 쓰기가 실패했을 때 «사유 없는 위험 저장» 이 남는다. 반대 순서의 실패는 «저장 안 된 건의 사유 행» 뿐이다. */
export async function gateHarnessAssetRisk(
  id: string, sent: RiskContent, enablingStored: OrgHarnessAsset | null, riskAck: string | undefined, w: WriteCtx,
): Promise<RiskGateResult> {
  const content: RiskContent = enablingStored
    ? { description: sent.description ?? enablingStored.description, body: sent.body ?? enablingStored.body,
        frontmatter: sent.frontmatter ?? enablingStored.frontmatter }
    : sent;
  const findings = scanHarnessAssetRisks(riskScanFields(content));
  if (findings.length === 0) return { findings, acked: false };
  const policy = await harnessAssetRiskPolicy();
  const decision = decideHarnessAssetRisk({ enforce: policy !== "warn", findings, riskAck });
  if (decision.action === "block") {
    throw new HttpError(400, decision.message, { body: { risk_findings: decision.findings, risk_ack_allowed: true, asset_id: id } });
  }
  if (decision.acked && riskAck) {
    await recordHarnessAssetRiskAck(id, { reason: riskAck, findings: findings.map(({ rule, field, line }) => ({ rule, field, line })) }, w);
  }
  return { findings, acked: decision.acked };
}

const riskResponse = (gate: RiskGateResult) => (gate.findings.length ? { risk_findings: gate.findings, risk_acked: gate.acked } : {});

/**
 * #5827 4단계 — 하네스 자산 · 훅의 주인 에이전트를 **저장하기 전에** 본다. 저장한 뒤 오류를 돌려주면 그 자산은 주인 없이 모든 구성원의 컴퓨터에 깔린다
 *  (격리 리뷰 4단계 R1 F7). 칸이 아직 없는 롤 창(42703)은 409 · 없는 에이전트는 400 · 스킬이 아닌 자산(서브에이전트 · 커맨드)은 400(에이전트에 아직 싣지 않는다) ·
 *  짝훅이 있는 스킬 · 스킬의 짝훅인 훅은 400(짝훅은 구성원 컴퓨터에서 도는데 주인 있는 자산은 거기 없다 — 위험 통제가 엇갈린다). 적을 값(null = 기본 에이전트)을 돌려준다.
 */
export async function checkAssetOwner(table: "org_harness_asset" | "org_hook", id: string, raw: unknown, o: { kind?: string; paired_hook_id?: string | null } = {}): Promise<string | null> {
  const key = raw == null ? "" : String(raw).trim();
  const { itemsPool } = await import("../../db/client.js");
  try { await itemsPool.query(`SELECT agent_key FROM ${table} LIMIT 0`); }
  catch (e) {
    if ((e as { code?: string })?.code === "42703") throw new HttpError(409, "주인 에이전트 칸이 아직 없습니다(배포 중) — 잠시 뒤 다시 보내 주세요");
    throw e;
  }
  if (!key) return null;
  //  꺼진 워크스페이스는 주인 있는 자산을 어디에도 싣지 않는다 — 꺼진 동안 주인을 주면 그 자산은 말없이 모두에게서 빠진다(격리 리뷰 4단계 R2 N5).
  const { agentRecordEnabled } = await import("../../v6/record/enabled.js");
  if (!(await agentRecordEnabled())) throw new HttpError(409, "에이전트 기록이 꺼져 있어 주인 에이전트를 줄 수 없다 — 켠 뒤에 준다");
  const a = (await itemsPool.query(`SELECT 1 FROM agent WHERE key = $1`, [key]).catch(() => ({ rows: [] }))).rows[0];
  if (!a) throw new HttpError(400, `에이전트 '${key}' 가 없습니다`);
  if (table === "org_harness_asset") {
    const cur = (await itemsPool.query(`SELECT kind, paired_hook_id FROM org_harness_asset WHERE id = $1`, [id])).rows[0] as { kind?: string; paired_hook_id?: string | null } | undefined;
    const kind = o.kind ?? cur?.kind ?? "skill";
    if (kind !== "skill") throw new HttpError(400, `주인 에이전트는 스킬에만 준다 — '${kind}' 는 아직 에이전트의 세션 · 실행에 싣지 않아 주면 어디에도 쓰이지 않는다`);
    const paired = o.paired_hook_id !== undefined ? o.paired_hook_id : cur?.paired_hook_id ?? null;
    if (paired) throw new HttpError(400, `짝훅(${paired})이 있는 스킬은 주인 에이전트를 줄 수 없다 — 짝훅은 구성원 컴퓨터에서 도는데 이 스킬은 거기 깔리지 않는다`);
  } else {
    const users = (await itemsPool.query(`SELECT id FROM org_harness_asset WHERE paired_hook_id = $1 ORDER BY id LIMIT 3`, [id])).rows as Array<{ id: string }>;
    if (users.length) throw new HttpError(400, `이 훅은 스킬(${users.map((u) => u.id).join(" · ")})의 짝훅이다 — 주인을 주면 구성원 컴퓨터에서 멈춰 그 스킬의 위험 통제가 꺼진다`);
  }
  return key;
}
/** 주인 에이전트를 적고 감사에 남긴다(구성원 컴퓨터에 깔리는지가 바뀐다). checkAssetOwner 가 본 값만 넘긴다. */
export async function setAssetOwner(table: "org_harness_asset" | "org_hook", id: string, key: string | null, ctx: WriteCtx): Promise<string | null> {
  const { itemsPool } = await import("../../db/client.js");
  let before: string | null = null;
  try {
    before = ((await itemsPool.query(`SELECT agent_key FROM ${table} WHERE id = $1`, [id])).rows[0]?.agent_key as string | null | undefined) ?? null;
    await dataStores.agents(itemsPool).query(`UPDATE ${table} SET agent_key = $2 WHERE id = $1`, [id, key]);
  } catch (e) {
    if ((e as { code?: string })?.code === "42703") throw new HttpError(409, "주인 에이전트 칸이 아직 없습니다(배포 중) — 잠시 뒤 다시 보내 주세요");
    throw e;
  }
  if (before !== key) await audit(table, id, "agent_owner", { agent_key: before }, { agent_key: key }, ctx.actor, ctx.source, ctx).catch(() => {});
  return key;
}

export const harnessAssetsCapabilities: Capability[] = [
  // ════════ 하네스 자산 CRUD (스킬·서브에이전트·슬래시커맨드 — runtime 권한) ════════
  //  훅과 같은 runtime 자산군이나 멤버 디스크에 파일로 materialize(하네스가 스캔해야 발견). 회수=fail-OPEN(capability —
  //  게이트웨이 블립에 스킬 상실 방지), 위험 enforcement 는 paired_hook(fail-CLOSED 런너)이 담당. 멤버 fetch=org_runner_assets(별도).
  restRuntime("org_harness_assets", "스킬·서브에이전트·커맨드 목록",
    "조직 스킬·서브에이전트·슬래시커맨드 전체(본문 포함) — runtime 권한 전용. 멤버 materializer fetch 는 org_runner_assets(별도). provider_title 은 이 항목을 기본으로 제공하는 앱의 이름이다.",
    [{ method: "GET", paths: ["/api/ui/org/harness-assets"], parse: () => ({}) }],
    // #4970 — 잠긴 연결 스킬은 DB 행이 무엇이든 코드 본문으로 보인다(화면 = 실제 배포본). locked_asset_ids 로 프론트가 read-only·배지를 그린다.
    async () => ({ assets: withProvider(effectiveAssets(await listOrgHarnessAssets())), locked_asset_ids: lockedSkillIds(), risk_policy: await harnessAssetRiskPolicy(), meaning: MEANING["harness-asset"] })),
  restRuntime("org_harness_asset_upsert", "스킬·서브에이전트·커맨드 추가·수정",
    "구성원 하네스에 배포되는 스킬/서브에이전트/커맨드를 저장한다(runtime). 본문은 멤버 디스크에 materialize 되며 스킬은 도구·셸 실행권한을 가질 수 있다(위험 통제=짝훅).",
    [{ method: "POST", paths: ["/api/ui/org/harness-asset"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const id = assertAssetId(input.id);
      // #4970 — 외부 앱 연결 스킬은 라이블리가 배포하고 잠근다(코드가 SoT). 본문·켜기/끄기·대상 구성원 어느 것도 조직이 바꾸지 않는다.
      if (isLockedSkill(id)) throw new HttpError(409, lockedSkillMessage(id));
      // 미전송 = 기존 유지(부분수정 안전). 전송했을 때만 검증한다.
      const kind = input.kind === undefined ? undefined : str(input.kind, "kind", 12);
      if (kind !== undefined && !HARNESS_ASSET_KINDS.has(kind)) throw new HttpError(400, `kind 는 ${[...HARNESS_ASSET_KINDS].join("|")} 만 허용됩니다`);
      const harness = input.harness === undefined ? undefined : str(input.harness, "harness", 12);
      if (harness !== undefined && !HOOK_HARNESSES.has(harness)) throw new HttpError(400, HOOK_HARNESSES_MSG);
      // ⚠ 부분수정 보존 — 미전송 필드는 **undefined 로 넘겨 기존 값을 지킨다**. 예전엔 `input.x ?? ""` 라
      //  summary 만 고치려고 id+summary 만 보내면 description·body 가 빈 문자열로 덮여 **본문이 날아갔다**.
      //  (store 의 `a.field ?? before.field` 는 undefined 일 때만 보존한다.)
      const description = input.description === undefined ? undefined : str(input.description, "description", 2000);
      // summary — 관리탭·구성원 화면에 보이는 '쉬운 한 줄'(#1085). description(하네스가 언제 쓸지 판단하는
      //  트리거 문장)을 그대로 보여주면 무슨 기능인지 안 읽혀서 표시용을 따로 받는다.
      const summary = input.summary === undefined ? undefined : str(input.summary, "summary", 300);
      const body = input.body === undefined ? undefined : str(input.body, "body", 262144);
      const frontmatter = input.frontmatter === undefined ? undefined : parseAssetFrontmatter(input.frontmatter);
      if (description !== undefined) assertNoHardSecrets(description, "description");
      if (body !== undefined) assertNoHardSecrets(body, "body"); // 자산 본문도 멤버 디스크로 나가므로 평문 시크릿 hard-block
      if (frontmatter !== undefined) assertNoHardSecrets(JSON.stringify(frontmatter), "frontmatter");
      const targetMembers = input.target_members === undefined ? undefined : parseTargetMembers(input.target_members);
      const pairedHookId = input.paired_hook_id === undefined ? undefined
        : ((input.paired_hook_id === null || input.paired_hook_id === "") ? null : assertHookId(input.paired_hook_id));
      const riskAck = parseRiskAck(input.risk_ack);
      const enabled = input.enabled === undefined ? undefined : Boolean(input.enabled);
      const stored = enabled === true ? await getOrgHarnessAsset(id) : null;
      const enablingStored = stored && !stored.enabled ? stored : null;
      const gate = await gateHarnessAssetRisk(id, { description, body, frontmatter }, enablingStored, riskAck, wctx(user, ctx));
      //  #5827 4단계 — 짝훅이 주인 있는 훅이면 잇지 않는다: 그 훅은 구성원 컴퓨터에서 돌지 않아 이 스킬의 위험 통제가 꺼진다(저장 순서와 무관하게 · 격리 리뷰 4단계 R2 N9).
      if (pairedHookId) {
        const { itemsPool } = await import("../../db/client.js");
        const hk = (await itemsPool.query(`SELECT to_jsonb(h)->>'agent_key' AS k, to_jsonb(h)->>'app_id' AS app_id
          FROM org_hook h WHERE id = $1`, [pairedHookId])).rows[0];
        if (hk?.app_id) throw new HttpError(400, "앱 전용 훅은 공용 자산의 필수 검사로 지정할 수 없습니다.");
        if (hk?.k) throw new HttpError(400, `짝훅(${pairedHookId})은 에이전트 '${hk.k}' 의 훅이라 구성원 컴퓨터에서 돌지 않는다 — 짝훅으로 쓰지 못한다`);
      }
      //  #5827 4단계 — 주인 에이전트는 저장 전에 본다(격리 리뷰 4단계 R1 F7). 미전송 = 그대로.
      const ownerKey = input.agent_key === undefined ? undefined : await checkAssetOwner("org_harness_asset", id, input.agent_key, { kind, paired_hook_id: pairedHookId });
      const asset = await upsertOrgHarnessAsset({
        id, kind: kind as AssetKind | undefined,
        label: input.label == null ? undefined : str(input.label, "label", 200).trim(),
        harness: harness as HookHarness | undefined, description, summary, body, frontmatter,
        target_members: targetMembers, paired_hook_id: pairedHookId,
        enabled,
        sort: input.sort === undefined ? undefined : Number(input.sort) || 0,
      }, wctx(user, ctx));
      //  #5827 4단계 — 주인 에이전트(미전송 = 그대로 · null/빈 = 기본 에이전트 = 머신에 깔림). 주인이 있으면 머신에 깔지 않고 그 에이전트의 세션 · 실행에만 싣는다.
      const owner = ownerKey === undefined ? undefined : await setAssetOwner("org_harness_asset", id, ownerKey, wctx(user, ctx));
      return { asset: owner === undefined ? asset : { ...asset, agent_key: owner }, ...seedAssetSyncWarning(id), ...riskResponse(gate) };
    }, {
      id: z.string().describe("자산 id(슬러그) — 있으면 수정, 없으면 생성. 스킬이면 이 id 가 스킬 이름이 된다"),
      summary: z.string().optional().describe("화면에 보이는 쉬운 한 줄 설명(무슨 기능인지). 비우면 description 첫 문장으로 폴백"),
      kind: z.enum(["skill", "subagent", "command"]).optional().describe("자산 종류(기본 skill)"),
      body: z.string().optional().describe("자산 본문 — 멤버 디스크에 파일로 materialize 된다. 평문 시크릿 hard-block"),
      description: z.string().optional().describe("자산 설명(하네스가 소환 판단에 쓴다)"),
      frontmatter: z.record(z.unknown()).optional().describe("자산 frontmatter(키:값 객체, 32키 이하)"),
      harness: z.enum(["claude", "codex", "openclaw", "opencode", "antigravity", "grok", "cursor", "all"]).optional().describe("대상 하네스(기본 all)"),
      target_members: z.array(z.string()).nullable().optional().describe("이 자산을 받을 멤버 id 배열. null/빈=전원, 미전송=기존 유지(#699)"),
      paired_hook_id: z.string().nullable().optional().describe("짝훅 id — 자산의 위험 enforcement 담당(fail-CLOSED 런너)"),
      label: z.string().optional().describe("자산 라벨(표시명)"),
      enabled: z.boolean().optional().describe("활성 여부"),
      sort: z.number().optional().describe("정렬 순서"),
      risk_ack: z.string().optional().describe("위험 패턴 차단을 넘길 사유(500자 이하). 차단이 켜진 조직에서 본문에 --privileged 같은 패턴이 있으면 이 사유가 있어야 저장되고, 사유는 감사 기록에 남는다. 경고 문장 안에서 옵션 이름만 언급한 경우 등에 쓴다"),
      agent_key: z.string().nullable().optional().describe("주인 에이전트 key(#5827) — 주면 구성원 컴퓨터에 깔지 않고 그 에이전트를 붙인 세션 · 그 에이전트의 실행에만 싣는다(스킬). null/빈 = 기본 에이전트(전원에게 깔림). 미전송 = 그대로"),
    }),
  restRuntime("org_harness_asset_remove", "스킬·서브에이전트·커맨드 제거",
    "스킬·서브에이전트·커맨드를 제거한다 — 다음 세션부터 materializer 가 멤버 디스크에서 제거한다(미접속 머신은 직전 상태 유지).",
    [{ method: "POST", paths: ["/api/ui/org/harness-asset/remove"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const rmId = assertAssetId(input.id);
      // #4970 — 잠긴 연결 스킬은 지워도 다음 부팅 시딩이 되살리고 배포는 코드가 하므로 '지웠다'가 거짓말이 된다.
      if (isLockedSkill(rmId)) throw new HttpError(409, lockedSkillMessage(rmId));
      await removeOrgHarnessAsset(rmId, wctx(user, ctx));
      return { ok: true };
    }, {
      id: z.string().describe("제거할 자산 id — 다음 세션부터 materializer 가 멤버 디스크에서 지운다(미접속 머신은 직전 상태 유지)"),
    }),
  // ── 멤버 초안 승격(#990) — 멤버가 올린 비활성 초안을 클린 id 조직 자산으로 복제·활성화하고 초안 제거. runtime(관리자). ──
  //  멤버 셀프업로드(me_harness_asset_draft)의 짝: 멤버는 비활성 초안만 올리고, 관리자가 여기서 검토·승격한다.
  restRuntime("org_harness_asset_adopt", "멤버 초안 자산을 조직 자산으로 승격",
    "멤버가 올린 비활성 초안(created_by 있는 enabled=false 자산)을 관리자가 정한 클린 id 의 조직 자산으로 복제·활성화하고, 원래 초안은 제거한다. 본문·종류·하네스·frontmatter 는 초안 그대로 옮기고 target_members·enabled 는 관리자가 정한다.",
    [{ method: "POST", paths: ["/api/ui/org/harness-asset/adopt"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const draftId = assertAssetId(input.draft_id);
      const newId = assertAssetId(input.new_id);
      // #4970 — 잠긴 연결 스킬 이름으로는 승격할 수 없다(그 이름은 라이블리 배포본 자리다). DB 를 읽기 전에 거절한다.
      if (isLockedSkill(newId)) throw new HttpError(409, lockedSkillMessage(newId));
      const draft = await getOrgHarnessAsset(draftId);
      if (!draft) throw new HttpError(404, "초안을 찾을 수 없습니다");
      if (draft.enabled) throw new HttpError(400, "이미 켜져 있는 항목입니다. 아직 꺼져 있는 초안만 배포할 수 있습니다.");
      if (!draft.created_by) throw new HttpError(400, "구성원이 올린 초안이 아닙니다. 구성원이 올린 초안만 배포할 수 있습니다.");
      if (newId === draftId) throw new HttpError(400, "배포할 이름은 초안의 이름과 달라야 합니다. 다른 이름을 입력해 주세요.");
      if (await getOrgHarnessAsset(newId)) throw new HttpError(409, `이미 쓰고 있는 이름입니다: ${newId}. 다른 이름을 입력해 주세요.`);
      // 초안은 비활성이라 올릴 때 검사하지 않는다 — 배포가 시작되는 승격에서 본다(enabled:false 로 승격해도 같은 검사).
      const riskAck = parseRiskAck(input.risk_ack);
      const gate = await gateHarnessAssetRisk(newId, { description: draft.description, body: draft.body, frontmatter: draft.frontmatter }, null, riskAck, wctx(user, ctx));
      const asset = await upsertOrgHarnessAsset({
        id: newId, kind: draft.kind, label: draft.label ?? undefined,
        harness: draft.harness, description: draft.description, body: draft.body, frontmatter: draft.frontmatter,
        target_members: parseTargetMembers(input.target_members) ?? null,
        paired_hook_id: null, // 짝훅은 관리자가 이후 upsert 로 붙인다(초안엔 없다)
        enabled: input.enabled === undefined ? true : Boolean(input.enabled),
      }, wctx(user, ctx));
      await removeOrgHarnessAsset(draftId, wctx(user, ctx)); // 승격됐으니 초안 제거(중복 방지)
      return { asset, adopted_from: draftId, submitted_by: draft.created_by, ...seedAssetSyncWarning(newId), ...riskResponse(gate) };
    }, {
      draft_id: z.string().describe("승격할 멤버 초안 id(draft-…)"),
      new_id: z.string().describe("조직 자산으로 쓸 클린 id — 스킬이면 이 id 가 스킬 이름이 된다"),
      target_members: z.array(z.string()).nullable().optional().describe("대상 멤버 id 배열(null/빈=전원)"),
      enabled: z.boolean().optional().describe("활성 여부(기본 true — 바로 배포)"),
      risk_ack: z.string().optional().describe("위험 패턴 차단을 넘길 사유(500자 이하) — org_harness_asset_upsert 의 risk_ack 와 같다"),
    }),
  restRuntime("org_harness_asset_risk_policy_set", "스킬·서브에이전트·커맨드 위험 패턴 차단 켜기·끄기",
    "하네스 자산을 저장할 때 오탐이 거의 없는 위험 패턴(컨테이너 --privileged · seccomp 해제 · SYS_ADMIN/SYS_PTRACE/ALL capability 추가 · " +
    "curl·wget 출력을 셸에 바로 파이프 · 양방향 제어 문자)을 막을지 정한다. block:false(기본)면 저장은 되고 응답의 risk_findings 로 경고만 준다. " +
    "block:true 면 해당 저장(추가·수정·초안 승격·비활성 자산 켜기)이 400 으로 거절되고, risk_ack 에 사유를 실어야 저장된다(사유는 감사 기록). " +
    "이미 저장된 자산은 다시 저장할 때까지 검사하지 않고, 앱 설치로 들어오는 자산도 검사하지 않는다. 현재 값은 org_harness_assets 의 risk_policy.",
    [{ method: "POST", paths: ["/api/ui/org/harness-asset/risk-policy"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      if (typeof input.block !== "boolean") throw new HttpError(400, "block 은 true 또는 false 여야 합니다");
      const changed = await setHarnessAssetRiskBlock(input.block, wctx(user, ctx));
      return { ok: true, changed, risk_policy: await harnessAssetRiskPolicy() };
    }, {
      block: z.boolean().describe("true = 위험 패턴이 있으면 저장을 막는다(risk_ack 사유로만 통과) · false = 경고만(기본)"),
    }),

  // ── materializer fetch — 멤버 세션훅(session-preload)이 매 세션 호출. 인증된 멤버면 OK(scope null). ──
  //  멤버 머신이 파일로 materialize 하므로 body/frontmatter 를 받는다(관리 목록과 달리 redact 안 함). user.userId 로 per-member 타깃팅.
  restRead("org_runner_assets", "하네스 자산 fetch(materializer)",
    "멤버 materializer 가 현재 활성 하네스 자산(본문+frontmatter+content_hash+version)을 받아 디스크에 동기화한다. harness/kind 필터, 멤버별 타깃팅.",
    [{ method: "GET", paths: ["/api/ui/org/runner/assets"],
      parse: (req) => ({ harness: req.query.harness, kind: req.query.kind }) }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const harness = typeof input.harness === "string" && input.harness ? input.harness : undefined;
      const kind = typeof input.kind === "string" && input.kind ? input.kind : undefined;
      const memberId = user?.userId || null;
      // #4970 — 잠긴 연결 스킬은 DB 행(켜짐·대상·개인 설정)과 무관하게 이 게이트웨이 판(매니지드/셀프호스트)으로 **항상** 내려간다.
      const { productChoices } = await import("../../apps/product-choices.js");
      const [choices,rows] = await Promise.all([productChoices(),listEnabledAssets(harness, kind, memberId)]);
      const assets = withLockedAssets(rows, { harness, kind }).filter(a=>choices.asset(a.kind,a.id));
      return { assets: assets.map((a) => ({
        id: a.id, kind: a.kind, harness: a.harness, description: a.description,
        body: a.body, frontmatter: a.frontmatter, content_hash: a.content_hash, paired_hook_id: a.paired_hook_id,
        //  판 번호 — 구성원 컴퓨터가 받은 판을 사람 말로 적을 수 있게 매니페스트에 남긴다. 잠긴 연결 스킬은 DB 행이 아니라 판이 없다.
        version: "version" in a ? a.version : null,
        //  함께 설치할 파일이 있다(#7117). 내용은 판이 바뀐 컴퓨터만 org_runner_asset_files 로 받는다.
        ...("file_count" in a && a.file_count ? { file_count: a.file_count } : {}),
      })) };
    },
    false, { harness: z.string().optional(), kind: z.string().optional() }),   // #1403 — types.ts input 규약
  restRead("org_runner_asset_files", "팀 스킬과 함께 설치할 파일(세션훅)",
    "세션훅이 판이 바뀐 스킬의 딸린 파일을 받는다. 그 구성원에게 배포되는 스킬만 내준다.",
    [{ method: "GET", paths: ["/api/ui/org/runner/asset-files"], parse: (req) => ({ id: req.query?.id }) }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const id = assertAssetId(input.id), { productChoices } = await import("../../apps/product-choices.js");
      const [choices, rows] = await Promise.all([productChoices(), listEnabledAssets(undefined, "skill", user?.userId || null)]);
      const a = rows.find((x) => x.id === id && choices.asset(x.kind, x.id));
      if (!a) throw new HttpError(404, "받을 수 있는 스킬이 아닙니다");
      return { id, content_hash: a.content_hash, files: (await listAssetFiles([id])).get(id) ?? [] };
    }, false, { id: z.string() }),

  // ── per-member 개인 오버라이드 (#699) — 관리자 일괄 조회·변경(runtime). 유효성=정책(enabled+target_members) 위 오버라이드. ──
  //  관리자는 대량 배포를 target_members(자산/훅 편집)로, 개별 예외/멤버 opt-in-out 은 아래 오버라이드로. 멤버 본인은 me/asset-pref.
  restRuntime("org_asset_prefs", "스킬·훅 개인 오버라이드 목록",
    "스킬·서브에이전트·커맨드·훅의 멤버별 개인 오버라이드(on/off) 전체 — 관리탭 일괄 조회용. target_kind/ref_id/member_id 로 필터.",
    [{ method: "GET", paths: ["/api/ui/org/asset-prefs"],
      parse: (req) => ({ target_kind: req.query.target_kind, ref_id: req.query.ref_id, member_id: req.query.member_id }) }],
    async (input: Record<string, unknown>) => {
      const filter: { target_kind?: AssetPrefKind; ref_id?: string; member_id?: string } = {};
      if (typeof input.target_kind === "string" && input.target_kind) filter.target_kind = assertPrefKind(input.target_kind);
      if (typeof input.ref_id === "string" && input.ref_id) filter.ref_id = input.ref_id.trim();
      if (typeof input.member_id === "string" && input.member_id) filter.member_id = input.member_id.trim().toLowerCase();
      return { prefs: await listAssetPrefs(filter) };
    }, {
      target_kind: z.enum(["harness_asset", "org_hook"]).optional().describe("대상 종류로 필터"),
      ref_id: z.string().optional().describe("자산/훅 id 로 필터"),
      member_id: z.string().optional().describe("멤버 id 로 필터"),
    }),
  restRuntime("org_asset_pref_set", "스킬·훅 개인 오버라이드 설정",
    "특정 멤버의 스킬/훅 개인 오버라이드를 설정(state=true=강제 on/false=강제 off)하거나 해제(clear=true=관리자 정책 기본값 복귀)한다.",
    [{ method: "POST", paths: ["/api/ui/org/asset-pref"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const targetKind = assertPrefKind(input.target_kind);
      const refId = targetKind === "org_hook" ? assertHookId(input.ref_id) : assertAssetId(input.ref_id);
      if (targetKind === "harness_asset" && isLockedSkill(refId)) throw new HttpError(409, lockedSkillMessage(refId));
      const memberId = slug(input.member_id, "member_id");
      if (input.clear === true) { await clearAssetPref(targetKind, refId, memberId, wctx(user, ctx)); return { ok: true, cleared: true }; }
      const pref = await setAssetPref(targetKind, refId, memberId, Boolean(input.state), wctx(user, ctx));
      return { pref };
    }, {
      target_kind: z.enum(["harness_asset", "org_hook"]).describe("오버라이드 대상 종류"),
      ref_id: z.string().describe("대상 자산/훅 id"),
      member_id: z.string().describe("오버라이드를 적용할 멤버 id"),
      state: z.boolean().optional().describe("true=강제 on, false=강제 off (clear=true 면 무시)"),
      clear: z.boolean().optional().describe("true=오버라이드 해제(관리자 정책 기본값으로 복귀)"),
    }),
  // 관리탭 [대상 구성원] 표(#860) — 자산/훅 1건 × 전 구성원의 정책 기본값·오버라이드·실효를 한 번에.
  //  실효는 **서버가** asset-visibility SoT 로 계산해 내려준다. 웹(web/tsconfig rootDir='.')이 src/ 를 import 못 해
  //  프론트가 규칙을 복제하면 그 파일이 금지한 4번째 구현이 되기 때문 — me_assets_get 과 같은 처방.
  //  ⚠ me_assets_get 은 enabled 자산만 다뤄 enabled:true 를 상수로 넘기지만, 여기는 비활성 자산도 보여주므로 실제 값을 넘긴다
  //   (그래야 '활성=끔 → 전원 미적용, 예외도 못 이김'이 표에 그대로 나온다).
  restRuntime("org_asset_members", "자산 구성원별 상태",
    "자산/훅 1건의 구성원별 상태 — 정책 기본값(byDefault) · 개인 오버라이드(override: true=강제 on/false=강제 off/null=없음) · 실효(effective=이 구성원이 실제로 받는가). 하네스 자산이면 policy.version(현재 판)과, 관리자 · 하네스 설정을 고치는 사람에게만 delivered[]: 그 구성원 컴퓨터마다 마지막 관측의 받은 판(version·status=current|older|unknown|shadowed, shadowed 는 같은 자리의 구성원 파일이 라이블리 판을 가림). 받은 판은 구성원 컴퓨터의 보고라 준수 증빙으로 쓰지 않는다. 관리탭 '대상 구성원' 표용.",
    [{ method: "GET", paths: ["/api/ui/org/asset-members"],
      parse: (req) => ({ target_kind: req.query.target_kind, ref_id: req.query.ref_id }) }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const targetKind = assertPrefKind(input.target_kind);
      const refId = targetKind === "org_hook" ? assertHookId(input.ref_id) : assertAssetId(input.ref_id);
      const item = targetKind === "org_hook" ? await getOrgHook(refId) : await getOrgHarnessAsset(refId);
      if (!item) throw new HttpError(404, "대상 스킬/훅이 없습니다");
      const targetMembers = item.target_members ?? null;
      const prefBy = new Map((await listAssetPrefs({ target_kind: targetKind, ref_id: refId })).map((p) => [p.member_id, p.state]));
      //  #3872 — 화면 요약 «구성원 N명» 은 사람만 센다(store/members.ts 잣대). 표 자체는 모든 행을 싣는다(예외 설정은 행 단위다).
      const persons = await workspacePersonIds({ managed: managedMode() });
      //  받은 판 — 하네스 자산만(훅은 파일로 깔리지 않는다).
      const asset = targetKind === "harness_asset" ? (item as Awaited<ReturnType<typeof getOrgHarnessAsset>>) : null;
      //  delivered 는 구성원 컴퓨터 이름(host)·마지막 관측 시각을 싣는다 — 종전엔 본인(me_harness_get)에게만 보이던 것이다.
      //   이 조회는 하네스 설정 «보기»(구성원 역할의 바탕)로도 열리므로, 남의 컴퓨터는 관리자 · 하네스 설정을 고치는 사람에게만 싣는다.
      const showDelivery = !!asset && (isAdmin(user) || permits(user, "runtime", { perm: "harness", level: "write" }));
      const [observations, marks] = asset && showDelivery
        ? await Promise.all([listAssetObservations(refId, asset.kind), listAssetVersionMarks(refId)])
        : [new Map(), []];
      const latest = asset ? { version: asset.version, content_hash: asset.content_hash } : null;
      const assetRules = await listHarnessRules({ kind: (asset ? asset.kind : "hook") as RuleAssetKind, id: refId });
      const teams = assetRules.some((r) => r.subject_kind === "team") ? await teamsByMember() : new Map<string, string[]>();
      const members = (await listMembers()).map((m) => {
        const rule = assetRules.length ? resolveRule(assetRules, { member: m.id, teams: teams.get(m.id) ?? [] }) : null;
        const override = prefBy.has(m.id) ? prefBy.get(m.id)! : null;
        // 가시성 정책(SoT)과 **비활성 구성원**은 직교한다 — asset-visibility 는 정책 레이어만 모델링하고 멤버 상태는 모른다.
        //  비활성 멤버는 인증 자체가 막혀(store.verifyDbToken: 멤버 비활성 → 토큰 무효, auth/sessions: 세션 무효)
        //  정책상 대상이어도 **아무것도 못 받는다**. effective 는 '실제로 받는가'라는 질문이므로 둘을 AND 해야
        //  화면이 거짓말하지 않는다(정책만 보면 퇴사자가 '적용 중'으로 뜬다). SoT 규칙 재구현이 아니라 직교한 전제의 AND.
        const visible = effectiveVisible({ enabled: item.enabled, targetMembers, memberId: m.id, override, rule });
        return {
          id: m.id, kind: m.kind, display_name: m.display_name, state: m.state,
          is_person: persons.has(m.id),
          byDefault: effectiveVisible({ enabled: true, targetMembers, memberId: m.id, override: null, rule }),
          ...(rule ? { rule } : {}),
          override,
          effective: m.state === "active" && visible,
          ...(asset && latest && showDelivery ? { delivered: deliveriesOf(asset, observations.get(m.id) ?? {}, latest, marks) } : {}),
        };
      });
      return {
        policy: { enabled: item.enabled, target_members: targetMembers, harness: item.harness, rules: assetRules.map(({ subject_kind, subject_id, rule, note }) => ({ subject_kind, subject_id, rule, note })),
          ...(latest ? { version: latest.version, content_hash: latest.content_hash } : {}) },
        members,
      };
    }, {
      target_kind: z.enum(["harness_asset", "org_hook"]).describe("대상 종류"),
      ref_id: z.string().describe("대상 스킬/훅 id"),
    }),
  restRuntime("org_asset_prefs_clear", "자산 오버라이드 일괄 해제",
    "자산/훅 1건의 구성원 오버라이드를 전부 제거해 전원이 관리자 정책(enabled+target_members)을 따르게 한다 — 관리탭 '전체 기본값 복귀'. 정책 자체는 안 건드린다.",
    [{ method: "POST", paths: ["/api/ui/org/asset-prefs/clear"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const targetKind = assertPrefKind(input.target_kind);
      const refId = targetKind === "org_hook" ? assertHookId(input.ref_id) : assertAssetId(input.ref_id);
      return { ok: true, cleared: await clearAssetPrefs(targetKind, refId, wctx(user, ctx)) };
    }, {
      target_kind: z.enum(["harness_asset", "org_hook"]).describe("대상 종류"),
      ref_id: z.string().describe("대상 스킬/훅 id"),
    }),
];
