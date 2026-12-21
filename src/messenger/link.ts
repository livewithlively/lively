// 메신저 사람 ↔ 라이블리 계정(#6668) — 연결되지 않은 사람에게 줄 안내와, 이메일만 맞은 사람이 본인임을 확인하는 한 번짜리 링크.
//
// ── 왜 링크만으로 잇지 않나 ─────────────────────────────────────────────────────────────────────
//  링크는 메신저의 그 사람에게만 보인다. 그래도 남에게 넘길 수 있다: 갑이 제 링크를 을에게 보내 을이 로그인한 채로 누르면, 갑의 메신저 계정이 을의 권한으로 이어진다.
//  그래서 «메신저가 확인한 이메일 = 로그인한 구성원의 이메일» 일 때만 잇는다. 이메일이 다르면 이 길로는 잇지 않는다 — [가져오기 ▸ Slack](그 계정의 로그인으로 증명)이나 관리자가 잇는다.
import { gatewayUrl } from "../gateway-url.js";
import { HttpError } from "../http-error.js";
import { getMember, upsertMember } from "../org/store/members.js";
import { memberByIdentity } from "../org/bridge/core.js";
import { openInstallation } from "./installation.js";
import * as store from "./store.js";
import { HOW_TO_LINK } from "./texts.js";

const MINUTES = 15;

/** 이메일만 맞은 사람에게 보일 한 번짜리 확인 링크. 공개 주소를 모르면 null. */
export async function confirmLinkFor(install: string, externalId: string, name: string | null): Promise<string | null> {
  const base = await gatewayUrl().catch(() => null);
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}/ui/#/messenger-link/${await store.newLink(install, externalId, name, MINUTES)}`;
}
export const confirmText = (url: string): string => `지금은 팀이 함께 보는 범위로만 답해요. 본인 확인을 하면 이 대화에서 내 설정과 권한으로 일할 수 있어요(${MINUTES}분 동안 한 번): ${url}`;

export interface LinkView { status: "ready" | "linked" | "email_mismatch" | "expired"; messenger_name: string | null; message: string }
const expired = (): LinkView => ({ status: "expired", messenger_name: null, message: "이 링크는 이미 썼거나 시간이 지났어요. 메신저에서 다시 받아 주세요." });

/** 링크를 연 사람이 이을 수 있나 — 확인 화면이 먼저 읽는다. confirm 이면 잇는다. */
export async function linkAccount(token: string, memberId: string, confirm: boolean): Promise<LinkView> {
  const l = token ? await store.openLink(token) : null;
  const m = await getMember(memberId);
  if (!m || m.state !== "active" || m.kind !== "human") throw new HttpError(403, "사람 구성원만 메신저 계정을 이을 수 있습니다");
  if (!l) return expired();
  const inst = await openInstallation(l.install);
  if (!inst) return expired();
  const holder = await memberByIdentity(inst.adapter.system, l.externalId);
  if (holder) return holder === m.id ? { status: "linked", messenger_name: l.name, message: "이미 이어져 있어요." } : { status: "email_mismatch", messenger_name: l.name, message: "이 메신저 계정은 다른 구성원에게 이어져 있어요. 관리자에게 알려 주세요." };
  const p = await inst.adapter.person(l.externalId);
  if (!p.active || p.bot || !p.emailConfirmed || !p.email || !m.email || p.email !== m.email.trim().toLowerCase()) {
    return { status: "email_mismatch", messenger_name: l.name, message: `메신저 이메일과 라이블리 이메일이 달라 여기서는 이을 수 없어요. ${HOW_TO_LINK}` };
  }
  if (!confirm) return { status: "ready", messenger_name: l.name, message: "이 메신저 계정이 본인 것이면 잇기를 눌러 주세요." };
  if (!(await store.useLink(token, m.id))) return expired();
  await upsertMember({ id: m.id, identities: [...m.identities, { system: inst.adapter.system, external_id: l.externalId }] }, m.id);
  return { status: "linked", messenger_name: l.name, message: "이어졌어요. 이제 메신저의 1:1 대화에서 내 설정과 권한으로 일할 수 있어요." };
}
