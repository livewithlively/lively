// 현재 로그인 신원(whoami, #1072) — "지금 이 세션에서 라이블리를 호출하는 사람은 누구인가"의 단일 창구.
//  계기: 하네스에 주입되는 조직 맥락에는 사람의 **식별자**가 없었다(개인 규칙·호칭뿐). 그래서 AI 는 "내가 맡은 프로젝트"
//   같은 요청에서 project_list_v6 {mine:true} 나 assignee 에 쓸 member_id 를 몰라 추측하거나 사람에게 되물어야 했다.
//  기존 me(index.ts)를 그대로 MCP 에 여는 길은 막혀 있다 — me 응답엔 avatar(base64 data URL 이미지)가 들어 있어
//   하네스 컨텍스트에 수십~수백 KB 이미지가 실린다. 그래서 별도 capability 로 분리하고 여기선 **텍스트 식별자만** 반환한다
//   (아바타·개인 규칙 본문 등 표시용·대용량 필드 제외). 웹 게이트(me)는 지금 형태 그대로 둔다.
//  scope=null(인증만) — 남의 신원은 절대 반환하지 않는다(principal = bearer 토큰 주체로 고정, 입력 인자 없음).
import type { Capability } from "./types.js";
import { grantSources } from "../auth/permissions.js";
import { isAdmin } from "./principal.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { getMember, getOrgProfile, getUiSurface } from "../org/store.js";
import { gatewayUrl } from "../gateway-url.js";
import { memberTeams } from "../v6/team-store.js";
import { visAxes } from "../v6/visibility-axes.js";
import { managedMode, registryModeActive } from "../org/tenancy/state.js"; // #1750 S1 — 다중 워크스페이스 ride-along · #4480 매니지드 판정
import { appDomainFor } from "../apps/app-address.js"; // #4480 v2-1 — 앱 주소 도메인(LIVELY_APP_DOMAIN · 워크스페이스 단위 스위치 LIVELY_APP_DOMAIN_TENANTS)
import { getWorkspaceBySlug, PRIMARY_SLUG } from "../org/tenancy/registry.js"; // 스위처 버튼 이름·종류(registry 가 이름의 SoT)
import { currentTenant } from "../org/tenant-context.js";
import { agentRecordEnabledSafe, agileEnabledSafe, recordSessionApplyEnabled } from "../v6/record/enabled.js";
import { vaultEnabledSafe } from "../vault/enabled.js";
import { productStates } from "../apps/product-packages.js";
import { optionalAppsStartDisabled } from "../apps/install-defaults.js";
import { previewHere } from "../preview/preview-scope.js";
import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { memberWelcomeState } from "../org/delivery/first-run.js"; // #2039·#2171 — 처음 설정(#/welcome) 노출 판정은 서버가 한다
import { personalOnboardingMark, teamOnboardingMark } from "../org/team-onboarding/flag.js";

// ── me — 토큰 게이트 확인(스코프 불요, REST 전용). 핸들러가 partial user 에서 null-default 구성. ──
//  ⚠ MCP 로 열지 않는다(expose.mcp:false 유지) — 응답의 avatar 가 base64 data URL 이미지라 하네스 컨텍스트를 잡아먹는다.
//   하네스용 신원 창구는 아래 whoami(#1072) — 같은 사람 축을 텍스트 식별자만으로 반환한다.
//  (#1313 R25: 조립자 index.ts 에 인라인으로 있던 정의를 같은 신원 축인 여기로 옮겼다 — 등록 순서는 불변.)
const me: Capability = {
  name: "me",
  title: "인증 확인",
  description: "bearer 토큰의 principal 확인 — {userId, email, scopes}. 웹 토큰 게이트 전용.",
  scope: null,
  input: {},
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/me"], parse: () => ({}) }] },
  handler: async (_input, user, ctx) => {
    const u = (user ?? {}) as Partial<LivelyUser>;
    const memberId = u.userId ?? "";
    // 소속 팀 — 실패해도 게이트 확인은 막지 않는다(팀 미설정/스키마 초기 등 — 빈 배열 폴백).
    //  (#4233: '우리 팀' 카테고리 id(team_category_ids · team_owner_category_ids)는 분류 담당 개념과 함께 걷었다.)
    const [teams, member, org, ui, welcome, agentRecord, vaultOn, sessionApply, agileOn, catalog, optionalOff] = memberId
      ? await Promise.all([
          memberTeams(memberId).catch(() => []),
          getMember(memberId).catch(() => null), // 표시 이름 — 우측 상단 '내 프로필' 라벨(이메일보다 우선)
          getOrgProfile().catch(() => null),     // 상단 워드마크 태그라인('for <조직명>') — 미설정이면 태그라인 자체를 숨긴다
          getUiSurface(),                        // #1454 S2~S5 — 매니지드 표면 노브 4종(자체 fail-open: 실패=기본값)
          // #2039·#2171 — 아래 first_run·welcome_pending. 모르면 홈(둘 다 false)
          memberWelcomeState(memberId).catch(() => ({ firstRun: false, pending: false, lockSession: null, cardHidden: false })),
          agentRecordEnabledSafe(),              // #5827 — 에이전트 기록의 워크스페이스 스위치(읽지 못하면 꺼짐)
          vaultEnabledSafe(),                    // #5918 — 암호 관리의 워크스페이스 스위치(읽지 못하면 꺼짐)
          recordSessionApplyEnabled(),           // #6107 — 관리자 세션의 바로 확정(읽지 못하면 꺼짐)
          agileEnabledSafe(),                    // #5975 — 「애자일」 앱을 쓰는 워크스페이스인가(읽지 못하면 꺼짐)
          // 화면 표시에는 설치 상태만 필요하다. 앱 설정 원문이나 권한 목록을 내려 보내지 않는다.
          itemsPool.query<{ id: string; source: unknown; enabled: boolean; status: string }>(
            `SELECT id,source,enabled,status FROM org_app WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND source->>'kind'='builtin'`)
            .then(r => r.rows).catch(() => null),
          optionalAppsStartDisabled().catch(() => true),
        ])
      : [[], null, null, null, { firstRun: false, pending: false, lockSession: null }, false, false, false, false, null, true];
    const products = catalog ? productStates(catalog, { vault: vaultOn, agile: agileOn, agentRecord, optionalOff }) : undefined;
    const preview = catalog?.find(entry => entry.id === "previews");
    //  (#5965) 처음 설정을 끝낸 사람이면 계정 서버에 알린다 — 끝내던 순간의 신호가 유실됐어도 다음 부팅에 문이 닫힌다(managed-cp.ts).
    //   기다리지 않는다(부팅을 늦추지 않는다) · 이미 알린 사람은 프로세스 안에서 다시 묻지 않는다 · 셀프호스트에선 아무 일도 없다.
    //   모를 때의 폴백(위 두 줄)은 onboarded 를 싣지 않는다 — «모름» 은 «끝냈다» 가 아니다(=== true 만 알린다).
    //  (#6783) 처음 설정을 볼 사람에게만 묻는다 — 온보딩을 끝낸 사람의 부팅에는 물음이 늘지 않는다. 모르면 거짓(종전 화면 그대로).
    const teamFirst = (welcome as { firstRun?: boolean }).firstRun ? await teamOnboardingMark() : false;
    const personalFirst = (welcome as { firstRun?: boolean }).firstRun && teamFirst === false ? await personalOnboardingMark() : false;
    if (memberId && (welcome as { onboarded?: boolean }).onboarded === true) {
      void import("./delivery/managed-cp.js").then(({ signalAppOnboarded }) => signalAppOnboarded(u as LivelyUser)).catch(() => { /* 부수효과 */ });
    }
    return {
      userId: u.userId ?? null, email: u.email ?? null, scopes: u.scopes ?? [],
      display_name: member?.display_name ?? null,
      // 조직 표시명 — 상단 로고 옆 'for <조직명>'. 관리탭 [조직 정보] 미설정이면 null 이고 프론트는 태그라인을 렌더하지 않는다.
      org_name: org?.display_name ?? org?.name ?? null,
      avatar: member?.avatar ?? null, // 우측 상단 '내 프로필' 아바타(없으면 이니셜+색상 폴백)
      avatar_char: member?.avatar_char ?? null, avatar_color: member?.avatar_color ?? null, // 이미지 없을 때 커스텀 글자/배경색

      //  #5799 — 소속 팀만(권한 그룹은 소속이 아니다 — 접근을 묶으려고 만든 것이라 프로필에 비치지 않는다).
      teams: teams.filter((t) => t.kind !== "group").map((t) => ({ id: t.id, key: t.key, name: t.name })),
      // 실행 모드(#1007+) — 이 요청이 어느 모드로 게이트되는가(단일 x-lively-mode 헤더 파생, 어댑터가 ctx 에 주입).
      //  웹/AI 가 '모드가 실제로 켜졌는지' 확인하는 관측 지점. read_only 는 하위호환 유지.
      mode: ctx?.incognito ? "incognito" : ctx?.readOnly ? "readonly" : "normal",
      read_only: ctx?.readOnly ?? false,
      // 맥락 공개범위 축(#1291) — **화면이 설정 UI 를 그릴지 말지 판단하는 근거.** 꺼진 축의 폼·자물쇠를
      //  계속 그리면 "설정했는데 안 걸린다" / "자물쇠가 붙었는데 전원이 본다"가 된다(둘 다 화면이 거짓말하는 것).
      //  모든 화면이 부팅 때 me 를 부르므로 여기 실어 보내면 축마다 별도 조회가 필요 없다.
      vis_axes: await visAxes().catch(() => null),
      // 매니지드 표면 노브(#1454 S2~S5) — vis_axes 와 같은 이유로 me 에 동승(부팅 1회 수신, 별도 조회 0).
      //  ui 미조회(비인증·조회실패)면 전부 기본값 = 기존 동작(전탭 노출·배너 없음·full·칩 없음).
      ui_nav: ui?.ui_nav ?? {},               // S2 — 상단 탭 게이팅(web/lib/state.ts navOn 이 해석)
      announcement: ui?.announcement ?? null, // S3 — 조직 공지 배너 {text, href?, tone}
      ui_profile: ui?.ui_profile ?? "full",   // S4 — 관리탭 프로파일(admin-shell sectionHidden 이 해석)
      usage_url: ui?.usage_url ?? null,       // S5 — 상단바 '사용량' 칩 링크
      ui_mode: ui?.ui_mode ?? "v2",           // #1719 — 기본 화면 셸(v2|classic). main.ts boot 가 셸 선택 전에 읽는다
      // #5827 — 에이전트가 이 워크스페이스에서 켜져 있나(기본 켜짐). 화면은 true 일 때만 「에이전트」 앱을 세운다(web/lib/state.ts featureOn).
      product_apps: products,
      developer_preview: previewHere() && preview?.enabled === true && preview.status === "active",
      agent_record: products?.find(entry => entry.id === "agent-record")?.modules.agents ?? (agentRecord === true),
      // #5975 — 「애자일」 앱을 쓰나(기본 켜짐). 화면은 true 일 때만 그 앱을 세운다(featureOn).
      agile: products?.find(entry => entry.id === "projects")?.modules.agile ?? (agileOn === true),
      // #5918, #6283 — 암호 관리가 이 워크스페이스에서 켜져 있나(기본 켜짐). 화면은 true 일 때만 앱 · [나] 창의 줄을 세운다(featureOn).
      vault: products?.find(entry => entry.id === "browser")?.modules.passwords ?? (vaultOn === true),
      // #6107 — 관리자 세션의 바로 확정이 켜져 있나(기본 꺼짐). 「에이전트 ▸ 승인 요청」 이 관리자에게 그 스위치를 그린다.
      record_session_apply: sessionApply === true,
      // #2039 — 처음 설정(#/welcome) 으로 **자동으로 보낼까**. **판정은 서버가 한다.**
      //  종전엔 화면이 브라우저 localStorage 하나로 정해서, 몇 달째 쓰던 사람도 새 브라우저·다른 기기에서
      //  열면 홈 대신 처음 설정이 떴다(원준님 신고 2026-08-26). 판정 근거는 org/delivery/first-run.ts.
      //  ★ #2171 — 자동 진입은 **평생 한 번**이다(보낸 사실을 서버가 기억한다). 끌고 가지 않을 뿐 버리지도
      //   않는다 — 못 끝낸 사람에겐 아래 welcome_pending 으로 홈에 «이어서 하기» 를 띄운다.
      first_run: !!(welcome as { firstRun?: boolean }).firstRun,
      // #6783 — 그 처음 설정이 팀 온보딩(lvly.io/team 가입)인가. 앱이 켜질 때 온보딩 창이 서기까지 다른 화면이 비치지 않게 덮는 데 쓴다(web/v2/team-boot.ts).
      //  계정 서버에 못 물었으면 null — 화면이 덮은 채 다시 묻는다. false 는 «대상이 아니다» 가 확실할 때뿐이다.
      team_first_run: teamFirst,
      // #6584 — 그 처음 설정이 개인용 리브(계정 서버 /personal 가입)인가. 쓰임은 위와 같다: 개인용 온보딩 창이 서기까지 덮고, 설치 영상을 그 위에 띄우지 않는다.
      personal_first_run: personalFirst,
      // #6207 — 처음 설정을 끝냈나(서버의 사실). 끝낸 사람이 #/welcome 에 오면 화면이 홈으로 보낸다. 못 읽었으면 false.
      welcome_done: (welcome as { onboarded?: boolean }).onboarded === true,
      // #2171 — 보여는 줬는데 아직 안 끝냈나. 홈(web/v2/views.ts)이 «처음 설정 이어서 하기» 줄을 그린다.
      welcome_pending: !!(welcome as { pending?: boolean }).pending,
      // #6207 — 그 홈 카드를 [닫기] 로 닫았나. welcome_pending 과 따로 준다 — 닫아도 [가져오기] 의 처음 설정 띠는 남는다.
      welcome_card_hidden: !!(welcome as { cardHidden?: boolean }).cardHidden,
      // #5058 — 처음 설정이 아직 리브 대화 안에서 이어지는 중이면 그 세션 id. 화면이 그 세션으로 데려가고 사이드바를 잠근다(first-run.ts onboardingLockSession).
      onboarding_session: (welcome as { lockSession?: string | null }).lockSession ?? null,
      // #1750 — 이 워크스페이스의 종류(personal|team)와 계정 허브 URL. 좌상단 스위처(web/v2/switcher.ts)가 배지·동선을 정한다.
      //  기본 team·null = 기존 셀프호스트 박스(무설정) — 스위처는 '이 팀 워크스페이스 + 연결한 팀' 만 보인다.
      workspace: { kind: ui?.workspace_kind ?? "team", hub_url: ui?.workspace_hub_url ?? null },
      // #1750 S1 — 셀프호스트 다중 워크스페이스: registry 활성화 여부 + 지금 요청의 워크스페이스 slug·이름·종류.
      //  스위처가 이걸로 '만들기/전환' UI 를 켠다(single 이면 종전 그대로). 목록은 workspace_registry_status.
      //  ⚠ name·kind 를 함께 준다 — 안 주면 스위처 버튼은 org_profile 이름("Lively")을, 메뉴 목록은
      //   registry 이름("라이블리")을 그려 **같은 워크스페이스가 두 이름으로** 보인다(2026-08-19 실측 신고).
      workspace_registry: await (async () => {
        const active = registryModeActive();
        // #2188 — 매니지드는 registry 를 **켜지 않는다**(워크스페이스 축의 권위는 CP 다 — 켜면 CP 캡이 우회된다).
        //  그런데 화면은 "여기서 만들고 부를 수 있나"를 알아야 한다. 그래서 축을 하나 더 둔다:
        //  `active` = 이 박스의 등록부가 도나 / `managed` = CP 가 대신 해 주나. 화면은 둘 중 하나면 UI 를 연다.
        const managed = !!(process.env.LIVELY_TENANT_HEADER_SECRET || "").trim();
        if (!active) return { active, managed, current: currentTenant()?.slug ?? "primary" };
        const slug = currentTenant()?.slug ?? PRIMARY_SLUG;
        const row = await getWorkspaceBySlug(slug).catch(() => null);
        return { active, managed, current: slug, name: row?.name ?? null, kind: row?.kind ?? null };
      })(),
      incognito: ctx?.incognito ?? false,
      // #4480 v2-1 — 앱 주소(<앱>-<워크스페이스>.<이 값>)가 켜진 워크스페이스인가. 화면(web/v2/app-ui.ts)이 앱을 앱 주소 iframe 으로
      //  띄울지 이것으로 정한다(null = 종전 srcdoc). 매니지드에서 그 워크스페이스 컨텍스트가 있을 때만 — 주소에 슬러그가 들어간다.
      //  워크스페이스 단위 스위치(LIVELY_APP_DOMAIN_TENANTS) 밖이면 null — 그 워크스페이스는 종전 srcdoc 그대로다.
      app_domain: managedMode() && currentTenant() ? appDomainFor(currentTenant()?.slug) : null,
    };
  },
};

const whoami: Capability = {
  name: "whoami",
  title: "나는 누구인가(현재 로그인 신원)",
  description:
    "지금 이 세션이 라이블리에 접속한 신원을 반환한다(whoami — 현재 로그인한 사람이 누구인지). " +
    "member_id·표시이름·닉네임·이메일·권한(scopes)·소속 팀·외부 시스템 계정(클릭업·슬랙·깃랩 등 external_id) " +
    "+ 이 요청의 하네스(AI)·터미널 세션·실행 모드. " +
    "⭐ member_id 가 라이블리 전 표면의 사람 축 키다 — 내가 맡은 프로젝트는 project_list_v6 {mine:true}, " +
    "태스크 담당자(assignee)·프로젝트 팀원(project_set_members_v6)·작업 기록(activity_log)의 사람도 전부 이 값. " +
    "'내가 누구지 / 내 프로젝트 뭐지 / 나한테 할당된 거' 류 요청은 이름을 추측하지 말고 여기서 시작한다. 남의 신원은 조회되지 않는다(인자 없음). " +
    "⭐ org.gateway_url 은 사람에게 **화면** 링크를 줄 때 붙일 절대 base 다 — 상대경로를 그 앞에 붙여 곧바로 클릭되는 주소로 만든다" +
    "(화면 `<base>/ui/#/projects2/p/123` · 미리보기 `<base>/preview/<id>/ui/`). 상대경로만 적어 보내지 마라(사람이 못 누른다). " +
    "⚠ **파일은 링크로 주지 않는다 — 세션 안 전체 경로로 준다**(누르면 곁칸 [자료] 뷰어에서 열린다). 파일 웹 주소(`#/f?…` · 서명 주소)는 " +
    "사람이 링크 · URL 을 달라고 했을 때만 준다 — 그 밖엔 턴 끝 훅이 막고 경로로 다시 쓰게 한다(원준 2026-12-06 «앱 안 앱»).",
  scope: null,
  input: {},
  // 회수 진입점 — 세션 첫 동작에서 신원을 물을 수 있어야 하므로 deferred 금지(입력 스키마가 빈 객체라 상시 로드 비용도 최소).
  meta: { "anthropic/alwaysLoad": true },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/me/whoami"], parse: () => ({}) }],
  },
  handler: async (_input, user, ctx) => {
    const memberId = user?.userId ?? "";
    if (!memberId) throw new HttpError(401, "인증이 필요합니다");
    // 신원 보강은 전부 fail-open — 조회가 실패해도 "너는 누구다"(토큰 principal)는 반드시 답한다.
    const [member, teams, org, gwUrl] = await Promise.all([
      getMember(memberId).catch(() => null),
      memberTeams(memberId).catch(() => []),
      getOrgProfile().catch(() => null),
      gatewayUrl().catch(() => null),
    ]);
    const scopes = Array.isArray(user?.scopes) ? user.scopes : [];
    // 앱 세션 토큰(#1780 v2.1 R4-M1) — 앱(제3자 코드)에게는 사람의 **외부 시스템 계정·팀**을 주지 않는다.
    //  동의한 도구가 0 이어도 whoami 는 배관이라 열려 있으므로, 여기서 축약하지 않으면 동의 모델이 뚫린다.
    //  member_id·이름·이메일·scopes 는 남긴다(앱이 "누구 이름으로 도는가" 를 알아야 on_behalf_of 가 성립).
    const isApp = !!user?.appId;
    return {
      // ── 앱 세션이면 그 앱 id(일반 세션 null) — 응답을 읽는 쪽이 축약 사실을 알 수 있게 ──
      app: user?.appId ?? null,
      // ── 사람 축 식별자 ── (member_id = org_member.id. lively 전 표면의 조인 키)
      member_id: memberId,
      display_name: member?.display_name ?? null,
      nickname: member?.nickname ?? null,
      email: member?.email ?? user?.email ?? null,
      kind: member?.kind ?? null,       // human | agent | system
      state: member?.state ?? null,     // active | inactive
      // 토큰 principal 이 org_member 에 없는 경우(정적 토큰 등) false — 이때 이름·팀은 전부 null/빈 배열이다.
      registered: !!member,
      // ── 권한 ── scopes = 이 요청 토큰의 **실효** 권한(멤버 정의와 교집합일 수 있다 — 다르면 member_scopes 와 대조).
      scopes,
      is_admin: isAdmin(user),
      member_scopes: member?.scopes ?? null,
      // ── 새 권한(#5799) ── role = 그 사람의 역할(없으면 null — scopes 로 판정받는 옛 구성원). grants = 이 요청의 **실효** 새 권한
      //  (영역마다 read|write · 역할을 받은 구성원만 — 토큰 · 앱 동의로 좁아졌을 수 있다). 둘 다 null 이면 위 scopes 가 판정한다.
      role: member?.role ?? null,
      grants: user?.grants ?? null,
      //  grant_sources = 권한마다 «어디서 왔나»(본인 역할 role · 본인 개별 권한 own · 소속 팀 team) — 그 사람의 권한 기준(이 요청의 토큰 상한은 반영하지 않는다).
      grant_sources: member?.role ? grantSources(member) : null,
      // ── 외부 시스템에서 나를 가리키는 키(클릭업 assignee·슬랙 user·깃랩 계정 …) ──
      identities: isApp ? [] : (member?.identities ?? []).map((i) => ({
        system: i.system, instance: i.instance ?? null, external_id: i.external_id,
        email: i.email ?? null, display_name: i.display_name ?? null,
      })),
      // ── 얼굴(#4769) — 앱 화면이 라이블리 프로필(아바타 · 글자 · 색)을 그대로 쓰게. **앱 principal 에만** 준다 —
      //  하네스의 whoami 는 늘 로드되는 배관이라 base64 그림을 실으면 세션 컨텍스트를 잡아먹는다(me 를 MCP 에 안 여는 이유와 같다).
      ...(isApp ? { avatar: member?.avatar ?? null, avatar_char: member?.avatar_char ?? null, avatar_color: member?.avatar_color ?? null } : {}),
      // ── 소속 ── (#4233: 팀별 소유/이해관계 카테고리는 분류 담당 개념과 함께 걷었다)
      //  teams = 소속 팀 · groups = 권한 그룹(#5799 — 접근 판정은 둘이 같다. 보이는 자리만 다르다).
      teams: isApp ? [] : teams.filter((t) => t.kind !== "group").map((t) => ({ id: t.id, key: t.key, name: t.name })),
      groups: isApp ? [] : teams.filter((t) => t.kind === "group").map((t) => ({ id: t.id, key: t.key, name: t.name })),
      // ── 이 요청의 접속 신원(게이트웨이가 헤더에서 본 것이 권위 — 자기보고 아님) ──
      session: {
        harness: ctx?.agent ?? null,        // x-lively-harness / User-Agent → claude-code·codex …(#182)
        session_id: ctx?.session ?? null,   // x-lively-session → box-<slug>-<8hex>(#852). 세션 밖이면 null
        mode: ctx?.incognito ? "incognito" : ctx?.readOnly ? "readonly" : "normal", // #1007
        channel: ctx?.source ?? null,       // mcp | web
        token_source: user?.tokenSource ?? null, // static(회수불가) | db | session
      },
      // ── 이 게이트웨이 ── org 프로필이 없어도(등록 전) gateway_url 은 PUBLIC_URL 로 잡힐 수 있어 따로 판단한다.
      org: (org || gwUrl) ? {
        name: org?.display_name ?? org?.name ?? null,
        timezone: org?.timezone ?? null,
        // 사람에게 줄 링크의 **절대 base**(#1169). 상대경로를 이 앞에 붙여 곧바로 클릭되는 주소로 만든다 —
        //  화면은 `<base>/ui/#/projects2/p/123`, 미리보기는 `<base>/preview/<id>/ui/`.
        //  값의 권위는 관리탭 [조직 정보]의 게이트웨이 주소 > PUBLIC_URL(gateway-url.ts). 미설정이면 null.
        gateway_url: gwUrl,
      } : null,
    };
  },
};

// ⚠ 배열 2개로 나눠 내보낸다 — index.ts 의 등록 순서(me → whoami → …)가 tools/list·REST 마운트 순이자
//  표면 스냅샷이라, 한 배열로 합치면 조립자가 그 자리를 표현할 수 없다.
export const meCapabilities: Capability[] = [me];
export const whoamiCapabilities: Capability[] = [whoami];
