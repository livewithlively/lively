// delivery ▸ managed-cp — 매니지드에서 **컨트롤플레인(app.lvly.io)에 대신 물어보는 통로** (#2188)
//
// ── 규약: 화면은 코어에, 실행은 CP 에 ────────────────────────────────────────
// #1876(회원 탈퇴)이 세운 규약을 그대로 잇는다. 그때 배운 것은 이랬다 — 로그인해서 쓰고 있는 사람에게
//  "그건 밖에 나가서 하세요" 라고 말하는 화면은 **기능이 없는 것과 같다**.
//
// 2026-08-27 장원준 신고 셋이 같은 자리였다:
//   ① 가입 때 정한 이름이 워크스페이스에 안 붙는다("내 워크스페이스" 로 굳음)
//   ② 「새 워크스페이스」가 app.lvly.io 링크 + 새 탭 — *"????? 이건 왜..? 앱에서처럼 해줘"*
//   ③ app.lvly.io 에서 만든 워크스페이스가 게이트웨이 스위처에 **안 나타난다**
//
// ⚠ 답은 "테넌트 안에서 registry 를 켜는 것"이 아니다 — 그러면 워크스페이스 축의 권위가 둘이 되고
//  CP 의 캡(계정당 워크스페이스 수·인원)이 우회된다(org/tenancy/activate.ts opt-out 머리말).
//  여기서는 **묻고 전달만** 한다. 캡·소유권·프로비저닝 판정은 전부 CP 가 그대로 한다.
//
// ── 신뢰 재료(새로 만들지 않았다) ────────────────────────────────────────────
//  · 내가 누구인지        = 이 요청의 사람 세션(principal)
//  · 내 CP 계정 id        = `org_member.identities` 의 `lvly_account`(프로비저닝이 심는다)
//  · CP 를 부를 자격      = CP↔코어가 이미 공유하는 `LIVELY_TENANT_HEADER_SECRET`
//  · 내가 어느 테넌트인지 = `currentTenant().slug`
//
// ⚠ **계정 id 는 화면이 보내는 값이 아니라 서버가 자기 신원에서 뽑는다.** 받으면 남의 계정으로
//  워크스페이스를 만들거나 남의 명부를 읽는 통로가 된다(#1876 와 같은 이유).

import { HttpError } from "../rest-util.js";
import type { LivelyUser } from "../../context.js";
import { getMember } from "../../org/store.js";
import { getRuntimeConfig } from "../../org/store/runtime-config.js";
import { currentTenant } from "../../org/tenant-context.js";
import { teamOnboardingOn } from "../../org/team-onboarding/flag.js";
import { actorOf } from "./shared.js";
import { logger } from "../../log.js";

export interface CpTarget { base: string; secret: string; slug: string; accountId: string; }

/**
 * 이 배포가 매니지드인가 — 노브 하나(`workspace_hub_url`)로 가른다. 그 노브의 정의 자체가
 *  "null = 셀프호스트"이고, 화면의 항목 노출도 같은 값을 본다(축을 둘로 늘리지 않는다 — #1876 선례).
 */
export async function hubOrigin(): Promise<string | null> {
  const cfg = await getRuntimeConfig();
  const hub = (cfg.workspace_hub_url || "").trim();
  if (!hub) return null;
  try { return new URL(hub).origin; } catch {
    // 노브가 켜져 있는데 주소가 깨졌다 — 셀프호스트로 떨어뜨리면 **없는 기능을 있다고 그린다**. 여기서 끊는다.
    throw new HttpError(400, "계정 서버 주소가 올바르지 않습니다 — 관리자에게 알려 주세요.");
  }
}

/**
 * 매니지드에서 이 요청을 CP 로 넘길 수 있나. 하나라도 없으면 **반쯤 구성된 박스**라 조용히 넘기지 않는다.
 * 던지지 않고 null 을 주는 판(`optional`)은 목록처럼 "없으면 그냥 빈 화면" 이어도 되는 자리가 쓴다.
 */
export async function resolveCpTarget(user: LivelyUser, opts: { optional?: boolean } = {}): Promise<CpTarget | null> {
  const base = await hubOrigin();
  if (!base) return opts.optional ? null : fail("이 워크스페이스는 라이블리가 운영하는 계정 체계를 쓰지 않습니다.");
  const secret = (process.env.LIVELY_TENANT_HEADER_SECRET || "").trim();
  const tenant = currentTenant();
  if (!secret || !tenant) return opts.optional ? null : fail("이 게이트웨이는 계정 서버와 연결돼 있지 않습니다 — 관리자에게 알려 주세요.");
  const me = await getMember(actorOf(user));
  if (!me) throw new HttpError(403, "사용자 신원이 없습니다");
  const accountId = (me.identities ?? []).find((i) => i.system === "lvly_account")?.external_id ?? "";
  if (!accountId) {
    return opts.optional ? null : fail("이 구성원은 라이블리 계정과 연결돼 있지 않습니다 — 관리자에게 요청하세요.");
  }
  return { base, secret, slug: tenant.slug, accountId };
}

function fail(msg: string): never { throw new HttpError(400, msg); }

/**
 * CP 호출. 계정 id 는 **여기서** 실린다(호출부가 넣지 않는다 — 넣을 수 있으면 언젠가 남의 것이 실린다).
 * ⚠ CP 가 안 잡히면 502 로 끊는다. "빈 목록"으로 떨어뜨리면 사람은 **워크스페이스가 사라졌다**고 읽는다.
 */
export async function callCp<T>(
  t: CpTarget, path: string, body: Record<string, unknown> = {}, opts: { timeoutMs?: number } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${t.base}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-lively-tenant-auth": t.secret,
        "x-lively-tenant": t.slug,
      },
      body: JSON.stringify({ ...body, account_id: t.accountId }),
      //  기본 20초. 메일까지 보내는 창구(초대·다시 보내기)는 CP 안의 SES 호출(최대 20초)이 얹히므로 더 길게 준다(#3834) —
      //   여기서 먼저 끊으면 초대는 발급됐는데 화면은 502 가 되어 사람이 링크를 잃는다.
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
  } catch {
    throw new HttpError(502, "계정 서버에 연결하지 못했습니다 — 잠시 뒤 다시 시도해 주세요.");
  }
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* JSON 이 아니면 상태코드로만 판단 */ }
  if (!res.ok) {
    const msg = (json && typeof json === "object" && "error" in json) ? String((json as { error: unknown }).error) : "";
    // 400 은 CP 가 사람에게 할 말이 있는 경우(캡 초과·중복 초대 등) — 문구를 그대로 전한다.
    throw new HttpError(res.status === 400 || res.status === 403 ? res.status : 502, msg || `계정 서버 오류(${res.status})`);
  }
  return json as T;
}

/** 실패해도 지금 하던 일을 막지 않는 부수효과용(예: 온보딩이 이름을 알려 주는 것). */
export async function callCpBestEffort(t: CpTarget | null, path: string, body: Record<string, unknown> = {}): Promise<void> {
  if (!t) return;
  try { await callCp(t, path, body); }
  catch (err) { logger.warn({ err, path }, "CP 부수호출 실패(무시)"); }
}

// ── 앱 필수 온보딩(#5965) — «이 워크스페이스에서 처음 설정을 마쳤다» 를 계정 서버에 알린다 ──────────
//
//  새 멤버십은 계정 서버에 «아직 앱을 거치지 않음»(app_gate=pending)으로 태어나고, 그동안 웹 화면은 홈 위 모달로 잠긴다(아래 «앱 문»).
//   문이 닫히는 정본 자리는 **앱 세션의 첫 입장**이다(계정 서버). 여기서 보내는 신호는 그 뒤에 오는 두 번째 자리다 —
//   입장 때 닫기가 실패했던 멤버십을 처음 설정이 끝나는 순간 마저 닫는다(pending → done).
//  ⚠ 이 신호를 믿어도 되는 이유: pending 인 사람의 웹 화면은 처음 설정에 닿지 못한다(모달이 막는다). 그러니
//   «여기서 처음 설정을 마쳤다» 는 곧 «앱에서 마쳤다» 다. 화면이 보낸 표식은 근거로 쓰지 않는다 — 서버가 아는 사실(onboarded_at)만.
//  ⚠ 두 자리에서 알린다 — 처음 설정을 끝내는 순간과, 그 뒤의 부팅(me). 이미 알린 사람은 프로세스 안에서 다시 묻지 않고,
//   실패하면 잠시 뒤 다시 한다. 대상이 아닌 멤버십에는 계정 서버가 아무것도 바꾸지 않는다(pending 인 행만 닫는다) — 여러 번 가도 안전하다.

/** 실패한 신호를 다시 보내기까지 — 계정 서버가 죽어 있을 때 부팅마다 두드리지 않게. */
export const APP_ONBOARDED_RETRY_MS = 5 * 60 * 1000;
/** «알릴 곳이 없다» 를 다시 확인하기까지 — 계정 연결은 나중에 생길 수 있다(영영 안 묻으면 그 사람의 문이 재시작까지 안 닫힌다). */
export const APP_ONBOARDED_NONE_RETRY_MS = 30 * 60 * 1000;
/** 기억하는 (워크스페이스 · 사람) 수의 상한 — 넘으면 비운다(다시 한 번씩 알릴 뿐이다). */
export const APP_ONBOARDED_KEYS_MAX = 20_000;

export type OnceSignalResult = "sent" | "none" | "skipped" | "failed";

/**
 * **순수** — «키마다 성공할 때까지, 실패하면 간격을 두고» 한 번만 보내는 문.
 *  send 가 true = 보냈다(다시 안 보낸다) · false = 보낼 곳이 없다(noneRetryMs 뒤 다시 확인) · 던짐 = 실패(retryMs 뒤 다시).
 *  같은 키가 도는 중에 또 오면 건너뛴다(겹쳐 보내지 않는다).
 */
export function createOnceSignal<A>(o: { send: (key: string, arg: A) => Promise<boolean>; now?: () => number; retryMs?: number; noneRetryMs?: number; max?: number }) {
  const now = o.now ?? Date.now;
  const retryMs = o.retryMs ?? APP_ONBOARDED_RETRY_MS;
  const noneRetryMs = o.noneRetryMs ?? APP_ONBOARDED_NONE_RETRY_MS;
  const max = o.max ?? APP_ONBOARDED_KEYS_MAX;
  const until = new Map<string, number>();   // 이 시각 전에는 다시 보내지 않는다(Infinity = 끝남 · 도는 중)
  return {
    async signal(key: string, arg: A): Promise<OnceSignalResult> {
      if (!key) return "skipped";
      if (now() < (until.get(key) ?? 0)) return "skipped";
      if (until.size >= max && !until.has(key)) until.clear();
      until.set(key, Infinity);
      try {
        if (await o.send(key, arg)) return "sent";
        until.set(key, now() + noneRetryMs);
        return "none";
      } catch { until.set(key, now() + retryMs); return "failed"; }
    },
    size: () => until.size,
  };
}

const appOnboardedGate = createOnceSignal<LivelyUser>({
  async send(_key, user) {
    const t = await resolveCpTarget(user, { optional: true });
    if (!t) return false;   // 셀프호스트 · 계정과 안 이어진 구성원 — 알릴 곳이 없다
    await callCp(t, "/api/tenant/app-onboarded", {}, { timeoutMs: 8_000 });
    return true;
  },
});

/**
 * 이 사람이 이 워크스페이스에서 처음 설정을 마쳤다고 계정 서버에 알린다. **던지지 않는다** — 실패해도 하던 일은 그대로다.
 *  부르는 쪽이 «마쳤다»(onboarded_at)를 확인하고 부른다. 키는 (워크스페이스 · 사람)이다 — 한 프로세스가 여러 워크스페이스를 받는다.
 */
export async function signalAppOnboarded(user: LivelyUser): Promise<OnceSignalResult> {
  const userId = user?.userId;
  if (!userId) return "skipped";
  const key = `${currentTenant()?.slug ?? ""}\n${userId}`;
  const r = await appOnboardedGate.signal(key, user);
  if (r === "failed") logger.warn({ userId }, "CP 앱 온보딩 완료 신호 실패 — 다음 부팅에서 다시 보낸다");
  return r;
}

// ── 앱 문(#5965 · 2026-12-07 셀프서브 온보딩) — «이 멤버십이 아직 앱을 거치지 않았나» 를 계정 서버에서 읽는다 ──────────
//
//  가입과 워크스페이스 만들기는 웹에서 한다. 새 멤버십은 계정 서버에 app_gate='pending' 으로 태어나고, **웹 화면이 그 값을 보고
//   스스로 잠근다** — 홈 위에 «동료 초대 → 앱 받기 → 소개» 모달을 띄운다(web/v2/app-gate.ts). 앱 세션으로 한 번 들어오면 done.
//  계정 서버는 웹 입장을 막지 않는다. 그래서 이 값은 «앱을 쓰게 이끄는» 표식이지 접근 통제가 아니다.
//  ⚠ 못 읽으면 **잠그지 않는다**(state=null). 계정 서버가 잠깐 죽었다고 워크스페이스 화면이 통째로 막히면 안 된다.

/** 화면에 주는 앱 문 상태. state=null = 대상 아님(셀프호스트 · 이 정책 전의 멤버십 · 스위치 꺼짐 · 못 읽음). */
export interface AppGateView {
  state: "pending" | "done" | null;
  /** «앱에서 열기» 화면(계정 서버) — 앱을 바로 여는 주소(launch_url)가 없을 때의 길이다. 대상이 아니면 null. */
  open_url: string | null;
  /** (2026-12-08) 앱을 **바로** 여는 주소 — 계정 서버가 화면 없이 앱 주소(lively://)로 돌려보낸다. 옛 계정 서버면 null. */
  launch_url: string | null;
  /** (2026-12-08) 설치 파일을 계정 서버가 중계해 내려보내는 주소(base/<os>?pid=)와 받은 양을 읽는 주소. 옛 계정 서버면 null. */
  download: { base: string; progress: string } | null;
  /** 이 워크스페이스(계정 서버의 id · 이름) — 모달이 초대 API 에 넘기고 제목에 쓴다. */
  workspace: { id: string; name: string } | null;
  /** 동료 초대 장면을 보여 줄까 — 관리자만 초대할 수 있다. */
  can_invite: boolean;
  /**
   * (#6074) 이 계정 서버의 데스크톱 앱을 여는 스킴 — 운영은 `lively`, QA 서버(qa.lvly.io)는 `lively-qa`(시험용 번들).
   *  웹이 계정 서버를 거치지 않고 앱을 직접 여는 자리(가져오기의 [앱에서 가져오기] · apps/builtin/connect/ui/app.ts)가 쓴다.
   *  옛 계정 서버(칸 없음) · 꼴이 어긋난 값은 null — 화면은 `lively` 로 연다. 문 상태와 상관없이 준다.
   */
  scheme: string | null;
  /** 팀 온보딩(lvly.io/team)이 세운 워크스페이스인가 — 참일 때만 앱 받기 창이 팀용 얼굴(리브 소개)로 선다. 없으면 일반 얼굴이다. */
  team?: boolean;
}
export const NO_APP_GATE: AppGateView = { state: null, open_url: null, launch_url: null, download: null, workspace: null, can_invite: false, scheme: null };

/** 앱을 여는 스킴의 꼴 — `lively` 또는 `lively-<소문자·숫자 1~20>`. 이 값은 브라우저가 여는 주소의 맨 앞에 그대로 실린다. */
export const APP_LINK_SCHEME_RE = /^lively(-[a-z0-9]{1,20})?$/;

/**
 * **순수** — 계정 서버의 합류 정보(POST /api/tenant/membership 의 답)에서 화면에 줄 것만 고른다.
 *  · 모르는 상태 값은 «대상 아님» 으로 접는다.
 *  · 여는 주소는 **그 계정 서버의 주소일 때만** 쓴다 — 아니면 버리고 기본 주소(`<base>/get-app`)를 쓴다.
 *    (화면이 이 주소로 사람을 보낸다. 답이 오염됐다고 다른 사이트로 보내는 통로가 되면 안 된다.)
 *  · 바로 여는 주소 · 내려받기 주소도 같다 — 그 계정 서버의 정해진 경로(`/app/open` · `/dl/desktop` · `/dl/progress`)일 때만 쓰고,
 *    아니면 **없는 것**(null)으로 둔다. 없으면 화면은 종전 길(«앱에서 열기» 화면 · 원본 내려받기)로 간다.
 *  · 앱을 여는 스킴(app_link_scheme)은 앱 스킴 꼴(APP_LINK_SCHEME_RE)일 때만 쓰고, 문 상태가 대상 아님이어도 싣는다.
 *  · «그 계정 서버의 주소» 는 허브 주소와 같은 출처이거나 그 **상위 도메인**이다(trustedCpOrigin — #6051 로 계정 화면이 lvly.io 로 갔다).
 */
export function appGateView(r: unknown, base: string): AppGateView {
  if (!r || typeof r !== "object") return NO_APP_GATE;
  const o = r as Record<string, unknown>;
  //  스킴은 문 상태와 따로 간다 — 문 대상이 아닌 멤버십도 웹에서 앱을 연다(#6074).
  const scheme = typeof o.app_link_scheme === "string" && APP_LINK_SCHEME_RE.test(o.app_link_scheme) ? o.app_link_scheme : null;
  const state = o.app_gate === "pending" || o.app_gate === "done" ? o.app_gate : null;
  if (!state) return scheme ? { ...NO_APP_GATE, scheme } : NO_APP_GATE;
  const origin = String(base || "").replace(/\/+$/, "");
  //  받은 주소가 «믿는 출처 + 정해진 경로»(질의는 붙어도 된다)일 때만 그대로 쓴다.
  const onPath = (url: unknown, p: string): string | null => {
    if (typeof url !== "string" || !origin) return null;
    const at = trustedCpOrigin(url, origin);
    return at && (url === `${at}${p}` || url.startsWith(`${at}${p}?`)) ? url : null;
  };
  const open_url = onPath(o.app_open_url, "/get-app") ?? (origin ? `${origin}/get-app` : null);
  const w = o.workspace && typeof o.workspace === "object" ? (o.workspace as Record<string, unknown>) : null;
  const workspace = w && typeof w.id === "string" && w.id && typeof w.name === "string" ? { id: w.id, name: w.name } : null;
  const launch_url = onPath(o.app_launch_url, "/app/open");
  const d = o.app_download && typeof o.app_download === "object" ? (o.app_download as Record<string, unknown>) : null;
  //  받기와 받은 양 읽기는 **한 출처**여야 한다 — 받은 양은 받기를 중계한 그 서버의 메모리에 있다.
  const dlAt = origin && d && typeof d.base === "string" ? trustedCpOrigin(d.base, origin) : null;
  const download = dlAt && d && d.base === `${dlAt}/dl/desktop` && d.progress === `${dlAt}/dl/progress`
    ? { base: `${dlAt}/dl/desktop`, progress: `${dlAt}/dl/progress` } : null;
  return { state, open_url, launch_url, download, workspace, can_invite: o.role === "owner", scheme };
}

/**
 * **순수** — 계정 서버가 준 주소의 출처를 믿어도 되나. 믿으면 그 출처(`https://lvly.io`), 아니면 null.
 *  허브 출처(`base` — `workspace_hub_url` 의 출처, 운영은 `https://app.lvly.io`)와 **같거나**, 허브 호스트의 **상위 도메인**일 때만 믿는다.
 *  ★ 2026-12-10(#6051) 계정 서버가 사람이 보는 주소를 lvly.io 로 옮겼다. 로그인 쿠키가 거기 있어서 계정 서버는 받기 · 앱 바로 열기 주소를
 *   lvly.io 로 준다(lvly-cloud tenant-workspace-routes.ts). 같은 출처만 믿던 탓에 그 주소를 모두 버렸고, 그 뒤로 받는 동안 % 가 안 뜨고
 *   (원본에서 바로 받음) [라이블리 열기] 가 앱 대신 계정 서버의 «앱에서 열기» 화면으로 갔다(2026-12-12 원준 신고).
 *  ⚠ 하위 도메인(`<slug>.app.lvly.io` — 워크스페이스 · 프리뷰 서버가 도는 자리)과 옆 도메인(`admin.lvly.io`)은 믿지 않는다.
 *    점이 없는 이름(`io`), 프로토콜 · 포트가 다른 주소, 사용자 정보가 붙은 주소도 믿지 않는다. 허브가 IP 주소면 같은 주소만 믿는다.
 */
export function trustedCpOrigin(url: string, base: string): string | null {
  let u: URL, b: URL;
  try { u = new URL(url); b = new URL(base); } catch { return null; }
  if (u.protocol !== b.protocol || u.port !== b.port || u.username || u.password) return null;
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const h = u.hostname.toLowerCase(), bh = b.hostname.toLowerCase();
  if (h === bh) return u.origin;
  const ip = /^\d+(\.\d+){3}$/.test(bh) || bh.startsWith("[");
  return !ip && h.includes(".") && bh.endsWith(`.${h}`) ? u.origin : null;
}

/** 이 사람의 앱 문 상태. **던지지 않는다** — 알릴 곳이 없거나(셀프호스트) 못 읽으면 «대상 아님» 이다. */
export async function readAppGate(user: LivelyUser): Promise<AppGateView> {
  try {
    const t = await resolveCpTarget(user, { optional: true });
    if (!t) return NO_APP_GATE;
    //  팀 온보딩 표시는 함께 묻는다 — 던지지 않고(모르면 거짓) 1.5초 안에 답한다. 문 대상이 아니면 싣지 않는다.
    const [r, team] = await Promise.all([callCp<unknown>(t, "/api/tenant/membership", {}, { timeoutMs: 6_000 }), teamOnboardingOn()]);
    const view = appGateView(r, t.base);
    return view.state ? { ...view, team } : view;
  } catch (err) {
    logger.warn({ err }, "CP 앱 문 상태 조회 실패 — 잠그지 않고 연다");
    return NO_APP_GATE;
  }
}

// ── 설정 «사용량»(#5965) — 계정 사용량과 한도를 계정 서버에 묻는다 ──────────────────────────────
//  원준 2026-12-09: «app.lvly.io/usage 이 화면도 설정 사이드바에 통합». 판정(정상 · 임박 · 넘음 · 유예)은 계정 서버의 것을 그대로 쓴다 —
//   여기서 다시 재지 않는다. 셀프호스트(계정 서버 없음)는 available:false — 화면이 탭을 그리지 않는다.
//  ⚠ 못 물었을 때 «정상» 으로 떨어뜨리지 않는다 — 계정 서버 오류는 그대로 던져 화면이 «불러오지 못했습니다» 를 그린다.
export async function readMyUsage(user: LivelyUser): Promise<{ available: false } | ({ available: true } & Record<string, unknown>)> {
  const t = await resolveCpTarget(user, { optional: true });
  if (!t) return { available: false };
  const r = await callCp<Record<string, unknown>>(t, "/api/tenant/usage", {}, { timeoutMs: 10_000 });
  return { ...(r && typeof r === "object" ? r : {}), available: true };
}

// ── CP 응답 모양(코어가 그대로 화면에 넘기는 것) ─────────────────────────────
export interface CpWorkspace {
  id: string; name: string; slug: string;
  kind: "personal" | "team";
  role: string; member_count: number; pending_invites: number;
  /** #1875 D5″ — 어드민 수. 화면의 ✕ 가 «그냥 나가기» 와 «넘기고 나가기» 를 이 값으로 가른다. */
  owner_count: number;
  /** #2188 — 사람이 정한 얼굴(색·글자). CP workspaces.face. 없으면 화면이 파생한다. */
  face?: { color?: string; char?: string } | null;
  tenant_state: string | null;
  /** 이 워크스페이스로 들어가는 주소. **매니지드에서 전환은 헤더가 아니라 이동이다** — 워크스페이스마다
   *  테넌트가 다르고 주소도 다르다(1:1). CP 가 SSO 를 태워 그 게이트웨이로 보낸다. */
  enter_url: string;
  is_current: boolean;
}
