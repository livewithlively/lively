// 암호 관리(#5918) — **이 컴퓨터에만 두는 개인 로그인**. 메인 프로세스만 쓴다(웹 화면 · 페이지 · AI 는 값을 받지 못한다).
//
//  원준 2026-12-06 «우리 서버에 개인 비번 안오는 방식으로 잘 해. 너도 못봐야함.»
//   개인 로그인(내 로그인)의 값 — 아이디 · 비밀번호 · 2단계 인증 키 — 은 라이블리 서버에 가지 않는다(평문도, 서버가 열 수 있는 암호문도).
//   값은 Electron safeStorage(맥 = 키체인)로 잠근 파일 userData/vault-local.json 에만 있다. 사람이 값을 넣고 보는 곳은
//   데스크톱 앱이 직접 띄우는 창(renderer/vault-save.html — 앱에 든 파일)뿐이다. 게이트웨이가 준 웹 화면은 값을 보지 않는다.
//  서버는 이름 · 사이트 · 칸 종류 · AI 권한 · 어느 컴퓨터인지(메타)만 안다. 메타는 이 컴퓨터의 서명 열쇠(vault-device.mjs)로 서명해 올린다 —
//   서버는 등록된 기기의 서명일 때만 메타를 만들고 고친다(apps/builtin/passwords/server/local.ts 가 같은 글로 확인한다 — scripts/vault-local.test.mjs).
//  한 컴퓨터를 여러 워크스페이스 · 계정이 쓸 수 있다 — 칸마다 출처(게이트웨이 origin)와 사람(member)을 적고, 그 둘이 맞을 때만 보이고 넣는다.
//  ⚠ 판정 규칙(사이트 · 2단계 인증 키 · 입력 검사)은 서버(apps/builtin/passwords/server/plan.ts · totp.ts · apps/app-credential/plan.ts)와 같다 — 한쪽만 바꾸지 않는다.
import { createHash, createHmac, randomUUID } from "node:crypto";

export const VAULT_LOCAL_FILE = "vault-local.json";
export const LOCAL_FIELDS = ["username", "password", "otp"];
export const AI_POLICIES = ["always", "ask", "never"];
export const POLICY_LABEL = { always: "바로 입력", ask: "매번 묻기", never: "쓰지 않음" };
export const LOCAL_META_INFO = "lively-vault-local-v1";
const ITEM_ID_RE = /^vi_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MEMBER_RE = /^[A-Za-z0-9._@-]{1,128}$/;
const MAX_LOCAL_ITEMS = 2000;
//  믿는 컴퓨터(다른 컴퓨터 승인 · desktop/main/vault-pair.mjs) — 한 사람 칸마다 20대까지.
const MAX_PEERS = 20;
//  믿는 컴퓨터의 시계가 이만큼까지 앞선 것은 받는다 — 그보다 앞선 것은 시계가 따라올 때까지 기다린다(먼 미래 시각 하나로 칸을 영영 못 고치게 막지 않게).
export const FUTURE_SKEW_MS = 5 * 60_000;
const PEER_KEY_RE = /^[0-9a-f]{24}$/;
const RAW32_RE = /^[A-Za-z0-9_-]{43}$/;
const TOMB_KEEP_MS = 90 * 24 * 60 * 60_000;

// ── 사이트 규칙 — 서버 apps/app-credential/plan.ts normalizeHost 와 같다 ───────────────────────────
export const SHARED_SUFFIXES = new Set([
  "github.io", "gitlab.io", "herokuapp.com", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "appspot.com", "web.app", "firebaseapp.com",
  "cloudfront.net", "amazonaws.com", "azurewebsites.net", "blob.core.windows.net", "onrender.com", "fly.dev", "glitch.me", "repl.co", "ngrok.io",
  "ngrok-free.app", "trycloudflare.com", "blogspot.com", "wordpress.com", "ondigitalocean.app", "railway.app", "deno.dev", "supabase.co",
]);
export const SECOND_LEVEL = /^(co|or|go|ne|re|pe|ac|ed|gov|mil|com|net|org|edu)\.[a-z]{2}$/;

export class LocalInputError extends Error {}
const bad = (msg) => new LocalInputError(msg);

export function normalizeHost(raw) {
  const s = (typeof raw === "string" ? raw.trim() : "").toLowerCase().replace(/\.$/, "");
  const sub = s.startsWith(".");
  const name = sub ? s.slice(1) : s;
  if (!name) throw bad("웹사이트 주소를 입력하세요.");
  if (name.includes("*")) throw bad(`웹사이트 주소에는 별표(*)를 쓸 수 없습니다. 하위 주소에서도 입력하려면 앞에 점을 붙이세요(예: .example.com). 입력한 주소: ${s}`);
  if (/[:/\s@?#[\]]/.test(name)) throw bad(`웹사이트 주소는 github.com처럼 이름만 입력하세요. 포트와 기호는 빼야 합니다. 입력한 주소: ${s.slice(0, 80)}`);
  if (/^[0-9.]+$/.test(name)) throw bad(`IP 주소는 쓸 수 없습니다. github.com처럼 웹사이트 이름을 입력하세요. 입력한 주소: ${s}`);
  const labels = name.split(".");
  if (labels.length < 2) throw bad(`웹사이트 주소를 끝까지 입력하세요(예: github.com). 입력한 주소: ${s}`);
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) throw bad(`웹사이트 주소에는 영문, 숫자, 하이픈, 점만 쓸 수 있습니다. 한글 주소는 xn--으로 시작하는 주소로 바꿔 입력하세요. 입력한 주소: ${s.slice(0, 80)}`);
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal")) throw bad(`내부 네트워크 주소는 쓸 수 없습니다. 입력한 주소: ${s}`);
  const shared = [...SHARED_SUFFIXES].some((x) => name === x || name.endsWith(`.${x}`));
  if (sub && (shared || SECOND_LEVEL.test(name))) {
    throw bad(`${s}의 하위 주소는 여러 사람이 나눠 씁니다. 로그인하는 주소를 점 없이 정확히 입력하세요(예: login.example.co.kr).`);
  }
  return sub ? `.${name}` : name;
}

/** 사이트 목록 — 서버 apps/builtin/passwords/server/plan.ts normalizeHosts 와 같다. */
export function normalizeHosts(v) {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,]+/) : null;
  if (!arr) throw bad("웹사이트 주소를 입력하세요(예: github.com).");
  const out = [...new Set(arr.filter((x) => String(x ?? "").trim() !== "").map((x) => normalizeHost(String(x).replace(/^https?:\/\//i, "").replace(/\/.*$/, ""))))];
  if (!out.length) throw bad("웹사이트 주소를 입력하세요(예: github.com). AI는 이 주소의 로그인 화면에서만 입력합니다.");
  if (out.length > 20) throw bad("웹사이트 주소는 20개까지 입력할 수 있습니다.");
  return out;
}

/** 탭 주소에서 저장할 사이트 — https · 기본 포트일 때만(넣기와 같은 규칙). */
export function siteOfTabUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { return { ok: false, reason: "탭 주소를 읽지 못했습니다. 로그인 화면을 연 뒤 다시 부탁하세요." }; }
  if (u.protocol !== "https:") return { ok: false, reason: `https 주소가 아닙니다(${u.protocol.replace(":", "") || "빈 주소"}). 로그인은 https 사이트에서만 저장하고 입력합니다.` };
  if (u.port !== "") return { ok: false, reason: `기본 포트가 아닙니다(${u.host}). 같은 주소의 다른 서비스일 수 있어 저장하지 않습니다.` };
  try { return { ok: true, host: normalizeHost(u.hostname) }; } catch (e) { return { ok: false, reason: String(e?.message || e) }; }
}

// ── 2단계 인증 — 서버 apps/builtin/passwords/server/totp.ts 와 같다(RFC 6238) ───────────────────────────────────────
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(s) {
  const t = String(s).toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  if (!t || /[^A-Z2-7]/.test(t)) return null;
  let bits = 0, val = 0;
  const out = [];
  for (const ch of t) {
    val = (val << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return out.length >= 10 ? Buffer.from(out) : null;
}
export function parseOtpSeed(input) {
  const s = String(input || "").trim();
  if (!s) return null;
  if (/^otpauth:\/\//i.test(s)) {
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.host.toLowerCase() !== "totp") return null;
    const secret = base32(u.searchParams.get("secret") || "");
    if (!secret) return null;
    const digits = Number(u.searchParams.get("digits") || 6);
    const period = Number(u.searchParams.get("period") || 30);
    const a = String(u.searchParams.get("algorithm") || "SHA1").toLowerCase();
    const algo = a === "sha256" ? "sha256" : a === "sha512" ? "sha512" : a === "sha1" ? "sha1" : null;
    if (!algo || ![6, 7, 8].includes(digits) || !(period >= 10 && period <= 120)) return null;
    return { secret, digits, period, algo };
  }
  const secret = base32(s);
  return secret ? { secret, digits: 6, period: 30, algo: "sha1" } : null;
}
export function totpCode(seed, nowMs = Date.now()) {
  const counter = Math.floor(nowMs / 1000 / seed.period);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(seed.algo, seed.secret).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** seed.digits).padStart(seed.digits, "0");
}

// ── 사람이 창에 넣은 것 → 저장 모양 ──────────────────────────────────────────────────────
//  저장 창의 칸은 모두 한 줄이다 — 탭 · 줄바꿈도 거절한다(서버 parseLocalMeta 는 이름의 줄바꿈을 받지 않는다 · 비밀번호 칸은 줄바꿈을 칠 수 없다).
const hasCtl = (s) => /[\u0000-\u001f\u007f]/.test(s);
function textOf(v, label, max, { trim = true } = {}) {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") throw bad(`${label} 칸의 값을 읽지 못했습니다.`);
  const s = trim ? v.trim() : v;
  if (!s) return null;
  if (s.length > max) throw bad(`${label} 칸에는 ${max}자까지 입력할 수 있습니다.`);
  if (hasCtl(s)) throw bad(`${label} 칸에는 줄바꿈을 쓸 수 없습니다.`);
  return s;
}

/** 저장 창이 보낸 값 → { title, hosts, values, ai_policy }. 규칙은 서버 normalizeItemInput(만들 때)과 같다. */
export function normalizeSaveInput(raw) {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (!o) throw bad("입력한 값이 없습니다.");
  const title = textOf(o.title, "이름", 120);
  if (!title) throw bad("이름을 입력하세요(예: 깃허브 회사 계정).");
  const hosts = normalizeHosts(o.hosts);
  const username = textOf(o.username, "아이디", 500);
  //  비밀번호는 앞뒤 공백까지 그대로(공백으로 끝나는 비밀번호가 있다) — 줄바꿈 · 제어 문자만 거절.
  const password = textOf(o.password, "비밀번호", 4000, { trim: false });
  const otp = textOf(o.otp, "2단계 인증 키", 2000);
  if (otp !== null && !parseOtpSeed(otp)) throw bad("2단계 인증 키가 올바르지 않습니다. 사이트가 QR 코드와 함께 보여 준 글자(예: JBSWY3DPEHPK3PXP)나 otpauth:// 주소를 입력하세요.");
  if (username === null && password === null && otp === null) throw bad("아이디, 비밀번호, 2단계 인증 키 중 하나는 입력하세요.");
  const ai_policy = o.ai_policy === undefined || o.ai_policy === null ? "ask" : o.ai_policy;
  if (!AI_POLICIES.includes(ai_policy)) throw bad("AI 사용 권한을 고르세요.");
  const values = {};
  if (username !== null) values.username = username;
  if (password !== null) values.password = password;
  if (otp !== null) values.otp = otp;
  return { title, hosts, values, ai_policy };
}

/** 들어 있는 칸 — 늘 같은 순서(서명 글이 같게). */
export const fieldsOf = (values) => LOCAL_FIELDS.filter((f) => typeof values?.[f] === "string" && values[f] !== "");

/** AI 권한 둘 중 더 엄한 것(never > ask > always) — 컴퓨터 쪽과 서버 쪽이 어긋나도 느슨한 쪽을 따르지 않는다. */
export function strictestPolicy(a, b) {
  const rank = { always: 0, ask: 1, never: 2 };
  const x = AI_POLICIES.includes(a) ? a : "never", y = AI_POLICIES.includes(b) ? b : "never";
  return rank[x] >= rank[y] ? x : y;
}
/** 권한을 느슨하게 바꾸는가(사람에게 한 번 더 묻는다). */
export const loosens = (from, to) => ({ always: 0, ask: 1, never: 2 }[to] ?? 2) < ({ always: 0, ask: 1, never: 2 }[from] ?? 2);

// ── 서버로 올리는 메타 · 서명 글 — 서버 apps/builtin/passwords/server/local.ts 와 같다 ──────────────────────────────
/** 메타 — 값은 없다. op = put(만들기 · 고치기) | delete. */
export function metaOf(item, keyId, op = "put", ts = Date.now()) {
  return {
    v: 1, op, id: item.id, member: item.member, key_id: keyId, ts,
    title: item.title, hosts: [...item.hosts],
    fields: item.values ? fieldsOf(item.values) : LOCAL_FIELDS.filter((f) => Array.isArray(item.fields) && item.fields.includes(f)),
    ai_policy: item.ai_policy,
  };
}
/** 서명할 글 — 머리 · op · id · 사람 · 기기 · 시각 · 내용 지문. 내용은 키 순서를 고정한 JSON 의 sha256. */
export function localMetaMessage(m) {
  const body = JSON.stringify({ title: m.title, hosts: m.hosts, fields: m.fields, ai_policy: m.ai_policy });
  const sha = createHash("sha256").update(body, "utf8").digest("hex");
  return [LOCAL_META_INFO, String(m.op), String(m.id), String(m.member), String(m.key_id), String(m.ts), sha].join("\n");
}

/** 사람에게 보일 저장 위치 — 저장 창이 그대로 보인다. 다시 볼 곳([암호 관리])은 창이 다른 줄에 따로 적는다(원준 2026-12-28 «이게 어딘지 감이 안 온다»). */
export function whereText(label) {
  return label ? `이 컴퓨터 (${label})` : "이 컴퓨터";
}

/**
 * 이 컴퓨터의 로그인 보관. 저장 · 잠금은 주입받는다(운영: fs + safeStorage · 시험: 메모리) — vault-device.mjs createVaultKeys 와 같은 모양.
 *  파일 = { v: 1, blob: base64(safeStorage 로 잠근 JSON { items: { <id>: 칸 } }) } — 이름 · 사이트까지 통째로 잠근다.
 *  @param {{ read: () => string|null, write: (s: string) => void, encrypt: (s: string) => Buffer, decrypt: (b: Buffer) => string, available: () => boolean }} io
 */
export function createLocalVault(io) {
  let cache = null;
  //  «이 사이트는 묻지 않기»(자동 저장 묻기 — vault-autosave.mjs) — { "<출처>|<워크스페이스>|<사람>": [호스트] }. 칸과 같은 파일 · 같은 잠금.
  let never = {};
  //  새 로그인의 기본값(저장 창의 [기본값으로 저장]) — { "<출처>|<워크스페이스>|<사람>": { ai_policy } }. 이 컴퓨터에만 있다(다른 컴퓨터로 보내지 않는다).
  let defaults = {};
  //  다른 컴퓨터 승인 뒤 동기화(#5918 — vault-pair.mjs) — 모두 { whoKey: … } 로 사람 칸마다:
  //   peers   믿는 컴퓨터 [{ key_id, enc_pub, sign_pub, label }] — 더하기는 승인 · 믿는 컴퓨터의 서명 우편으로만, 빼기는 서버의 «연결 끊김» 으로도
  //   pending 아직 믿는 컴퓨터들에 보내지 않은 이 컴퓨터의 바뀜 { id: "put:<n>" | "del:<n>" } — n 은 바뀔 때마다 커지는 번호
  //           («peer:<열쇠>» = 새로 믿게 된 컴퓨터를 다른 믿는 컴퓨터들에게 알리기 — 올리다 실패해도 다음 동기화에 다시 간다)
  //           (보낸 뒤 같은 칸을 또 고치면 종류는 같아도 번호가 달라 sent 가 지우지 않는다)
  //   tombs   지운 칸 { id: 지운 때(ms) } — 더 옛 저장이 우편으로 와도 되살리지 않게(90일)
  let peers = {}, pending = {}, tombs = {};
  let markSeq = 0;
  function load() {
    if (cache) return cache;
    if (!io.available()) throw new Error("이 컴퓨터의 키체인을 쓸 수 없어 로그인을 저장하거나 사용할 수 없습니다.");
    const raw = io.read();
    if (!raw) { cache = {}; return cache; }
    let j;
    try { j = JSON.parse(raw); } catch { j = null; }
    if (!j || j.v !== 1 || typeof j.blob !== "string") throw new Error("이 컴퓨터의 암호 관리 파일이 손상되어 읽지 못했습니다. 파일은 그대로 두었습니다. 라이블리 팀에 알려 주세요.");
    //  ⚠ 못 열면(키체인이 잠시 잠김 등) 새로 만들지 않고 던진다 — 빈 파일로 덮어쓰면 저장한 로그인이 통째로 사라진다.
    const inner = JSON.parse(io.decrypt(Buffer.from(j.blob, "base64")));
    const items = inner.items;
    never = inner.never && typeof inner.never === "object" ? inner.never : {};
    const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
    peers = obj(inner.peers); pending = obj(inner.pending); tombs = obj(inner.tombs); defaults = obj(inner.defaults);
    cache = items && typeof items === "object" ? items : {};
    return cache;
  }
  function flush(items) {
    io.write(JSON.stringify({ v: 1, blob: io.encrypt(JSON.stringify({ items, never, defaults, peers, pending, tombs })).toString("base64"), updated_at: new Date().toISOString() }));
    cache = items;
  }
  const whoKey = (who) => `${who.origin}|${String(who.ws || "")}|${who.member}`;
  //  믿는 컴퓨터가 있을 때만 쌓는다 — 혼자 쓰는 컴퓨터의 파일이 바뀜 기록으로 커지지 않게.
  const markPending = (who, id, kind) => {
    const k = whoKey(who);
    if (!(peers[k] || []).length) return;
    markSeq = Math.max(markSeq + 1, Date.now());
    pending = { ...pending, [k]: { ...(pending[k] || {}), [id]: `${kind}:${markSeq}` } };
  };
  //  칸은 (게이트웨이 출처 · 워크스페이스 · 사람)마다 따로다 — 한 게이트웨이가 여러 워크스페이스를 서비스하면(워크스페이스 머리말),
  //   한 워크스페이스의 개인 로그인 메타가 다른 워크스페이스 서버로 올라가지 않게(격리 리뷰 2026-12-06 6번). ws '' = 기본 워크스페이스.
  const wsOf = (v) => String(v || "");
  const mine = (it, who) => it && it.origin === who.origin && it.member === who.member && wsOf(it.ws) === wsOf(who.ws);
  const whoOk = (who) => who && typeof who.origin === "string" && /^https?:\/\/[^/]+$/.test(who.origin) && MEMBER_RE.test(String(who.member || "")) && WS_RE.test(wsOf(who.ws));
  return {
    /** 이 출처 · 사람의 칸 — 값 없이. */
    list(who) {
      if (!whoOk(who)) return [];
      return Object.values(load()).filter((it) => mine(it, who)).map(({ values, ...rest }) => ({ ...rest, fields: fieldsOf(values) }));
    },
    /** 칸 하나(값 포함 — 메인 안에서만 쓴다). 이 출처 · 사람의 것이 아니면 null. */
    get(id, who) {
      if (!whoOk(who) || !ITEM_ID_RE.test(String(id))) return null;
      const it = load()[id];
      return mine(it, who) ? JSON.parse(JSON.stringify(it)) : null;
    },
    /** 새 칸 — normalizeSaveInput 을 지난 것만. */
    create(input, who, now = Date.now()) {
      if (!whoOk(who)) throw new Error("로그인한 계정을 확인하지 못했습니다. 화면을 새로 고친 뒤 다시 시도하세요.");
      const items = { ...load() };
      if (Object.keys(items).length >= MAX_LOCAL_ITEMS) throw bad(`이 컴퓨터에는 로그인을 ${MAX_LOCAL_ITEMS}개까지 저장할 수 있습니다.`);
      const id = `vi_${randomUUID()}`;
      const at = new Date(now).toISOString();
      items[id] = { id, origin: who.origin, ws: wsOf(who.ws), member: who.member, title: input.title, hosts: input.hosts, values: input.values, ai_policy: input.ai_policy, created_at: at, updated_at: at };
      markPending(who, id, "put");
      flush(items);
      return JSON.parse(JSON.stringify(items[id]));
    },
    /** 고치기 — 준 것만(values 를 주면 통째로 바꾼다). */
    update(id, patch, who, now = Date.now()) {
      const cur = this.get(id, who);
      if (!cur) throw bad("이 컴퓨터에 그 로그인이 없습니다.");
      const items = { ...load() };
      const next = { ...cur, ...("title" in patch ? { title: patch.title } : {}), ...("hosts" in patch ? { hosts: patch.hosts } : {}),
        ...("values" in patch ? { values: patch.values } : {}), ...("ai_policy" in patch ? { ai_policy: patch.ai_policy } : {}),
        //  고친 때는 앞으로만 — 같은 1/1000초에 두 번 고쳐도 믿는 컴퓨터가 뒤의 것을 «옛것» 으로 버리지 않게(나중 것만 받는다 · applyRemote).
        updated_at: new Date(Math.max(now, (Date.parse(cur.updated_at) || 0) + 1)).toISOString() };
      if (!fieldsOf(next.values).length) throw bad("아이디, 비밀번호, 2단계 인증 키를 모두 비울 수는 없습니다.");
      items[id] = next;
      markPending(who, id, "put");
      flush(items);
      return JSON.parse(JSON.stringify(next));
    },
    /** 이 출처 · 사람의 칸 — 값 포함(메인 안에서만 — 자동 저장 묻기의 «이미 같은 값이 있나» 판정). */
    entries(who) {
      if (!whoOk(who)) return [];
      return Object.values(load()).filter((it) => mine(it, who)).map((it) => JSON.parse(JSON.stringify(it)));
    },
    /** «이 사이트는 묻지 않기» 호스트 목록. */
    neverHosts(who) {
      if (!whoOk(who)) return [];
      load();
      return Array.isArray(never[whoKey(who)]) ? [...never[whoKey(who)]] : [];
    },
    addNever(host, who) {
      if (!whoOk(who)) throw new Error("로그인한 계정을 확인하지 못했습니다. 화면을 새로 고친 뒤 다시 시도하세요.");
      const items = load();
      const k = whoKey(who);
      const h = normalizeHost(host);
      const list = Array.isArray(never[k]) ? never[k] : [];
      if (!list.includes(h)) never = { ...never, [k]: [...list, h].slice(-500) };
      flush(items);
    },
    /** 새 로그인을 저장할 때 먼저 골라 둘 AI 사용 권한 — 사람이 정하지 않았으면 «매번 묻기». */
    defaultPolicy(who) {
      if (!whoOk(who)) return "ask";
      load();
      const p = defaults[whoKey(who)]?.ai_policy;
      return AI_POLICIES.includes(p) ? p : "ask";
    },
    setDefaultPolicy(policy, who) {
      if (!whoOk(who)) throw new Error("로그인한 계정을 확인하지 못했습니다. 화면을 새로 고친 뒤 다시 시도하세요.");
      if (!AI_POLICIES.includes(policy)) throw bad("AI 사용 권한이 맞지 않습니다.");
      const items = load(), before = defaults;
      defaults = { ...defaults, [whoKey(who)]: { ai_policy: policy } };
      try { flush(items); } catch (err) { defaults = before; throw err; }   // 못 썼으면 저장한 척하지 않는다
    },
    remove(id, who) {
      const cur = this.get(id, who);
      if (!cur) return false;
      const items = { ...load() };
      delete items[id];
      markPending(who, id, "del");
      tombs = { ...tombs, [whoKey(who)]: { ...(tombs[whoKey(who)] || {}), [id]: Date.now() } };
      flush(items);
      return true;
    },
    // ── 믿는 컴퓨터 · 동기화(다른 컴퓨터 승인 뒤) ─────────────────────────────────────────────
    /** 믿는 컴퓨터 목록(복사). */
    peers(who) { if (!whoOk(who)) return []; load(); return (peers[whoKey(who)] || []).map((x) => ({ ...x })); },
    /** 믿는 컴퓨터를 더한다 — 승인이 끝났을 때 · 믿는 컴퓨터의 서명 우편(peer)으로만. 이미 있으면 그대로. */
    addPeer(peer, who, selfKey) {
      if (!whoOk(who)) throw new Error("로그인한 계정을 확인하지 못했습니다. 화면을 새로 고친 뒤 다시 시도하세요.");
      const p = peerOf(peer);
      if (!p) throw bad("컴퓨터 정보를 읽지 못했습니다.");
      if (selfKey && p.key_id === selfKey) return false;
      const items = load();
      const list = peers[whoKey(who)] || [];
      if (list.some((x) => x.key_id === p.key_id)) return false;
      if (list.length >= MAX_PEERS) throw bad(`승인한 컴퓨터는 ${MAX_PEERS}대까지 둘 수 있습니다.`);
      peers = { ...peers, [whoKey(who)]: [...list, p] };
      flush(items);
      return true;
    },
    /** 서버가 «연결된 컴퓨터» 로 알려 준 것에 없는 믿는 컴퓨터를 뺀다(서버는 빼기만 할 수 있다). 뺀 수. */
    prunePeers(activeKeys, who) {
      if (!whoOk(who) || !Array.isArray(activeKeys)) return 0;
      const items = load();
      const list = peers[whoKey(who)] || [];
      const keep = list.filter((x) => activeKeys.includes(x.key_id));
      if (keep.length === list.length) return 0;
      peers = { ...peers, [whoKey(who)]: keep };
      flush(items);
      return list.length - keep.length;
    },
    /** 새로 믿게 된 컴퓨터를 다른 믿는 컴퓨터들에게 알릴 것으로 남긴다 — 보낸 뒤 clearPending 으로 지운다. 남긴 표({ id, kind, mark }) 또는 null. */
    markPeer(keyId, who) {
      if (!whoOk(who)) return null;
      const items = load();
      const id = `peer:${String(keyId || "")}`;
      markPending(who, id, "peer");
      const mark = (pending[whoKey(who)] || {})[id];
      if (!mark) return null;
      flush(items);
      return { id, kind: "peer", mark };
    },
    /** 아직 보내지 않은 바뀜 [{ id, kind, mark }] — 믿는 컴퓨터가 없으면 쌓지 않는다. clearPending 에는 받은 그대로 돌려준다. */
    takePending(who) {
      if (!whoOk(who)) return [];
      load();
      return Object.entries(pending[whoKey(who)] || {}).map(([id, mark]) => ({ id, kind: String(mark).split(":")[0], mark: String(mark) }));
    },
    /** 보낸 바뀜을 지운다 — 보낸 뒤 다시 바뀐 것(번호가 달라진 것)은 남긴다. */
    clearPending(sent, who) {
      if (!whoOk(who) || !Array.isArray(sent)) return;
      const items = load();
      const cur = { ...(pending[whoKey(who)] || {}) };
      for (const x of sent) if (x && cur[x.id] === x.mark) delete cur[x.id];
      pending = { ...pending, [whoKey(who)]: cur };
      flush(items);
    },
    /** 보낼 바뀜을 우편 내용으로 — [{ id, kind, op }]. op = put {item(값 포함)} · del {id, at(지운 때)}. 그사이 없어진 칸은 op = null(보내지 않고 지운다). */
    pendingOps(who) {
      const t = (whoOk(who) && tombs[whoKey(who)]) || {};
      return this.takePending(who).map(({ id, kind, mark }) => {
        if (kind === "del") return { id, kind, mark, op: { op: "del", id, at: Number(t[id]) || Date.now() } };
        if (kind === "peer") {
          //  그사이 연결이 끊겨 믿는 목록에서 빠졌으면 알리지 않는다(op = null → 보내지 않고 지운다).
          const p = (peers[whoKey(who)] || []).find((x) => `peer:${x.key_id}` === id);
          return { id, kind, mark, op: p ? { op: "peer", peer: { ...p } } : null };
        }
        const item = this.transferable(id, who);
        return { id, kind, mark, op: item ? { op: "put", item } : null };
      });
    },
    /** 우편으로 보낼 칸(값 포함 — 메인 안에서 잠가 보낸다). */
    transferable(id, who) {
      const it = this.get(id, who);
      return it ? { id: it.id, title: it.title, hosts: it.hosts, values: it.values, ai_policy: it.ai_policy, updated_at: it.updated_at, created_at: it.created_at } : null;
    },
    /** 믿는 컴퓨터에서 온 바뀜을 적용한다 — 나중 것만(updated_at · 지운 때) · 이 컴퓨터의 pending 에는 넣지 않는다(되돌려 보내지 않게).
     *  이 컴퓨터 시계보다 5분 넘게 앞선 것은 why "future" — 버리지 않고(보낸 쪽은 이미 보냈다) 우편을 남겨 두었다가 시계가 따라오면 적용한다(vault-pair-desk sync).
     *  @returns {{ applied: "put", item } | { applied: "del", id } | { applied: null, why }} */
    applyRemote(op, who, now = Date.now()) {
      if (!whoOk(who) || !op || typeof op !== "object") return { applied: null, why: "shape" };
      const k = whoKey(who);
      const items = { ...load() };
      const myTombs = { ...(tombs[k] || {}) };
      if (op.op === "del") {
        const id = String(op.id || ""), at = Number(op.at);
        if (!ITEM_ID_RE.test(id) || !Number.isFinite(at)) return { applied: null, why: "shape" };
        if (at > now + FUTURE_SKEW_MS) return { applied: null, why: "future" };
        const cur = items[id];
        if (cur && !mine(cur, who)) return { applied: null, why: "other" };
        if (cur && Date.parse(cur.updated_at) > at) return { applied: null, why: "older" };
        myTombs[id] = Math.max(at, Number(myTombs[id]) || 0);
        tombs = { ...tombs, [k]: prune(myTombs, now) };
        if (!cur) { flush(items); return { applied: null, why: "absent" }; }
        delete items[id];
        flush(items);
        return { applied: "del", id };
      }
      if (op.op !== "put" || !op.item || typeof op.item !== "object") return { applied: null, why: "shape" };
      const r = op.item, id = String(r.id || ""), at = Date.parse(String(r.updated_at || ""));
      if (!ITEM_ID_RE.test(id) || !Number.isFinite(at)) return { applied: null, why: "shape" };
      if (at > now + FUTURE_SKEW_MS) return { applied: null, why: "future" };
      let input;
      try { input = normalizeSaveInput({ title: r.title, hosts: r.hosts, ai_policy: r.ai_policy, username: r.values?.username ?? null, password: r.values?.password ?? null, otp: r.values?.otp ?? null }); }
      catch { return { applied: null, why: "shape" }; }
      const cur = items[id];
      if (cur && !mine(cur, who)) return { applied: null, why: "other" };
      if ((Number(myTombs[id]) || 0) >= at) return { applied: null, why: "deleted" };
      if (cur && Date.parse(cur.updated_at) >= at) return { applied: null, why: "older" };
      if (!cur && Object.keys(items).length >= MAX_LOCAL_ITEMS) return { applied: null, why: "full" };
      const iso = new Date(at).toISOString();
      items[id] = { id, origin: who.origin, ws: wsOf(who.ws), member: who.member, ...input, created_at: cur?.created_at || String(r.created_at || iso), updated_at: iso };
      flush(items);
      return { applied: "put", item: JSON.parse(JSON.stringify(items[id])) };
    },
    /** 승인 끝에 새 컴퓨터로 보낼 것 — 이 사람 칸 전부(값 포함)와 지운 표. */
    bundle(who) {
      if (!whoOk(who)) return { items: [], tombs: {} };
      load();
      return { items: Object.values(cache).filter((it) => mine(it, who)).map((it) => this.transferable(it.id, who)), tombs: { ...(tombs[whoKey(who)] || {}) } };
    },
  };
}

/** 믿는 컴퓨터 한 대의 모양 — 아니면 null. */
export function peerOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const key_id = String(raw.key_id || ""), enc_pub = String(raw.enc_pub || ""), sign_pub = String(raw.sign_pub || "");
  if (!PEER_KEY_RE.test(key_id) || !RAW32_RE.test(enc_pub) || !RAW32_RE.test(sign_pub)) return null;
  const label = String(raw.label || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80) || "다른 컴퓨터";
  return { key_id, enc_pub, sign_pub, label };
}
function prune(t, now) { const out = {}; for (const [id, at] of Object.entries(t)) if (now - Number(at) < TOMB_KEEP_MS) out[id] = Number(at); return out; }

/** 워크스페이스 이름(게이트웨이가 x-lively-workspace 로 쓰는 것) — 비면 기본 워크스페이스. */
export const WS_RE = /^[a-z0-9._-]{0,64}$/;

/**
 * 넣기 요청(서버 → 화면 → 메인의 local) 판정 — 이 컴퓨터 앞으로 온 것인가, 이 출처 · 워크스페이스 · 사람의 칸인가, 그다음 localFillPayload.
 *  @returns {{ ok: true, p } | { ok: false, reason }}   파일을 못 열면 던진다(메인이 failed 로 돌린다).
 */
export function localFillFor(vault, L, meKeyId, origin, nowMs = Date.now()) {
  if (!L || typeof L !== "object") return { ok: false, reason: "입력할 로그인이 지정되지 않았습니다." };
  //  값을 가진 컴퓨터 — keys(다른 컴퓨터 승인으로 여러 대) 또는 옛 서버의 key 한 대.
  const holders = Array.isArray(L.keys) && L.keys.length ? L.keys.map(String) : [String(L.key || "")];
  if (!meKeyId || !holders.includes(meKeyId)) return { ok: false, reason: "이 로그인은 다른 컴퓨터에 저장되어 있습니다. 그 컴퓨터의 라이블리 데스크톱 앱에서만 입력합니다. 다른 컴퓨터 승인을 하면 이 컴퓨터에서도 입력합니다." };
  const item = vault.get(String(L.item || ""), { origin, member: String(L.member || ""), ws: String(L.ws || "") });
  return localFillPayload(item, String(L.field || ""), String(L.policy || "never"), nowMs);
}

/**
 * 넣기 판정(컴퓨터 보관 칸) — 값 · 사이트 · 권한을 이 컴퓨터의 칸에서 고른다. 서버가 보낸 것은 칸 번호 · 칸 종류 · 서버 쪽 권한뿐이다.
 *  @returns {{ ok: true, p: { value, field, hosts, item, policy } } | { ok: false, reason }}
 */
export function localFillPayload(item, field, serverPolicy, nowMs = Date.now()) {
  if (!item) return { ok: false, reason: "이 컴퓨터에 그 로그인이 없습니다. [암호 관리]에서 이 컴퓨터에 저장되어 있는지 확인하세요." };
  if (!LOCAL_FIELDS.includes(field)) return { ok: false, reason: "입력할 칸의 종류가 맞지 않습니다." };
  const policy = strictestPolicy(item.ai_policy, serverPolicy);
  if (policy === "never") return { ok: false, reason: `${item.title} 로그인은 AI 사용 권한이 [쓰지 않음]입니다.` };
  const raw = item.values?.[field];
  if (typeof raw !== "string" || !raw) return { ok: false, reason: `${item.title} 로그인에 저장된 ${field === "username" ? "아이디" : field === "password" ? "비밀번호" : "2단계 인증 키"}가 없습니다.` };
  let value = raw;
  if (field === "otp") {
    const seed = parseOtpSeed(raw);
    if (!seed) return { ok: false, reason: "2단계 인증 키를 읽지 못했습니다. [암호 관리]에서 키를 다시 입력하세요." };
    value = totpCode(seed, nowMs);
  }
  if (!Array.isArray(item.hosts) || !item.hosts.length) return { ok: false, reason: "이 로그인에 웹사이트 주소가 없습니다." };
  return { ok: true, p: { value, field, hosts: item.hosts, item: item.title, policy } };
}
