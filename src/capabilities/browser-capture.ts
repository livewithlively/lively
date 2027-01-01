// 브라우저 화면의 토큰을 **AI 가 보지 않고** 그 앱의 자격 칸에 바로 저장한다 (#5965 · 원준 2026-12-09 «로그인 말고는 사람이 하지 않게»).
//
//  클릭업 · 피그마 · 깃랩 · Zotero · 깃허브(개인 토큰 길)는 앱 등록 없이 각자의 토큰으로 연결한다. 종전엔 사람이 토큰 화면을 찾아가
//   만들고 복사해 라이블리 칸에 붙여 넣었다. 이제 AI 가 데스크톱 앱 브라우저로 토큰 화면을 열고(로그인만 사람에게) 만들기를 누른 뒤,
//   이 도구가 **서버에서** 그 탭의 값을 읽어(브라우저 중계의 eval — 코드는 서버가 짓는다) 곧바로 본인 금고에 넣는다(saveOwnCredential —
//   me_credential_set 과 같은 유일한 저장 길). AI 에게 돌아가는 것은 saved:true 와 칸 이름뿐이다.
//
//  ⚠ 막는 것
//   · 값은 결과 · 오류 문장 · 호출 기록 어디에도 없다 — 오류는 «몇 개 찾았나» 같은 셈만 말한다. 인자(target · ref · selector)에는 값이 없다.
//   · 저장할 수 있는 칸은 아래 표(CAPTURE_TARGETS)뿐이다. 표 밖의 칸(워크스페이스 LLM 키 · AWS 역할 · AI 로그인 자격 …)은 이 길로 못 넣는다.
//   · 그 앱의 사이트(https)에서 읽은 값만 받는다 — 깃랩은 회사 깃랩이 있어 사이트를 정해 둘 수 없으니, 읽은 사이트가 곧 저장 칸의 구분값(호스트)이다
//     (토큰은 그 토큰을 만든 사이트로만 실려 간다).
//   · 값이 그 앱 토큰 모양이 아니면 저장하지 않는다(엉뚱한 글을 금고에 넣지 않는다). 여러 개면 고르지 않고 ref 를 달라고 한다.
//
//  (#6584 · 대표 결정 2026-12-18) 슬랙 다리 토큰 둘 — 팀 랜딩 온보딩 전용
//   · 칸 둘(slack_bridge_app = 앱 수준 토큰 xapp- · slack_bridge_bot = 봇 토큰 xoxb-)은 본인 금고가 아니라 **조직 금고**로 간다
//     (다리가 읽는 칸 — kind 그대로 · 구분값은 온보딩이 만드는 다리의 id 하나로 고정). 다른 조직 금고 칸은 여전히 이 길로 못 넣는다.
//   · 이 둘은 **계정 서버의 표시가 켜진 워크스페이스의 관리자가, 그 온보딩이 끝나기 전에만** 쓸 수 있다(assertTeamOnboardingOpen —
//     온보딩 도구와 같은 문). 문은 페이지를 읽기 **전에** 본다: 표시가 없으면 탭의 값을 읽지도 않는다.
//   · 슬랙 앱 설정 사이트(api.slack.com · https)에서 읽은 값만, 그 토큰의 꼴(xapp- · xoxb-)일 때만 받는다. 값은 결과 · 오류 · 기록에 없다.
//
//  알아 둘 것: 데스크톱 앱은 AI 가 eval 을 돌린 탭 · 사이트에 암호 관리 값을 넣지 않는다(browser-host opFillSecret) — 이 도구도 eval 길을 쓰므로
//   같은 사이트에 암호 관리 로그인을 넣어야 하면 그 전에 한다(로그인은 토큰을 만들기 전 단계라 보통 순서가 맞다).
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { APP_PRINCIPAL_REFUSAL, isAppPrincipal } from "../browser/relay.js";
import { TEAM_BRIDGE_APP_KIND, TEAM_BRIDGE_BOT_KIND, TEAM_BRIDGE_ID } from "../org/team-onboarding/plan.js";

export interface CaptureTarget {
  /** 본인 금고의 칸 종류 — me_credential_set 의 kind 와 같다. */
  kind: string;
  label: string;
  /** 읽어도 되는 사이트(호스트). null = 아무 https 사이트(깃랩 — 그 호스트가 칸의 구분값). */
  hosts: readonly string[] | null;
  /** 화면 전체에서 찾는 모양(정규식 원문). */
  scan: string;
  /** 짚은 요소(ref · selector)의 값 전체가 이 모양이면 그대로 받는다. */
  shape: RegExp;
  /** 저장할 비밀 아닌 부속(연결 스킬이 me_credential_set 에 주던 값 그대로). */
  meta: Readonly<Record<string, string>>;
  /** 칸의 구분값 — "host" 면 읽은 사이트의 호스트 · "team_bridge" 면 팀 랜딩 온보딩이 만드는 다리의 id(고정). */
  scope: "" | "host" | "team_bridge";
  /**
   * 어느 금고로 가나 — 없으면 본인 금고(me_credential_set 과 같은 칸). "org_team_onboarding" 이면 조직 금고의 슬랙 다리 칸이고,
   *  팀 랜딩 온보딩의 문(표시 · 관리자 · 아직 끝나지 않음)을 지난 요청만 쓴다(#6584).
   */
  vault?: "org_team_onboarding";
  /** 저장 뒤 확인할 도구 한 줄(연결 스킬의 확인 단계와 같다). */
  verify: string;
}

/** 저장할 수 있는 칸 — 이 표가 전부다(시험이 이 목록을 못박는다). */
export const CAPTURE_TARGETS: Readonly<Record<string, CaptureTarget>> = Object.freeze({
  clickup_token: { kind: "clickup_token", label: "클릭업 API 토큰", hosts: ["app.clickup.com"], scan: "pk_\\d+_[A-Za-z0-9]{20,}", shape: /^pk_\d+_[A-Za-z0-9]{20,}$/, meta: { token_prefix: "" }, scope: "", verify: 'me_credential_verify { kind:"clickup_token" }' },
  figma_token: { kind: "figma_token", label: "피그마 개인 액세스 토큰", hosts: ["www.figma.com", "figma.com"], scan: "figd_[A-Za-z0-9_-]{20,}", shape: /^figd_[A-Za-z0-9_-]{20,}$/, meta: { auth_header: "X-Figma-Token", token_prefix: "" }, scope: "", verify: 'me_credential_verify { kind:"figma_token" }' },
  gitlab_pat: { kind: "gitlab_pat", label: "깃랩 개인 액세스 토큰", hosts: null, scan: "glpat-[A-Za-z0-9_.-]{20,}", shape: /^[A-Za-z0-9_][A-Za-z0-9_.-]{19,}$/, meta: { auth_header: "PRIVATE-TOKEN", token_prefix: "" }, scope: "host", verify: 'me_credential_verify { kind:"gitlab_pat", scope_key:"<그 호스트>" }' },
  zotero_token: { kind: "zotero_token", label: "Zotero API 키", hosts: ["www.zotero.org", "zotero.org"], scan: "\\b(?=[A-Za-z0-9]*[0-9])(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{24}\\b", shape: /^(?=.*[0-9])(?=.*[A-Za-z])[A-Za-z0-9]{24}$/, meta: { auth_header: "Zotero-API-Key", token_prefix: "" }, scope: "", verify: 'me_credential_verify { kind:"zotero_token" }' },
  github_pat: { kind: "github_pat", label: "깃허브 개인 토큰", hosts: ["github.com"], scan: "github_pat_[A-Za-z0-9_]{50,}|ghp_[A-Za-z0-9]{36}", shape: /^(github_pat_[A-Za-z0-9_]{50,}|ghp_[A-Za-z0-9]{36})$/, meta: { auth_header: "Authorization", token_prefix: "Bearer " }, scope: "", verify: 'me_credential_verify { kind:"github_pat" }' },
  //  (#6584) 슬랙 다리 토큰 — 조직 금고 · 팀 랜딩 온보딩 전용. 슬랙 앱 설정 사이트(api.slack.com)에서만 읽는다.
  //   앱 수준 토큰: Basic Information ▸ App-Level Tokens 의 만들기 창 · 봇 토큰: OAuth & Permissions 의 Bot User OAuth Token.
  slack_bridge_app: { kind: TEAM_BRIDGE_APP_KIND, label: "슬랙 앱 수준 토큰(xapp-)", hosts: ["api.slack.com"], scan: "xapp-[0-9]-[A-Za-z0-9]+-[0-9]+-[A-Za-z0-9]{16,}", shape: /^xapp-[0-9]-[A-Za-z0-9]+-[0-9]+-[A-Za-z0-9]{16,}$/, meta: {}, scope: "team_bridge", vault: "org_team_onboarding", verify: "org_team_onboarding_run 의 bridge 걸음(토큰 둘이 다 있어야 다리가 선다)" },
  slack_bridge_bot: { kind: TEAM_BRIDGE_BOT_KIND, label: "슬랙 봇 토큰(xoxb-)", hosts: ["api.slack.com"], scan: "xoxb-[0-9]+-[0-9]+-[A-Za-z0-9]{16,}", shape: /^xoxb-[0-9]+-[0-9]+-[A-Za-z0-9]{16,}$/, meta: {}, scope: "team_bridge", vault: "org_team_onboarding", verify: "org_team_onboarding_run 의 bridge 걸음(토큰 둘이 다 있어야 다리가 선다)" },
});
export const CAPTURE_TARGET_NAMES = Object.keys(CAPTURE_TARGETS) as [string, ...string[]];
/** 본인 금고로 가는 칸(누구나 자기 칸에) · 조직 금고로 가는 칸(팀 랜딩 온보딩의 문을 지난 관리자만) — 시험이 두 목록을 따로 못박는다. */
export const OWN_CAPTURE_TARGET_NAMES = CAPTURE_TARGET_NAMES.filter((n) => !CAPTURE_TARGETS[n]!.vault);
export const ORG_CAPTURE_TARGET_NAMES = CAPTURE_TARGET_NAMES.filter((n) => CAPTURE_TARGETS[n]!.vault === "org_team_onboarding");

/** 페이지에서 돌 코드 — 서버가 짓는다(AI 가 준 글은 JSON 으로만 끼운다). eval · new Function 없이(사이트 CSP). 값은 서버로만 돌아온다. */
export function captureSource(o: { ref?: string; selector?: string; scan: string }): string {
  return `(() => {
  const out = { href: location.href, host: location.host, protocol: location.protocol, values: [], miss: '' };
  const REF = ${JSON.stringify(o.ref ?? "")}, SEL = ${JSON.stringify(o.selector ?? "")};
  const valOf = (el) => { const t = el && el.tagName; if (t === 'INPUT' || t === 'TEXTAREA') return String(el.value || ''); return String((el && (el.innerText || el.textContent)) || ''); };
  if (REF) {
    const st = window.__livelyRefs;
    const w = st && st.doc === document ? st.byId.get(REF) : null;
    const el = w && w.deref ? w.deref() : null;
    if (!el) { out.miss = 'ref'; return out; }
    out.values = [valOf(el).trim()];
    return out;
  }
  if (SEL) {
    let els = [];
    try { els = Array.from(document.querySelectorAll(SEL)).slice(0, 20); } catch (e) { out.miss = 'selector'; return out; }
    out.values = els.map((el) => valOf(el).trim()).filter(Boolean);
    return out;
  }
  const re = new RegExp(${JSON.stringify(o.scan)}, 'g');
  const found = new Set();
  const texts = [];
  for (const el of document.querySelectorAll('input, textarea')) { if (el.type !== 'hidden' && el.value) texts.push(el.value); }
  texts.push(document.body ? String(document.body.innerText || '') : '');
  for (const t of texts) { for (const m of t.matchAll(re)) { found.add(m[0]); if (found.size > 10) break; } }
  out.values = Array.from(found);
  return out;
})()`;
}

/** (순수) 페이지가 준 후보 → 저장할 값 하나. 값 자체는 결과로 내지 않는다 — 고른 값만 저장에 쓴다. */
export function pickCaptured(t: CaptureTarget, values: readonly unknown[]): { ok: true; value: string } | { ok: false; found: number; why: "none" | "many" } {
  const re = new RegExp(t.scan, "g");
  const got = new Set<string>();
  for (const raw of values) {
    const v = String(raw ?? "").trim();
    if (!v) continue;
    if (t.shape.test(v)) { got.add(v); continue; }
    for (const m of v.matchAll(re)) got.add(m[0]);
  }
  if (got.size === 1) return { ok: true, value: [...got][0]! };
  return { ok: false, found: got.size, why: got.size === 0 ? "none" : "many" };
}

/** (순수) 읽은 사이트가 그 칸이 받는 사이트인가 → 칸의 구분값. 아니면 null. */
export function siteScope(t: CaptureTarget, page: { protocol?: unknown; host?: unknown }): { ok: true; scope_key: string; host: string } | { ok: false } {
  const host = String(page.host ?? "").toLowerCase();
  if (String(page.protocol ?? "") !== "https:" || !host || host.includes(":")) return { ok: false };
  if (t.hosts && !t.hosts.includes(host)) return { ok: false };
  return { ok: true, scope_key: t.scope === "host" ? host : t.scope === "team_bridge" ? TEAM_BRIDGE_ID : "", host };
}

export interface CaptureDeps {
  /** 이 세션의 탭에서 서버가 지은 코드를 돌린다(브라우저 중계 eval). 결과의 value 가 페이지 코드의 반환값이다. */
  evalInTab: (user: LivelyUser, ctx: CapabilityCtx | undefined, code: string, tab?: string) => Promise<unknown>;
  /** 본인 금고에 넣는다 — saveOwnCredential(me_credential_set 과 같은 길). */
  save: (memberId: string, i: { kind: string; scope_key: string; secret: string; meta: Record<string, unknown>; label: string | null }) => Promise<unknown>;
  /**
   * (#6584) 팀 랜딩 온보딩의 문 — 계정 서버의 표시 · 관리자 · 아직 끝나지 않음. 아니면 던진다(403 · 409). 조직 금고 칸을 받기 전에,
   *  페이지를 읽기 전에 부른다.
   */
  teamOnboardingGate: (user: LivelyUser) => Promise<void>;
  /** (#6584) 조직 금고의 슬랙 다리 칸에 넣는다 — 다리가 읽는 그 칸(owner = gateway). actor 는 넣은 관리자. */
  saveOrgBridgeToken: (actor: string, i: { kind: string; scope_key: string; secret: string }, ctx?: CapabilityCtx) => Promise<unknown>;
}

/** 진짜 바깥(브라우저 중계 · 금고 · 온보딩의 문) — 시험이 일부만 갈아 끼울 때 나머지를 여기서 가져간다. */
export const REAL_DEPS: CaptureDeps = {
  evalInTab: async (user, ctx, code, tab) => (await import("./browser.js")).run(user, ctx, "eval", { code, ...(tab ? { tab } : {}) }, 35_000),
  save: async (memberId, i) => (await import("./member-secret.js")).saveOwnCredential(memberId, i),
  teamOnboardingGate: async (user) => {
    const { assertTeamOnboardingOpen } = await import("./team-onboarding.js");
    const [{ teamOnboardingOn }, { readTeamOnboarding }] = await Promise.all([import("../org/team-onboarding/flag.js"), import("../org/team-onboarding/state.js")]);
    await assertTeamOnboardingOpen(user, { flagOn: teamOnboardingOn, readState: readTeamOnboarding }, "슬랙 다리 토큰을 조직 금고에 넣을");
  },
  saveOrgBridgeToken: async (actor, i, ctx) => {
    const [{ setMemberSecret, GATEWAY_OWNER }, { secretsEnabled }] = await Promise.all([import("../org/credentials/member-secret-store.js"), import("../org/credentials/secret-box.js")]);
    if (!secretsEnabled()) throw new HttpError(400, "라이블리 서버에 암호화 키(CONNECTOR_SECRET_KEY)가 설정되지 않아 인증 정보를 저장할 수 없습니다. 관리자에게 서버 설정을 요청해 주세요.");
    const out = await setMemberSecret(GATEWAY_OWNER, i.kind, i.scope_key, { secret: i.secret, meta: { via: "team_onboarding" }, label: "팀 랜딩 온보딩 — 슬랙 다리" }, actor);
    //  누가 · 언제 · 어느 칸에 넣었나를 남긴다 — 값은 싣지 않는다(칸 이름만).
    const { audit } = await import("../org/store/audit.js");
    await audit("org_team_onboarding", `token:${i.kind}:${i.scope_key}`, "update", null, { tool: "browser_capture_secret", vault: "org", kind: i.kind, scope_key: i.scope_key },
      actor, ctx?.source ?? "mcp", { tokenHashPrefix: ctx?.tokenHashPrefix ?? null, ip: ctx?.ip ?? null }).catch(() => {});
    return out;
  },
};

const INPUT = {
  target: z.enum(CAPTURE_TARGET_NAMES).describe("저장할 칸 — clickup_token · figma_token · gitlab_pat · zotero_token · github_pat(이 밖은 받지 않는다). slack_bridge_app · slack_bridge_bot 은 팀 랜딩 온보딩 대상 워크스페이스의 관리자만(조직 금고의 슬랙 다리 칸 — 그 밖에서는 거절)"),
  ref: z.string().max(16).optional().describe("토큰이 든 요소의 ref(값이 화면에 나오기 **전에** browser_read 로 받아 둔 것). 생략하면 화면 전체에서 그 앱 토큰 모양을 찾는다"),
  selector: z.string().max(300).optional().describe("ref 대신 CSS 선택자(그 요소의 값 · 글을 읽는다)"),
  tab: z.string().max(16).optional().describe("탭 번호(browser_tabs 가 주는 tab). 생략하면 이 세션이 지금 쓰는 탭"),
};

/** 화면 주소(POST) 본문 → 입력. 저장하는 도구는 POST 마운트를 둬서 읽기전용 세션에서 막힌다(capMutates · readonly 불변식). */
const parseBody = (req: { body?: unknown }): Record<string, unknown> => {
  const r = z.object(INPUT).safeParse(req.body ?? {});
  if (!r.success) throw new HttpError(400, "입력이 올바르지 않습니다 — " + r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(본문)"}: ${i.message}`).join(" · "));
  return r.data as Record<string, unknown>;
};
type Input = z.infer<z.ZodObject<typeof INPUT>>;

export function makeBrowserCaptureCapability(deps: CaptureDeps = REAL_DEPS): Capability {
  return {
    name: "browser_capture_secret",
    title: "브라우저의 토큰을 보지 않고 저장",
    description:
      "브라우저 탭에 보이는 앱 토큰(클릭업 API 토큰 · 피그마 · 깃랩 · 깃허브 개인 토큰 · Zotero 키)을 **읽어 오지 않고** 내 자격 칸(me_credential_set 과 같은 칸)에 바로 저장한다. " +
      "값은 서버에서만 다루고 결과에는 saved 와 칸 이름만 온다. 토큰이 화면에 나온 뒤에는 browser_read · browser_text · browser_screenshot 을 부르지 말고 곧바로 이것을 부른다. " +
      "ref · selector 를 안 주면 화면 전체에서 그 앱 토큰 모양을 찾는다(하나일 때만 저장). 그 앱 사이트(https)에서만 된다 — 깃랩은 읽은 사이트가 칸의 호스트가 된다. 저장 뒤 결과의 next 대로 확인한다. " +
      "슬랙 다리 토큰 둘(slack_bridge_app = 앱 수준 토큰 xapp- · slack_bridge_bot = 봇 토큰 xoxb-)은 내 칸이 아니라 조직 금고의 슬랙 다리 칸으로 가고, 팀 랜딩 온보딩 대상 워크스페이스의 관리자가 그 온보딩을 끝내기 전에만 된다(슬랙 앱 설정 사이트 api.slack.com 에서).",
    scope: "memory",
    input: INPUT,
    expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/browser/capture-secret"], parse: parseBody }] },
    handler: async (input: Input, user: LivelyUser, ctx?: CapabilityCtx) => {
      if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
      if (isAppPrincipal(user)) throw new HttpError(403, APP_PRINCIPAL_REFUSAL);
      const name = String(input?.target ?? "");
      const t = Object.prototype.hasOwnProperty.call(CAPTURE_TARGETS, name) ? CAPTURE_TARGETS[name] : undefined;
      if (!t) throw new HttpError(400, `이 칸은 저장할 수 없습니다 — ${OWN_CAPTURE_TARGET_NAMES.join(" · ")} 만 됩니다`);
      //  (#6584) 조직 금고로 가는 칸은 팀 랜딩 온보딩의 문을 먼저 지난다 — 표시가 없는 워크스페이스에서는 탭을 읽지도 않고 거절한다.
      if (t.vault === "org_team_onboarding") await deps.teamOnboardingGate(user);
      const out = (await deps.evalInTab(user, ctx, captureSource({ ref: input.ref, selector: input.selector, scan: t.scan }), input.tab)) as { value?: unknown } | null;
      const page = (out?.value ?? null) as { host?: unknown; protocol?: unknown; values?: unknown; miss?: unknown } | null;
      if (!page || typeof page !== "object") throw new HttpError(502, "탭에서 값을 찾지 못했습니다 — 페이지가 바뀌었는지 browser_navigate 결과를 확인하세요");
      if (page.miss === "ref") throw new HttpError(404, "ref 가 가리키던 요소가 이 페이지에 없습니다 — ref 없이 다시 부르면 화면 전체에서 찾습니다");
      if (page.miss === "selector") throw new HttpError(400, "selector 가 올바르지 않습니다");
      const site = siteScope(t, page);
      if (!site.ok) throw new HttpError(403, `${t.label}은(는) 그 앱 사이트(https${t.hosts ? " · " + t.hosts.join(" · ") : ""})에서만 저장합니다 — 지금 탭은 다른 사이트입니다`);
      const pick = pickCaptured(t, Array.isArray(page.values) ? page.values : []);
      if (!pick.ok) {
        throw new HttpError(pick.why === "none" ? 404 : 409, pick.why === "none"
          ? `${t.label} 모양의 값을 화면에서 찾지 못했습니다 — 토큰을 만든 직후 화면인지 보고, 가려져 있으면 [보기]를 누른 뒤 다시 부르세요`
          : `${t.label} 모양의 값이 ${pick.found}개 보입니다 — 새로 만든 토큰이 든 요소의 ref 를 주세요(값은 읽지 말고, 값이 나오기 전에 받아 둔 ref)`);
      }
      if (t.vault === "org_team_onboarding") {
        await deps.saveOrgBridgeToken(user.userId, { kind: t.kind, scope_key: site.scope_key, secret: pick.value }, ctx);
        return {
          saved: true, target: name, kind: t.kind, scope_key: site.scope_key, site: site.host, vault: "org",
          next: `조직 금고의 ${t.kind}:${site.scope_key} 칸에 넣었습니다. 토큰 둘(slack_bridge_app · slack_bridge_bot)이 다 들어가면 ${t.verify}. 토큰이 보이는 화면은 닫거나 벗어나세요.`,
        };
      }
      await deps.save(user.userId, { kind: t.kind, scope_key: site.scope_key, secret: pick.value, meta: { ...t.meta }, label: null });
      return {
        saved: true, target: name, kind: t.kind, scope_key: site.scope_key, site: site.host,
        next: `${t.verify} 로 통하는지 확인하고, 토큰 화면은 browser_navigate 로 벗어나세요(about:blank).`,
      };
    },
  };
}

export const browserCaptureCapabilities: Capability[] = [makeBrowserCaptureCapability()];
