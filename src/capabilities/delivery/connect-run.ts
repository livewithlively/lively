// 가져오기의 AI 세션 — 연결을 맡길 세션을 연다(#5999 · 2026-12-12 상민 «리브는 제품에서 사라졌다»).
//
//  가져오기 화면(web/v2/connect-hub.ts)은 앱 연결을 AI 세션에 맡긴다 — 그 AI 가 옆 브라우저를 조작하고, 사람은 로그인만 한다.
//   종전엔 그 세션이 «리브 세션»(사람마다 하나 · 좌표 liv_profile.liv_session — me_liv_open)이었다. 리브가 제품에서 걷힌 뒤에도 좌표는
//   남아 있어, 좌표의 세션이 멈춰 있으면(회수 · 오래전 세션) 서버는 말을 넣지 못하고(delivered:false) 화면은 그 말을 **숨은** 대화창
//   입력칸에 넣어 둔 채 «리니어 가져오는 중 — AI가 하고 있어요» 를 띄웠다. 아무도 [보내기]를 누르지 않으니 영영 돌지 않았다
//   (2026-12-12 상민 실측 — 9월에 열린 리브 세션 box-sangmin-yoon-6f55bc80 · restorable). 처음 한 번은 새로 열리니 되지만, 그 세션이
//   회수된 뒤의 두 번째 가져오기부터는 누구에게나 같은 일이 난다.
//
//  그래서 가져오기는 리브 좌표를 읽지도 쓰지도 않는다:
//   · 화면이 이번 차례의 세션(session_id)을 주면 그 세션에 넣는다.
//   · 안 주면 이 사람이 최근에 연 가져오기 세션(게이트웨이 메모리)에 넣는다 — 단추를 두 번 누르거나 탭을 오가도 세션이 둘 서지 않게.
//   · 그 세션이 멈췄거나 없으면(받는 쪽이 stopped · 404) 새로 연다 — 그 말이 첫 지시다(created:true).
//   · 멈춤 밖의 실패(그 컴퓨터가 답하지 않음 · 권한 · 서버 고장)는 던진다 — 화면이 «시작하지 못했어요» 를 말한다.
//     넣지 못한 말을 넣은 척하지 않는다(delivered:false 를 돌려주지 않는다).
//  새 세션은 리브 세션과 같은 문(openLivSession — 로그인한 AI · 오토모드 · 첫 지시는 아웃박스)으로 열되 리브 좌표로 적지 않는다.

import { z } from "zod";
import type { Capability } from "../types.js";
import { HttpError } from "../rest-util.js";
import type { LivelyUser } from "../../context.js";
import { restRead } from "./shared.js";
import { livInstruction, livSessionHref, markWelcomeSession, pickLivHarness } from "./liv-chat.js";
import { serialByKey } from "../../org/liv/session.js";
import { currentTenant } from "../../org/tenant-context.js";
import { logger } from "../../log.js";

/** 가져오기 세션의 이름 — 세션 목록에서 «무엇을 하던 세션인가» 를 알아보게. */
export const CONNECT_RUN_LABEL = "가져오기";

/** 화면이 주는 세션 id 의 꼴 — 박스 세션(box-…) · 노드 세션. 값은 넣기 통로가 다시 판정한다(주인 · 생사). */
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

/** 최근에 연 가져오기 세션을 기억하는 시간 — 그 사이 다시 맡기면 같은 세션에 넣는다(멈췄으면 새로 연다). */
export const CONNECT_RUN_MEMO_MS = 12 * 60 * 60_000;

export type ConnectRunResult =
  | { ai: false; reason: "ai-not-connected" }
  | {
    ai: true; session_id: string; href: string;
    /** true — 이번에 새로 열었다(그 말이 첫 지시) · false — 있던 세션에 넣었다. 어느 쪽이든 말은 들어갔다. */
    created: boolean;
    harness?: string; session?: unknown; initialPrompt?: string;
    /** 멈춰 있어 갈음한 세션(있으면) — 화면이 옛 세션의 칸을 걷는 데 쓴다. */
    replaced?: string;
  };

/** 의존(시험 seam) — 실제 구현은 아래 realDeps. */
export interface ConnectRunDeps {
  /** 떠 있는 세션에 말을 넣는다(사람이 보낸 것과 같은 통로 — 주인 · 생사 판정 포함). 못 넣으면 던진다. */
  deliver: (sessionId: string, userId: string, text: string) => Promise<unknown>;
  /** 새 가져오기 세션을 그 말을 첫 지시로 연다(리브 좌표로 적지 않는다). */
  open: (user: LivelyUser, text: string, harness: string) => Promise<{ session_id: string; harness: string; session?: unknown }>;
  /** 이 사람이 로그인한 하네스(순서 그대로). */
  usable: (userId: string) => Promise<string[]>;
  /** 세션으로 띄울 수 있는 하네스. */
  launchable: () => Promise<readonly string[]>;
  /** 최근에 연 가져오기 세션 기억(열쇠 = 워크스페이스 | 사람). */
  memo: { get(key: string): string | null; set(key: string, id: string): void; drop(key: string): void };
  /** 워크스페이스 열쇠 — 게이트웨이 한 프로세스가 여러 워크스페이스를 받는다. */
  tenant: () => string;
}

/**
 * (순수) 넣기 실패가 «그 세션이 멈췄거나 없다» 인가 — 그때만 새로 연다. 넣기 통로(deliverPromptForMember)는 멈춘 세션에
 *  409 { stopped:true } 를, 못 붙는(없는 · 남의) 세션에 404 를 던진다. 그 밖(409 stopped:false = 그 컴퓨터가 답하지 않음 · 403 · 5xx)은 아니다.
 */
export function stoppedOrGone(e: unknown): boolean {
  if (!(e instanceof HttpError)) return false;
  if (e.status === 404) return true;
  return e.status === 409 && e.body?.stopped === true;
}

/** (순수) 최근 세션 기억 — 열쇠마다 id 와 적은 시각. 오래된 것은 읽을 때 걷는다. */
export function connectRunMemo(now: () => number = Date.now, ttl: number = CONNECT_RUN_MEMO_MS): ConnectRunDeps["memo"] {
  const at = new Map<string, { id: string; t: number }>();
  return {
    get: (key) => {
      const v = at.get(key);
      if (!v) return null;
      if (now() - v.t >= ttl) { at.delete(key); return null; }
      return v.id;
    },
    set: (key, id) => { at.set(key, { id, t: now() }); },
    drop: (key) => { at.delete(key); },
  };
}

/** 같은 사람의 가져오기 세션 열기를 한 줄로 — 두 요청이 겹쳐도 세션이 둘 서지 않게(뒤 요청은 앞이 연 세션에 넣는다). */
const opening = serialByKey();

/**
 * 가져오기에 일 맡기기 — 판정 순서: 말 검사 → (맡길 세션: 화면이 준 것 → 기억한 것) 에 넣기 → 멈췄거나 없으면 새로 열기.
 *  말은 text 로 주거나 job 으로 고른다(job 은 connect 하나 — 앱을 정하지 않은 «가져오기 도와줘»).
 */
export async function openConnectRun(
  user: LivelyUser,
  input: { text?: unknown; job?: unknown; session_id?: unknown } | null | undefined,
  d: ConnectRunDeps,
): Promise<ConnectRunResult> {
  const userId = String(user?.userId ?? "");
  if (!userId) throw new HttpError(401, "인증이 필요합니다");
  const hasText = input?.text !== undefined && input?.text !== null;
  const job = input?.job === undefined || input?.job === null || input?.job === "" ? "connect" : String(input.job);
  if (!hasText && job !== "connect") throw new HttpError(400, `가져오기가 맡는 일이 아닙니다: ${job}`);
  const text = livInstruction(hasText ? { text: input!.text } : { job: "connect" });
  const askedRaw = input?.session_id;
  const asked = typeof askedRaw === "string" ? askedRaw.trim() : "";
  if (askedRaw !== undefined && askedRaw !== null && askedRaw !== "" && !SESSION_ID_RE.test(asked)) {
    throw new HttpError(400, "session_id 꼴이 아닙니다");
  }
  const key = `${d.tenant()}|${userId}`;
  return await opening.run(key, async () => {
    const remembered = d.memo.get(key);
    const tries = [...new Set([asked, remembered].filter((x): x is string => !!x))];
    let replaced: string | undefined;
    for (const sid of tries) {
      try {
        await d.deliver(sid, userId, text);
        d.memo.set(key, sid);
        return { ai: true, session_id: sid, href: livSessionHref(sid), created: false };
      } catch (e) {
        if (!stoppedOrGone(e)) throw e;
        if (remembered === sid) d.memo.drop(key);
        replaced = replaced ?? sid;
        logger.info({ member: userId, session: sid }, "가져오기 세션이 멈췄거나 없어 새로 연다");
      }
    }
    const [usable, launchable] = await Promise.all([d.usable(userId).catch(() => [] as string[]), d.launchable()]);
    const harness = pickLivHarness(usable, launchable);
    if (!harness) return { ai: false, reason: "ai-not-connected" };
    let made: { session_id: string; harness: string; session?: unknown };
    try {
      made = await d.open(user, text, harness);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      //  세션을 못 연 이유를 사람에게 그대로 말한다(#4032 — 500 «internal_error» 로 뭉개지면 원인을 못 찾는다).
      throw new HttpError(503, `가져오기 세션을 열지 못했습니다 — ${(e as Error)?.message ?? e}`, { cause: e });
    }
    d.memo.set(key, made.session_id);
    return {
      ai: true, session_id: made.session_id, href: livSessionHref(made.session_id), created: true,
      harness: made.harness, session: made.session, initialPrompt: text, ...(replaced ? { replaced } : {}),
    };
  });
}

/**
 * (순수) 처음 설정의 2턴(정리 지시)이 묶인 세션이 방금 갈음됐으면 새 세션으로 옮긴 welcome 을 돌려준다 — 아니면 null(그대로 둔다).
 *  2턴은 welcome.session_id 로 간다(org/liv/second-turn.ts). 처음 설정의 첫 칸이 연 세션이 멈춘 뒤 다음 칸이 새 세션을 열면, 묶음이 멈춘 세션에
 *  남아 2턴이 거기로 가려 한다(격리 리뷰 2026-12-12). 이미 2턴이 나갔으면(distill_at) 옮기지 않는다.
 */
export function welcomeRebindOf<W extends { flow?: string | null; session_id?: string | null; distill_at?: string | null }>(
  w: W | null | undefined, replaced: string | null | undefined, next: string | null | undefined,
): W | null {
  if (!w || !replaced || !next || replaced === next) return null;
  if (w.flow !== "connect" || w.distill_at || w.session_id !== replaced) return null;
  return { ...w, session_id: next };
}

/** 처음 설정 2턴의 묶음을 갈음된 세션에서 새 세션으로 옮긴다(welcomeRebindOf). 실패해도 맡기기는 끝났다(비치명 — 로그만). */
async function rebindWelcomeSession(userId: string, replaced: string, next: string): Promise<void> {
  try {
    const { getLivProfile, appendLivProfile } = await import("../../org/store.js");
    const w = welcomeRebindOf((await getLivProfile(userId))?.welcome, replaced, next);
    if (w) await appendLivProfile(userId, { welcome: w });
  } catch (err) {
    logger.warn({ err, member: userId, from: replaced, to: next }, "처음 설정 2턴 묶음을 새 가져오기 세션으로 옮기지 못함(비치명)");
  }
}

const memo = connectRunMemo();

const realDeps: ConnectRunDeps = {
  deliver: async (sessionId, userId, text) => {
    const { deliverPromptForMember } = await import("../../terminal/deliver-prompt.js");
    return deliverPromptForMember(sessionId, userId, text);
  },
  open: async (user, text, harness) => {
    const { openLivSession } = await import("../../org/liv/session.js");
    const made = await openLivSession(user, { prompt: text, label: CONNECT_RUN_LABEL, harness, recordAsLiv: false });
    return { session_id: made.session_id, harness: made.harness, session: made.session };
  },
  usable: async (userId) => {
    const { memberUsableHarnesses } = await import("../../terminal/profiles.js");
    return memberUsableHarnesses(userId);
  },
  launchable: async () => {
    const { HARNESSES } = await import("../../terminal/catalog.js");
    return HARNESSES.map((h) => h.key).filter((k) => k !== "shell");
  },
  memo,
  tenant: () => String(currentTenant()?.id ?? ""),
};

export const connectRunCapabilities: Capability[] = [
  restRead("me_connect_open", "가져오기에 일 맡기기",
    "가져오기 화면이 앱 연결을 AI 세션에 맡긴다 — 이번 차례의 세션(session_id)이나 이 사람이 최근에 연 가져오기 세션이 떠 있으면 그 세션에 말을 넣고" +
    "(created:false), 멈췄거나 없으면 그 말을 첫 지시로 새 세션을 연다(created:true · replaced = 갈음한 세션). 리브 좌표는 쓰지 않는다. " +
    "말은 text 로 주거나 job:connect(앱을 정하지 않은 가져오기). 로그인한 AI 가 없으면 열지 않고 ai:false. 넣지 못했으면(멈춤 밖의 실패) 던진다.",
    [{ method: "POST", paths: ["/api/ui/me/connect/open"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const r = await openConnectRun(user, input, realDeps);
      if (input?.from === "welcome" && r.ai) {
        const uid = String(user?.userId ?? "");
        //  갈음했으면 2턴 묶음을 새 세션으로 옮긴 뒤, 아직 안 묶였으면 묶는다(markWelcomeSession 은 이미 묶였으면 건드리지 않는다).
        if (r.created && r.replaced) await rebindWelcomeSession(uid, r.replaced, r.session_id);
        await markWelcomeSession(uid, r.session_id);
      }
      return r;
    },
    false,
    {
      text: z.string().optional().describe("AI 에게 맡길 말(주면 job 대신 이 말)"),
      job: z.enum(["connect"]).optional().describe("text 가 없을 때 — connect = 앱을 정하지 않은 가져오기"),
      // ⚠ zod .max() 를 두지 않는다 — 꼴 · 길이 판정은 핸들러가 사람이 읽는 말로 한다.
      session_id: z.string().optional().describe("이번 차례의 세션 — 떠 있으면 거기 넣고, 멈췄거나 없으면 새로 연다"),
      from: z.enum(["welcome"]).optional().describe("처음 설정에서 부를 때 — 이 세션이 연결을 마친 뒤 정리 지시(2턴)를 받는다"),
    }),
];
