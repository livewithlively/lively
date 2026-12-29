// 메신저 사람 ↔ 라이블리 계정(#6668 · #6709) — 연결되지 않은 사람이 스스로 잇는 길.
//
// ── 잇는 길 둘 ────────────────────────────────────────────────────────────────────────────────
//  ① 이메일이 같다 — 본인에게만 보이는 한 번짜리 링크를 열고 누르면 이어진다.
//  ② 이메일이 다르다 — 링크를 열고 누르면 라이블리 화면에 여섯 자리 번호가 보인다. 그 번호를 메신저에서 리브에게 보내면 이어진다.
//  설치한 사람도 같다. 설치를 시작한 구성원에게 저절로 잇거나 단추 하나로 묻지 않는다: 설치 주소를 받은 슬랙 관리자가 [허용]을 눌렀다면, 그 사람이 설치를 시작한 구성원의 권한을 갖게 된다.
//
// ── 왜 링크만으로 잇지 않나 ─────────────────────────────────────────────────────────────────────
//  링크는 메신저의 그 사람에게만 보인다. 그래도 남에게 넘길 수 있다: 갑이 제 링크를 을에게 보내 을이 로그인한 채로 누르면, 갑의 메신저 계정이 을의 권한으로 이어진다.
//  그래서 이메일이 다르면 번호가 한 번 더 있다. 번호는 을의 화면에만 보이고 갑의 메신저 계정에서 와야 하므로, 둘이 같은 사람이 아니면 이어지지 않는다.
//  번호는 그 메신저 계정이 보낸 것만 통한다 — 채널에 써서 남이 보아도 쓸 데가 없다.
import crypto from "node:crypto";
import type { ActorRef, RuntimePort } from "../agent-runtime/contract.js";
import { gatewayUrl } from "../gateway-url.js";
import { HttpError } from "../http-error.js";
import { getMember, upsertMember, type OrgMember } from "../org/store/members.js";
import { memberByIdentity, memberGate } from "../org/bridge/core.js";
import { getBridge } from "../org/bridge/store.js";
import { getMemberSecretPublic } from "../org/credentials/member-secret-store.js";
import { teamOnboardingOn } from "../org/team-onboarding/flag.js";
import { readTeamOnboarding } from "../org/team-onboarding/state.js";
import { openInstallation, type Installation } from "./installation.js";
import * as store from "./store.js";
import {
  accountText, CODE_SPENT, CODE_WRONG, HELLO_LINK, LINK_FAILED, LINK_HERE, LINK_TAKEN, LINKED_NOW, NOT_LINKED,
  NOT_LINKED_YET, SORRY, WAITING_FOR_AI,
} from "./texts.js";

const MINUTES = 15, CODE_MINUTES = 10;

/** 그 메신저 계정을 잇는 한 번짜리 링크. 공개 주소를 모르면 null. */
export async function confirmLinkFor(install: string, externalId: string, name: string | null): Promise<string | null> {
  const base = await gatewayUrl().catch(() => null);
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}/ui/#/messenger-link/${await store.newLink(install, externalId, name, MINUTES)}`;
}
/** 이메일만 맞은 사람에게 본인 확인을 권하는 말. */
export const confirmText = (url: string): string => `지금은 팀이 함께 보는 범위로만 답해요. [본인 확인하기](${url})를 누르면 이 대화에서 내 설정과 권한으로 일할 수 있어요. 이 링크는 ${MINUTES}분 동안 쓸 수 있고, 지나면 저에게 «계정 연결» 이라고 보내 주세요.`;

const linkOf = (a: ActorRef, inst: Installation): Promise<string | null> => inst.confirmUrl(a.externalId, a.displayName ?? null).catch(() => null);
/** 연결되지 않아 시작하지 못한 사람에게 할 말 — 같은 팀 사람이면 바로 누를 링크를 준다. 다른 회사 사람 · 손님은 관리자가 잇는다. */
export async function notLinkedText(a: ActorRef, inst: Installation): Promise<string> {
  const url = a.standing === "colleague" ? await linkOf(a, inst) : null;
  return url ? NOT_LINKED_YET(url, MINUTES) : NOT_LINKED;
}
/** 아직 본인 확인이 되지 않은 사람에게 연결을 권하는 말 — 권할 것이 없으면 null. */
export async function offerText(a: ActorRef, inst: Installation): Promise<string | null> {
  if (a.kind !== "person" || a.assurance === "proven" || (a.standing !== "member" && a.standing !== "colleague")) return null;
  const url = await linkOf(a, inst);
  return url === null ? null : a.assurance === "matched" ? confirmText(url) : LINK_HERE(url, MINUTES);
}

/** 글 전체가 계정을 연결하겠다는 말인가. */
export const isLinkText = (text: string): boolean => /^(라이블리)?계정연결(하기|할래|할게|해줘|해줘요|해주세요)?$/.test(String(text ?? "").replace(/[\s.!~]+/g, ""));
/** 글 전체가 여섯 자리 번호인가 — «482 913» · «482-913» 도 받는다. */
export function codeIn(text: string): string | null {
  const t = String(text ?? "").normalize("NFKC").replace(/[\s-]+/g, "");
  return /^\d{6}$/.test(t) ? t : null;
}

const nameOf = (m: OrgMember): string => m.display_name || m.id;
/** 그 메신저 계정을 이 구성원에게 잇는다 — 다른 구성원의 것(이미 이어졌거나 이메일이 그 구성원의 것)이면 뺏지 않는다. */
async function bind(inst: Installation, externalId: string, memberId: string): Promise<{ state: "linked"; member: OrgMember } | { state: "taken" | "no" }> {
  const m = await getMember(memberId);
  if (!m || m.kind !== "human" || await memberGate(m.id)) return { state: "no" };
  const a = await inst.actor(externalId);
  if (a.kind !== "person") return { state: "no" };
  if (a.memberId && a.memberId !== m.id) return { state: "taken" };
  const holder = await memberByIdentity(inst.adapter.system, externalId);
  if (holder && holder !== m.id) return { state: "taken" };
  if (!holder) await upsertMember({ id: m.id, identities: [...m.identities, { system: inst.adapter.system, external_id: externalId }] }, m.id);
  return { state: "linked", member: m };
}

// ── 메신저에서 받은 말 ─────────────────────────────────────────────────────────────────────────
/** 계정을 잇는 말이면 처리하고 돌려줄 말, 아니면 null(보통 요청이다). */
export async function linkByText(inst: Installation, externalId: string, text: string, rt: RuntimePort): Promise<{ say: string; outcome: string } | null> {
  const code = codeIn(text);
  if (code) {
    const t = await store.matchCode(inst.id, externalId, code);
    if (t.state === "none") return null;
    if (t.state !== "ok") return { say: t.state === "spent" ? CODE_SPENT : CODE_WRONG, outcome: `link:${t.state}` };
    const b = await bind(inst, externalId, t.member);   // 잇기가 던지면 번호는 살아 있다 — 다시 처리할 때 같은 번호로 잇는다
    await store.finishCode(t.id, t.member);
    if (b.state !== "linked") return { say: b.state === "taken" ? LINK_TAKEN : LINK_FAILED, outcome: `link:${b.state}` };
    // 번호를 확인하기 전과 달리 방금 이은 구성원으로 판정한다.
    const why = await inst.actor(externalId).then((actor) => notReadyWhy(rt, actor)).catch(() => SORRY);
    return { say: LINKED_NOW(nameOf(b.member), why), outcome: "link:linked" };
  }
  if (!isLinkText(text)) return null;
  const a = await inst.actor(externalId);
  if (a.assurance === "proven") return null;   // 이미 이어진 사람의 말이다 — 다른 서비스의 계정 이야기일 수 있어 에이전트에게 넘긴다
  return { say: await offerText(a, inst) ?? NOT_LINKED, outcome: "link:offered" };
}

// ── 설치한 사람 ────────────────────────────────────────────────────────────────────────────────
/** 지금 일을 시작할 수 없는 까닭 — 시작할 수 있으면 null. 누구의 계정인지 드러나지 않는 고정 문장만 쓴다. */
export async function notReadyWhy(rt: RuntimePort, actor: ActorRef): Promise<string | null> {
  // 첫 DM도 수신자가 직접 말을 걸 때와 같은 기준으로 확인한다. 개인 계정은 본인 확인을 마친 구성원만 쓴다.
  const a = await rt.availability({ agentKey: null, requester: { actor, trigger: "message", createdBy: null, appId: null } });
  return a.available ? null : accountText(a.code) ?? SORRY;
}
/** 설치한 사람이 아직 이어지지 않았으면 연결부터 권하는 첫 인사, 아니면 null. 설치를 시작한 구성원에게 저절로 잇지 않는다 — [허용]을 다른 사람(슬랙 관리자)이 눌렀을 수 있다. */
export async function installerLinkText(inst: Installation, a: ActorRef): Promise<string | null> {
  const url = await linkOf(a, inst);
  return url && HELLO_LINK(url, MINUTES);
}
/**
 * (#6783) 팀 온보딩이 끝나기 전이고, 설치한 사람이 AI 계정을 아직 연결하지 않아 일을 시작할 수 없으면 그렇게 말하는 문장. 그 밖에는 null(종전 답 그대로).
 *  시작하지 못한 뒤에만 부른다 — 잘 도는 워크스페이스는 이 물음을 하지 않는다. 판정하지 못하면 종전 답이다.
 */
export async function waitingText(inst: Installation, rt: RuntimePort): Promise<string | null> {
  try {
    if ((await readTeamOnboarding()).done_at || !(await teamOnboardingOn())) return null;
    const ref = (await getBridge(inst.id))?.bot_token_ref;
    const by = ref ? await getMemberSecretPublic(ref.owner, ref.kind, ref.scope_key) : null;
    const m = by?.updated_by ? await getMember(by.updated_by) : null;
    const installer = typeof by?.meta?.installer === "string" && by.meta.installer ? by.meta.installer : null;
    const self: ActorRef = { system: inst.adapter.system, externalId: installer ?? "", kind: "person", memberId: m?.id ?? null, standing: "member", assurance: "proven" };
    const a = await rt.availability({ agentKey: null, requester: m ? { actor: self, trigger: "message", createdBy: null, appId: null } : null });
    if (a.available || (a.code !== "no_account" && a.code !== "login_required")) return null;
    //  구성원 이름이 이메일이나 번호뿐이면 슬랙에서 보이는 이름을 쓴다 — 여럿이 보는 자리에 이메일을 싣지 않는다.
    const own = m && m.display_name && m.display_name !== m.id && !m.display_name.includes("@") ? m.display_name : null;
    const seen = own ?? (installer ? (await inst.adapter.person(installer).catch(() => null))?.name ?? null : null);
    return WAITING_FOR_AI(seen && !seen.includes("@") ? seen : null);
  } catch { return null; }
}

// ── 라이블리 화면 ──────────────────────────────────────────────────────────────────────────────
/**
 * ready — 이을 수 있다. needs_code 면 이메일이 달라 번호를 한 번 더 거친다 · code — 번호를 메신저에서 보내기를 기다린다(번호는 만든 때 한 번만 준다)
 * linked — 이어졌다 · email_mismatch — 다른 구성원의 메신저 계정이다 · expired — 끝난 링크
 */
export interface LinkView {
  status: "ready" | "code" | "linked" | "email_mismatch" | "expired";
  message: string;
  messenger_name: string | null;
  /** 가운데를 가린 이메일 — 링크를 연 사람이 그 메신저 계정의 주인이 아닐 수 있다 */
  messenger_email: string | null;
  member_name: string | null; member_email: string | null;
  needs_code?: boolean; code?: string; code_minutes?: number;
  /** 메신저에서 리브와의 1:1 대화를 여는 주소 */
  chat_url: string | null;
}
const bare = { messenger_name: null, messenger_email: null, member_name: null, member_email: null, chat_url: null };
const expired = (): LinkView => ({ ...bare, status: "expired", message: "이 링크는 이미 썼거나 시간이 지났어요. 슬랙에서 리브에게 «계정 연결» 이라고 보내 새 링크를 받아 주세요." });
/** 이메일을 가린다 — «da•••@snu.ac.kr». */
export function maskEmail(email: string | null): string | null {
  const at = email?.lastIndexOf("@") ?? -1;
  return !email || at < 1 ? null : `${email.slice(0, Math.min(2, at - 1) || 1)}•••${email.slice(at)}`;
}

/** 링크를 연 사람이 이을 수 있나 — 확인 화면이 먼저 읽는다. confirm 이면 잇거나(이메일이 같음) 번호를 만든다(다름). */
export async function linkAccount(token: string, memberId: string, confirm: boolean): Promise<LinkView> {
  const m = await getMember(memberId);
  if (!m || m.state !== "active" || m.kind !== "human") throw new HttpError(403, "사람 구성원만 메신저 계정을 이을 수 있습니다");
  const open = token ? await store.openLink(token) : null, l = open ?? (token ? await store.linkUsedBy(token, m.id) : null);
  const inst = l ? await openInstallation(l.install) : null;
  if (!l || !inst) return expired();
  const mine = { member_name: nameOf(m), member_email: m.email, chat_url: inst.chatUrl };
  const holder = await memberByIdentity(inst.adapter.system, l.externalId);
  if (holder === m.id) return { ...bare, ...mine, status: "linked", messenger_name: l.name, message: "슬랙으로 돌아가 리브에게 할 일을 말해 주세요." };
  if (!open) return expired();
  const p = await inst.adapter.person(l.externalId), who = { ...mine, messenger_name: p.name ?? l.name, messenger_email: maskEmail(p.email) };
  const no = (message: string): LinkView => ({ ...who, status: "email_mismatch", message });
  if (!p.active || p.bot) return no("쓸 수 없는 슬랙 계정이에요. 관리자에게 알려 주세요.");
  const theirs = holder ?? (await inst.actor(l.externalId)).memberId;
  if (theirs && theirs !== m.id) return no("이 슬랙 계정은 라이블리의 다른 구성원 계정과 이어져 있거나 이메일이 같아요. 그 구성원으로 로그인해서 링크를 다시 열거나 관리자에게 알려 주세요.");
  const same = theirs === m.id || (p.emailConfirmed && !!p.email && !!m.email && p.email === m.email.trim().toLowerCase());
  if (!confirm) {
    if (!same && open.codeFor === m.id) return { ...who, status: "code", message: CODE_ASK };
    return { ...who, status: "ready", needs_code: !same, message: same ? "두 계정이 모두 본인 것이면 연결해 주세요." : "이메일이 서로 달라요. 두 계정이 모두 본인 것이면 연결을 누른 뒤, 화면에 나오는 번호를 슬랙에서 리브에게 보내 주세요." };
  }
  if (same) {
    const b = await bind(inst, l.externalId, m.id);
    if (b.state !== "linked") return no("계정을 연결하지 못했어요. 관리자에게 알려 주세요.");
    await store.useLink(token, m.id);   // 이은 뒤에 닫는다 — 잇다 실패하면 같은 링크로 다시 할 수 있게
    return { ...who, status: "linked", message: "슬랙으로 돌아가 리브에게 할 일을 말해 주세요." };
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  if (!(await store.issueCode(token, open, m.id, code, CODE_MINUTES))) return expired();
  return { ...who, status: "code", code, code_minutes: CODE_MINUTES, message: CODE_ASK };
}
const CODE_ASK = "슬랙에서 리브와의 1:1 대화에 이 번호를 보내면 연결돼요. 번호를 다른 사람에게 알려 주지 마세요.";
