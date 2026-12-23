// 보는 사람이 없는 일이 AI 계정 때문에 멈추면, 고칠 수 있는 사람에게 알린다(#6745).
//  대화와 화면에서 시킨 일은 그 자리에서 까닭을 말한다. 정해 둔 때에 도는 에이전트의 업무와 앱이 스스로 돌리는 일은 말할 자리가 없다 — 알리지 않으면 며칠을 멈춰 있어도 아무도 모른다.
//  받는 사람 — 그 일을 부탁한 사람, 없으면 책임자. 로그인이 풀린 계정이 있으면 그 주인에게도 알린다(다시 로그인할 수 있는 사람은 주인뿐이다).
//  남의 계정 주인이 누구인지는 어느 글에도 적지 않는다.
import { logger } from "../log.js";

export interface StoppedWork {
  /** 멈춘 일의 주인 — 에이전트나 앱. name 은 화면에 보이는 이름이다. */
  of: { kind: "agent" | "app"; key: string; name: string };
  /** 정기 업무의 이름. */
  title: string | null;
  code: string;
  /** 사람에게 보일 까닭과, 누가 무엇을 하면 되는지. */
  message: string; fix: string | null;
  asker: string | null; sponsor: string | null;
  /** 로그인이 풀린(또는 다른 계정으로 바뀐) 계정의 주인들. */
  expired: readonly string[];
}
export interface StopNotice { memberId: string; title: string; body: string; href: string; dedupe_key: string }

/** 사람이 고칠 수 있는 멈춤만 알린다 — 잠깐 확인하지 못한 것은 다음 차례가 다시 본다. */
const FIXABLE: ReadonlySet<string> = new Set(["no_account", "use_not_allowed", "login_required", "limit_reached", "unsupported"]);
/** 같은 까닭을 다시 알리지 않는 간격 — 정기 업무는 하루에도 여러 번 돈다. */
export const STOP_NOTICE_MS = 12 * 60 * 60_000;
const MINE = "#/me/ai", LOGIN = "환경설정의 AI 계정에서 다시 로그인해 주세요.";

export function stopNotices(w: StoppedWork): StopNotice[] {
  if (!FIXABLE.has(w.code)) return [];
  const agent = w.of.kind === "agent", first = w.asker ?? w.sponsor, own = !!first && w.expired.includes(first);
  const say = (...x: Array<string | null>): string => x.filter(Boolean).join(" ");
  const what = agent ? `«${w.title ?? "맡은 일"}» 업무를 하지 못했어요.` : null;
  const next = own ? LOGIN : w.code === "limit_reached" && !w.fix ? "한도가 풀리면 다음 차례부터 다시 돌아요." : w.fix;
  const out: StopNotice[] = first ? [{
    memberId: first, title: agent ? `${w.of.name}의 정기 업무가 멈췄어요` : `${w.of.name} 앱의 AI 실행이 멈췄어요`, body: say(what, w.message, next),
    href: own || w.asker ? MINE : agent ? `#/agents/${encodeURIComponent(w.of.key)}?tab=settings` : `${MINE}?for=work`, dedupe_key: `ai-account-stop:${w.of.kind}:${w.of.key}:${w.code}`,
  }] : [];
  //  주인에게는 하루에 여러 에이전트가 멈춰도 한 번만 — 고칠 일이 하나다.
  for (const memberId of new Set(w.expired)) if (memberId !== first) out.push({
    memberId, title: "내 AI 계정의 로그인이 풀렸어요", body: say(agent ? `내 계정으로 하던 ${w.of.name}의 업무가 멈췄어요.` : `내 계정으로 하던 ${w.of.name} 앱의 일이 멈췄어요.`, LOGIN), href: MINE, dedupe_key: "ai-account-expired",
  });
  return out;
}

type Send = (n: StopNotice) => Promise<{ ok: boolean }>;
const live: Send = async (n) => (await import("../apps/notify.js")).notifyMember({ appId: "ai-session", ...n, cooldownMs: STOP_NOTICE_MS });
/** 알린다. 던지지 않는다 — 한 사람에게 못 알려도 나머지에게는 알리고, 일의 결과에는 손대지 않는다. */
export async function tellStopped(w: StoppedWork, send: Send = live): Promise<void> {
  for (const n of stopNotices(w)) await send(n).catch((e) => logger.warn({ of: w.of.key, code: w.code, err: (e as Error)?.message }, "[ai-accounts] 멈춘 일을 알리지 못했다"));
}
