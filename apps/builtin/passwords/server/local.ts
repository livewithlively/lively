// 암호 관리(#5918) — **이 컴퓨터에만 두는 개인 로그인**의 서버 쪽. 서버는 값을 받지 않는다(평문도, 열 수 있는 암호문도).
//
//  원준 2026-12-06 «우리 서버에 개인 비번 안오는 방식으로 잘 해. 너도 못봐야함.»
//   개인 로그인(내 로그인)의 아이디 · 비밀번호 · 2단계 인증 키는 그 사람의 데스크톱 앱이 키체인으로 잠근 파일에만 있다(desktop/main/vault-local.mjs).
//   사람은 값을 데스크톱 앱이 직접 띄우는 창에서만 넣고 본다 — 게이트웨이가 준 웹 화면도 값을 보지 않는다.
//   서버가 아는 것은 메타 — 이름 · 사이트 · 칸 종류 · AI 권한 · 어느 컴퓨터(열쇠 번호)인지 — 뿐이다. AI 의 vault_list 와 [암호 관리] 목록이 이것을 쓴다.
//  메타는 그 컴퓨터의 서명 열쇠(Ed25519 — 키체인 안)로 서명돼 온다. 서명 글은 데스크톱 localMetaMessage 와 같다(scripts/vault-local-parity.test.mjs).
//   등록된(끊기지 않은) 그 사람의 기기 서명일 때만 메타를 만들고 고친다 — AI 토큰 · 웹 화면은 메타를 꾸며 내지 못한다(서명 열쇠가 없다).
//   ts 는 ±5분 안이어야 한다(오래된 서명 글을 되풀이해 지운 칸을 되살리지 못하게 — 무덤표도 따로 막는다).
import { createHash } from "node:crypto";
import { lively } from "./lively.js";
import { normalizeHosts, AI_POLICIES, VAULT_FIELDS, type AiPolicy, type VaultField } from "./plan.js";
import { verifySig } from "./seal.js";

export const LOCAL_META_INFO = "lively-vault-local-v1";
export const LOCAL_META_SKEW_MS = 5 * 60_000;
export const ITEM_ID_RE = /^vi_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 컴퓨터가 올리는 메타 — 값은 없다. */
export interface LocalMeta {
  v: 1;
  op: "put";
  id: string;
  member: string;
  key_id: string;
  ts: number;
  title: string;
  hosts: string[];
  fields: VaultField[];
  ai_policy: AiPolicy;
}

/** 서명 글 — 데스크톱 vault-local.mjs localMetaMessage 와 한 글자도 다르지 않아야 한다. */
export function localMetaMessage(m: Pick<LocalMeta, "op" | "id" | "member" | "key_id" | "ts" | "title" | "hosts" | "fields" | "ai_policy">): string {
  const body = JSON.stringify({ title: m.title, hosts: m.hosts, fields: m.fields, ai_policy: m.ai_policy });
  const sha = createHash("sha256").update(body, "utf8").digest("hex");
  return [LOCAL_META_INFO, String(m.op), String(m.id), String(m.member), String(m.key_id), String(m.ts), sha].join("\n");
}

const bad = (msg: string): Error => lively.error(400, msg);

/** 받은 메타의 모양을 본다(서명은 아직) — 모양이 맞지 않으면 400. 사이트는 사람이 넣을 때와 같은 규칙(normalizeHosts)이고, 바뀌면 안 받는다. */
export function parseLocalMeta(raw: unknown): LocalMeta {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (!o) throw bad("meta 가 필요합니다");
  if (o.v !== 1 || o.op !== "put") throw bad("meta 의 판 · 종류가 맞지 않습니다");
  if (typeof o.id !== "string" || !ITEM_ID_RE.test(o.id)) throw bad("meta.id 의 모양이 맞지 않습니다");
  if (typeof o.member !== "string" || !/^[A-Za-z0-9._@-]{1,128}$/.test(o.member)) throw bad("meta.member 의 모양이 맞지 않습니다");
  if (typeof o.key_id !== "string" || !/^[0-9a-f]{24}$/.test(o.key_id)) throw bad("meta.key_id 의 모양이 맞지 않습니다");
  if (typeof o.ts !== "number" || !Number.isSafeInteger(o.ts)) throw bad("meta.ts 의 모양이 맞지 않습니다");
  if (typeof o.title !== "string" || !o.title.trim() || o.title.length > 120 || /[\u0000-\u001f\u007f]/.test(o.title)) throw bad("meta.title 은 1~120자 글입니다");
  const rawHosts: unknown = o.hosts;
  if (!Array.isArray(rawHosts)) throw bad("meta.hosts 는 목록입니다");
  const hosts = normalizeHosts(rawHosts);
  if (hosts.length !== rawHosts.length || hosts.some((h, i) => h !== rawHosts[i])) throw bad("meta.hosts 가 정리된 모양이 아닙니다");
  const rawFields: unknown = o.fields;
  if (!Array.isArray(rawFields) || !rawFields.length) throw bad("meta.fields 가 비었습니다 — 아이디 · 비밀번호 · 2단계 인증 키 중 하나는 있어야 합니다");
  const fields = VAULT_FIELDS.filter((f) => rawFields.includes(f));
  if (fields.length !== rawFields.length || fields.some((f, i) => f !== rawFields[i])) throw bad("meta.fields 는 username · password · otp 를 이 순서로, 겹치지 않게 적습니다");
  if (!AI_POLICIES.includes(o.ai_policy as AiPolicy)) throw bad("meta.ai_policy 가 맞지 않습니다");
  return { v: 1, op: "put", id: o.id, member: o.member, key_id: o.key_id, ts: o.ts, title: o.title, hosts, fields, ai_policy: o.ai_policy as AiPolicy };
}

/** 서명 판정 — 이 사람(member)의 끊기지 않은 기기(dev)가, 지금(±5분) 서명했는가. 맞으면 null, 아니면 이유. */
export function localMetaVerdict(
  m: LocalMeta, sig: unknown, member: string, dev: { key_id: string; sign_pub: string; revoked_at: string | null } | null, now = Date.now(),
): string | null {
  if (m.member !== member) return "다른 사람의 로그인입니다";
  if (!dev || dev.revoked_at) return "이 로그인을 저장한 컴퓨터가 연결되어 있지 않습니다. [암호 관리]의 [연결된 컴퓨터]에서 이 컴퓨터를 연결하세요";
  if (dev.key_id !== m.key_id) return "로그인을 저장한 컴퓨터와 확인을 보낸 컴퓨터가 다릅니다";
  if (!(Math.abs(now - m.ts) <= LOCAL_META_SKEW_MS)) return "이 컴퓨터의 시계가 실제 시각과 5분 넘게 다릅니다. 날짜와 시간을 자동으로 설정한 뒤 다시 저장하세요";
  if (typeof sig !== "string" || !verifySig(dev.sign_pub, localMetaMessage(m), sig)) return "이 컴퓨터가 보낸 확인이 올바르지 않습니다. [암호 관리]의 [연결된 컴퓨터]에서 이 컴퓨터의 연결을 끊고 다시 연결하세요";
  return null;
}

/** AI와 사람에게 줄 «어디에 저장됐나» — 서버가 만든 문장(AI 가 제 말로 지어내지 않게). */
export function whereSentence(title: string, deviceLabel: string, aiPolicyLabel: string, hosts: readonly string[]): string {
  return `${title} 로그인을 ${deviceLabel} 컴퓨터에 저장했습니다. 라이블리 앱의 [암호 관리]에서 다시 볼 수 있습니다. ` +
    `아이디, 비밀번호, 2단계 인증 키는 그 컴퓨터의 키체인에 저장되며 라이블리 서버와 AI는 값을 볼 수 없습니다. ` +
    `${hosts.map((h) => h.replace(/^\./, "")).join(", ")}의 로그인 화면(https)에서만 입력합니다. AI 사용 권한은 [${aiPolicyLabel}]입니다.`;
}
