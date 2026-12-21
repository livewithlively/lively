// 다른 앱이 부르는 보내기(#6668) — 공식 메신저 모듈의 공개 기능 messenger.send. 부르는 앱 · 요청자 · 번호는 실행 코어(#6667)가 확정해 넘긴다(본문에서 읽지 않는다).
//
// ── 기존 «메시지» 앱(id message)과의 사이 ──────────────────────────────────────────────────────────
//  그 앱은 그대로 돈다 — 제 봇 · 제 주소록 · 제 기록으로 보내고, 이 모듈은 그 표도 자격도 읽지 않는다. 옮기려는 앱은 이 기능을 부르도록 스스로 바꾼다(app_call).
//  이름이 겹치지 않게 앱 id 를 messenger 로 둔다: 한쪽에 준 동의가 다른 쪽에 쓰이지 않는다.
//
// ── 한 번만 보낸다 ──────────────────────────────────────────────────────────────────────────────
//  같은 부름(callId)은 한 번만 보낸다. 보내는 도중에 죽었거나 메신저의 답을 받지 못했으면 «보냈는지 모른다» 로 끝낸다 — 다시 보내지 않는다(사람에게 같은 글이 둘 가지 않게).
import type { AppCallContext, AppFunction } from "../agent-runtime/contract.js";
import { HttpError } from "../http-error.js";
import { getApp } from "../org/store/apps.js";
import { getMember } from "../org/store/members.js";
import { isSlackTransport } from "../org/bridge/plan.js";
import { listBridges } from "../org/bridge/store.js";
import { MessengerError, type OutMessage } from "./adapter.js";
import { openInstallation, type Installation } from "./installation.js";
import * as store from "./store.js";

const TEXT_MAX = 8_000;
const KEY_RE = /^[A-Za-z0-9가-힣][A-Za-z0-9가-힣._-]{0,63}$/;
const fail = (status: number, code: string, message: string): HttpError => new HttpError(status, message, { body: { code } });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 어느 설치의 봇으로 보내나 — 고르지 않으면 대화를 켠 다리. 하나로 정해지지 않으면 짐작하지 않는다(다른 일에 쓰는 봇의 이름으로 나가지 않게). */
async function installFor(via: string | null): Promise<Installation> {
  const all = (await listBridges({ enabledOnly: true })).filter((b) => isSlackTransport(b.transport));
  const pick = via ? all.filter((b) => b.id === via) : all.filter((b) => b.conversation.enabled);
  if (pick.length !== 1) {
    throw fail(409, "no_installation", via ? `보낼 다리 '${via}' 가 없거나 꺼져 있습니다` : pick.length ? `보낼 다리가 여럿입니다 — via 로 고르세요: ${pick.map((b) => b.id).join(", ")}` : "대화를 켠 메신저 연결이 없습니다 — 관리자가 슬랙을 연결하거나 via 로 다리를 고르세요");
  }
  const inst = await openInstallation(pick[0]!.id);
  if (!inst) throw fail(409, "no_installation", `보낼 다리 '${pick[0]!.id}' 가 꺼져 있습니다`);
  return inst;
}

interface Recipient { kind: "person" | "place"; address: string; name: string }
/** 받는 곳 — 구성원이면 그 사람의 메신저 계정(확인된 신원 → 주소록 → 같은 이메일), 아니면 주소록에 적힌 채널. 주소록에 없는 채널로는 보내지 않는다. */
async function recipientOf(inst: Installation, key: string): Promise<Recipient> {
  const contact = (await store.listContacts(inst.id)).find((c) => c.key === key);
  if (contact?.kind === "place") return { kind: "place", address: contact.address, name: contact.name ?? key };
  const m = await getMember(key);
  if (!m || m.state !== "active" || m.kind === "agent") throw fail(404, "no_recipient", `받는 곳 '${key}' 이(가) 없습니다 — 구성원 id 이거나 주소록에 적힌 채널이어야 합니다`);
  const address = (await inst.externalOf(m.id)) ?? contact?.address ?? (m.email ? await inst.adapter.byEmail(m.email) : null);
  if (!address) throw fail(409, "no_address", `'${m.display_name || m.id}' 님의 메신저 계정을 찾지 못했습니다`);
  return { kind: "person", address, name: m.display_name || m.id };
}

export interface SendInput { to: string; text: string; via?: string; thread?: string; call?: string[] }
/** 입력을 다시 본다 — 코어가 JSON Schema 로 먼저 재지만, 이 함수만으로도 닫혀 있어야 한다. */
export function sendInputOf(raw: Record<string, unknown>): SendInput {
  const s = (k: string): string => (typeof raw[k] === "string" ? (raw[k] as string).trim() : "");
  const to = s("to"), text = s("text"), via = s("via"), thread = s("thread");
  if (!KEY_RE.test(to)) throw fail(400, "bad_input", "to 는 받는 구성원 id 또는 주소록의 채널 이름입니다");
  if (!text || text.length > TEXT_MAX) throw fail(400, "bad_input", `text 는 1~${TEXT_MAX.toLocaleString()}자입니다`);
  if (thread && !/^[0-9]{6,12}\.[0-9]{1,8}$/.test(thread)) throw fail(400, "bad_input", "thread 는 앞 결과의 thread 값 그대로여야 합니다");
  const call = Array.isArray(raw.call) ? raw.call.filter((x): x is string => typeof x === "string" && KEY_RE.test(x)).slice(0, 10) : [];
  return { to, text, ...(via ? { via } : {}), ...(thread ? { thread } : {}), ...(call.length ? { call } : {}) };
}

export async function send(ctx: AppCallContext, raw: Record<string, unknown>): Promise<{ output: unknown }> {
  const i = sendInputOf(raw);
  const inst = await installFor(i.via ?? null);
  const to = await recipientOf(inst, i.to).catch((e) => { throw e instanceof MessengerError ? fail(502, "messenger_refused", `받는 곳을 메신저에서 찾지 못했습니다: ${e.o.code ?? e.message}`) : e; });
  //  찾을 것은 모두 먼저 찾는다 — 적은 뒤에 여기서 막히면 보내지도 않은 글이 «보냈는지 모른다» 로 남는다.
  const [app, requester] = await Promise.all([getApp(ctx.callerAppId).catch(() => null), getMember(ctx.requesterMemberId)]);
  const people = (await Promise.all((i.call ?? []).map((k) => recipientOf(inst, k).catch(() => null)))).filter((x): x is Recipient => x?.kind === "person").map((x) => x.address);
  const before = await store.claimSend({ callId: ctx.callId, app: ctx.callerAppId, requester: ctx.requesterMemberId, install: inst.id, recipient: i.to });
  if (before?.state === "sent") return { output: before.output };
  if (before?.state === "failed") throw fail(502, "messenger_refused", before.error ?? "메신저가 받지 않았습니다");
  if (before) throw fail(409, "unconfirmed", "앞서 보내다 결과를 확인하지 못했습니다 — 같은 글이 두 번 가지 않게 다시 보내지 않습니다");

  const m: OutMessage = {
    text: `${i.text}\n\n_${requester?.display_name || ctx.requesterMemberId}님 요청으로 «${app?.title || ctx.callerAppId}» 앱이 보냈습니다_`,
    ...(people.length && to.kind === "place" ? { call: { label: "받는 분", people }, rich: true } : {}),
  };
  for (let n = 0; ; n++) {
    try {
      const at = to.kind === "person" ? await inst.adapter.direct(to.address, m) : { channel: to.address, ref: await inst.adapter.post({ channel: to.address, thread: i.thread ?? null }, m) };
      const output = { ok: true, to: i.to, name: to.name, via: inst.id, ref: `${at.channel}/${at.ref}`, thread: i.thread ?? at.ref };
      await store.finishSend(ctx.callId, { state: "sent", output, error: null });
      return { output };
    } catch (e) {
      if (!(e instanceof MessengerError)) throw e;   // 우리 쪽 고장 — 행은 «보내는 중» 으로 남아 다시 보내지 않는다
      //  메신저가 받지 않았다고 분명히 말한 속도 제한만 다시 해 본다.
      if (e.kind === "retry" && n < 2) { await sleep(Math.min(e.o.afterMs ?? 1_000, 10_000)); continue; }
      const unknown = e.kind === "unknown";
      await store.finishSend(ctx.callId, { state: unknown ? "unknown" : "failed", output: null, error: e.message });
      throw unknown ? fail(504, "unconfirmed", "메신저의 답을 받지 못해 보냈는지 확인하지 못했습니다 — 같은 글이 두 번 가지 않게 다시 보내지 않습니다")
        : fail(502, "messenger_refused", `메신저가 받지 않았습니다: ${e.o.code ?? e.message}`);
    }
  }
}

export const messengerFunctions: readonly AppFunction[] = [{
  appId: "messenger", capability: "send", title: "메신저로 보내기", sideEffect: true,
  input: {
    type: "object", additionalProperties: false, required: ["to", "text"],
    properties: {
      to: { type: "string", description: "받는 곳 — 구성원 id(그 사람과의 1:1 대화로 간다) 또는 관리자가 주소록에 적은 채널 이름" },
      text: { type: "string", description: `보낼 글(표준 마크다운 · ${TEXT_MAX.toLocaleString()}자까지). 끝에 누구 요청으로 어느 앱이 보냈는지 한 줄이 붙는다` },
      via: { type: "string", description: "보낼 메신저 연결(다리 id) — 생략하면 대화를 켠 연결" },
      thread: { type: "string", description: "이어 달 글(앞 결과의 thread) — 채널에서만" },
      call: { type: "array", items: { type: "string" }, maxItems: 10, description: "채널 글에서 불러 알릴 구성원 id" },
    },
  },
  handle: (ctx, input) => send(ctx, input),
}];
