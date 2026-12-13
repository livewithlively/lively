// delivery ▸ members — 구성원 명부 조회/추가·수정/제거·비밀번호 재설정.
import type { Capability } from "../types.js";
import { z } from "zod";
import { HttpError } from "../rest-util.js";
import { SCOPES_ALLOWED } from "../scopes.js";
import {
  ROLES, ROLE_GRANTS, PERMISSIONS, PERMISSION_INFO, DANGEROUS_PERMISSIONS, isRole, isPermission, sanitizeGrants, mergeGrants, allows, grantsOf,
  type Role, type Grants,
} from "../../auth/permissions.js";
import type { LivelyUser } from "../../context.js";
import { MEANING } from "../../org/delivery/meaning.js";
import { assertNoHardSecrets } from "../../org/ingest/redact.js";
import { listMembers, getMember, memberIdByEmail, upsertMember, removeMember, memberHasActiveToken, type MemberIdentity } from "../../org/store.js";
import { unbindMemberIdentities, workspacePersonIds, resolveMemberAccess, membersByIdentity } from "../../org/store/members.js";
import { managedMode } from "../../org/tenancy/state.js";
import { itemsPool } from "../../db/client.js";
import { generateInitialPassword, setMemberPassword, hasCredential, membersWithCredentials } from "../../auth/local-accounts.js";
import { chooseTempPassword } from "../../auth/temp-password.js";
// #697 매핑 소급 — 관리탭 멤버 매핑(person_identity) 변경을 이미 미러된 데이터에 즉시 재해소.
import { reresolveMirrorMembers } from "../../v6/connector-mirror.js";
import { announcePeopleChanged, touchesFace } from "../../org/people-notify.js";
import { logger } from "../../log.js";
import { actorOf, assertEmail, restOnly, restRead, slug, str } from "./shared.js";
import { selectPlans, type MigrationPlan } from "../../auth/role-migration.js";
import { applyMigrationPlans, legacyMemberPlans } from "../../org/role-migration-apply.js";

function parseIdentities(raw: unknown): MemberIdentity[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, "identities 는 배열이어야 합니다");
  return raw.map((e, i) => {
    const o = (e ?? {}) as Record<string, unknown>;
    if (typeof o.system !== "string" || !o.system.trim()) throw new HttpError(400, `identities[${i}].system 필수`);
    if (typeof o.external_id !== "string" || !o.external_id.trim()) throw new HttpError(400, `identities[${i}].external_id 필수`);
    const idn: MemberIdentity = { system: o.system.trim(), external_id: o.external_id.trim() };
    if (typeof o.email === "string" && o.email.trim()) idn.email = o.email.trim();
    if (typeof o.instance === "string" && o.instance.trim()) idn.instance = o.instance.trim();
    if (typeof o.display_name === "string" && o.display_name.trim()) idn.display_name = o.display_name.trim();
    return idn;
  });
}

// 멤버 아이디 = **불변 내부키**(auth_token·web_session·member_credential·project_member·activity·person·터미널세션·감사가
//  전부 참조). 이메일은 가변(변경 시 전 참조 깨짐)·agent/system 은 null → 내부키로 부적합. 그래서 별도 surrogate.
//  단 관리자가 직접 만들 필요는 없으므로 신규는 이메일 로컬파트(없으면 표시이름)에서 자동·유니크 생성한다.
const slugifyId = (s: string): string =>
  (s || "").toLowerCase().replace(/[^a-z0-9가-힣_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "member";
async function uniqueMemberId(base: string): Promise<string> {
  const b = slugifyId(base);
  if (!(await getMember(b))) return b;
  for (let i = 2; i < 1000; i++) { const c = `${b}-${i}`; if (!(await getMember(c))) return c; } // 충돌 시 -2,-3…
  return `${b}-${Math.floor(performance.now())}`;
}

// 구성원 명부 — 비-admin 은 이름/종류/상태만(이메일·신원·개인레이어 redact), admin 은 접속 열쇠·중앙박스 계정 보유 여부까지.
//  is_person(#3872) — «자기 계정으로 들어오는 사람» 인가(store/members.ts 잣대). 화면이 사람 수를 셀 땐 이 표식만 본다 — kind 만 보면
//   연결 앱이 미러한 사람 행이, 행 수를 세면 매니지드 운영 계정·세션 호스트까지 사람이 된다. 신원 자체는 싣지 않으니 비-admin 에게도 준다.
export async function membersPayload(isAdmin: boolean) {
  const [members, persons] = await Promise.all([listMembers(), workspacePersonIds({ managed: managedMode() })]);
  if (!isAdmin) {
    return members.map((m) => ({ id: m.id, kind: m.kind, display_name: m.display_name, email: null, identities: [], body_md: "", state: m.state, scopes: [], is_person: persons.has(m.id) }));
  }
  const credSet = await membersWithCredentials();
  return Promise.all(members.map(async (m) => ({ ...m, hasToken: await memberHasActiveToken(m.id), hasAccount: credSet.has(m.id), is_person: persons.has(m.id) })));
}

/** org_member_by_identity 가 한 번에 받는 바깥 id 수. */
export const MEMBER_BY_IDENTITY_MAX = 50;

export const membersReadCapabilities: Capability[] = [
  restRead("org_members", "구성원 명부 조회",
    "관리탭 [구성원·팀] — 구성원 목록. admin 은 이메일·외부시스템 신원·scopes·개인 레이어 + hasToken(접속 열쇠 보유)·hasAccount(중앙박스 계정 보유)까지, " +
    "비-admin 은 이름·종류(human|agent|system)·상태만(민감 필드 redact). 팀 소속은 team_list/team_get. 수정은 org_member_upsert.",
    [{ method: "GET", paths: ["/api/ui/org/members"], parse: () => ({}) }],
    async (_input: unknown, user: LivelyUser) => {
      const isAdmin = !!(user?.scopes && user.scopes.includes("admin"));
      return { members: await membersPayload(isAdmin), canEdit: isAdmin, meaning: MEANING["member"] };
    }, true),
  //  바깥 서비스의 사람 → 구성원. 명부(org_members)는 관리자가 아니면 신원을 가리고 whoami 도 앱 토큰에는 신원을 비워서, 앱 서버가 슬랙 사용자 id 를
  //   구성원 id 로 바꿀 길이 없었다. 돌려주는 것은 id 와 표시 이름뿐이라(비관리자 명부가 이미 주는 것) 새로 드러나는 것은 «이 바깥 id 가 이 구성원» 하나다.
  //   규칙은 다리의 실행자 찾기와 같은 질의다(store/members.ts membersByIdentity — 확인된 신원 · 활성 구성원 · 정확히 한 명).
  restRead("org_member_by_identity", "바깥 계정으로 구성원 찾기",
    "바깥 서비스의 사용자 id(예: 슬랙 U…)가 어느 구성원인지 찾는다 — system(예: slack) + external_ids(1~50개). 입력 차례대로 "
    + "matches[{external_id, member:{id, display_name}|null}] 를 준다. 관리자가 확인한 신원(구성원의 외부 계정 연결) · 활성 구성원 · 그 id 에 구성원이 "
    + "정확히 한 명일 때만 member 를 주고, 없거나 둘 이상이면 null. 구성원 id 와 표시 이름만 준다(이메일 · 다른 신원 · 권한은 주지 않는다). "
    + "instance 를 주면 그 instance 로 적힌 신원과 instance 가 안 적힌 신원만 본다. 신원을 잇는 것은 org_member_upsert(identities).",
    [{ method: "GET", paths: ["/api/ui/org/member/by-identity"],
      parse: (req) => ({ system: req.query?.system, external_ids: req.query?.external_ids, instance: req.query?.instance }) }],
    async (input: Record<string, unknown>) => {
      const system = str(input.system, "system", 64).trim();
      if (!system) throw new HttpError(400, "system 필수(예: slack)");
      //  REST 는 쉼표로 이은 글(external_ids=U1,U2)이나 같은 이름을 여러 번 적은 꼴로, MCP 는 배열로 온다.
      const raw = input.external_ids;
      const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : raw == null ? [] : [raw];
      //  빈 조각(끝의 쉼표 등)은 버리고, 같은 id 를 두 번 적으면 두 번 답한다(입력 차례 그대로).
      const externalIds = list.map((v) => str(v, "external_ids[]", 200).trim()).filter(Boolean);
      if (!externalIds.length) throw new HttpError(400, "external_ids 필수 — 1~50개");
      if (externalIds.length > MEMBER_BY_IDENTITY_MAX) throw new HttpError(400, `external_ids 는 한 번에 ${MEMBER_BY_IDENTITY_MAX}개까지입니다`);
      const instance = input.instance == null ? null : str(input.instance, "instance", 200).trim() || null;
      const found = await membersByIdentity(system, externalIds, { instance });
      return { system, matches: externalIds.map((external_id) => ({ external_id, member: found.get(external_id) ?? null })) };
    }, true, {
      system: z.string().describe("바깥 서비스 이름 — 구성원 외부 계정 연결(identities)의 system 과 같은 글(예: slack · clickup · github)"),
      external_ids: z.array(z.string()).min(1).max(MEMBER_BY_IDENTITY_MAX).describe("그 서비스의 사용자 id 1~50개(예: 슬랙 U0123ABCD). REST 는 쉼표로 이어 external_ids=U1,U2"),
      instance: z.string().optional().describe("그 서비스의 워크스페이스 · 사이트 식별자 — 주면 이 instance 로 적힌 신원과 instance 가 안 적힌 신원만 본다"),
    }),
];

/** 계획을 화면 · AI 가 읽을 모양으로 — 이름 · 지금 scopes · 앱 동의 수를 붙이고 역할별로 센다. */
async function roleMigrationView(plans: MigrationPlan[], keep: boolean): Promise<Record<string, unknown>> {
  const members = new Map((await listMembers()).map((m) => [m.id, m]));
  const consents = new Map<string, number>();
  if (plans.length) {
    const r = await itemsPool.query(
      `SELECT member_id, count(*)::int AS n FROM org_app_grant WHERE revoked_at IS NULL AND member_id = ANY($1::text[]) GROUP BY member_id`,
      [plans.map((p) => p.id)]);
    for (const row of r.rows as Array<{ member_id: string; n: number }>) consents.set(row.member_id, row.n);
  }
  const counts: Record<string, number> = { owner: 0, admin: 0, member: 0, custom: 0, skipped: 0 };
  const rows = plans.map((p) => {
    const m = members.get(p.id);
    counts[!p.role ? "skipped" : p.custom ? "custom" : p.role] += 1;
    return {
      id: p.id, display_name: m?.display_name ?? null, kind: m?.kind ?? null, state: m?.state ?? null, scopes: m?.scopes ?? [],
      role: p.role, custom: p.custom, grants: p.grants, gains: p.gains, losses: p.losses, db_sources: p.dbSources,
      app_consents: consents.get(p.id) ?? 0, skip: p.skip,
    };
  });
  return { keep, total: rows.length, movable: rows.filter((r) => r.role).length, counts, members: rows };
}

export const membersCapabilities: Capability[] = [
  // ── 구성원 upsert/remove ──
  restOnly("org_member_upsert", "구성원 추가·수정",
    "구성원 신원(표시명·이메일·외부계정 연결·개인레이어)을 저장한다. person/person_identity 로도 동기화.",
    [{ method: "POST", paths: ["/api/ui/org/member"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const kind = input.kind == null ? undefined : str(input.kind, "kind", 10) as "human" | "agent" | "system";
      if (kind && !["human", "agent", "system"].includes(kind)) throw new HttpError(400, "kind 는 human|agent|system");
      const displayName = input.display_name == null ? undefined : str(input.display_name, "display_name", 200).trim();
      // 닉네임(#762): 미전송=보존, 빈 문자열=지움(→ display_name 폴백). 정규화는 upsertMember 담당. 개인 프로필(self) 저장과 동일 처리 — 관리자도 편집 가능하게(#1025).
      const nickname = input.nickname == null ? undefined : str(input.nickname, "nickname", 80).trim();
      // 이메일 = 로그인 아이디 → 형식 검증(생성·로그인 일관). 빈 값은 허용(로그인 불요 멤버 — 계정 미발급).
      const email = input.email == null ? undefined : str(input.email, "email", 200).trim();
      if (email) assertEmail(email);
      // 아이디: 명시되면 그대로(편집·고급), 없으면 신규 생성 → 이메일/표시이름에서 자동·유니크(관리자 비관여, 불변 내부키).
      const hasExplicitId = input.id !== undefined && String(input.id).trim() !== "";
      const id = hasExplicitId ? slug(input.id, "id") : await uniqueMemberId(email ? email.split("@")[0] : (displayName || "member"));
      const existed = hasExplicitId ? await getMember(id) : null; // 자동 id 는 항상 신규
      // 이메일 = 로그인 키 → 유일해야 한다(다른 멤버가 같은 이메일이면 거부, 대소문자 무시). 본인(편집)은 허용.
      if (email) {
        const taken = await memberIdByEmail(email);
        if (taken && taken !== id) throw new HttpError(400, "이미 사용 중인 이메일입니다 — 다른 이메일을 쓰세요");
      }
      let scopes: string[] | undefined;
      if (input.scopes !== undefined) {
        if (!Array.isArray(input.scopes)) throw new HttpError(400, "scopes 는 배열이어야 합니다");
        scopes = input.scopes.map((s) => str(s, "scopes[]", 20));
        for (const s of scopes) if (!SCOPES_ALLOWED.has(s)) throw new HttpError(400, `허용되지 않은 scope: ${s}`);
      }
      // 역할 · 개별 권한(#5799 새 권한 체계). role: null = 역할을 걷어 옛 구성원으로. 모르는 역할 · 권한 · 수준은 400(저장 전에 막는다).
      let role: Role | null | undefined;
      if (input.role !== undefined) {
        if (input.role !== null && !isRole(input.role)) throw new HttpError(400, `role 은 ${ROLES.join("|")} 중 하나거나 null 입니다`);
        role = input.role;
      }
      let grants: Grants | undefined;
      if (input.grants !== undefined) {
        const g = input.grants;
        if (!g || typeof g !== "object" || Array.isArray(g)) throw new HttpError(400, "grants 는 {권한: \"read\"|\"write\"} 객체여야 합니다");
        for (const [k, v] of Object.entries(g as Record<string, unknown>)) {
          if (!isPermission(k)) throw new HttpError(400, `모르는 권한: ${k} — ${PERMISSIONS.join("|")}`);
          if (v !== "read" && v !== "write") throw new HttpError(400, `권한 ${k} 의 수준은 read|write 입니다`);
        }
        grants = sanitizeGrants(g);
      }
      let access: ReturnType<typeof resolveMemberAccess> | null = null;
      if (role !== undefined || grants !== undefined || (scopes !== undefined && existed?.role)) {
        try { access = resolveMemberAccess(existed, { role, grants, scopes }); }
        catch (e) { throw new HttpError(400, (e as Error).message); }
      }
      // 내가 갖지 않은 위험 권한의 **고치기**(관리 · 자격 · 하네스 설정)는 남에게도 줄 수 없다 — 관리자가 자기나 남을 소유자로 올리는 길을 막는다.
      //  보기 수준은 재지 않는다: 하네스 설정 보기는 구성원 역할의 바탕이라, runtime 없는 관리자가 구성원 역할조차 못 주게 된다.
      //  역할로 주는 저장에만 건다(scopes 로 주는 종전 저장은 종전 그대로). 주는 사람이 옛 구성원이면 그 scope 를 번역해 잰다.
      if (access?.role) {
        const giving = mergeGrants(ROLE_GRANTS[access.role], access.grants ?? {});
        const mine = grantsOf(user);
        for (const p of DANGEROUS_PERMISSIONS) {
          if (giving[p] === "write" && !allows(mine, { perm: p, level: "write" })) {
            throw new HttpError(403, `${PERMISSION_INFO[p].label} 고치기 권한은 그 권한을 가진 사람만 줄 수 있습니다`);
          }
        }
      }
      // 개인레이어 본문(body_md)은 합성 컨텍스트에 실리는 자유텍스트 — 평문 시크릿 hard-block(ctx_save 와 동일 choke-point).
      const memberBody = input.body_md == null ? undefined : str(input.body_md, "body_md", 20000);
      if (memberBody !== undefined) assertNoHardSecrets(memberBody, "body_md"); // P8
      const member = await upsertMember({
        id, kind,
        display_name: displayName,
        nickname,
        email,
        identities: input.identities === undefined ? undefined : parseIdentities(input.identities),
        body_md: memberBody,
        state: input.state === undefined ? undefined : (str(input.state, "state", 10) as "active" | "inactive"),
        scopes,
        role,
        grants,
        sort: input.sort === undefined ? undefined : Number(input.sort) || 0,
      }, actorOf(user), "web");
      //  #5918 이름 · 상태(활성/비활성)가 바뀌면 모두의 얼굴 명부가 달라진다 — «다시 읽어라» 만 민다(실패해도 저장은 성립).
      if (!existed || touchesFace(input) || input.state !== undefined) void announcePeopleChanged("org_member_upsert");
      // 신원 '해제' 동기(#541) — identities 에서 뺀 행은 person_identity 에서도 지워야 커넥터 액터/어사이니
      //  해소(person_identity JOIN org_member)에 실제 반영된다. 삭제 가드(소유·origin)와 해제 감사는 store 소관.
      if (existed && input.identities !== undefined) {
        await unbindMemberIdentities(id, existed.identities, member.identities, actorOf(user));
      }
      // #697 매핑 소급 — clickup 신원 매핑(person_identity)이 **실제로 바뀌었을 때만**, 이미 미러된 데이터(어사이니/
      //  작성자/멤버)의 raw 값을 방금 갱신된 매핑으로 재해소한다(관리탭 매핑을 과거 미러에 즉시 반영 — 증분 싱크가
      //  미변경 태스크를 재수집 안 해 생기던 소급 누락 수정). 가드가 '변경 시에만'이라 display_name/scopes 만 바꾼
      //  저장에는 안 돈다(full sweep 비용 회피). 재해소는 raw→member_id 단방향이라 해제 시 기존 치환을 되돌리진
      //  않는다(다음 미러가 raw 재도입, 다음 싱크가 수렴). best-effort — 실패해도 매핑 저장은 성립(healPmMirror 가
      //  동일 함수로 수렴). PM 미러 대상 = 현재 clickup 만.
      const cuKey = (idns: MemberIdentity[]): string =>
        idns.filter((i) => i.system === "clickup").map((i) => `${i.external_id}|${i.email ?? ""}`).sort().join(",");
      if (input.identities !== undefined && cuKey(member.identities) !== cuKey(existed?.identities ?? [])) {
        const rc = await itemsPool.connect();
        try {
          const rr = await reresolveMirrorMembers(rc, "clickup");
          if (rr.assignee || rr.surfaces) logger.info({ member: id, ...rr }, "#697 매핑 소급 재해소");
        } catch (e) {
          logger.warn({ err: (e as Error)?.message ?? String(e) }, "#697 재해소 실패(무시 — 다음 싱크 수렴)");
        } finally { rc.release(); }
      }
      // 신규 human 멤버 → 로컬 로그인 계정 자동 발급(초기 비번 1회 반환 — 관리자가 멤버에게 전달).
      //  로그인이 이메일 기준이라 **유효 이메일이 있을 때만** 발급(없으면 못 쓰는 계정 → 발급 안 함).
      //  agent/system·기존 멤버·이미 계정 있음도 제외.
      let initialPassword: string | undefined;
      if (!existed && member.kind === "human" && member.email && !(await hasCredential(id))) {
        initialPassword = generateInitialPassword();
        await setMemberPassword(id, initialPassword, { mustChange: true, actor: actorOf(user) });
      }
      return { member, initialPassword };
    }, {
      id: z.string().optional().describe("멤버 id(불변 내부키) — 생략 시 이메일 로컬파트에서 자동 생성"),
      kind: z.enum(["human", "agent", "system"]).optional().describe("멤버 종류(기본 human)"),
      display_name: z.string().optional().describe("표시 이름"),
      nickname: z.string().optional().describe("닉네임(활동 로그 등 캐주얼 표기 · 비우면 표시 이름 폴백)"),
      email: z.string().optional().describe("이메일=로그인 아이디. 신규 human 이면 초기 비번 자동 발급(initialPassword 1회 반환)"),
      identities: z.array(z.object({ system: z.string(), external_id: z.string(), email: z.string().optional(), instance: z.string().optional(), display_name: z.string().optional() })).optional().describe("외부 계정 연결(slack/clickup 등)"),
      body_md: z.string().optional().describe("개인 레이어(세션 컨텍스트에 실림)"),
      state: z.enum(["active", "inactive"]).optional(),
      scopes: z.array(z.string()).optional().describe("권한 scope: items|context|memory|db|code|admin|runtime. 옛 방식 — 새 구성원은 role 로 만드는 것이 기본이다(scopes 도 role 도 생략하면 구성원 역할). scopes 만 주고 만들면 옛 방식 구성원이 된다. 기존 구성원이면 생략 시 그대로 둔다"),
      role: z.enum(ROLES).nullable().optional().describe("역할(새 권한 체계): guest(맥락 보기만) | member | admin | owner. 주면 그 사람은 새 권한으로 판정받고 scopes 는 그 사본으로 정해진다(scopes 와 함께 주지 않는다). null = 역할을 걷어 scopes 로 판정받는 옛 구성원으로. 생략 = 그대로(새 구성원이고 scopes 도 생략했으면 member)"),
      grants: z.record(z.enum(["read", "write"])).optional().describe("역할 위에 얹을 개별 권한 {권한: read|write} — 권한: content|pipeline|external|code|session|run|db|admin|secrets|harness. 역할이 있는 구성원에게만. 역할을 바꾸면서 생략하면 비운다"),
      sort: z.number().optional(),
    }),
  // ── 구성원 비밀번호 재설정 — 임시 비번(관리자가 정하거나 자동 발급). 첫 로그인 후 변경 권장(must_change). ──
  //  관리자가 정해 주면(여러 사람을 같은 임시 비번으로 한꺼번에 열 때 등) 응답에 다시 싣지 않는다(auth/temp-password.ts).
  restOnly("org_member_reset_password", "구성원 비밀번호 재설정",
    "구성원의 로컬 로그인 비밀번호를 임시 비번으로 재설정한다. password 를 주면 그 비번으로(관리자가 정한 임시 비번 · 응답에 다시 싣지 않는다), 없으면 자동 발급해 1회 반환한다. 어느 쪽이든 멤버는 이 비번으로 로그인 후 변경한다(첫 로그인 후 변경 권장).",
    [{ method: "POST", paths: ["/api/ui/org/member/reset-password"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const id = slug(input.id, "id");
      const m = await getMember(id);
      if (!m) throw new HttpError(404, "구성원을 찾을 수 없습니다");
      if (m.kind !== "human") throw new HttpError(400, "사람(human) 구성원만 로그인 계정을 가질 수 있습니다");
      if (!m.email) throw new HttpError(400, "이메일이 없어 로그인 계정을 만들 수 없습니다 — 먼저 구성원에 이메일을 설정하세요");
      const { password, echo } = chooseTempPassword(input.password, generateInitialPassword);
      await setMemberPassword(id, password, { mustChange: true, actor: actorOf(user) });
      return echo ? { id, password } : { id, mustChange: true };
    }, {
      id: z.string().describe("구성원 id(불변 내부키) — human 이고 이메일이 있어야 로그인 계정이 성립"),
      password: z.string().optional().describe("관리자가 정한 임시 비번(8~128자 · 제어 문자 없음) — 주면 그 비번으로 바꾸고 응답에 다시 싣지 않는다. 생략하면 자동 발급(1회 반환). 어느 쪽이든 첫 로그인 후 변경 권장"),
    }),
  //  ── 옛 방식 구성원을 역할로 옮기기(#5799) ──
  //   옛 방식(scope 로 판정받는 구성원)을 없애는 길이다. 계획(누가 어느 역할로 · 무엇을 얻고 잃는가)은 auth/role-migration.ts 가 계산하고,
  //   여기서는 보여 주고 저장한다. 저장은 구성원마다 upsertMember(역할 · 개별 권한) + DB 소스 지정이다 — 옛 scopes 값은 감사 로그(before)에 남는다.
  //   조회지만 restOnly(관리 권한)다 — 구성원 전원의 권한이 드러난다. GET 뿐이라 «보기» 수준으로 판정된다.
  restOnly("org_member_role_plan", "옛 방식 구성원 이관 계획",
    "옛 방식(scope 로 권한을 받는) 구성원을 역할로 옮기면 어떻게 되는지 미리 본다 — 구성원마다 옮길 역할(role) · 얹을 개별 권한(grants) · "
    + "얻는 것(gains) · 잃는 것(losses) · 조회 대상으로 지정할 DB 소스(db_sources — '*' 는 «모든 소스»: 지금 있는 것과 앞으로 등록될 것) · 앱 동의 수(app_consents — 이관 뒤 그 앱은 context 와 memory 를 "
    + "합친 «맥락» 단위로 읽는다). 권한이 하나도 없는 구성원은 옮기지 않는다(skip='no-permissions'). 공용 시트 계정도 옮기지 않는다(skip='shared-seat' — 역할의 권한 사본에 code · db 가 생겨 시트가 꺼진다. 시트로 쓸 역할 조합은 게스트 + 맥락 고치기 · 외부 앱 고치기). keep=1 이면 잃는 것을 개별 권한으로 남기는 계획. "
    + "아무것도 바꾸지 않는다 — 적용은 org_member_role_apply.",
    [{ method: "GET", paths: ["/api/ui/org/members/role-plan"], parse: (req) => ({ keep: req.query?.keep }) }],
    async (input: Record<string, unknown>) => {
      const keep = input.keep === true || input.keep === "1" || input.keep === "true";
      return roleMigrationView(await legacyMemberPlans(keep), keep);
    }, {
      keep: z.union([z.boolean(), z.string()]).optional().describe("true(1) = 역할이 낮추는 권한을 개별 권한으로 남긴다. 기본은 역할 그대로(잃는 것은 잃는다)"),
    }),
  restOnly("org_member_role_apply", "옛 방식 구성원을 역할로 옮기기",
    "옛 방식 구성원을 org_member_role_plan 의 계획대로 역할로 옮긴다. ids(옮길 구성원 id 목록) 또는 all:true(옮길 수 있는 전원) 중 하나를 준다. "
    + "옮긴 구성원은 새 권한으로 판정받고, 조회하던 DB 소스에는 조회 대상으로 지정된다. 이미 역할인 구성원 · 권한이 없는 구성원은 건너뛴다(skipped). "
    + "되돌리려면 org_member_upsert 로 role:null 과 옛 scopes 를 준다(옛 값은 감사 로그에 남는다).",
    [{ method: "POST", paths: ["/api/ui/org/members/role-apply"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const keep = input.keep === true;
      const all = input.all === true;
      if (input.ids !== undefined && !Array.isArray(input.ids)) throw new HttpError(400, "ids 는 배열이어야 합니다");
      const ids = ((input.ids as unknown[] | undefined) ?? []).map((x) => str(x, "ids[]", 200));
      let picked: MigrationPlan[];
      try { picked = selectPlans(await legacyMemberPlans(keep), ids, all); }
      catch (e) { throw new HttpError(400, (e as Error).message); }
      const { moved, skipped, dbGrants } = await applyMigrationPlans(picked, actorOf(user));
      logger.info({ actor: actorOf(user), moved: moved.length, skipped: skipped.length, dbGrants, keep }, "[role-migration] 옛 방식 구성원을 역할로 옮김");
      return { moved, skipped, db_grants_added: dbGrants, remaining: (await legacyMemberPlans(keep)).filter((p) => p.role).length };
    }, {
      ids: z.array(z.string()).optional().describe("옮길 구성원 id 목록(org_member_role_plan 의 id)"),
      all: z.boolean().optional().describe("true = 옮길 수 있는 옛 방식 구성원 전원"),
      keep: z.boolean().optional().describe("true = 역할이 낮추는 권한을 개별 권한으로 남긴다"),
    }),
  restOnly("org_member_remove", "구성원 제거",
    "org_member 에서 구성원을 제거한다(person 행은 참조무결성 위해 보존).",
    [{ method: "POST", paths: ["/api/ui/org/member/remove"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      await removeMember(slug(input.id, "id"), actorOf(user), "web");
      void announcePeopleChanged("org_member_remove");   // #5918 명부에서 빠진 얼굴을 모두의 화면이 다시 읽게
      return { ok: true };
    }, {
      id: z.string().describe("제거할 구성원 id(불변 내부키) — person 행은 참조무결성 위해 보존된다"),
    }),

  // (레거시 org_memory 쓰기 엔드포인트 org_memory_upsert/org_memory_remove 는 #536 에서 제거 —
  //  knowledge_* 로 대체된 죽은 표면. 읽기(listMemory→org_overview/org_sections)도 #1256 에서 제거 —
  //  소비자가 없는데 응답의 79~100%(4.3MB)를 차지했고 #1247 과 같은 LIMIT-후-필터였다. store.upsertMemory 만 유지
//  (그 소비자였던 일회성 migrate 는 #1313 R5 에서 코드 밖으로 뺐다 — 이 레포에는 없다).)
];
