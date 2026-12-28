// 자료 정리 승인(사람이 자리에 없을 때 도는 AI 작업의 자격 · 안에서는 «헤드리스 로그인») — AI 세션이 대신 하는 도구 (#5965).
//
//  사람이 [연결] 허브에서 «Claude 자료 정리 승인» 을 누르면 그 세션의 AI 가 데스크톱 앱 브라우저로 승인을 끝낸다(liv-connect 스킬).
//   AI 가 하는 일: 상태 보기 → 시작(승인 주소) → 브라우저로 열기 → 로그인만 사람에게 → [승인] 누르기 → 결과 화면의 일회용 코드를 붙여넣기 → 확인.
//  본문은 화면(REST /api/ui/me/headless-login/*)과 **같은 함수**다(terminal/headless-login-service.ts) — 판 위임 · 격리 박스 자리 · 저장 판정이 한 벌.
//  ⚠ 붙여넣는 코드는 어디로도 되돌려주지 않는다 — 결과 · 오류 문장 · 호출 기록(tool-log SECRET_ARG_FIELDS) 어디에도.
//   오류 문장은 아래 scrub 이 코드를 지운 뒤에 낸다(자리 셸 명령이 실패하면 그 명령 — 코드가 든 — 이 오류에 실려 올 수 있다).
import { z } from "zod";
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { APP_PRINCIPAL_REFUSAL, isAppPrincipal } from "../browser/relay.js";
import { HEADLESS_LABEL, HEADLESS_LOGIN_HARNESSES, isHeadlessLoginHarness, type HeadlessLoginHarness } from "../terminal/headless-login-flow.js";

/** 서비스 한 벌(시험 seam) — 실제는 terminal/headless-login-service.ts(게이트웨이 전용이라 부를 때 싣는다). */
export interface HeadlessLoginDeps {
  start: (u: LivelyUser, h: HeadlessLoginHarness, o: { restart?: boolean }) => Promise<unknown>;
  state: (u: LivelyUser, h: HeadlessLoginHarness) => Promise<Record<string, unknown>>;
  paste: (u: LivelyUser, h: HeadlessLoginHarness, code: string) => Promise<unknown>;
  cancel: (u: LivelyUser, h: HeadlessLoginHarness) => Promise<unknown>;
  /** 저장된 자격이 있나(+ 연결 뒤 실패) — [내 AI 계정] 행과 같은 판정. */
  status: (u: LivelyUser) => Promise<{
    harnesses: Array<{ key: string; connected: boolean; failure?: { plan?: boolean } | null; needed?: boolean; need_reason?: string }>;
    runner?: { member?: string | null; name?: string | null } | null;
    needed?: boolean;
  }>;
  sleep: (ms: number) => Promise<void>;
}

const REAL_DEPS: HeadlessLoginDeps = {
  start: async (u, h, o) => (await import("../terminal/headless-login-service.js")).headlessLoginStart(u, h, o),
  state: async (u, h) => (await (await import("../terminal/headless-login-service.js")).headlessLoginState(u, h)) as unknown as Record<string, unknown>,
  paste: async (u, h, c) => (await import("../terminal/headless-login-service.js")).headlessLoginPaste(u, h, c),
  cancel: async (u, h) => (await import("../terminal/headless-login-service.js")).headlessLoginCancel(u, h),
  status: async (u) => (await import("../terminal/headless-login-service.js")).headlessStatusOf(u) as never,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** 진행 중인 단계 — 이때는 «승인이 걸려 있다»(pending). */
const PENDING_STEPS = new Set(["starting", "open-url", "paste-code", "waiting"]);
/** 시작 뒤 주소가 찍힐 때까지 기다리는 한도(러너가 몇 초 걸린다). */
const START_WAIT_MS = 20_000;
const START_POLL_MS = 1_500;

/** 오류 문장에서 코드를 지운다 — 그대로 · 앞뒤 공백 뗀 것 · # 앞뒤 조각까지. 짧은 조각(4자 미만)은 오탐이라 두지 않는다. */
export function scrubCode(msg: string, code: string): string {
  let out = String(msg ?? "");
  const v = String(code ?? "").trim();
  const parts = new Set([String(code ?? ""), v, ...v.split("#")].filter((p) => p.length >= 4));
  for (const p of [...parts].sort((a, b) => b.length - a.length)) out = out.split(p).join("[코드]");
  return out;
}

function guard(user: LivelyUser): void {
  if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
  if (isAppPrincipal(user)) throw new HttpError(403, APP_PRINCIPAL_REFUSAL);
}

function harnessOf(v: unknown): HeadlessLoginHarness {
  const h = String(v ?? "claude").trim() || "claude";
  if (!isHeadlessLoginHarness(h)) throw new HttpError(400, `harness 는 ${HEADLESS_LOGIN_HARNESSES.join(" · ")} 중 하나입니다`);
  return h;
}

/** 한 장 — 저장됐나 · 걸려 있나 · 승인 주소 · (codex) 화면에 칠 코드 · 다음 걸음. 비밀은 싣지 않는다(서비스 상태에도 없다). */
export function seatView(
  h: HeadlessLoginHarness, st: Record<string, unknown> | null,
  saved: { connected: boolean; failure?: { plan?: boolean } | null; needed?: boolean; need_reason?: string; runner_name?: string | null } | null,
): Record<string, unknown> {
  const step = st ? String(st.step ?? "") : "";
  const storedNow = !!st?.stored || step === "done";
  const stored = storedNow || !!saved?.connected;
  const pending = !storedNow && PENDING_STEPS.has(step);
  const url = pending && typeof st?.url === "string" ? st.url : undefined;
  const code = pending && typeof st?.code === "string" ? st.code : undefined;   // codex 장치 코드 — 사람(또는 AI)이 승인 화면에 친다
  const needsPaste = pending && st?.needsPaste === true;
  const error = !storedNow && step === "failed" && typeof st?.error === "string" ? st.error : undefined;
  const failure = saved?.failure ?? null;
  //  (#5999) 이 사람의 승인이 쓰이지 않으면 묻지 않는다 — 자료 정리는 워크스페이스 실행 계정으로 돈다.
  const notNeeded = !stored && !pending && saved?.needed === false;
  const who = saved?.runner_name ? `(${saved.runner_name})` : "";
  const next = notNeeded && saved?.need_reason === "session_login"
      ? `이 사람의 승인은 필요 없습니다 — 자료 정리는 이 사람이 중앙 컴퓨터에 해 둔 ${HEADLESS_LABEL[h]} 로그인으로 돕니다. 그렇게 한 줄로 알리고 끝냅니다(start 하지 않습니다).`
    : notNeeded && saved?.need_reason === "runner_covers"
      ? `이 사람의 승인은 필요 없습니다 — 자료 정리는 워크스페이스 실행 계정${who}으로 돕니다. 그렇게 한 줄로 알리고 끝냅니다(start 하지 않습니다).`
    : notNeeded
      ? `이 사람의 승인으로는 풀리지 않습니다 — 자료 정리는 워크스페이스 실행 계정${who}으로 도는데 그 계정의 승인이 없거나 실패하고 있습니다. 그 사람에게 [환경설정 ▸ AI 계정]에서 로그인하라고 전하게 하고 끝냅니다(start 하지 않습니다).`
    : stored && !pending && !failure ? "승인이 끝나 있습니다 — 사람에게 한 줄로 알리고 끝냅니다."
    : stored && failure?.plan ? "승인은 되어 있지만 그 계정의 구독을 쓸 수 없습니다. 구독이 끝났거나 결제가 밀렸는지, 조직에서 사용을 껐는지 사람에게 확인해 달라고 하세요. 고친 뒤나 다른 계정을 쓸 때 action:start, restart:true 로 다시 받습니다."
    : stored && failure ? "저장된 승인이 실패하고 있습니다 — action:start, restart:true 로 다시 받습니다."
    : needsPaste ? "승인 화면 끝의 인증 코드를 action:paste 로 넣습니다(대화에 쓰지 않습니다)."
    : url && code ? "url 을 열고, 로그인 뒤 화면의 코드 칸에 code 를 넣고 승인합니다. 끝나면 action:state 로 확인합니다."
    : url ? "url 을 브라우저로 열고(browser_navigate), 로그인은 사람에게 넘기고(browser_handoff), 승인 단추를 누릅니다."
    : pending ? "준비 중입니다 — 몇 초 뒤 action:state 로 다시 봅니다."
    : "걸린 승인이 없습니다 — action:start 로 시작합니다.";
  return {
    harness: h, label: HEADLESS_LABEL[h], stored, pending, step: storedNow ? "done" : step || null,
    ...(url ? { url } : {}), ...(code ? { code } : {}), ...(needsPaste ? { needs_paste: true } : {}),
    ...(error ? { error } : {}), ...(failure ? { failure } : {}),
    ...(saved && typeof saved.needed === "boolean" ? { needed: saved.needed, need_reason: saved.need_reason ?? null } : {}),
    ...(typeof st?.runner === "string" ? { runner: st.runner } : {}),
    next,
  };
}

const INPUT = {
  action: z.enum(["state", "start", "paste", "cancel"]).describe("state(지금 상태) · start(승인 주소 받기) · paste(승인 화면 끝의 인증 코드 넣기 — claude) · cancel(그만두기)"),
  harness: z.enum(HEADLESS_LOGIN_HARNESSES).optional().describe("claude(기본) · codex"),
  code: z.string().max(512).optional().describe("paste 일 때만 — 승인 결과 화면의 인증 코드 그대로(# 뒤까지). 대화에 쓰지 말고 여기로만 넘긴다. 결과에 되돌아오지 않는다"),
  restart: z.boolean().optional().describe("start 일 때 — 지난 시도를 버리고 새로 받는다(지난 주소·코드는 이미 쓸 수 없다)"),
};

/** 화면 주소(POST) 본문 → 입력. 저장하는 도구는 POST 마운트를 둬서 읽기전용 세션에서 막힌다(capMutates · readonly 불변식). */
const parseBody = (req: { body?: unknown }): Record<string, unknown> => {
  const r = z.object(INPUT).safeParse(req.body ?? {});
  if (!r.success) throw new HttpError(400, "입력이 올바르지 않습니다 — " + r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(본문)"}: ${i.message}`).join(" · "));
  return r.data as Record<string, unknown>;
};
type Input = z.infer<z.ZodObject<typeof INPUT>>;

export function makeHeadlessLoginCapability(deps: HeadlessLoginDeps = REAL_DEPS): Capability {
  return {
    name: "me_headless_login",
    title: "자료 정리 승인(사람이 없을 때 도는 AI 작업)",
    description:
      "사람이 자리에 없을 때 자료 정리를 하는 AI 의 승인(Claude · ChatGPT)을 이 사람 대신 받는다 — [환경설정 ▸ AI 계정]에서 자료 정리용으로 따로 로그인하는 것과 같은 일. " +
      "state: 저장됐나(stored) · 걸려 있나(pending) · 승인 주소(url) · 이 사람의 승인이 필요한가(needed — false 면 자료 정리가 워크스페이스 실행 계정으로 돌아 묻지 않는다 · need_reason). " +
      "start: 승인 주소를 받는다(몇 초 기다려 url 과 함께 돌아온다). " +
      "paste: claude 승인 결과 화면의 인증 코드를 넣는다 — 코드는 결과에 되돌아오지 않는다. 순서는 liv-connect 스킬의 «자료 정리 승인».",
    scope: null,
    input: INPUT,
    expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/me/headless-login/act"], parse: parseBody }] },
    handler: async (input: Input, user: LivelyUser) => {
      guard(user);
      const h = harnessOf(input?.harness);
      const savedOf = async () => {
        const s = await deps.status(user).catch(() => null);
        const row = s?.harnesses.find((r) => r.key === h) ?? null;
        return row ? { connected: !!row.connected, failure: row.failure ?? null, needed: row.needed, need_reason: row.need_reason, runner_name: s?.runner?.name ?? s?.runner?.member ?? null } : null;
      };
      switch (input?.action) {
        case "state": {
          const saved = await savedOf();
          //  저장돼 있고 실패도 없으면 걸린 시도를 읽지 않는다 — 읽기만 해도 자리(로그인 컨테이너)를 깨우는 배포가 있다.
          if (saved?.connected && !saved.failure) return seatView(h, null, saved);
          //  (#5999) 이 사람의 승인이 쓰이지 않으면 걸린 시도도 읽지 않는다(자리를 깨우지 않는다) — 필요 없다고만 말한다.
          if (saved && saved.needed === false) return seatView(h, null, saved);   // needed 는 못 읽었으면 true(«모름 → 묻는다»)
          return seatView(h, await deps.state(user, h), saved);
        }
        case "start": {
          await deps.start(user, h, { restart: input.restart === true });
          let st = await deps.state(user, h);
          for (let waited = 0; waited < START_WAIT_MS && String(st.step) === "starting" && !st.url; waited += START_POLL_MS) {
            await deps.sleep(START_POLL_MS);
            st = await deps.state(user, h);
          }
          return seatView(h, st, null);
        }
        case "paste": {
          const code = String(input.code ?? "");
          if (!code.trim()) throw new HttpError(400, "code 가 필요합니다 — 승인 결과 화면의 인증 코드를 그대로 넘기세요");
          try {
            await deps.paste(user, h, code);
          } catch (e) {
            const status = (e as { status?: number })?.status;
            const msg = scrubCode(String((e as Error)?.message ?? e), code);
            throw new HttpError(typeof status === "number" && status >= 400 && status < 600 ? status : 400, msg);
          }
          return { ok: true, harness: h, pasted: true, next: "몇 초 뒤 action:state 로 stored 를 확인합니다." };
        }
        case "cancel": {
          await deps.cancel(user, h);
          return { ok: true, harness: h, cancelled: true };
        }
        default:
          throw new HttpError(400, "action 은 state · start · paste · cancel 중 하나입니다");
      }
    },
  };
}

export const headlessLoginCapabilities: Capability[] = [makeHeadlessLoginCapability()];
