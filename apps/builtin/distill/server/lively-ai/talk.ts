// 배치 하나를 우리 서버와 여러 걸음 주고받는다(#6128). 자료를 고르거나 저장하지 않고, 어떻게 끝났는지만 돌려준다.
//  실패를 셋으로 가른다. 서비스 탓이면 자료의 실패로 세지 않는다. 계정 서버가 잠깐 멈췄다고 자료를 버리지 않기 위해서다.
import type { AccountReply } from "../../../../../src/capabilities/delivery/account-call.js";
import { LIMITS, parseReply, type Answer, type Ask, type BatchOut, type Reply } from "./contract.js";

export type Asked = Extract<Reply, { next: "ask" }>;
export type Done = Extract<Reply, { next: "done" }>;
/** 끊긴 배치를 이을 자리 — 마지막으로 답을 받은 걸음과 그 답. */
export interface Kept { step: number; reply: Asked | Done }

export type End =
  | { end: "done"; reply: Done }
  /** 쉰다. 자료는 그대로 대기열로 돌아간다. */
  | { end: "rest"; reason: string; until: string | null; message: string }
  /** 한 번에 보내기에 크다. */
  | { end: "too_big" }
  /** 자료 탓. */
  | { end: "bad"; message: string }
  /** 서비스 탓. */
  | { end: "down"; message: string };

export interface TalkDeps {
  /** 한 걸음을 보낸다. 끊기면 던지고, 계정 서버가 없는 곳이면 null. */
  send(body: BatchOut & { v: 1; step: number; state: string | null; answers: Answer[] }): Promise<AccountReply | null>;
  answer(asks: Ask[]): Promise<Answer[]>;
  /** 받은 답을 적어 둔다. 이 배치가 더는 내 것이 아니면 던진다. */
  keep(k: Kept): Promise<void>;
  /** 쉰다. 멈추라는 신호가 오면 던진다. */
  sleep(ms: number): Promise<void>;
  /** 취소됐거나 다른 게이트웨이가 이어받았다. */
  signal: AbortSignal;
  now(): number;
}

export const pace = {
  /** 답을 못 받았을 때 같은 걸음을 다시 보내기까지 쉬는 시간. */
  retryMs: [10_000, 30_000, 90_000],
  /** 우리 서버가 바쁘다고 할 때 기다리는 시간의 합계. */
  busyMs: 10 * 60_000,
  /** 도는 배치가 살아 있다는 표시를 남기고, 아직 내 것인지 보는 간격. 취소는 늦어도 이만큼 뒤에 알아챈다. */
  beatMs: 30_000,
};

export async function talk(batch: BatchOut, from: Kept | null, d: TalkDeps): Promise<End> {
  const own = new Set(batch.sources.filter((s) => !s.context).map((s) => s.id)), began = d.now();
  let last = from, restarted = false;
  for (;;) {
    if (last?.reply.next === "done") return { end: "done", reply: last.reply };
    const step = last ? last.step + 1 : 1;
    if (step > LIMITS.steps || d.now() - began > LIMITS.runMs) return { end: "down", message: "정한 걸음과 시간 안에 끝나지 않았습니다" };
    const got = await oneStep({ ...batch, v: 1, step, state: last?.reply.state ?? null, answers: last ? await d.answer(last.reply.asks) : [] }, own, d);
    if (got === "restart") {
      if (restarted) return { end: "down", message: "우리 서버가 앞 걸음을 이어받지 못했습니다" };
      restarted = true; last = null; continue;
    }
    if ("end" in got) return got;
    last = { step, reply: got };
    await d.keep(last);
  }
}

async function oneStep(body: Parameters<TalkDeps["send"]>[0], own: ReadonlySet<number>, d: TalkDeps): Promise<Asked | Done | Exclude<End, { end: "done" }> | "restart"> {
  let tries = 0, waited = 0;
  for (;;) {
    let why: string;
    try {
      const r = await d.send(body);
      if (!r || r.status === 403 || r.status === 404) return { end: "rest", reason: "off", until: null, message: "이 워크스페이스는 라이블리 AI를 쓸 수 없습니다" };
      if (r.status === 413) return { end: "too_big" };
      if (r.status === 400) return { end: "bad", message: "우리 서버가 이 배치를 받지 않았습니다" };
      if (r.status === 429 || r.status === 409) {
        const ms = Math.min(Math.max(1_000, Number((r.body as { retry_after_ms?: unknown } | null)?.retry_after_ms) || 5_000), 60_000);
        if ((waited += ms) > pace.busyMs) return { end: "down", message: "우리 서버가 계속 바빴습니다" };
        await d.sleep(ms); continue;
      }
      if (r.status !== 200) why = `우리 서버가 ${r.status}로 답했습니다`;
      else {
        const reply = parseReply(r.body, own);
        if (reply.next === "wait") return { end: "rest", reason: reply.reason, until: reply.until, message: reply.message };
        if (reply.next !== "error") return reply;
        if (reply.code === "bad_state") return "restart";
        if (reply.fault === "source") return { end: "bad", message: reply.message };
        why = reply.message;
      }
    } catch (e) {
      if (d.signal.aborted) throw d.signal.reason;
      why = (e as Error)?.message ?? String(e);
    }
    if (tries >= pace.retryMs.length) return { end: "down", message: why };
    await d.sleep(pace.retryMs[tries++]);
  }
}
