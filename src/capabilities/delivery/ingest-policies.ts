// delivery ▸ ingest-policies — 인입 허용선 정책(#638/#783)의 도구. 만들어진 지식을 auto · confirm · drop 으로 보내는 밸브다.
import { z } from "zod";
import type { LivelyUser } from "../../context.js";
import { ingestObservability, listIngestPolicies, removeIngestPolicy, upsertIngestPolicy } from "../../org/store.js";
import { canManageWorkspace } from "../principal.js";
import { HttpError } from "../rest-util.js";
import type { Capability } from "../types.js";
import { actorOf, restRead, restWork } from "./shared.js";

export const ingestPolicyCapabilities: Capability[] = [
  // ── 인입 허용선 정책 (#638, #783) — 지식이 라이브에 박히기 전 게이트. 오너가 관리탭에서 조절(디폴트 auto=현행 무변). ──
  //  #783: 축에 작성자(ai/human)·하네스·page-type 이 추가되고, 액션이 [신규(action)]·[수정(action_update)] 2축이 됐다.
  // 목록은 **인증만**, 편집은 admin(#1419). 이 화면이 [맥락 관리 ▸ 증류]로 오면서 전 구성원에게 보이는
  //  자리가 됐다 — 조회까지 admin 이면 비-admin 은 403 카드만 보고 "왜 내 지식이 검토 대기에 걸렸나"를
  //  화면에서 알 수 없다(대기열 자체는 이미 WIKI 탭에서 memory 권한으로 본다).
  //  ⚠ 편집은 풀지 않는다: 누구나 '전역 auto 통과' 규칙을 넣을 수 있으면 검토 게이트(#638·#783)가
  //   무력화되고, 파괴 반경이 조직 단위다(팀 단위인 증류기·분류기와 다른 점). canEdit 을 함께 준다.
  restRead("org_ingest_policy_list", "인입 허용선 정책 목록",
    "인입 허용선 정책 규칙 목록 — priority 내림차순. 규칙 0개면 디폴트 auto(현행 무변). " +
    "조회·저장·삭제 모두 구성원(응답의 canEdit 이 그 판정).",
    [{ method: "GET", paths: ["/api/ui/org/ingest-policy"], parse: () => ({}) }],
    async (_input: unknown, user: LivelyUser) => ({
      policies: await listIngestPolicies(),
      canEdit: canManageWorkspace(user),
    }), true),
  restWork("org_ingest_policy_upsert", "인입 허용선 정책 저장",
    "인입 정책 규칙 저장(id 있으면 수정 · preset 키가 있으면 그 프리셋 행을 갱신 · 둘 다 없으면 신규). " +
    "match_*(카테고리·시스템·채널·provenance·민감라벨·작성자(ai|human)·하네스·page-type)는 빈값=any. " +
    "action=auto|confirm|drop(신규 저장) · action_update=auto|review|stage|drop(기존 지식 수정). " +
    "여러 규칙 매치 시 축별 가장 보수적(신규 drop>confirm>auto · 수정 drop>stage>review>auto). is_exception=true 면 그 규칙이 확정(carve-out).",
    [{ method: "POST", paths: ["/api/ui/org/ingest-policy"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const nStr = (v: unknown): string | null | undefined => v === undefined ? undefined : (v === null || v === "" ? null : String(v));
      const policy = await upsertIngestPolicy({
        id: input.id === undefined ? undefined : Number(input.id),
        enabled: input.enabled === undefined ? undefined : Boolean(input.enabled),
        match_category: nStr(input.match_category),
        match_system: nStr(input.match_system),
        match_channel: nStr(input.match_channel),
        match_provenance: nStr(input.match_provenance),
        match_sensitive: nStr(input.match_sensitive),
        match_actor_kind: nStr(input.match_actor_kind),
        match_agent: nStr(input.match_agent),
        match_type: nStr(input.match_type),
        action: input.action === undefined ? undefined : String(input.action),
        action_update: input.action_update === undefined ? undefined : String(input.action_update),
        is_exception: input.is_exception === undefined ? undefined : Boolean(input.is_exception),
        preset: nStr(input.preset),
        priority: input.priority === undefined ? undefined : Number(input.priority),
        note: input.note === undefined ? undefined : (input.note === null || input.note === "" ? null : String(input.note)),
      }, actorOf(user), "web");
      return { policy };
    }, {
      id: z.number().optional(),
      enabled: z.boolean().optional(),
      match_category: z.string().nullable().optional(),
      match_system: z.string().nullable().optional(),
      match_channel: z.string().nullable().optional(),
      match_provenance: z.string().nullable().optional(),
      match_sensitive: z.string().nullable().optional(),
      match_actor_kind: z.enum(["ai", "human"]).nullable().optional(),
      match_agent: z.string().nullable().optional(),
      match_type: z.string().nullable().optional(),
      action: z.enum(["auto", "confirm", "drop"]).optional(),
      action_update: z.enum(["auto", "review", "stage", "drop"]).optional(),
      is_exception: z.boolean().optional(),
      preset: z.string().nullable().optional(),
      priority: z.number().optional(),
      note: z.string().nullable().optional(),
    }),
  restWork("org_ingest_policy_remove", "인입 허용선 정책 삭제",
    "인입 정책 규칙 1개 삭제(id).",
    [{ method: "POST", paths: ["/api/ui/org/ingest-policy/remove"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const id = Number(input.id);
      if (!Number.isFinite(id) || id <= 0) throw new HttpError(400, "id 필요");
      await removeIngestPolicy(id, actorOf(user), "web");
      return { ok: true };
    }, {
      id: z.number().int().positive().describe("삭제할 인입 정책 규칙 id(org_ingest_policy_list 로 조회)"),
    }),
  restWork("org_ingest_observability", "인입 게이트 관측",
    "자동 인입 게이트 집계(기간 일수) — mirror auto·pending 생성·승인·반려·현재 대기. 검토 대시(파일럿 1순위 지표: 오너가 어디까지 자동 허용하나).",
    [{ method: "GET", paths: ["/api/ui/org/ingest-observability"], parse: (req) => ({ days: req.query?.days ? Number(req.query.days) : 30 }) }],
    async (input: Record<string, unknown>) => await ingestObservability(Number(input.days) || 30), {
      days: z.number().int().positive().optional().describe("집계 기간(일, 기본 30)"),
    }),
];
