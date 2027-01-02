// org_member — 구성원 CRUD + jsonb 부속(온보딩 보고·하네스 관측 스냅샷·머신 별명·로컬 토글 지시)
//  + person/person_identity 동기화. (#1313 R18) 구 org/store.ts 에서 verbatim 분리.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { IDENTITY_GLOBAL_DEFAULT_EXPR, TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { audit } from "./audit.js";
import { DEFAULT_MEMBER_SCOPES } from "../../auth/scopes.js";
import { teamAccessSql } from "./team-access-sql.js";
import { isRole, sanitizeGrants, sanitizeTeamAccess, type TeamAccess, grantsToLegacyScopes, mergeGrants, ROLE_GRANTS, type Role, type Grants, DEFAULT_MEMBER_ROLE } from "../../auth/permissions.js";
import { logger } from "../../log.js";
import {
  parseScopePref, defaultScopePref, applyLocalScopeChange as applyScopeChange, defaultOrgRecordScope,
  type LocalScopePreference, type LocalScopePreferences, type LocalScopeChange, type OrgRecordScope,
} from "./record-scope.js";

// ── 멤버 비활성 전이 훅(#1780 v2 §7-1, 설계 R2-O8) ──────────────────────────────
//  active → 비active(inactive·삭제) 전이는 **그 사람 이름으로 도는 것**(앱 동의·앱 세션·자격 리스)을 거둬야 한다.
//  이 저장소는 terminal/apps 를 몰라야 하므로(순환) registry.onTaskDone 선례의 단일 슬롯 콜백으로 둔다 —
//  apps/member-deactivation.ts 가 부팅 스텝에서 건다. 콜백 실패는 삼키고 경고만(멤버 상태 변경 자체는 성공해야 한다).
export type MemberDeactivatedReason = "inactive" | "removed";
type MemberDeactivatedHandler = (memberId: string, reason: MemberDeactivatedReason, actor: string | null) => Promise<void>;
let deactivatedHandler: MemberDeactivatedHandler | null = null;
export function onMemberDeactivated(cb: MemberDeactivatedHandler | null): void { deactivatedHandler = cb; }

/** 순수 판정 — 'active' 에서 벗어나는 전이만 true(inactive→inactive 재저장·inactive→삭제는 이미 거둬졌으므로 false). */
export function isMemberDeactivation(beforeState: string | null | undefined, afterState: string | null | undefined): boolean {
  return beforeState === "active" && afterState !== "active";
}

async function fireMemberDeactivated(memberId: string, reason: MemberDeactivatedReason, actor: string | null): Promise<void> {
  if (!deactivatedHandler) return;
  try { await deactivatedHandler(memberId, reason, actor); }
  catch (err) { logger.warn({ err, member: memberId, reason }, "member deactivation hook failed (state change kept)"); }
}

export interface MemberIdentity {
  system: string;
  external_id: string;
  email?: string;
  instance?: string;
  display_name?: string;
}
export interface OrgMember {
  id: string;
  kind: "human" | "agent" | "system";
  display_name: string | null;
  nickname: string | null; // 표시 이름과 별개의 닉네임(#762). 활동 로그 등 캐주얼 표기용. null/''=display_name 폴백.
  use_nickname: boolean;     // 「이 닉네임을 내 이름으로 사용」(#1813) — 켜면 이름을 보이는 자리 전부에서 nickname 이 이긴다.
  email: string | null;
  identities: MemberIdentity[];
  body_md: string;
  avatar: string | null; // 프로필 이미지 data URL(셀프 업로드). null=이니셜+색상 자동생성.
  avatar_char: string | null; // 이미지 없을 때 쓸 커스텀 글자(1~3자). null=이름 이니셜 자동.
  avatar_color: string | null; // 이미지 없을 때 쓸 커스텀 배경색(#rrggbb). null=id 해시색 자동.
  state: "active" | "inactive";
  scopes: string[]; // 권한(발급 토큰의 scope). 역할이 있는 구성원이면 새 권한을 옛 이름으로 비춘 사본이다(판정은 role · grants 로).
  /** 역할(#5799) — null 이면 옛 구성원(scopes 로 판정). */
  role: Role | null;
  /** 역할 위에 개별로 얹은 권한. 역할이 없으면 뜻이 없다(늘 빈 객체). */
  grants: Grants;
  /** 소속 팀이 주는 권한(#5799) — 역할을 받은 구성원에게만 실린다(옛 구성원은 빈 배열). 유효 권한 = 역할 ∪ grants ∪ 이것(auth/permissions.ts memberGrants). */
  team_access?: TeamAccess[];
  sort: number;
  version: number;
  updated_at: string | null;
  updated_by: string | null;
}

// ── org_member ──
function mapMember(row: Record<string, unknown>): OrgMember {
  return {
    id: row.id as string,
    kind: row.kind as OrgMember["kind"],
    display_name: (row.display_name as string) ?? null,
    nickname: (row.nickname as string) ?? null,
    use_nickname: row.use_nickname === true,
    email: (row.email as string) ?? null,
    identities: (row.identities as MemberIdentity[]) ?? [],
    body_md: (row.body_md as string) ?? "",
    avatar: (row.avatar as string) ?? null,
    avatar_char: (row.avatar_char as string) ?? null,
    avatar_color: (row.avatar_color as string) ?? null,
    state: row.state as OrgMember["state"],
    scopes: Array.isArray(row.scopes) ? (row.scopes as string[]) : [],
    role: isRole(row.role) ? row.role : null,
    grants: isRole(row.role) ? sanitizeGrants(row.grants) : {},
    team_access: isRole(row.role) ? sanitizeTeamAccess(row.team_access) : [],
    sort: (row.sort as number) ?? 0,
    version: (row.version as number) ?? 1,
    updated_at: (row.updated_at as string) ?? null,
    updated_by: (row.updated_by as string) ?? null,
  };
}

//  role · grants 는 칸 이름으로 고르지 않고 행에서 꺼낸다 — 롤 창에 칸이 아직 없어도 이 조회가 깨지지 않게(없으면 NULL = 옛 구성원).
//   그래서 이 목록은 **별칭 없는 `FROM org_member`** 에서만 쓴다.
const MEMBER_COLS = "id, kind, display_name, nickname, use_nickname, email, identities, body_md, avatar, avatar_char, avatar_color, state, scopes, sort, version, updated_at, updated_by, to_jsonb(org_member) -> 'role' AS role, to_jsonb(org_member) -> 'grants' AS grants" + `, ${teamAccessSql("org_member.id")} AS team_access`;

export async function listMembers(): Promise<OrgMember[]> {
  const r = await itemsPool.query(`SELECT ${MEMBER_COLS} FROM org_member ORDER BY sort, id`);
  return r.rows.map(mapMember);
}

/** Removed members may still have home directories. Include them when checking whether a home is unambiguous. */
export async function otherMemberHomeIds(current: string): Promise<string[]> {
  const r = await itemsPool.query<{ id: string }>(
    `SELECT id FROM org_member WHERE id <> $1
     UNION SELECT entity_key FROM org_content_audit
     WHERE entity='org_member' AND op='delete' AND entity_key IS NOT NULL`, [current]);
  return r.rows.map(row => row.id);
}

/**
 * «이 워크스페이스를 자기 계정으로 쓰는 사람» (#3872) — **사람 수를 세는 모든 자리의 잣대**다: 처음 설정 팀 소개와 합류 판정 폴백
 *  (delivery/welcome.ts `joining`), 조직 셋업 체크리스트 «구성원»(delivery/onboarding.ts), 명부 응답의 사람 표식(`is_person`).
 *
 *  ⚠ `listMembers().length` 로 세면 안 된다. org_member 에는 «이 워크스페이스의 동료» 가 아닌 행이 함께 산다:
 *   · 커넥터가 미러한 외부 사람(클릭업 담당자·슬랙 사용자) — lively-46e3 실측(2026-09-12) 활성 사람 91행 중 88행
 *   · 매니지드 프로비저닝이 **모든 테넌트에** 심는 플랫폼 운영 계정(`admin` / ops@lvly.io) — identities 가 비어 있고
 *     로컬 로그인 자격(member_credential)만 있다. 2026-09-13 부터 계정 서버가 이 행을 종류 system 으로 심는다(#1631 — lively-46e3 에서
 *     kind=system 확인, 9/14). 옛 테넌트가 전부 다시 심겼는지는 재지 않았다 — 종류만 믿지 않는 이유다.
 *   · 세션 호스트 같은 system 행(kind 로 걸러진다)
 *  그냥 세면 혼자 쓰는 개인 워크스페이스가 «구성원 2명 팀» 이 되어, 처음 설정 첫 화면과 리브 1턴이 «이미 있는 팀에
 *  합류했다 · 팀에 쌓인 지식 3건은 당신이 쓴 게 아니다» 라고 말한다(2026-09-13 실측 — 원준님 개인 워크스페이스 온보딩).
 *
 *  잣대는 «어떤 계정으로 들어오는 사람인가» 다:
 *   · 매니지드 — CP 계정으로 들어온다 = identities 의 `lvly_account`(프로비저닝이 심는다, delivery/managed-cp.ts).
 *     member_credential 은 여기서 **세지 않는다** — 운영 계정이 바로 그걸로 들어오기 때문이다.
 *   · 셀프호스트 — 로컬 로그인 자격(`member_credential`).
 *   · SSO(`oidc`)는 양쪽 다 사람이다.
 *
 *  2026-09-14 전면 점검(원준 — «사람수 카운트하는 모든 로직에서 쟤는 사람 아니니까 빠지게»): 이 잣대를 안 쓰고 사람을 세던 자리가
 *   넷 더 있었다 — 체크리스트 «구성원»(종류 무관 전 행), 관리 ▸ 구성원 «총 N명», 스킬·훅 «대상 구성원» 요약, 셀프호스트 박스 구성원 창
 *   (kind 만 봐서 미러된 사람 행까지). 그래서 조건을 한 벌로 두고 세는 함수와 표식 함수가 같이 쓴다
 *   (org/store/people-count-single-source.test.ts 가 다른 자리의 행 세기를 막는다).
 *  조건 안의 `$1` 은 managed 다.
 */
const WORKSPACE_PERSON_SQL = `m.kind='human'
        AND (EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.identities)='array' THEN m.identities ELSE '[]'::jsonb END) e
                      WHERE e->>'system' IN ('lvly_account','oidc'))
             OR ($1::boolean = false AND EXISTS (SELECT 1 FROM member_credential c WHERE c.member_id = m.id)))`;

export interface WorkspacePeopleOpts {
  managed: boolean;
  /** 이 사람은 빼고 센다 — 처음 설정 팀 소개는 **먼저 들어와 있는 사람**을 말한다(보는 사람까지 세면 혼자 있던 워크스페이스가 «구성원 2명»). */
  except?: string | null;
  /** 폐기되지 않은 접속 토큰이 있는 사람만 — 체크리스트 «접속 토큰 보유». 조건은 memberHasActiveToken(store/tokens.ts)과 같다. */
  withActiveToken?: boolean;
}

/** 활성 사람 수(위 잣대). */
export async function countWorkspacePeople(opts: WorkspacePeopleOpts): Promise<number> {
  const r = await itemsPool.query(
    `SELECT count(*)::int AS n FROM org_member m
      WHERE ${WORKSPACE_PERSON_SQL} AND m.state='active'
        AND ($2::text IS NULL OR m.id <> $2::text)
        AND ($3::boolean = false OR EXISTS (SELECT 1 FROM auth_token t WHERE t.member_id = m.id AND t.revoked_at IS NULL))`,
    [opts.managed, opts.except ?? null, opts.withActiveToken === true]);
  return Number((r.rows[0] as { n?: number } | undefined)?.n ?? 0);
}

/** 사람인 구성원 id(위 잣대) — **상태는 따지지 않는다**(비활성 사람도 사람이다. 세는 쪽이 active 를 고른다). 명부 응답의 `is_person` 재료. */
export async function workspacePersonIds(opts: { managed: boolean }): Promise<Set<string>> {
  const r = await itemsPool.query(`SELECT m.id FROM org_member m WHERE ${WORKSPACE_PERSON_SQL}`, [opts.managed]);
  return new Set(r.rows.map((x) => String((x as { id: unknown }).id)));
}

/** 관리자인 사람(활성 · 사람 행 · scopes 에 admin) — #4667 앱 책임자가 «관리자» 로 넘어올 때 알릴 사람들. */
export async function listActiveAdminIds(): Promise<string[]> {
  const r = await itemsPool.query(`SELECT id FROM org_member WHERE state='active' AND kind='human' AND scopes ? 'admin' ORDER BY sort, id`);
  return r.rows.map((x) => String((x as { id: unknown }).id));
}

export async function getMember(id: string): Promise<OrgMember | null> {
  //  ★ 지금 맥락으로 못박는다(#1879) — 접기가 남긴 짝이 있으면 tenant 없는 조회는 **아무 행이나**
  //   돌려준다. 상수(primary)로 박으면 매니지드에서 RLS 가 걸러 0행이 된다(실측) — 그래서 맥락식이다.
  //  ★ 단 맥락 행이 없으면 신원 전역 자리(IDENTITY_GLOBAL_DEFAULT_EXPR)를 본다. 셀프호스트 다중 워크스페이스는 org_member 를
  //   그 자리에 못박으므로(db/tenant-column.ts IDENTITY_GLOBAL_TABLES), 맥락식만으로는 둘째 워크스페이스 맥락에서 **모든 사람이
  //   null** 이 된다 — 그러면 그 맥락에서 배차한 위탁은 의뢰자가 비활성으로 읽혀 setup-token 리스 없이 뜬다(node/task-scheduler.ts leaseEnvFor).
  //   맥락 행을 먼저 고르므로 맥락 행이 있으면 맥락식과 같은 행이고, 매니지드는 RLS 가 전역 자리 행을 걸러 맥락식과 같다.
  //   ⚠ 맥락 행 우선을 뒤집지 마라 — 정책 걸린 표에서 소유자 접속이 RLS 를 건너뛰면 남의 테넌트 행을 고르게 된다.
  //   회귀 넷: src/org/store/get-member-tenant.pg-test.mjs.
  const r = await itemsPool.query(
    `SELECT ${MEMBER_COLS} FROM org_member WHERE id=$1
        AND tenant_id IN (${TENANT_DEFAULT_EXPR}, ${IDENTITY_GLOBAL_DEFAULT_EXPR})
      ORDER BY (tenant_id = ${TENANT_DEFAULT_EXPR}) DESC LIMIT 1`, [id]);
  return r.rows[0] ? mapMember(r.rows[0]) : null;
}

// ── 구성원 온보딩(#846/850) — **보고된** 상태만 담는다 ──────────────────────────────
//  자동 판정되는 것(MCP 호출 이력·자격 등록·레포 연결)은 여기 없다 — computeMemberOnboarding 이 조회
//  시점에 라이브 계산한다. 이 컬럼엔 서버가 **볼 수 없는 것**(그 사람 노트북의 로컬 이관 완료 — AI 스킬이
//  보고)과 사용자의 **의도적 오버라이드**(웹 ⋯ 메뉴)만 들어간다. 상태를 두 곳에 두면 반드시 어긋난다.
//  OrgMember 타입엔 넣지 않는다 — listMembers/admin 응답에 실릴 이유가 없다.
export interface ReportedStep { state: "done" | "skipped"; at: string; by: "ai" | "self"; note?: string }

export async function getMemberOnboarding(id: string): Promise<Record<string, ReportedStep>> {
  const r = await itemsPool.query(`SELECT onboarding FROM org_member WHERE id=$1`, [id]);
  const v = r.rows[0]?.onboarding as unknown;
  return (v && typeof v === "object" && !Array.isArray(v)) ? v as Record<string, ReportedStep> : {};
}

// 한 스텝만 갱신(다른 스텝 보존). patch=null 이면 그 키를 **삭제** = '다시 열기'(자동 판정으로 복귀).
//  jsonb_set 은 상위 키가 없으면 no-op 이라 shallow merge(`||`)를 쓴다.
export async function setMemberOnboardingStep(
  id: string, step: string, patch: ReportedStep | null,
): Promise<Record<string, ReportedStep>> {
  const r = patch
    ? await dataStores.identity(itemsPool).query(
      `UPDATE org_member SET onboarding = COALESCE(onboarding,'{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb)
         WHERE id=$1 RETURNING onboarding`, [id, step, JSON.stringify(patch)])
    : await dataStores.identity(itemsPool).query(
      `UPDATE org_member SET onboarding = COALESCE(onboarding,'{}'::jsonb) - $2::text
         WHERE id=$1 RETURNING onboarding`, [id, step]);
  if (!r.rows[0]) throw new Error("구성원 정보를 찾을 수 없습니다");
  return (r.rows[0].onboarding ?? {}) as Record<string, ReportedStep>;
}

// ── 리브 프로필(#1631) — **리브가 이 사람에 대해 아는 것**이 사는 자리 ──────────────
//  리브의 기억은 대화가 아니라 여기 있다(세션은 교체 가능하다는 기획 불변식). 그래서 담는 것은
//  서버가 **볼 수 없는 것**뿐이다 — 온보딩·파이프라인·하네스 인벤토리는 각자 자기 자리에서 라이브
//  계산되므로 여기 복제하면 두 개의 진실이 생긴다(#850 이 온보딩에서 이미 내린 결론).
export interface LivWork { asis?: string; tobe?: string; at?: string; by?: "ai" | "self" }
/**
 * `work.asis` 는 «무대 · 직무» 를 이 구분자로 이어 붙인 **한 줄**이다(처음 설정이 만든다).
 *  ⚠ 붙이는 곳(welcome.ts)과 되가르는 곳(org/liv/second-turn-sweep.ts — 묶음 시드의 직무 폴백)이
 *   서로 다른 파일이라, 한쪽만 구분자를 바꾸면 컴파일은 통과하고 **조용히 어긋난다**. 그래서 한 자리에 둔다.
 */
export const WORK_ASIS_SEP = " · ";
/** 처음 설정의 결과. 무엇을 만들었는지까지 남긴다 — "왜 이 서랍이 있죠?" 에 답할 유일한 근거다. */
//  session_id(#1631) — 처음 설정 직후 열린 **리브 세션**. 다시 반영해도 세션을 또 열지 않는 근거(멱등)이자 화면이 그리로 보내는 좌표.
//  distill_at / distill_gave_up_at / distill_note — 2턴(증류 지시)을 그 세션에 넣었나·포기했나·왜(second-turn-sweep). 둘 다 없으면 대기 중.
//   넣은 것과 받은 것은 다르다 — distill_sent 가 남아 있으면 넣었지만 아직 받지 않았다.
export interface LivWelcome {
  done_at: string; drawers?: string[]; first_order?: string | null; session_id?: string | null;
  /** 이 워크스페이스를 무엇에 쓰는가(company|solo|study, #1631). **자리** 축이라 워크스페이스 칸에 산다 —
   *  사람 축(직무)은 계정 층 `work` 에 그대로 있다. 둘을 한 칸에 두면 워크스페이스 둘을 만든 사람에게
   *  뒤가 앞을 덮는다(#2265 가 고친 바로 그 사고). */
  stage?: string | null;
  distill_at?: string | null; distill_gave_up_at?: string | null; distill_note?: string | null;
  /** 넣은 증류 지시를 리브가 받았는지 아직 모르는 동안의 실행 번호와 대기열 번호(#6933). 결말이 나면 비운다. 없으면 확인할 것이 없다. */
  distill_sent?: { run?: string | null; outbox?: number | null } | null;
  /** 세션이 사라져 **다시 연** 시각(#1631). 딱 한 번만 다시 연다 — 이 값이 있으면 다음엔 포기한다. */
  distill_reopened_at?: string | null;
  /**
   * 리브 1턴의 갈래(#4213 T13). 비었으면 종전(#1631 «보고만 하는 1턴»)이다.
   *  · connect — 설치자의 «처음 연결» 대화(Claude 커넥터로 목록·처음 수집). 2턴은 리브가 처음 수집 끝을 찍거나(collect_done_at)
   *    상한이 지난 뒤에 나간다 — 대화 도중에 증류 지시가 끼어들지 않게(second-turn.ts).
   *  · join — 합류자의 «빠진 앱 연결» 대화. 2턴이 없다(팀의 서랍·정리 규칙을 합류자가 바꾸지 않는다).
   *  · files — (#5060) 처음 설정에서 파일을 올리고 외부 앱 연결은 [나중에 할게요] 한 사람. 열린 리브 세션이 없으므로(session_id 없음)
   *    올리기가 끝나면 2턴 스윕이 리브 세션을 **새로 열어** 증류 지시를 첫 지시로 넣는다(second-turn.ts decideSecondTurn).
   */
  flow?: "connect" | "join" | "files" | null;
  /** 리브가 «처음 연결·처음 수집을 끝냈다» 를 찍은 시각(me_liv_profile_set collect_done) — connect 갈래의 2턴 신호. */
  collect_done_at?: string | null;
  /** (#5060) 처음 설정에서 파일 올리기를 시작한 시각. 있고 upload_done_at 이 없으면 2턴은 올리기가 끝나길 기다린다(상한까지). */
  upload_started_at?: string | null;
  /** (#5060) 그 올리기가 끝난 시각 — 화면의 백그라운드 올리기가 다 비면 찍는다(me_liv_profile_set upload_done). */
  upload_done_at?: string | null;
  /** 처음 설정을 끝낼 때 로그인돼 있던 AI(하네스 key) — 2턴 스윕이 리브 세션을 새로 열 때 그 자리에서 로그인을 못 재도 이 AI 로 연다
   *  (org/liv/session.ts resolveLivHarness). 없으면 지금 로그인한 것만 본다. */
  harnesses?: string[] | null;
  /** (#5058) 처음 설정을 [연결할게요]로 끝낸 시각 — 이어지는 리브 대화를 처음 설정의 일부로 지키는 근거(first-run.ts onboardingLockSession). */
  connect_at?: string | null;
}

/**
 * (#1631) 2턴 대기 중인 사람 — 리브 세션(session_id)은 열렸는데 증류 지시를 아직 안 넣었거나 받았는지 모르고, 포기도 안 한 구성원.
 *  신원 전역 표라 테넌트 컨텍스트 없이 **모든 워크스페이스를 한 번에** 훑는다(스윕이 워크스페이스마다 돌지 않는다).
 *
 * ⚠ welcome 은 #2265 이후 **워크스페이스 칸**(by_workspace)에 산다. 옛 최상위 자리도 아직 남아 있을 수
 *  있으므로(승계 전) 둘을 합쳐 본다 — 한쪽만 보면 그 사람들에게 2턴이 영영 안 간다.
 *  돌려주는 `workspace_id` 는 호출부가 **그 테넌트 컨텍스트 안에서** 표식을 찍는 데 쓴다(안 그러면 멱등이 깨져 반복 발사).
 *  (#4213 T13) 합류자의 리브 세션(welcome.flow='join')은 2턴이 없다 — 후보에서 뺀다. 판정(decideSecondTurn)도 건너뛰지만,
 *   여기서 안 빼면 영영 안 쏠 행이 done_at 순 LIMIT 앞자리를 차지해 뒤에 온 진짜 후보가 밀려난다.
 *  (#5060) 파일 갈래(welcome.flow='files')는 세션이 아직 없어도 후보다 — 올리기가 끝나면 스윕이 리브 세션을 새로 연다.
 *   파일을 올린 «처음 연결» 갈래도 — 연결 대화가 끝내 안 묶이면(유예 뒤) 같은 길로 간다(second-turn.ts opensFreshSession).
 */
export async function listLivSecondTurnCandidates(): Promise<Array<{ id: string; display_name: string | null; welcome: LivWelcome; workspace_id: string | null }>> {
  const r = await itemsPool.query(
    `WITH cand AS (
       SELECT id, display_name, NULL::text AS ws, liv_profile->'welcome' AS welcome
         FROM org_member WHERE state='active' AND kind='human' AND liv_profile ? 'welcome'
       UNION ALL
       SELECT m.id, m.display_name, e.key AS ws, e.value->'welcome' AS welcome
         FROM org_member m,
              LATERAL jsonb_each(COALESCE(m.liv_profile->'by_workspace', '{}'::jsonb)) e
        WHERE m.state='active' AND m.kind='human' AND e.value ? 'welcome'
     )
     SELECT id, display_name, ws, welcome FROM cand
      WHERE (welcome->>'session_id' IS NOT NULL OR welcome->>'flow' = 'files'
             OR (welcome->>'flow' = 'connect' AND welcome->>'upload_started_at' IS NOT NULL))
        AND (welcome->>'distill_at' IS NULL OR jsonb_typeof(welcome->'distill_sent') = 'object')
        AND welcome->>'distill_gave_up_at' IS NULL
        AND COALESCE(welcome->>'flow', '') <> 'join'
      ORDER BY welcome->>'done_at' ASC LIMIT 200`);
  return r.rows.map((x) => ({
    id: String(x.id), display_name: (x.display_name as string | null) ?? null,
    welcome: x.welcome as LivWelcome, workspace_id: (x.ws as string | null) ?? null,
  }));
}
/**
 * 처음 설정을 **하다 만 자리**(#2207). 끝난 결과(LivWelcome)와 별개다 — 이건 아직 안 끝난 사람의 자리표다.
 *
 * 왜 서버에 두나: 종전엔 진행 상태가 브라우저 sessionStorage(`lively-ob-v2`) 하나였다. sessionStorage 는
 *  **탭을 닫으면 사라진다** — 온보딩을 하다 창을 닫고 app.lvly.io 로 다시 들어오면 이름부터 다시 물었고,
 *  거기까지 답한 것(무대·직무·고른 AI·자료함 갈래)은 아무 데도 안 남았다. 답을 받아 놓고 잃는 것은
 *  이름·업무를 그 자리에서 저장하기로 한 결정(#1813)과 같은 이유로 고쳐야 하는 결함이다.
 *
 * `state` 는 **화면이 쥔 상태 그대로**(불투명)다. 서버는 해석하지 않는다 — 장면이 늘고 줄 때마다
 *  서버 스키마를 따라 고치게 만들면 그 순간부터 두 벌이 어긋난다. 서버가 아는 것은 두 가지뿐:
 *  «어느 장면에서 멈췄나»(scene — 되돌아갈 자리)와 «언제»(at). 나머지는 화면이 읽고 화면이 쓴다.
 */
export interface LivWelcomeProgress {
  /** 마지막으로 저장된 시각(ISO). */
  at: string;
  /** 멈춘 장면 key(화면의 SCENES/CHAT_STEPS key). 되돌아갈 자리. */
  scene: string;
  /** 화면이 쥔 진행 상태 그대로 — 서버는 해석하지 않는다. */
  state: Record<string, unknown>;
}
/** 합류 사실(#1631) — `via` 는 계정 서버의 joined_via, `existing_account` 는 «초대 전부터 계정이 있었나»(account_existed). */
export interface LivJoin { via: "creator" | "invite"; existing_account: boolean; at: string }
export interface LivDecision { at: string; what: string; why?: string; by?: string }
/** 사람이 "그건 안 할게요"라고 한 것. `key` 는 카드 key(예: `org.embeddings`). */
export interface LivDeclined { at: string; key: string; why?: string }
/**
 * 사람이 고른 답 — **통계의 원재료**.
 *
 * `key` 가 축이고 `choices` 가 값이라, 워크스페이스 전체에서 SQL 한 줄로 집계된다
 * (예: 어떤 소스를 쓰는 사람이 몇 %인가 · 커넥터 없는 소스로 무엇을 적어내나).
 */
export interface LivAnswer {
  at: string;
  key: string;
  choices: string[];
  /** '그 외'로 적어낸 자유입력. **여기 쌓이는 것이 곧 다음에 만들 커넥터 후보다.** */
  other?: string;
  question?: string;
  /**
   * 누가 기록했나 — `self`(사람이 버튼을 눌렀다) · `liv`(사람이 채팅으로 답한 걸 리브가 옮겨 적었다).
   *
   * ⚠ 왜 나눠야 하나: 리브가 옮겨 적는 걸 허용하지 않으면 **채팅으로 답한 사람의 답이 통째로 유실된다**
   *  (실측: 카톡·네이버밴드를 쓴다고 말했는데 버튼을 안 눌러 통계에 한 줄도 안 남았다). 그렇다고 섞어
   *  버리면 리브가 잘못 옮긴 것과 사람이 직접 고른 것을 구분할 수 없다 — 그래서 표시해 두고 따로 센다.
   */
  by?: "self" | "liv";
}

/**
 * 리브 세션 좌표(#4032) — 리브 탭이 붙는 **진짜 세션**(org/liv/session.ts). 대화 본문은 담지 않는다 —
 *  본문은 그 세션의 대화 파일이 정본이다. 세션이 복원되면 새 id 가 되는데, 좌표는 복원 이정표(superseded_by)를
 *  따라가 읽으므로 여기 옛 id 가 남아 있어도 길을 잃지 않는다.
 *  ⚠ 워크스페이스 층이다(WORKSPACE_SCOPED_KEYS) — 세션은 워크스페이스마다 따로 산다.
 */
export interface LivSessionRef {
  id: string;
  /** 이 좌표를 적은 시각(ISO). */
  at: string;
}

export interface LivProfile {
  work?: LivWork; decisions?: LivDecision[]; declined?: LivDeclined[];
  /** 처음 설정(#/welcome)을 끝낸 시각. 종전엔 브라우저 localStorage 표식이라 기기를 바꾸면 온보딩이 다시 떴다(#1813). */
  welcome?: LivWelcome | null;
  /** 처음 설정을 **하다 만 자리**(#2207). 끝나면 지운다(끝난 사실은 위 welcome·onboarded_at 이 말한다). */
  welcome_progress?: LivWelcomeProgress | null;
  /** 처음 설정(#/welcome)을 끝낸 시각(#2039). **브라우저가 아니라 여기가 정본** — 기기를 바꿔도 다시 안 뜬다. */
  onboarded_at?: string | null;
  /**
   * 처음 설정으로 **자동으로 보낸** 시각(#2171). onboarded_at 과 다른 사실이다 —
   *  저건 «끝냈다», 이건 «보여는 줬다». 자동 진입은 이 표식으로 **평생 한 번**만 한다.
   *  종전엔 완주(onboarded_at)만이 유일한 탈출구라, 중간에 나간 사람은 앱을 열 때마다 다시 끌려갔다.
   */
  welcome_shown_at?: string | null;
  /**
   * 사람이 스스로 [나중에 할게요] 로 처음 설정을 **미룬** 시각(#2232). 있으면 하다 만 자리가 있어도 자동으로
   *  끌고 가지 않는다(홈 + «이어서 하기»). 다시 이어서 답을 하나라도 더 하면(진행 저장) 지운다 — 미룸은
   *  '지금은 말고'지 '영영 말고'가 아니다.
   */
  welcome_deferred_at?: string | null;
  /** (#6207) 홈의 «처음 설정이 끝나지 않았어요» 카드를 [닫기] 로 닫은 시각. 끝냈다는 뜻이 아니다 — 카드만 다시 안 뜨고
   *  자동 진입도 하지 않는다. 처음 설정은 [가져오기] 에서 이어 할 수 있다. 워크스페이스마다 따로다. */
  welcome_card_hidden_at?: string | null;
  /** (#5060) 처음 설정을 **데스크톱 앱 안에서** 마지막으로 연 시각. 브라우저에서 [앱 받기]를 누른 사람의 탭이 이 값을 보고
   *  «앱에서 이어 하고 있어요» 로 접힌다(같은 처음 설정을 두 곳에서 하지 않게). 마지막 시각이 뜻이 있다(매번 갱신). */
  desktop_seen_at?: string | null;
  /** #5598 — «누가 무엇을 보나요» 첫 안내를 확인했다(웹 카드 · 설치 승인 직후). 처음 시각을 지킨다 — 이 값이 있으면 다시 자동으로 뜨지 않는다. */
  share_guide_seen_at?: string | null;
  /** #5598 — 처음 설정 인사 장면의 안내 카드를 끝까지 넘겼다 = 셸에 돌아오면 온보딩 영상(기초)을 창으로 한 번 띄울 차례. 처음 시각을 지킨다.
   *  이 값이 없는 사람(이 변경 전부터 쓰던 구성원)에게는 영상이 자동으로 뜨지 않는다. */
  welcome_film_due_at?: string | null;
  /** #5598 — 그 영상 창을 띄웠다. 처음 시각을 지킨다 — 있으면 다시 자동으로 뜨지 않는다. */
  welcome_film_seen_at?: string | null;
  /** #6066 — 처음 설정의 소개 카드(라이블리가 무엇이고 왜 연결하나, 6장)를 끝까지 넘겼다. 처음 시각을 지킨다 — 있으면 다시 자동으로 뜨지 않는다. */
  intro_seen_at?: string | null;
  /** #6152 — 소개 카드를 어디까지 봤나(0부터의 장 번호). 웹의 앱 받기에서 보다 앱으로 넘어가면 앱이 그 장부터 잇는다. 마지막 값으로 덮는다. */
  intro_step?: number | null;
  /**
   * 이 워크스페이스에 **어떻게 들어왔나**(#1631, 원준 결정 2026-09-13) — 처음 설정의 갈래(주인 / 초대로 들어온 사람)와
   *  «터미널 → 내 컴퓨터 / 앱 받기» 장면을 보일지의 재료. 매니지드에선 계정 서버만 아는 사실이라, 처음 설정 현황(폴링 자리)이
   *  매번 묻지 않도록 **첫 성공 값만** 여기 남기고 다음부터는 이 값을 쓴다(delivery/welcome.ts resolveJoinFact).
   *  ⚠ welcome 안에 넣지 않는다 — 완료 반영이 welcome 을 통째로 덮는다(그 순간 합류 사실이 사라진다).
   *  ⚠ 워크스페이스 층이다 — 같은 사람도 A 는 만들었고 B 에는 초대로 들어왔다.
   */
  join?: LivJoin | null;
  /** (옛 자리 — 쓰지 않는다) 대기 중인 요청 한 칸. 요청은 세션 요청 표(org_session_ask — src/asks/store.ts)로 옮겼다(#5713). 옛 행에 값이 남아 있을 수 있어 이름만 둔다. */
  secret_ask?: unknown;
  /** 사람이 고른 답들. 뒤에 쌓인다. */
  answers?: LivAnswer[];
  /**
   * 리브 세션(#4032). 레일 [리브] · 처음 설정 [연결할게요] · [가져오기] [연결 도와줘]가 모두 이 세션으로 간다(#4970 «리브 = 세션 하나» —
   *  me_liv_open). 없으면 그 문의 첫 말이 새로 연다 — 옛 처음 설정 킥오프가 연 세션(welcome.session_id)이 폴백이다.
   */
  liv_session?: LivSessionRef | null;
  /** (#5999) 연결 도우미 — 가져오기가 앱 연결을 맡기는 이 사람의 세션. 워크스페이스마다 따로 산다(WORKSPACE_SCOPED_KEYS). */
  connect_helper?: ConnectHelperRef | null;
}

/**
 * (#5999 · 2026-12-12 상민 «연결 하나당 세션 하나씩 뜨기보다 연결 돕는 에이전트 하나») 연결 도우미의 자리.
 *  id — 지금 맡기는 세션 · node — 그 세션이 도는 컴퓨터('' = 중앙) · ids — 지금 것과 지난 것(최근 CONNECT_HELPER_KEEP 개).
 *  도우미 세션이 멈추면 가져오기가 새로 열지만(connect-run.ts), 사람에게는 같은 도우미다 — 세션 목록이 ids 에 «도우미» 표시를 달아
 *  사이드바에서 빼고(가져오기 창이 그 창이다), 게이트웨이가 다시 떠도 이 자리로 이어 맡긴다.
 */
export interface ConnectHelperRef { id: string; node: string; at: string; ids: string[] }

const LIV_LIST_CAP = 50; // 결정·거절 이력 상한 — 오래된 것부터 버린다(프로필은 로그가 아니다)

/**
 * 처음 설정을 하다 만 자리를 남긴다(null = 지운다 — 끝났거나 처음부터 다시 하기로 했을 때) (#2207).
 *
 * ⚠ 읽고-쓰기라 같은 사람이 두 탭에서 온보딩을 하면 뒤가 앞을 덮는다. 그게 맞다 — **마지막으로 만진
 *  화면이 그 사람의 지금**이고, 두 진행을 합칠 방법도 뜻도 없다(반쯤 A, 반쯤 B 인 답은 답이 아니다).
 */
export async function setLivWelcomeProgress(id: string, progress: LivWelcomeProgress | null): Promise<LivProfile> {
  const cur = await getLivProfile(id);
  const next: LivProfile = { ...cur, welcome_progress: progress };
  //  ⚠ #2232 — 여기서 미룸(welcome_deferred_at)을 지우면 안 된다(한 번 그렇게 썼다가 실측으로 잡았다).
  //   [나중에 할게요] 는 «미룸 표식 POST» 와 «나가면서 밀리는 진행 flush» 를 거의 동시에 보내는데, 순서가
  //   뒤집히면 방금 찍은 미룸이 그 자리에서 지워져 다음 입장에 또 끌려간다. 미룸을 푸는 자리는 **사람이
  //   처음 설정 화면을 다시 연 순간**이다(web/v2/welcome-state.ts clearWelcomeDeferred) — 그건 나가기보다
  //   한참 앞서 일어나므로 경합이 없다.
  return await writeLivProfile(id, next as unknown as Record<string, unknown>);
}

/** 리브 세션 좌표를 이 워크스페이스 층에 적는다(null = 지운다, #4032). */
export async function setLivSession(id: string, ref: LivSessionRef | null): Promise<LivProfile> {
  return await writeLivProfile(id, { liv_session: ref });
}

/** (#5999) 연결 도우미 자리를 이 워크스페이스 층에 적는다(null = 지운다). */
export async function setConnectHelper(id: string, ref: ConnectHelperRef | null): Promise<LivProfile> {
  return await writeLivProfile(id, { connect_helper: ref });
}

/**
 * 고른 답을 남긴다(질문을 닫는 일은 세션 요청이 한다 — capabilities/session-ask.ts submit).
 *
 * ⚠ **같은 key 는 갈아끼운다.** 다시 물어 다시 답했으면 최신 하나만 의미가 있고,
 *  두 줄이 남으면 집계가 사람 수보다 커진다(통계가 틀어지는 가장 흔한 경로).
 */
export async function appendLivAnswer(id: string, answer: LivAnswer): Promise<LivProfile> {
  const cur = await getLivProfile(id);
  const { mergeAnswer } = await import("../delivery/liv-secret.js");
  const next: LivProfile = { ...cur, answers: mergeAnswer(cur.answers ?? [], answer, LIV_LIST_CAP) as LivAnswer[] };
  return await writeLivProfile(id, next as unknown as Record<string, unknown>);
}

/**
 * 워크스페이스 전체 답변 집계 — **개선점을 찾는 자리**.
 *
 * 특히 `other`(목록에 없어 직접 적어낸 것)가 중요하다: 거기 쌓이는 이름이 **다음에 만들 커넥터 후보**다.
 * 사람 이름은 내보내지 않는다(누가 답했는지가 아니라 무엇이 몇 번인지가 알고 싶은 것이다).
 */
export async function livAnswerStats(): Promise<Array<{
  key: string; question: string | null; responders: number; by_self: number; by_liv: number;
  choices: Array<{ id: string; n: number }>; others: Array<{ text: string; n: number }>;
}>> {
  const r = await itemsPool.query<{ liv_profile: LivProfile }>(
    `SELECT liv_profile FROM org_member WHERE liv_profile ? 'answers'`);
  const { foldAnswerStats } = await import("../delivery/liv-secret.js");
  return foldAnswerStats(r.rows.map((row) => row.liv_profile?.answers ?? []));
}

// ── 리브 프로필의 층 가르기(#2265) — 계정 축과 워크스페이스 축을 한 컬럼 안에서 나눈다.
//  ⚠ **별도 모듈로 빼지 않는다.** members.ts 는 노드 에이전트 번들에 이미 실려 있어서, 여기서 새 파일을
//   import 하면 그 잎이 번들에 따라 들어가 경계 부채가 늘어난다(scripts/node-agent-bundle-boundary.test.mjs
//   가 상한으로 막는다). 순수 함수라 여기 있어도 테스트에 지장이 없다.
//
//  ── 문제 ──
//  `org_member` 는 IDENTITY_GLOBAL 표라(db/tenant-column.ts) `liv_profile` 이 **계정당 한 벌**이다.
//  그런데 그 안의 상당수는 워크스페이스마다 달라야 하는 사실이다(서랍·첫 지시·리브 세션 좌표·설정 결정).
//  그래서 워크스페이스 두 곳에서 온보딩하면 **뒤가 앞을 덮는다**
//  (실측: 한 계정으로 여러 워크스페이스를 시딩했더니 그 계정의 결정 이력 27건이 사라졌다).
//
//  ── 왜 새 표를 안 만드나 ──
//  같은 컬럼 안에서 층만 가르면 마이그레이션이 필요 없고 되돌리기도 쉽다. RLS·백업·복구 표면도 안 늘어난다.
//  옛 데이터는 **옮기지 않는다** — 읽을 때 워크스페이스 자리가 비어 있으면 옛 최상위 값으로 폴백하므로,
//  기존 사용자는 자기 첫 워크스페이스에서 종전과 똑같이 보인다. 쓸 때부터 새 자리에 넣는다.

/** 워크스페이스마다 달라야 하는 키 — 이 표가 이 변경의 전부다.
 *  `join`(#1631) — 이 워크스페이스에 만든 사람으로 왔나 초대로 왔나. 워크스페이스마다 다르다.
 *  `liv_session`(#4032) — 리브 세션. 세션은 워크스페이스마다 따로 산다. */
export const WORKSPACE_SCOPED_KEYS = ["welcome", "welcome_progress", "onboarded_at", "decisions", "join", "liv_session", "connect_helper", "welcome_card_hidden_at"] as const;
export type WorkspaceScopedKey = (typeof WORKSPACE_SCOPED_KEYS)[number];

/** 워크스페이스 층이 사는 자리. */
export const BY_WORKSPACE = "by_workspace";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * 저장된 프로필에서 **이 워크스페이스가 보는 한 벌**을 만든다(순수).
 *
 * 계정 층은 그대로 얹고, 워크스페이스 층은 `by_workspace[wsId]` 에서 가져온다.
 * 그 자리가 없으면 **옛 최상위 값으로 폴백**한다(하위호환) — 단, 워크스페이스 id 가 없을 때(단일 테넌트)도 같다.
 *
 * ⚠ 폴백은 **옛 최상위**만 본다. 다른 워크스페이스의 값을 빌려 오지 않는다 — 그게 이 결함의 본체다.
 */
export function viewForWorkspace(profile: Rec | null | undefined, workspaceId: string | null | undefined): Rec {
  const p = isRec(profile) ? profile : {};
  const ws = String(workspaceId ?? "").trim();
  const out: Rec = {};
  // ① 계정 층 — by_workspace 와 워크스페이스 전용 키를 뺀 나머지 전부.
  for (const [k, v] of Object.entries(p)) {
    if (k === BY_WORKSPACE) continue;
    if ((WORKSPACE_SCOPED_KEYS as readonly string[]).includes(k)) continue;
    out[k] = v;
  }
  // ② 워크스페이스 층 — 새 자리가 있으면 그것, 없으면 옛 최상위(폴백).
  const box = isRec(p[BY_WORKSPACE]) ? (p[BY_WORKSPACE] as Rec) : {};
  const mine = ws && isRec(box[ws]) ? (box[ws] as Rec) : null;
  for (const k of WORKSPACE_SCOPED_KEYS) {
    if (mine && k in mine) out[k] = mine[k];
    else if (!mine && k in p) out[k] = p[k];    // 새 자리가 아예 없을 때만 옛 값을 쓴다
  }
  return out;
}

/**
 * 갱신할 조각을 층에 맞게 **꽂아 넣은 새 프로필**을 만든다(순수 — 원본을 안 바꾼다).
 *
 * 워크스페이스 전용 키는 `by_workspace[wsId]` 로, 나머지는 최상위로 간다.
 * 워크스페이스 id 가 없으면(단일 테넌트·컨텍스트 밖) 종전처럼 최상위에 쓴다 — 무회귀.
 */
export function mergeForWorkspace(profile: Rec | null | undefined, patch: Rec, workspaceId: string | null | undefined): Rec {
  const p: Rec = { ...(isRec(profile) ? profile : {}) };
  const ws = String(workspaceId ?? "").trim();
  if (!ws) return { ...p, ...patch };

  const box: Rec = isRec(p[BY_WORKSPACE]) ? { ...(p[BY_WORKSPACE] as Rec) } : {};
  const mine: Rec = isRec(box[ws]) ? { ...(box[ws] as Rec) } : {};
  //  새 자리를 처음 만들 때는 **옛 최상위 값을 밑에 깔아** 시작한다(그 워크스페이스가 첫 워크스페이스였을 수 있다).
  //  안 깔면 기존 사용자가 한 번 쓰는 순간 종전 값이 사라진 것처럼 보인다.
  const seeded = isRec(box[ws]) ? mine : Object.fromEntries(
    WORKSPACE_SCOPED_KEYS.filter((k) => k in p).map((k) => [k, p[k]]));

  const nextMine: Rec = { ...seeded };
  for (const [k, v] of Object.entries(patch)) {
    if ((WORKSPACE_SCOPED_KEYS as readonly string[]).includes(k)) nextMine[k] = v;
    else p[k] = v;
  }
  box[ws] = nextMine;
  p[BY_WORKSPACE] = box;
  //  승계가 끝났으면 **옛 최상위 자리를 비운다.** 남겨 두면 아직 칸이 없는 *다른* 워크스페이스가
  //  그 값을 폴백으로 상속해 «이미 온보딩했고 리브 세션도 있다»고 오인한다(그러면 2턴이 안 간다).
  //  폴백은 '아무 워크스페이스도 아직 쓴 적 없을 때' 한 번만 쓰이는 다리여야 한다.
  for (const k of WORKSPACE_SCOPED_KEYS) delete p[k];
  return p;
}

// ── 워크스페이스 층(#2265) ──────────────────────────────────────────────────
//  org_member 는 IDENTITY_GLOBAL 표라 liv_profile 이 계정당 한 벌인데, 그 안의 서랍·첫 지시·리브 세션
//  좌표·설정 결정은 **워크스페이스마다 달라야 한다**. 그래서 같은 컬럼 안에서 층을 가른다
//  (형태·폴백 규율은 org/liv/profile-scope.ts 머리말).
//
//  ⚠ **쓰기는 반드시 이 창구를 지난다.** 읽어 온 프로필은 '이 워크스페이스가 보는 뷰'라,
//   그걸 `{...cur}` 로 통째로 되쓰면 **다른 워크스페이스 칸이 통째로 날아간다.**
async function writeLivProfile(id: string, patch: Record<string, unknown>): Promise<LivProfile> {
  const { currentTenant } = await import("../tenant-context.js");
  const ws = currentTenant()?.id ?? null;
  const raw = await itemsPool.query(`SELECT liv_profile FROM org_member WHERE id=$1`, [id]);
  if (!raw.rows[0]) throw new Error("구성원 정보를 찾을 수 없습니다");
  const cur = (raw.rows[0].liv_profile ?? {}) as Record<string, unknown>;
  const next = mergeForWorkspace(cur, patch, ws);
  const r = await dataStores.identity(itemsPool).query(
    `UPDATE org_member SET liv_profile=$2::jsonb WHERE id=$1 RETURNING liv_profile`, [id, JSON.stringify(next)]);
  if (!r.rows[0]) throw new Error("구성원 정보를 찾을 수 없습니다");
  return viewForWorkspace((r.rows[0].liv_profile ?? {}) as Record<string, unknown>, ws) as LivProfile;
}

export async function getLivProfile(id: string): Promise<LivProfile> {
  const { currentTenant } = await import("../tenant-context.js");
  const r = await itemsPool.query(`SELECT liv_profile FROM org_member WHERE id=$1`, [id]);
  const v = r.rows[0]?.liv_profile as unknown;
  const raw = (v && typeof v === "object" && !Array.isArray(v)) ? v as Record<string, unknown> : {};
  return viewForWorkspace(raw, currentTenant()?.id ?? null) as LivProfile;
}

/** 합류 사실의 **첫 성공 값**을 이 워크스페이스 층에 남긴다(#1631). 다음 조회부터는 계정 서버에 다시 묻지 않는다. */
export async function setLivJoin(id: string, join: LivJoin): Promise<LivProfile> {
  const cur = await getLivProfile(id);
  const next: LivProfile = { ...cur, join };
  return await writeLivProfile(id, next as unknown as Record<string, unknown>);
}

/**
 * 이 사람이 **다른** 워크스페이스에서 처음 설정을 끝낸 적이 있나(순수, #1631) — 셀프호스트의 «초대 전부터 계정이 있었나» 재료.
 *  by_workspace 의 칸 중 지금 워크스페이스가 아닌 칸에 onboarded_at 이 있으면 true.
 *  ⚠ 옛 최상위 자리는 보지 않는다 — 그건 «아무 워크스페이스도 아직 안 쓴» 사람의 다리일 뿐 어느 워크스페이스 것인지 모른다(viewForWorkspace).
 */
export function hasOnboardedElsewhere(profile: unknown, workspaceId: string | null | undefined): boolean {
  const p = isRec(profile) ? profile : {};
  const box = isRec(p[BY_WORKSPACE]) ? (p[BY_WORKSPACE] as Rec) : {};
  const ws = String(workspaceId ?? "").trim();
  return Object.entries(box).some(([k, v]) => k !== ws && isRec(v) && !!v.onboarded_at);
}
export async function onboardedInOtherWorkspace(id: string, workspaceId: string | null | undefined): Promise<boolean> {
  const r = await itemsPool.query(`SELECT liv_profile FROM org_member WHERE id=$1`, [id]);
  return hasOnboardedElsewhere(r.rows[0]?.liv_profile, workspaceId);
}

/**
 * (#1631) **이 워크스페이스의 용도** — 처음 설정 1단(`welcome.stage`)에 **먼저** 답한 사람의 값. 아무도 안 답했으면 null.
 *
 * 용도는 «자리» 의 성질이라 워크스페이스당 한 벌이어야 한다. 그런데 `welcome.stage` 는 구성원마다 한 칸
 *  (`liv_profile.by_workspace[ws]`)에 살아서, 그대로 두면 먼저 답한 사람의 답이 나중에 들어온 사람에게 안 보인다.
 *  초대로 들어온 사람은 이 값을 **물려받는다**(원준 결정 2026-09-13) — 없을 때만 그 사람에게 묻는다.
 *
 * ⚠ 표를 새로 만들지 않는다 — 이미 저장된 칸을 가로로 읽을 뿐이라 마이그레이션·RLS 표면이 안 는다.
 * ⚠ 먼저 답한 사람 것을 쓴다(`done_at` 이 이른 순) — 나중 사람이 자리의 뜻을 바꿔 쓰지 못하게.
 * ⚠ 워크스페이스 축이 있으면 **그 칸만** 본다 — 칸이 없는 구성원의 옛 최상위 welcome 을 빌려 오면 다른 워크스페이스에서
 *  답한 용도가 새 워크스페이스로 새고, 먼저 답한 순이라 옛 값이 새 답을 계속 이긴다(격리 리뷰 2026-09-13).
 *  용도 질문(#909)은 워크스페이스 칸(#2265)보다 늦게 생겨서 칸만 봐도 잃는 답이 없다.
 */
export async function workspacePurposeStage(workspaceId: string | null | undefined): Promise<string | null> {
  const ws = String(workspaceId ?? "").trim();
  //  워크스페이스 축이 없는 배포(단일 테넌트·등록부 primary)는 최상위 자리만 본다 — 거기가 곧 그 워크스페이스다.
  const r = ws
    ? await itemsPool.query(
        `SELECT w FROM (
           SELECT e.value->'welcome' AS w
             FROM org_member m
             LEFT JOIN LATERAL jsonb_extract_path(COALESCE(m.liv_profile->'by_workspace', '{}'::jsonb), $1) e(value) ON TRUE
            WHERE m.state='active' AND m.kind='human'
         ) x
         WHERE w->>'stage' IS NOT NULL AND w->>'stage' <> ''
         ORDER BY w->>'done_at' ASC NULLS LAST
         LIMIT 1`, [ws])
    : await itemsPool.query(
        `SELECT liv_profile->'welcome' AS w FROM org_member
          WHERE state='active' AND kind='human' AND COALESCE(liv_profile->'welcome'->>'stage', '') <> ''
          ORDER BY liv_profile->'welcome'->>'done_at' ASC NULLS LAST LIMIT 1`);
  const w = r.rows[0]?.w as { stage?: string | null } | undefined;
  const stage = String(w?.stage ?? "").trim();
  return stage || null;
}

/**
 * 프로필을 **덧붙인다**(replace 아님).
 *
 * - `work` 는 주면 통째로 갈아끼운다(ASIS/TOBE 는 최신 하나만 의미가 있다).
 * - `decision`·`declined` 는 **뒤에 쌓는다**. 같은 key 의 거절이 이미 있으면 갱신한다 —
 *   두 번 거절했다고 두 줄이 남을 이유가 없고, 중복이 쌓이면 상한에 걸려 옛 결정이 밀려난다.
 */
/**
 * (순수, #4213 T13) 리브의 «처음 수집 끝» 표식(me_liv_profile_set {collect_done:true}) — 처음 찍힌 시각을 지킨다(두 번 찍어도 2턴 판정의
 *  근거가 밀리지 않게). 처음 설정을 끝낸 칸이 없으면 찍을 자리가 없다(그대로).
 *  ⚠ 이 파일 안에 둔다 — 이 모듈은 노드 에이전트 번들에 딸려 들어가 있어(부채), 새 모듈을 import 하면 번들 경계 가드가 막는다(CI 실측 2026-10-17).
 */
export function withCollectDone(welcome: LivWelcome | null | undefined, at: Date): LivWelcome | null {
  if (!welcome) return welcome ?? null;
  if (welcome.collect_done_at) return welcome;
  return { ...welcome, collect_done_at: at.toISOString() };
}

/**
 * (순수, #5060) 처음 설정의 «올리기 끝» 표식 — 처음 찍힌 시각을 지킨다. 올리기를 시작한 적이 없는 칸(upload_started_at 없음)에는 찍지 않는다
 *  (끝낼 올리기가 없다). withCollectDone 과 같은 이유로 이 파일 안에 둔다(노드 에이전트 번들 경계).
 */
export function withUploadDone(welcome: LivWelcome | null | undefined, at: Date): LivWelcome | null {
  if (!welcome) return welcome ?? null;
  if (!welcome.upload_started_at || welcome.upload_done_at) return welcome;
  return { ...welcome, upload_done_at: at.toISOString() };
}

export async function appendLivProfile(
  id: string, patch: { work?: LivWork; decision?: LivDecision; declined?: LivDeclined; welcome?: LivWelcome; onboarded?: boolean; welcomeSeen?: boolean; welcomeDeferred?: boolean; welcomeCardHidden?: boolean; collectDone?: boolean; uploadDone?: boolean; desktopSeen?: boolean; shareGuideSeen?: boolean; welcomeFilmDue?: boolean; welcomeFilmSeen?: boolean; introSeen?: boolean; introStep?: number },
): Promise<LivProfile> {
  const cur = await getLivProfile(id);
  const next: LivProfile = { ...cur };
  if (patch.work) next.work = { ...patch.work, at: patch.work.at ?? new Date().toISOString() };
  if (patch.welcome) next.welcome = patch.welcome;
  // #4213 T13 — 리브가 «처음 연결·처음 수집 끝» 을 찍는다(2턴 신호). 처음 설정을 끝낸 칸(welcome)이 있을 때만,
  //  처음 찍힌 시각을 지킨다(같은 표식을 두 번 찍어도 2턴 판정의 근거가 밀리지 않게). welcome 이 없으면 찍을 자리가 없다(무시).
  if (patch.collectDone && next.welcome) next.welcome = withCollectDone(next.welcome, new Date()) ?? next.welcome;
  // #5060 — 처음 설정에서 시작한 백그라운드 올리기가 끝났다(2턴이 기다리던 신호). 시작 표식이 있는 칸에만, 처음 시각을 지킨다.
  if (patch.uploadDone && next.welcome) next.welcome = withUploadDone(next.welcome, new Date()) ?? next.welcome;
  // #5060 — 처음 설정을 데스크톱 앱 안에서 열었다. 마지막 시각(브라우저 탭이 «[앱 받기] 를 누른 뒤에 앱이 열렸나» 를 잰다).
  if (patch.desktopSeen) next.desktop_seen_at = new Date().toISOString();
  // #5598 — «누가 무엇을 보나요» 첫 안내를 확인했다. 처음 시각을 지킨다(다시 봐도 «처음 본 때» 가 밀리지 않게).
  if (patch.shareGuideSeen && !cur.share_guide_seen_at) next.share_guide_seen_at = new Date().toISOString();
  // #5598 — 온보딩 영상(기초) 창: «띄울 차례» 와 «띄웠다». 둘 다 처음 시각을 지킨다.
  if (patch.welcomeFilmDue && !cur.welcome_film_due_at) next.welcome_film_due_at = new Date().toISOString();
  if (patch.welcomeFilmSeen && !cur.welcome_film_seen_at) next.welcome_film_seen_at = new Date().toISOString();
  // #6066 — 처음 설정의 소개 카드를 끝까지 넘겼다. 처음 시각을 지킨다.
  if (patch.introSeen && !cur.intro_seen_at) next.intro_seen_at = new Date().toISOString();
  // #6152 — 소개 카드를 어디까지 봤나. 마지막 값(앞으로 넘기든 뒤로 가든 지금 보는 장)이다.
  if (typeof patch.introStep === "number" && Number.isInteger(patch.introStep) && patch.introStep >= 0) next.intro_step = patch.introStep;
  // #2039 — 처음 설정을 끝냈다는 표식. 처음 찍힌 시각을 지킨다(다시 둘러봐도 '처음'이 뒤로 밀리지 않게).
  if (patch.onboarded && !cur.onboarded_at) next.onboarded_at = new Date().toISOString();
  // #2171 — 자동으로 처음 설정에 **보냈다**는 표식. 끝냈다는 뜻이 아니다(위와 별개 사실).
  //  처음 찍힌 시각을 지킨다 — 이 값이 곧 '자동 진입은 평생 한 번' 의 근거라 뒤로 밀리면 안 된다.
  if (patch.welcomeSeen && !cur.welcome_shown_at) next.welcome_shown_at = new Date().toISOString();
  // #2232 — [나중에 할게요]. true=미룸(매번 갱신 — 마지막으로 미룬 시각이 뜻이 있다) · false=미룸 해제(다시 열었다).
  if (patch.welcomeDeferred === true) next.welcome_deferred_at = new Date().toISOString();
  else if (patch.welcomeDeferred === false) delete next.welcome_deferred_at;
  // #6207 — 홈 카드를 [닫기] 로 닫았다. 처음 시각을 지킨다.
  if (patch.welcomeCardHidden && !cur.welcome_card_hidden_at) next.welcome_card_hidden_at = new Date().toISOString();
  if (patch.decision) next.decisions = [...(cur.decisions ?? []), patch.decision].slice(-LIV_LIST_CAP);
  if (patch.declined) {
    const rest = (cur.declined ?? []).filter((d) => d.key !== patch.declined!.key);
    next.declined = [...rest, patch.declined].slice(-LIV_LIST_CAP);
  }
  return await writeLivProfile(id, next as unknown as Record<string, unknown>);
}

// ── 로컬 하네스 관측 스냅샷(#891 온보딩 C) — 세션훅이 push, 웹이 라이블리 자산과 대조 ──
//  ⚠ 관측이지 보고가 아니다(onboarding 과 별 컬럼). **메타만**(id·kind·managed) — 스킬 본문·메모리는 절대 안 담는다.
//  ⚠ **머신별 맵**이다 — 한 멤버가 PC 여러 대(집·회사)를 쓰면 각각 다른 로컬 환경이다. machine_id(훅이
//   ~/.lively/machine-id 에 UUID 로 1회 생성)를 키로 각 머신 관측을 따로 보관 → 새 머신이 남의 관측을 안 덮는다.
//  hash = 라이블리가 심은 파일(managed)의 받은 판(content_hash). 이 필드가 없던 키트의 관측에는 없다.
export interface HarnessSnapshotAsset { id: string; kind: string; managed: boolean; hash?: string }
export type LocalSessionMode = "normal" | "readonly" | "incognito";
export interface HarnessSnapshot { at?: string; host?: string; harness?: string; default_mode?: LocalSessionMode; assets: HarnessSnapshotAsset[];
  /** 같은 컴퓨터의 다른 AI 도구가 마지막으로 알린 것(#7117). 보고는 도구마다 오는데 칸은 컴퓨터마다 하나라, 없으면 나중에 연 도구가 먼저 연 도구의 목록을 지운다. */
  seen?: Record<string, { at?: string; assets: HarnessSnapshotAsset[] }> }
export type HarnessSnapshots = Record<string, HarnessSnapshot>; // machine_id → 관측

export async function getHarnessSnapshots(id: string): Promise<HarnessSnapshots> {
  const r = await itemsPool.query(`SELECT harness_snapshot FROM org_member WHERE id=$1`, [id]);
  const v = r.rows[0]?.harness_snapshot as unknown;
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  // 각 키를 순회하되 **값이 {assets:[...]} 인 것만** 머신으로 취급 — 옛 단일 형태의 top-level 잔재
  //  (at/host/harness 문자열·assets 배열)는 값이 {assets} 아니라 자동으로 걸러진다(merge 로 공존해도 안전).
  const out: HarnessSnapshots = {};
  for (const [mid, snap] of Object.entries(v as Record<string, unknown>)) {
    if (snap && typeof snap === "object" && !Array.isArray(snap) && Array.isArray((snap as HarnessSnapshot).assets)) out[mid] = snap as HarnessSnapshot;
  }
  return out;
}

// 자산 하나에 대한 전 구성원의 머신별 관측 — 관리탭이 그 자산을 누가 어느 판으로 받았는지 볼 때 쓴다.
//  관측 전체를 읽지 않고 그 id·kind 항목만 뽑는다. 결과의 assets 에는 그 항목만 든다(관측이 없는 구성원은 빠진다).
export async function listAssetObservations(assetId: string, kind: string): Promise<Map<string, HarnessSnapshots>> {
  const r = await itemsPool.query(
    `SELECT m.id AS member_id, s.key AS machine_id, s.value->>'at' AS at, s.value->>'host' AS host, s.value->>'harness' AS harness, a AS asset
       FROM org_member m
       CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(m.harness_snapshot)='object' THEN m.harness_snapshot ELSE '{}'::jsonb END) s
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(s.value)='object' AND jsonb_typeof(s.value->'assets')='array' THEN s.value->'assets' ELSE '[]'::jsonb END) a
      WHERE a->>'id' = $1 AND a->>'kind' = $2`, [assetId, kind]);
  const out = new Map<string, HarnessSnapshots>();
  for (const row of r.rows) {
    const snaps = out.get(row.member_id) ?? {};
    snaps[row.machine_id] = { at: row.at ?? undefined, host: row.host ?? undefined, harness: row.harness ?? undefined, assets: [row.asset as HarnessSnapshotAsset] };
    out.set(row.member_id, snaps);
  }
  return out;
}

// 관측 보관 규칙 — 보고는 세션을 열 때마다 이 칸(jsonb 하나)을 **통째로 다시 쓴다**(TOAST · WAL 이 칸 크기만큼 매번 든다).
//  컨테이너 · 자동화 세션은 뜰 때마다 새 컴퓨터(machine_id)로 관측돼 한 사람에게 수백 대가 쌓였고, 받은 판(hash)이 실린 뒤로는
//  컴퓨터마다 관측이 거의 압축되지 않아 그 한 칸이 수 MB 가 됐다(컴퓨터 수백 대 × 자산 수십 개 — 세션마다 그만큼 다시 썼다.
//  크기는 harness-snapshot-retention.pg-test 의 K6 이 잰다).
//  그래서 보고를 저장할 때 오래된 컴퓨터를 덜어 낸다:
//   · HARNESS_MACHINE_KEEP_DAYS — 마지막 관측(at)이 이보다 오래된 컴퓨터는 지운다. 그 컴퓨터에서 세션을 다시 열면 다시 나타난다.
//   · HARNESS_MACHINE_KEEP_MAX — 남은 것 중 최근 관측 순으로 이만큼만 둔다(지금 보고한 컴퓨터 포함). 사람이 실제로 쓰는 컴퓨터는
//     손에 꼽고, 관리탭 받은 판 · «내 하네스» 도 최근 관측을 본다(관리탭은 최근 7일).
//   지금 보고한 컴퓨터는 늘 남긴다. 컴퓨터별 설정(별명 · 연결 기본값 · 기록 범위 · 로컬 끄기)은 다른 칸이라 지우지 않는다 —
//   그 컴퓨터가 돌아오면 같은 machine_id 로 그대로 이어진다. 이 칸은 보고할 때만 줄어든다(보고 안 하는 계정의 옛 관측은 그대로다).
export const HARNESS_MACHINE_KEEP_DAYS = 30;
export const HARNESS_MACHINE_KEEP_MAX = 50;

// 그 machine_id 키를 갱신하고(다른 머신 관측 보존) 보관 규칙으로 덜어 낸다 — **한 문장**으로 한다.
//  같은 계정의 보고가 동시에 오면 행 잠금에서 기다렸다가 먼저 끝난 쪽이 쓴 칸 위에서 다시 계산된다(READ COMMITTED 의 UPDATE 재평가) —
//  읽고 고쳐 쓰기를 둘로 나누면 서로 지운 키를 되살리거나 남의 새 관측을 지운다.
//  at 은 me_harness_report 가 서버 시계로 적는 ISO 문자열(toISOString)이라 글자 순서가 곧 시간 순서다 — timestamptz 로 바꾸지 않고
//   글자로 견준다(모양이 어긋난 옛 값 하나로 캐스트 오류가 나 보고 전체가 실패하지 않게). 그 모양이 아닌 키(at 없음 · 옛 단일 형태의
//   잔재 · 컴퓨터 관측이 아닌 값)는 관측 시각을 모르므로 지운다 — 읽는 쪽(getHarnessSnapshots · listAssetObservations)도 이미 거른다.
export async function setHarnessSnapshot(id: string, machineId: string, snap: HarnessSnapshot): Promise<void> {
  const cutoff = new Date(Date.now() - HARNESS_MACHINE_KEEP_DAYS * 86_400_000).toISOString();
  const r = await dataStores.identity(itemsPool).query(
    `UPDATE org_member SET harness_snapshot = (
         SELECT COALESCE(jsonb_object_agg(kept.key, kept.value), '{}'::jsonb)
           FROM (SELECT s.key, s.value
                   FROM jsonb_each(CASE WHEN jsonb_typeof(org_member.harness_snapshot) = 'object'
                                        THEN org_member.harness_snapshot ELSE '{}'::jsonb END) s
                  WHERE s.key <> $2::text
                    AND jsonb_typeof(s.value) = 'object'
                    AND jsonb_typeof(s.value->'assets') = 'array'
                    AND (s.value->>'at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?Z$'
                    AND (s.value->>'at') COLLATE "C" >= $4::text
                  ORDER BY (s.value->>'at') COLLATE "C" DESC, s.key COLLATE "C"
                  LIMIT $5::int) kept
       ) || jsonb_build_object($2::text, $3::jsonb || (
         SELECT CASE WHEN others = '{}'::jsonb THEN '{}'::jsonb ELSE jsonb_build_object('seen', others) END
           FROM (SELECT org_member.harness_snapshot -> $2::text AS was) w
           CROSS JOIN LATERAL (SELECT
             (CASE WHEN jsonb_typeof(was->'seen') = 'object' THEN was->'seen' ELSE '{}'::jsonb END
               || CASE WHEN jsonb_typeof(was->'assets') = 'array' AND was->>'harness' IS NOT NULL
                       THEN jsonb_build_object(was->>'harness', jsonb_build_object('at', was->'at', 'assets', was->'assets')) ELSE '{}'::jsonb END)
             - COALESCE($3::jsonb->>'harness', '') AS others) o))
       WHERE id=$1 RETURNING id`,
    [id, machineId, JSON.stringify(snap), cutoff, HARNESS_MACHINE_KEEP_MAX - 1]);
  if (!r.rows[0]) throw new Error("구성원 정보를 찾을 수 없습니다");
}

// 한 머신의 관측·토글지시를 통째로 제거(#893) — uninstall 싱크 + 웹 수동 '이 컴퓨터 지우기'.
//  ⚠ uninstall 시 ~/.lively/machine-id 가 지워져 재설치 때 새 UUID 가 생긴다 → 같은 host 가 중복으로 남는다.
//  그걸 정리하는 경로. harness_snapshot·harness_local_pref 양쪽에서 그 머신 키를 뺀다.
export async function removeHarnessMachine(id: string, machineId: string): Promise<void> {
  const r = await dataStores.identity(itemsPool).query(
    `UPDATE org_member
        SET harness_snapshot      = COALESCE(harness_snapshot,'{}'::jsonb)      - $2::text,
            harness_local_pref    = COALESCE(harness_local_pref,'{}'::jsonb)    - $2::text,
            local_mode_pref       = COALESCE(local_mode_pref,'{}'::jsonb)       - $2::text,
            local_scope_pref      = COALESCE(local_scope_pref,'{}'::jsonb)      - $2::text,
            harness_machine_alias = COALESCE(harness_machine_alias,'{}'::jsonb) - $2::text
      WHERE id=$1 RETURNING id`, [id, machineId]);
  if (!r.rows[0]) throw new Error("구성원 정보를 찾을 수 없습니다");
}

// ── 머신 별명(#893 후속) — 사용자가 각 PC 에 붙이는 이름. 관측(host)과 별개, 세션 report 가 안 덮는다. ──
export type HarnessMachineAlias = Record<string, string>; // machine_id → 별명

export async function getHarnessMachineAlias(id: string): Promise<HarnessMachineAlias> {
  const r = await itemsPool.query(`SELECT harness_machine_alias FROM org_member WHERE id=$1`, [id]);
  const v = r.rows[0]?.harness_machine_alias as unknown;
  return (v && typeof v === "object" && !Array.isArray(v)) ? v as HarnessMachineAlias : {};
}

// 별명 지정(비우면 키 삭제 = 별명 해제).
export async function setHarnessMachineAlias(id: string, machineId: string, alias: string): Promise<void> {
  const trimmed = alias.trim();
  const sql = trimmed
    ? `UPDATE org_member SET harness_machine_alias =
         COALESCE(harness_machine_alias,'{}'::jsonb) || jsonb_build_object($2::text, $3::text)
       WHERE id=$1 RETURNING id`
    : `UPDATE org_member SET harness_machine_alias =
         COALESCE(harness_machine_alias,'{}'::jsonb) - $2::text
       WHERE id=$1 RETURNING id`;
  const r = await dataStores.identity(itemsPool).query(sql, trimmed ? [id, machineId, trimmed] : [id, machineId]);
  if (!r.rows[0]) throw new Error("구성원 정보를 찾을 수 없습니다");
}

// ── 로컬 파일 토글 지시(#891 슬라이스 2) — 머신별. 세션훅이 자기 machine_id 지시를 pull 해 .disabled rename ──
//  라이블리 스킬 opt-out(me_asset_pref)과 다르다: 그건 멤버 단위(모든 머신 배포분), 이건 그 머신의 로컬 파일만.
export type HarnessLocalPref = Record<string, Record<string, boolean>>; // machine_id → { "<kind>:<id>": disabled }

export async function getHarnessLocalPref(id: string): Promise<HarnessLocalPref> {
  const r = await itemsPool.query(`SELECT harness_local_pref FROM org_member WHERE id=$1`, [id]);
  const v = r.rows[0]?.harness_local_pref as unknown;
  return (v && typeof v === "object" && !Array.isArray(v)) ? v as HarnessLocalPref : {};
}

// 한 머신의 한 자산 지시만 갱신(disabled=true) 또는 제거(false=다시 켜기 → 키 삭제).
export async function setHarnessLocalPref(id: string, machineId: string, assetKey: string, disabled: boolean): Promise<void> {
  const sql = disabled
    ? `UPDATE org_member SET harness_local_pref =
         jsonb_set(COALESCE(harness_local_pref,'{}'::jsonb), ARRAY[$2::text],
           COALESCE(harness_local_pref->$2::text,'{}'::jsonb) || jsonb_build_object($3::text, true), true)
       WHERE id=$1 RETURNING id`
    : `UPDATE org_member SET harness_local_pref =
         jsonb_set(COALESCE(harness_local_pref,'{}'::jsonb), ARRAY[$2::text],
           COALESCE(harness_local_pref->$2::text,'{}'::jsonb) - $3::text, true)
       WHERE id=$1 RETURNING id`;
  const r = await dataStores.identity(itemsPool).query(sql, [id, machineId, assetKey]);
  if (!r.rows[0]) throw new Error("구성원 정보를 찾을 수 없습니다");
}

// ── 로컬 세션 기본 연결 상태(#1869) — 머신별. 웹이 저장하고 `lively run` preflight 가 pull ──
//  세션훅으로 당기지 않는다: incognito 는 LIVELY_OFF 로 그 훅 자체가 멈추므로, 그 길에 두면 웹에서 다시 켤 수 없다.
export interface LocalModePreference { mode: LocalSessionMode; updated_at: string }
export type LocalModePreferences = Record<string, LocalModePreference>;

export async function getLocalModePreferences(id: string): Promise<LocalModePreferences> {
  const r = await itemsPool.query(`SELECT local_mode_pref FROM org_member WHERE id=$1`, [id]);
  const v = r.rows[0]?.local_mode_pref as unknown;
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: LocalModePreferences = {};
  for (const [machineId, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    if (row.mode !== "normal" && row.mode !== "readonly" && row.mode !== "incognito") continue;
    out[machineId] = { mode: row.mode, updated_at: typeof row.updated_at === "string" ? row.updated_at : "" };
  }
  return out;
}

export async function setLocalModePreference(id: string, machineId: string, mode: LocalSessionMode): Promise<LocalModePreference> {
  const pref = { mode, updated_at: new Date().toISOString() };
  const r = await dataStores.identity(itemsPool).query(
    `UPDATE org_member SET local_mode_pref =
       COALESCE(local_mode_pref,'{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb)
     WHERE id=$1 RETURNING id`, [id, machineId, JSON.stringify(pref)]);
  if (!r.rows[0]) throw new Error("구성원 정보를 찾을 수 없습니다");
  return pref;
}

// ── 기록 범위(#5016) — 구성원 컴퓨터별 오버라이드. 규칙(조직 값 · 유효 값 · 변경)은 ./record-scope.ts 한 곳이다 ──
//  세션 시작 훅(kit/hooks/session-preload.mjs)이 매 세션 이 머신의 **유효 값**(조직 값 위에 이 오버라이드)을 받아
//  ~/.lively/record-scope.json 에 굳히고, 훅·MCP 프록시가 그 사본으로 «이 폴더에서 켠 AI 에 라이블리를 붙일까» 를 정한다.
//  ⚠ local_mode_pref 와 달리 **훅이 당긴다** — 범위 밖 세션은 LIVELY_OFF 가 아니라 훅이 스스로 판정해 꺼지는 것이라,
//   설정을 받아 오는 시작 훅은 범위 밖에서도 돈다. 그래야 웹에서 새로 등록한 폴더가 그 폴더의 세션에 닿는다.
//  저장이 없는 머신은 오버라이드가 없는 것이다(조직 값 그대로) — 행을 미리 만들지 않는다.
export {
  DEFAULT_RECORD_SCOPE, MAX_WORK_ROOTS, MAX_WORK_ROOT_LEN, isWorkRootForm, applyLocalScopeChange, localScopeView,
} from "./record-scope.js";
export type {
  RecordScope, LocalScopePreference, LocalScopePreferences, LocalScopeChange, LocalScopeView, LocalScopeEntry, OrgRecordScope,
} from "./record-scope.js";

export async function getLocalScopePreferences(id: string): Promise<LocalScopePreferences> {
  const r = await itemsPool.query(`SELECT local_scope_pref FROM org_member WHERE id=$1`, [id]);
  const v = r.rows[0]?.local_scope_pref as unknown;
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: LocalScopePreferences = {};
  for (const [machineId, raw] of Object.entries(v as Record<string, unknown>)) {
    const p = parseScopePref(raw);
    if (p) out[machineId] = p;
  }
  return out;
}

/** 한 머신 값 — 저장이 없으면 빈 오버라이드(조직 값 그대로). */
export async function getLocalScopePreference(id: string, machineId: string): Promise<LocalScopePreference> {
  return (await getLocalScopePreferences(id))[machineId] ?? defaultScopePref();
}

/** 한 머신 값을 바꾼다. 웹·CLI 가 같은 머신을 거의 동시에 고쳐도 한쪽이 사라지지 않게 그 행을 잠그고 읽어 고친다.
 *  org 는 지금 조직 값 — 조직 줄을 빼면 «이 컴퓨터에서 끔» 으로 남긴다(record-scope.ts applyLocalScopeChange). */
export async function updateLocalScopePreference(id: string, machineId: string, change: LocalScopeChange,
  org: OrgRecordScope = defaultOrgRecordScope()): Promise<LocalScopePreference> {
  const client = await itemsPool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(`SELECT local_scope_pref->$2::text AS pref FROM org_member WHERE id=$1 FOR UPDATE`, [id, machineId]);
    if (!r.rows[0]) throw new Error("구성원 정보를 찾을 수 없습니다");
    const next = applyScopeChange(parseScopePref(r.rows[0].pref) ?? defaultScopePref(), change, org);
    await dataStores.identity(client).query(
      `UPDATE org_member SET local_scope_pref = COALESCE(local_scope_pref,'{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb) WHERE id=$1`,
      [id, machineId, JSON.stringify(next)]);
    await client.query("COMMIT");
    return next;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => { /* 연결이 이미 깨졌으면 롤백할 것도 없다 */ });
    throw e;
  } finally { client.release(); }
}

// 주어진 id 중 **실재하는 활성 구성원**만 골라낸다(#1313 R45) — 공개범위 대상(audience) 검증 공용.
//  오타 id 로 잠그면 아무도 못 여는 리스트/폴더가 되므로, 잠그기 전에 대상이 실재하는지 이걸로 확인한다.
export async function activeMemberIdsAmong(ids: string[]): Promise<string[]> {
  const r = await itemsPool.query<{ id: string }>(
    `SELECT id FROM org_member WHERE id = ANY($1::text[]) AND state='active'`, [ids]);
  return r.rows.map((row) => String(row.id));
}

// 이메일로 멤버 id 조회(대소문자 무시) — 이메일=로그인 키라 유일성 검증용. 없으면 null.
export async function memberIdByEmail(email: string): Promise<string | null> {
  const r = await itemsPool.query(
    `SELECT id FROM org_member WHERE email IS NOT NULL AND email <> '' AND lower(email)=lower($1) LIMIT 1`, [email]);
  return r.rows[0] ? (r.rows[0] as { id: string }).id : null;
}

export interface MemberInput {
  id: string;
  kind?: "human" | "agent" | "system";
  display_name?: string | null;
  nickname?: string | null; // undefined=보존, null/''=닉네임 지움(→display_name 폴백).
  use_nickname?: boolean;   // undefined=보존. 「이 닉네임을 내 이름으로 사용」(#1813).
  email?: string | null;
  identities?: MemberIdentity[];
  body_md?: string;
  avatar?: string | null; // 프로필 이미지 data URL. undefined=보존, null/''=이니셜로 되돌림.
  avatar_char?: string | null; // 커스텀 글자. undefined=보존, null/''=이니셜 자동으로 되돌림.
  avatar_color?: string | null; // 커스텀 배경색(#rrggbb). undefined=보존, null/''=해시색 자동으로 되돌림.
  state?: "active" | "inactive";
  scopes?: string[];
  /**
   * 역할(#5799). undefined=보존 · null=역할을 걷어 옛 구성원으로(scopes 가 다시 판정한다) · 값=그 역할로.
   *  역할을 주면 scopes 칸은 새 권한을 옛 이름으로 비춘 사본으로 덮인다 — scopes 를 함께 주지 않는다(주면 오류).
   */
  role?: Role | null;
  /** 역할 위에 얹을 개별 권한. undefined=보존. 역할이 없는 구성원에게는 줄 수 없다. */
  grants?: Grants;
  sort?: number;
}

/**
 * 역할 · 개별 권한 입력을 «저장할 값» 으로 푼다(순수 — 시험 대상).
 *  · 새 구성원은 역할도 scopes 도 주지 않으면 구성원 역할(DEFAULT_MEMBER_ROLE)로 만든다.
 *  · 역할이 정해지면 scopes 는 그 권한의 사본이다. · 역할을 걷으면(null) 개별 권한도 걷고, scopes 는 준 값(없으면 지금 값)이 다시 권한이 된다.
 *  · scopes 만 준 저장(옛 화면 · 옛 클라이언트)은 역할이 있는 구성원이면 **사본과 같을 때만** 받는다 — 옛 화면이 구성원을 통째로 다시
 *    보내는 저장으로 역할이 조용히 사라지지 않게. 다른 값이면 오류(역할을 먼저 걷으라고 말한다).
 */
export function resolveMemberAccess(
  before: { role: Role | null; grants: Grants; scopes: string[] } | null,
  input: { role?: Role | null; grants?: Grants; scopes?: string[] },
): { role: Role | null; grants: Grants | null; scopes: string[] } {
  //  새 구성원(before 없음)은 역할로 시작한다 — 역할도 scopes 도 주지 않았으면 구성원 역할. scopes 만 준 생성(옛 클라이언트 · 시스템 구성원의
  //   빈 scopes)과 role: null 을 명시한 생성은 옛 방식 그대로 만든다. 있는 구성원은 주지 않은 값을 지킨다(옛 구성원이 조용히 옮겨지지 않는다).
  const role = input.role !== undefined ? input.role
    : before ? before.role
    : input.scopes === undefined ? DEFAULT_MEMBER_ROLE : null;
  if (role === null) {
    if (input.grants !== undefined && Object.keys(input.grants).length) throw new Error("개별 권한은 역할이 있는 구성원에게만 줄 수 있습니다 — role 을 함께 주세요");
    return { role: null, grants: null, scopes: input.scopes ?? before?.scopes ?? [...DEFAULT_MEMBER_SCOPES] };
  }
  const extras = sanitizeGrants(input.grants ?? (input.role === undefined ? before?.grants : undefined) ?? {});
  const mirror = grantsToLegacyScopes(mergeGrants(ROLE_GRANTS[role], extras));
  if (input.scopes !== undefined) {
    const same = input.scopes.length === mirror.length && [...input.scopes].sort().join(" ") === [...mirror].sort().join(" ");
    if (!same) {
      throw new Error(input.role === undefined
        ? "이 구성원은 역할로 권한을 받습니다 — scopes 로는 바꿀 수 없습니다(role 을 바꾸거나, role 을 null 로 걷은 뒤 scopes 를 주세요)"
        : "role 과 scopes 를 함께 줄 수 없습니다 — 역할을 주면 scopes 는 그 사본으로 정해집니다");
    }
  }
  return { role, grants: extras, scopes: mirror };
}

/**
 * #5827 1단계 — 이 구성원이 에이전트에 이어져 있나(agent.member_id). «에이전트 구성원» 판정은 kind 가 아니라 이 연결이다(관리자가 kind 를 바꿀 수 있어서 —
 *  격리 리뷰 R1 F5). 기록 표 · 칸이 아직 없으면(롤 창 · 그 기능이 없는 배포) false.
 */
export async function isAgentLinkedMember(id: string): Promise<boolean> {
  try {
    return ((await itemsPool.query(`SELECT 1 FROM agent WHERE member_id = $1 LIMIT 1`, [id])).rowCount ?? 0) > 0;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code === "42703" || code === "42P01") return false;
    throw e;
  }
}

/** (순수) 에이전트에 이어진 구성원에게 줄 수 없는 저장 — 종류 바꾸기 · 관리자 · 소유자 역할 · 위험 scope. 맞으면 null. */
export function agentMemberRefusal(next: { kind: string; role: Role | null; scopes: readonly string[] }): string | null {
  if (next.kind !== "agent") return "에이전트 구성원의 종류는 바꿀 수 없습니다 — 에이전트를 물러나게 하면 그 구성원이 꺼집니다";
  if (next.role === "admin" || next.role === "owner") return "에이전트 구성원은 관리자 · 소유자 역할을 받을 수 없습니다 — 관리자는 긴급 열람으로 모든 자료를 열 수 있습니다";
  if (next.scopes.some((x) => x === "admin" || x === "runtime")) return "에이전트 구성원은 admin · runtime 권한을 받을 수 없습니다";
  return null;
}

export async function upsertMember(m: MemberInput, actor?: string, source?: string): Promise<OrgMember> {
  const before = await getMember(m.id);
  const kind = m.kind ?? before?.kind ?? "human";
  const identities = m.identities ?? before?.identities ?? [];
  const access = resolveMemberAccess(before, m);
  const scopes = access.scopes;
  //  #5827 1단계 — 에이전트에 이어진 구성원은 종류를 바꾸거나 관리 권한을 받지 못한다(권한은 관리자가 팀 · 데이터소스로 정한다).
  if (before && (await isAgentLinkedMember(m.id))) {
    const why = agentMemberRefusal({ kind, role: access.role, scopes });
    if (why) throw new Error(why);
  }
  // avatar: undefined=보존, 그 외(null/''/문자열)=그대로 적용(빈값이면 null 로 정규화 → 이니셜 폴백).
  const avatar = m.avatar === undefined ? (before?.avatar ?? null) : (m.avatar || null);
  // 커스텀 글자(최대 3자)·배경색 — undefined=보존, 그 외=정규화. 색은 클라이언트 style 에 주입되므로 #rrggbb 형식만 허용(그 외 무시=null).
  const avatarChar = m.avatar_char === undefined ? (before?.avatar_char ?? null) : ((m.avatar_char || "").trim().slice(0, 3) || null);
  const avatarColor = m.avatar_color === undefined ? (before?.avatar_color ?? null)
    : (/^#[0-9a-fA-F]{6}$/.test((m.avatar_color || "").trim()) ? (m.avatar_color as string).trim() : null);
  // nickname — undefined=보존, 그 외=trim 후 빈값이면 null(→ display_name 폴백).
  const nickname = m.nickname === undefined ? (before?.nickname ?? null) : ((m.nickname || "").trim() || null);
  // use_nickname — undefined=보존. 닉네임이 비면 **끈다**: 켜 둔 채 닉네임만 지우면 이름이 사라진 것처럼 보인다(#1813).
  const useNick = nickname ? (m.use_nickname === undefined ? (before?.use_nickname ?? false) : !!m.use_nickname) : false;
  const saved = await dataStores.identity(itemsPool).query(
    `INSERT INTO org_member(id, kind, display_name, nickname, use_nickname, email, identities, body_md, avatar, avatar_char, avatar_color, state, scopes, sort, version, updated_at, updated_by)
       VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13::jsonb,$14,1,now(),$15)
     ON CONFLICT (tenant_id, id) DO UPDATE SET
       kind=EXCLUDED.kind, display_name=EXCLUDED.display_name, nickname=EXCLUDED.nickname, use_nickname=EXCLUDED.use_nickname, email=EXCLUDED.email,
       identities=EXCLUDED.identities, body_md=EXCLUDED.body_md, avatar=EXCLUDED.avatar,
       avatar_char=EXCLUDED.avatar_char, avatar_color=EXCLUDED.avatar_color, state=EXCLUDED.state, scopes=EXCLUDED.scopes, sort=EXCLUDED.sort,
       version=org_member.version + 1, updated_at=now(), updated_by=EXCLUDED.updated_by
     RETURNING tenant_id`,
    [m.id, kind, m.display_name ?? before?.display_name ?? null, nickname, useNick, m.email ?? before?.email ?? null,
     JSON.stringify(identities), m.body_md ?? before?.body_md ?? "", avatar, avatarChar, avatarColor,
     m.state ?? before?.state ?? "active", JSON.stringify(scopes), m.sort ?? before?.sort ?? 0, actor ?? null],
  );
  //  역할 · 개별 권한(#5799) — 바뀔 때만 따로 쓴다. 위 INSERT 문에 칸을 넣지 않는 까닭: 롤 창에 칸이 아직 없으면 역할과 무관한 구성원 저장까지
  //   전부 깨진다. 역할을 건드리지 않는 저장은 이 문장을 돌리지 않는다.
  if ((before?.role ?? null) !== access.role || JSON.stringify(before?.role ? before.grants : null) !== JSON.stringify(access.grants)) {
    // 신원 표를 공유하는 설치에서는 요청한 웍스와 저장한 구성원 행의 tenant_id가 다를 수 있다.
    await dataStores.identity(itemsPool).query(
      `UPDATE org_member SET role=$2, grants=$3::jsonb WHERE id=$1 AND tenant_id=$4`,
      [m.id, access.role, access.grants === null ? null : JSON.stringify(access.grants), saved.rows[0].tenant_id]);
  }
  const after = await getMember(m.id);
  await audit("org_member", m.id, before ? "update" : "insert", before, after, actor, source);
  //  #1631(원준 2026-09-13) — **사람이 아닌 구성원은 로그인할 수 없다.** 계정 서버가 테넌트마다 심는 운영 구성원(admin,
  //   ops@lvly.io)이 human+이메일로 만들어져 «새 human + 이메일 → 초기 비밀번호 자동 발급»을 탔고, 종류만 system 으로
  //   다시 심어서는 그때 생긴 비밀번호·세션이 남는다. 그래서 종류가 사람이 아니면 여기서 치운다 — 멱등(없으면 0행).
  //   ⚠ 로그인 판정(auth/local-accounts.ts verifyLogin)도 사람만 찾는다 — 두 겹이다.
  if (after && after.kind !== "human") {
    await dataStores.auth(itemsPool).query(`DELETE FROM member_credential WHERE member_id=$1`, [m.id]);
    // 보관한 IdP 토큰도 회수와 같이 지운다 — 끝난 세션에 남길 이유가 없다(auth/sessions.ts revokeSession 과 같은 원칙).
    await dataStores.auth(itemsPool).query(
      `UPDATE web_session SET revoked_at=now(), sso_id_token_enc=NULL WHERE member_id=$1 AND revoked_at IS NULL`, [m.id]);
  }
  // person/person_identity 동기화 — UI 편집이 즉시 게이트웨이 신원 매칭에 반영(load-bindings 와 동일 계약).
  if (after) await syncMemberToPerson(after);
  // (권한 토큰 전파 폐기 — P1) 유효 권한은 verifyDbToken 이 매 인증 시 intersection(토큰,멤버)로 계산한다.
  //  멤버 권한 하향은 즉시 모든 토큰에 반영(보안), 상향은 토큰 재발급으로(최소권한 보존) — 전파 함수 불필요.
  //  단, 앱 동의·앱 세션은 토큰 축이 아니라 별도 회수가 필요하다(위 훅).
  if (after && isMemberDeactivation(before?.state, after.state)) await fireMemberDeactivated(m.id, "inactive", actor ?? null);
  return after as OrgMember;
}

export async function removeMember(id: string, actor?: string, source?: string): Promise<void> {
  //  #5827 1단계 — 에이전트 구성원은 지우지 않는다(에이전트가 그 신원으로 일한다). 끄려면 에이전트를 멈추거나 물러나게 한다.
  if (await isAgentLinkedMember(id)) throw new Error("에이전트 구성원은 지울 수 없습니다 — 「에이전트」 화면에서 그 에이전트를 멈추거나 물러나게 하면 꺼집니다");
  const before = await getMember(id);
  if (!before) return;
  await dataStores.identity(itemsPool).query(`DELETE FROM org_member WHERE id=$1`, [id]);
  //  직접 받은 스킬과 메모는 그 사람만 보는 것이라, 나중에 같은 아이디로 들어온 사람에게 넘기지 않는다(#7117).
  const noTable = (e: { code?: string }): void => { if (e?.code !== "42P01") throw e; };
  await dataStores.agents(itemsPool).query(`DELETE FROM member_skill WHERE member_id = $1`, [id]).catch(noTable);
  await dataStores.agents(itemsPool).query(`DELETE FROM member_skill_device WHERE member_id = $1`, [id]).catch(noTable);
  await audit("org_member", id, "delete", before, null, actor, source);
  if (isMemberDeactivation(before.state, null)) await fireMemberDeactivated(id, "removed", actor ?? null);
  // person 행은 보존(아이템 actor 참조 무결성) — 멤버 제거는 org_member 에서만. 신원 정리는 별도 큐레이션.
}

// 신원 '해제' 동기(#541) — identities 에서 뺀 행은 person_identity 에서도 지워야 커넥터 액터/어사이니
//  해소(person_identity JOIN org_member)에 실제 반영된다(syncMemberToPerson 은 upsert-only 라 잔존).
//  가드: 이 멤버 소유(person_id=id) + origin IN (manual, email-join) — 수동 매핑과 그로부터 파생된 이메일
//  자동조인 행까지 함께 제거(email-join 잔존 시 해제가 무효 — 다음 싱크가 재매핑). observed 신원은 보존.
//  before/after = 저장 전/후의 identities. 실제로 지워진 행만 person_identity_audit 에 남긴다.
export async function unbindMemberIdentities(
  id: string, before: MemberIdentity[], after: MemberIdentity[], actor: string | null,
): Promise<void> {
  const keep = new Set(after.map((i) => `${i.system}\u0000${i.external_id}`));
  for (const prev of before) {
    if (keep.has(`${prev.system}\u0000${prev.external_id}`)) continue;
    const del = await dataStores.identity(itemsPool).query(
      `DELETE FROM person_identity WHERE system=$1 AND external_id=$2 AND person_id=$3 AND origin IN ('manual','email-join')`,
      [prev.system, prev.external_id, id]);
    if ((del.rowCount ?? 0) > 0) {
      await dataStores.identity(itemsPool).query(
        `INSERT INTO person_identity_audit(action, person_id, system, external_id, detail, source)
         VALUES('identity-unbound',$1,$2,$3,$4::jsonb,'web')`,
        [id, prev.system, prev.external_id, JSON.stringify({ email: prev.email ?? null, actor })]);
    }
  }
}

// person/person_identity 동기화 — load-bindings.ts loadBindings() 의 upsert 계약을 그대로 미러.
async function syncMemberToPerson(m: OrgMember): Promise<void> {
  const dn = m.display_name ?? m.id;
  await dataStores.identity(itemsPool).query(
    `INSERT INTO person(id, display_name, kind) VALUES($1,$2,$3)
       ON CONFLICT (tenant_id, id) DO UPDATE SET display_name=EXCLUDED.display_name, kind=EXCLUDED.kind`,
    [m.id, dn, m.kind],
  );
  for (const idn of m.identities) {
    if (!idn.system || !idn.external_id) continue;
    await dataStores.identity(itemsPool).query(
      `INSERT INTO person_identity(person_id, system, instance, external_id, email, display_name, origin, state)
         VALUES($1,$2,$3,$4,$5,$6,'manual','confirmed')
       ON CONFLICT (tenant_id, system, external_id) DO UPDATE SET
         person_id=EXCLUDED.person_id,
         instance=COALESCE(EXCLUDED.instance, person_identity.instance),
         email=COALESCE(EXCLUDED.email, person_identity.email),
         display_name=COALESCE(EXCLUDED.display_name, person_identity.display_name),
         origin='manual', state='confirmed', updated_at=now()`,
      [m.id, idn.system, idn.instance ?? null, idn.external_id, idn.email ?? null, idn.display_name ?? null],
    );
  }
}
