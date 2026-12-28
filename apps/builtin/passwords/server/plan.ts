// 암호 관리(#5918) — 입력 판정만 한다(DB 없이). 행은 store.ts · 사람 화면 길은 routes.ts · AI 도구는 tools.ts.
//
//  한 칸(item) = 사이트 하나의 로그인: 아이디 · 비밀번호 · 일회용 번호 씨앗(OTP) — 셋 다 있어도 되고 하나만 있어도 된다.
//  · hosts — 이 값을 넣어도 되는 사이트. 앱 자격과 같은 규칙(정확한 호스트 · 앞 점은 그 아래까지 · 공용 접미사 · IP · 내부 이름 거절 — src/apps/app-credential/plan.ts).
//  · ai_policy — AI 가 이 칸을 쓸 때: always(바로 넣는다) · ask(넣기 전에 그 기기 화면에서 사람에게 묻는다) · never(AI 는 못 쓴다).
//  · scope — me(나만 · 내 컴퓨터에) · group:<id>(공유 그룹 사람 모두 · 그들의 AI 도 그들의 기기로 — 사람이 직접 만든 그룹).
import { lively } from "./lively.js";
import { parseOtpSeed } from "./totp.js";

export const AI_POLICIES = ["always", "ask", "never"] as const;
export type AiPolicy = (typeof AI_POLICIES)[number];
export const VAULT_FIELDS = ["username", "password", "otp"] as const;
export type VaultField = (typeof VAULT_FIELDS)[number];

//  화면(ui/app.ts POLICY_LABEL) · 데스크톱 저장 창과 같은 말.
/** 한 사람이 볼 수 있는 칸(내 것 + 공유 그룹 것) 수의 한도 — 서버 길 · 컴퓨터 보관 메타 · AI 저장 부탁이 같이 쓴다. */
export const MAX_ITEMS = 2000;
export const AI_POLICY_LABEL: Record<AiPolicy, string> = { always: "바로 입력", ask: "매번 묻기", never: "쓰지 않음" };
export const FIELD_LABEL: Record<VaultField, string> = { username: "아이디", password: "비밀번호", otp: "일회용 번호" };

/** 고칠 것 — undefined 는 그대로, null 은 비운다(값 칸). */
export interface ItemPatch {
  title?: string;
  hosts?: string[];
  username?: string | null;
  password?: string | null;
  otp?: string | null;
  note?: string | null;
  ai_policy?: AiPolicy;
}

const bad = (msg: string): Error => lively.error(400, msg);
const hasCtl = (s: string): boolean => /[\u0000-\u0008\u000b-\u001f\u007f]/.test(s);

function textOf(v: unknown, field: string, max: number, opts: { allowCtl?: boolean; trim?: boolean } = {}): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v !== "string") throw bad(`${field} 는 글입니다`);
  const s = opts.trim === false ? v : v.trim();
  if (!s) return null;
  if (s.length > max) throw bad(`${field} 는 ${max}자까지입니다`);
  if (!opts.allowCtl && hasCtl(s)) throw bad(`${field} 에 제어 문자는 넣지 않습니다`);
  return s;
}

export function normalizeHosts(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,]+/) : null;
  if (!arr) throw bad("hosts 는 사이트 호스트 목록입니다(예 [\"github.com\", \".google.com\"])");
  const out = [...new Set(arr.filter((x) => String(x ?? "").trim() !== "").map((x) => lively.normalizeHost(String(x).replace(/^https?:\/\//i, "").replace(/\/.*$/, ""))))];
  if (!out.length) throw bad("이 값을 넣을 사이트(hosts)를 하나 이상 적으세요 — 적은 사이트에서만 넣습니다");
  if (out.length > 20) throw bad("hosts 는 20개까지입니다");
  return out;
}

/** 사람이 보낸 칸 입력 → 고칠 것. creating 이면 이름 · 사이트가 있어야 한다. */
export function normalizeItemInput(raw: unknown, creating: boolean): ItemPatch {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (!o) throw bad("본문은 { title, hosts, username?, password?, otp?, note?, ai_policy? } 입니다");
  const p: ItemPatch = {};
  const title = textOf(o.title, "title(이름)", 120);
  if (title !== undefined) { if (title === null) throw bad("이름(title)은 비울 수 없습니다"); p.title = title; }
  if (o.hosts !== undefined) p.hosts = normalizeHosts(o.hosts);
  const username = textOf(o.username, "username(아이디)", 500);
  if (username !== undefined) p.username = username;
  //  비밀번호는 앞뒤 공백까지 그대로(공백으로 끝나는 비밀번호가 있다) — 줄바꿈 · 제어 문자만 거절.
  const password = textOf(o.password, "password(비밀번호)", 4000, { trim: false });
  if (password !== undefined) p.password = password;
  const otp = textOf(o.otp, "otp(일회용 번호 씨앗)", 2000);
  if (otp !== undefined) {
    if (otp !== null && !parseOtpSeed(otp)) throw bad("일회용 번호 씨앗을 읽지 못했습니다 — 사이트가 보여 준 base32 글(예 JBSW Y3DP EHPK 3PXP) 또는 otpauth:// 주소를 넣으세요");
    p.otp = otp;
  }
  const note = textOf(o.note, "note(메모)", 2000, { allowCtl: false });
  if (note !== undefined) p.note = note;
  if (o.ai_policy !== undefined) {
    if (!AI_POLICIES.includes(o.ai_policy as AiPolicy)) throw bad("ai_policy 는 always(항상) · ask(매번 묻기) · never(안 됨) 중 하나입니다");
    p.ai_policy = o.ai_policy as AiPolicy;
  }
  if (creating) {
    if (!p.title) throw bad("이름(title)을 적으세요 — 예 «깃허브 회사 계정»");
    if (!p.hosts) throw bad("이 값을 넣을 사이트(hosts)를 적으세요 — 예 github.com");
    if (!p.username && !p.password && !p.otp) throw bad("아이디 · 비밀번호 · 일회용 번호 씨앗 중 하나는 넣으세요");
  }
  return p;
}

/** 이 칸이 사람의 것인가 · 팀의 것인가 — 저장 열쇠 꼴. */
export function ownerOfScope(scope: unknown, memberId: string, groupIds: readonly string[]): string {
  const s = String(scope ?? "me");
  if (s === "me" || s === "") return `member:${memberId}`;
  //  조직 팀으로 공유하던 길(team:<id>)은 닫았다(2026-12-06) — 공유는 사람이 직접 만든 공유 그룹으로만.
  if (/^team:/.test(s)) throw bad("조직 팀으로 공유하는 길은 없어졌습니다 — [공유 그룹 만들기]로 함께 쓸 사람을 고른 그룹을 만들어 거기에 저장하세요");
  const m = /^group:(vg_[0-9a-f-]{36})$/.exec(s);
  if (!m) throw bad("scope 는 me 또는 group:<공유 그룹 id> 입니다");
  if (!groupIds.includes(m[1])) throw lively.error(403, "내가 든 공유 그룹에만 저장할 수 있습니다");
  return `group:${m[1]}`;
}

/** 공유 그룹 이름 · 사람 판정. 사람은 중복을 빼고, 만드는 사람(또는 고치는 사람)이 빠지면 넣는다 — 자기가 못 보는 그룹을 만들지 않게. */
export const MAX_GROUP_MEMBERS = 100;
export function normalizeGroupInput(raw: unknown, me: string, creating: boolean): { name?: string; members?: string[] } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: { name?: string; members?: string[] } = {};
  if (creating || o.name !== undefined) {
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!name) throw bad("그룹 이름을 적으세요");
    if (name.length > 60) throw bad("그룹 이름은 60자까지입니다");
    if (/[\u0000-\u001f\u007f]/.test(name)) throw bad("그룹 이름에 줄바꿈 · 제어 문자를 넣을 수 없습니다");
    out.name = name;
  }
  if (creating || o.members !== undefined) {
    if (!Array.isArray(o.members)) throw bad("members 는 구성원 id 목록입니다");
    const ids = [...new Set(o.members.map((x) => String(x ?? "").trim()).filter(Boolean))];
    if (ids.some((x) => !/^[A-Za-z0-9._@-]{1,128}$/.test(x))) throw bad("구성원 id 모양이 맞지 않습니다");
    if (!ids.includes(me)) ids.unshift(me);
    if (ids.length > MAX_GROUP_MEMBERS) throw bad(`한 그룹에는 ${MAX_GROUP_MEMBERS}명까지 넣습니다`);
    out.members = ids;
  }
  return out;
}

/** 계정에 붙이는 사람 — member:<구성원 id> · name:<적은 이름>. 화면(ui/people.ts)과 같은 꼴 · 같은 한도(scripts/vault-sites.test.mjs 가 맞춰 본다). */
export const MAX_PEOPLE = 8;
export const MAX_PERSON_NAME = 40;
export function normalizePeople(v: unknown): string[] {
  if (!Array.isArray(v)) throw bad("people 은 사람 목록입니다");
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") throw bad("people 은 사람 목록입니다");
    const m = /^(member|name):([\s\S]*)$/.exec(x);
    const val = m ? m[2].trim() : "";
    if (!m || !val) throw bad("사람을 읽지 못했습니다. 다시 골라 주세요");
    if (m[1] === "member" && !/^[A-Za-z0-9._@-]{1,128}$/.test(val)) throw bad("구성원 id 모양이 맞지 않습니다");
    if (m[1] === "name" && [...val].length > MAX_PERSON_NAME) throw bad(`이름은 ${MAX_PERSON_NAME}자까지입니다`);
    if (/[\u0000-\u001f\u007f]/.test(val)) throw bad("이름에 줄바꿈은 넣을 수 없습니다");
    if (!out.includes(`${m[1]}:${val}`)) out.push(`${m[1]}:${val}`);
  }
  if (out.length > MAX_PEOPLE) throw bad(`한 계정에는 ${MAX_PEOPLE}명까지 붙입니다`);
  return out;
}

/** 탭 주소가 이 칸의 사이트인가 — https 만(로그인 값을 평문 주소로 보내지 않는다). */
export function urlAllowed(url: string, hosts: readonly string[]): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  return u.protocol === "https:" && u.port === "" && lively.hostAllowed(u.hostname, hosts);   // 다른 포트는 같은 호스트의 다른 서비스다
}
