// 암호 관리(#5918) — **다른 컴퓨터 승인**(페어링)과 **믿는 컴퓨터끼리의 우편**. 메인 프로세스만 쓴다(웹 화면 · 서버는 번호 · 값 · 열쇠를 보지 못한다).
//
//  원준 2026-12-06 «다른 컴퓨터 접근 … 계정은 ㅇㅇ 코드 보고 확인 가능한 방식으로» · «우리 서버에 개인 비번 안오는 방식 · 너도 못봐야함».
//  흐름(Aside 의 «Approve on your other device» 와 같은 자리):
//   1) 새 컴퓨터 B 가 승인을 부탁한다(서버에 승인 요청 — 값 없음).
//   2) 원래 컴퓨터 A 에서 사람이 [네, 저예요] → A 의 **앱 창**에 6자리 번호가 뜬다. A 는 Y_a 를 서버에 올린다.
//   3) 사람이 B 의 **앱 창**에 그 번호를 넣는다 → B 는 Y_b + 확인값(mac_b)을 올린다.
//   4) A 가 mac_b 를 맞춰 보고 맞으면 내 로그인 꾸러미를 ISK 에서 뽑은 열쇠로 잠가 올린다. 틀리면 그 승인은 끝(다시 하려면 새 번호).
//  번호 확인은 PAKE(CPace, X25519 + Elligator2 — draft-irtf-cfrg-cpace 의 CPACE-X25519-SHA512 꼴)로 한다:
//   · 서버는 Y_a · Y_b 를 보지만 번호 없이는 ISK 를 못 만든다 — 중간에서 가로채려면 한 번에 번호를 맞혀야 한다(1/1,000,000, 틀리면 끝).
//   · 번호로 만든 HMAC 처럼 서버가 오프라인으로 백만 개를 대입해 볼 수 없다.
//   · CI(채널 정보)에 두 컴퓨터의 열쇠(key_id · enc_pub · sign_pub)를 묶는다 — 서버가 열쇠를 바꿔 끼우면 두 쪽 ISK 가 달라 실패한다.
//  Node 내장 crypto 만 쓴다(X25519 = diffieHellman 에 임의의 u 좌표를 공개 열쇠로 준다). Elligator2 는 BigInt 로 — @noble/curves 와 대조했다(시험 C5).
import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync,
  randomBytes, randomInt, timingSafeEqual, verify as edVerify,
} from "node:crypto";

export const PAIR_DSI = "CPace255-lively-vault-pair-v1";
export const PAIR_TTL_MS = 10 * 60_000;
export const PAIR_FAIL_LIMIT = 5;            // 한 시간에 틀린 번호 5번이면 이 컴퓨터가 승인을 멈춘다
export const PAIR_FAIL_WINDOW_MS = 60 * 60_000;
export const MAIL_INFO = "lively-vault-mail-v1";
export class PairError extends Error {}

const RAW_RE = /^[A-Za-z0-9_-]{43}$/;
const KEY_ID_RE = /^[0-9a-f]{24}$/;
const b64u = (b) => Buffer.from(b).toString("base64url");
const unb64u = (s) => Buffer.from(String(s), "base64url");

// ── 번호 ─────────────────────────────────────────────────────────────────────────────────
/** 6자리 번호(000000–999999, 고르게). */
export function newCode() { return String(randomInt(0, 1_000_000)).padStart(6, "0"); }
/** 사람이 넣은 번호 — 공백 · 하이픈은 걷어 내고 숫자 6자리만. */
export function normalizeCode(raw) {
  const s = String(raw ?? "").replace(/[\s-]/g, "");
  if (!/^\d{6}$/.test(s)) throw new PairError("번호는 숫자 6자리입니다.");
  return s;
}

// ── Curve25519 위의 Elligator2(RFC 9380 map_to_curve_elligator2_curve25519, u 좌표만) ────────
const P = 2n ** 255n - 19n, J = 486662n;
const mod = (a) => ((a % P) + P) % P;
function powMod(b, e) { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; } return r; }
const inv = (a) => powMod(a, P - 2n);
const isSquare = (a) => { const x = mod(a); return x === 0n || powMod(x, (P - 1n) / 2n) === 1n; };
/** u(필드 원소) → 곡선 위 점의 u 좌표. Z = 2. */
export function elligator2(u) {
  const t = mod(2n * u * u);
  const x1 = t === P - 1n ? mod(-J) : mod(-J * inv(1n + t));
  const gx1 = mod(x1 * x1 * x1 + J * x1 * x1 + x1);
  return isSquare(gx1) ? x1 : mod(-x1 - J);
}
const leBytes = (x) => { const b = Buffer.alloc(32); let v = x; for (let i = 0; i < 32; i++) { b[i] = Number(v & 255n); v >>= 8n; } return b; };
const leInt = (b) => { let v = 0n; for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]); return v; };

/** 길이를 앞에 붙여 잇기(LEB128 길이 + 바이트) — CPace 의 lv_cat. */
function lv(...parts) {
  const out = [];
  for (const p of parts) {
    const b = Buffer.isBuffer(p) ? p : Buffer.from(String(p), "utf8");
    let n = b.length; const len = [];
    do { let byte = n & 0x7f; n >>>= 7; if (n) byte |= 0x80; len.push(byte); } while (n);
    out.push(Buffer.from(len), b);
  }
  return Buffer.concat(out);
}

/** 채널 정보 — 두 컴퓨터의 열쇠를 정해진 순서(A = 원래 · B = 새)로 묶는다. */
export function channelInfo(a, b) {
  for (const d of [a, b]) {
    if (!d || !KEY_ID_RE.test(String(d.key_id)) || !RAW_RE.test(String(d.enc_pub)) || !RAW_RE.test(String(d.sign_pub))) throw new PairError("컴퓨터 열쇠의 모양이 맞지 않습니다.");
  }
  return lv("A", a.key_id, a.enc_pub, a.sign_pub, "B", b.key_id, b.enc_pub, b.sign_pub);
}

/** 번호 · 채널 · 승인 번호(sid)로 만든 생성점 G(u 좌표 32바이트). */
export function generator(code, ci, sid) {
  //  SHA-512 의 블록(128바이트)을 번호 칸이 다 채우도록 0 으로 채운다(CPace generator_string 과 같은 뜻).
  const head = lv(PAIR_DSI, code);
  const pad = Buffer.alloc(Math.max(0, 128 - head.length - 1));
  const h = createHash("sha512").update(Buffer.concat([head, lv(pad, ci, sid)])).digest();
  const r = Buffer.from(h.subarray(0, 32)); r[31] &= 0x7f;
  return leBytes(elligator2(leInt(r) % P));
}

const x25519Pub = (u32) => createPublicKey({ key: { kty: "OKP", crv: "X25519", x: b64u(u32) }, format: "jwk" });
/** 비밀 스칼라 y 로 y·point(u 좌표). 결과가 0(저차 점)이면 던진다. */
function mul(priv, u32) {
  let out;
  try { out = diffieHellman({ privateKey: priv, publicKey: x25519Pub(u32) }); } catch { throw new PairError("받은 값이 올바르지 않습니다. 처음부터 다시 하세요."); }
  if (out.length !== 32 || out.every((x) => x === 0)) throw new PairError("받은 값이 올바르지 않습니다. 처음부터 다시 하세요.");
  return out;
}

/**
 * 한쪽의 CPace 상태. role = "A"(번호를 보이는 원래 컴퓨터) | "B"(번호를 넣는 새 컴퓨터).
 *  share() → 내 Y(base64url) · finish(otherY) → { isk, macKey(role), bundleKey }.
 */
export function cpace(role, code, ci, sid) {
  if (role !== "A" && role !== "B") throw new PairError("role 이 맞지 않습니다.");
  const c = normalizeCode(code);
  const G = generator(c, ci, Buffer.from(String(sid), "utf8"));
  const { privateKey } = generateKeyPairSync("x25519");
  const Y = mul(privateKey, G);
  return {
    Y: b64u(Y),
    finish(otherYb64) {
      const other = unb64u(otherYb64);
      if (other.length !== 32) throw new PairError("받은 값이 올바르지 않습니다. 처음부터 다시 하세요.");
      const K = mul(privateKey, other);
      const [Ya, Yb] = role === "A" ? [Y, other] : [other, Y];
      const isk = createHash("sha512").update(Buffer.concat([lv(`${PAIR_DSI}_ISK`, String(sid), K), lv(Ya, "A", Yb, "B")])).digest();
      const sub = (info) => Buffer.from(hkdfSync("sha256", isk, Buffer.alloc(0), info, 32));
      const transcript = Buffer.concat([Ya, Yb]);
      return {
        /** B 가 «번호를 안다» 는 확인값 — A 가 맞춰 본다. */
        macB: () => createHmac("sha256", sub("mac-b")).update(transcript).digest("base64url"),
        checkMacB: (got) => { const want = createHmac("sha256", sub("mac-b")).update(transcript).digest(); const g = unb64u(got); return g.length === want.length && timingSafeEqual(g, want); },
        bundleKey: sub("bundle"),
      };
    },
  };
}

// ── 꾸러미(승인 끝에 A → B) ────────────────────────────────────────────────────────────
/** ISK 열쇠로 잠근다 — AAD 는 승인 번호. */
export function sealBundle(key, sid, obj) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(`lively-vault-bundle-v1:${sid}`, "utf8"));
  const ct = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return { v: 1, iv: b64u(iv), ct: b64u(ct), tag: b64u(c.getAuthTag()) };
}
export function openBundle(key, sid, box) {
  if (!box || box.v !== 1) throw new PairError("받은 꾸러미의 모양이 맞지 않습니다.");
  const iv = unb64u(box.iv), tag = unb64u(box.tag);
  if (iv.length !== 12 || tag.length !== 16) throw new PairError("받은 꾸러미의 모양이 맞지 않습니다.");
  const d = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  d.setAAD(Buffer.from(`lively-vault-bundle-v1:${sid}`, "utf8"));
  d.setAuthTag(tag);
  try { return JSON.parse(Buffer.concat([d.update(unb64u(box.ct)), d.final()]).toString("utf8")); }
  catch { throw new PairError("받은 로그인을 열지 못했습니다. 번호가 달랐거나 보내는 중에 내용이 바뀌었습니다."); }
}

// ── 우편(믿는 컴퓨터끼리 — 저장 · 고치기 · 지우기가 따라간다) ─────────────────────────────────
/**
 * 받는 컴퓨터의 enc_pub 로 잠그고(X25519 + HKDF + AES-GCM) 보내는 컴퓨터의 sign 열쇠로 서명한다.
 *  @param {{ key_id, enc_pub }} to   @param {{ key_id: string, signText: (s: string) => string }} from
 */
export function sealMail(to, from, payload) {
  if (!KEY_ID_RE.test(String(to?.key_id)) || !RAW_RE.test(String(to?.enc_pub))) throw new PairError("받는 컴퓨터 열쇠가 맞지 않습니다.");
  const eph = generateKeyPairSync("x25519");
  const epk = unb64u(eph.publicKey.export({ format: "jwk" }).x);
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: x25519Pub(unb64u(to.enc_pub)) });
  const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([epk, unb64u(to.enc_pub)]), MAIL_INFO, 32));
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(`${MAIL_INFO}:${to.key_id}:${from.key_id}`, "utf8"));
  const ct = Buffer.concat([c.update(JSON.stringify(payload), "utf8"), c.final()]);
  const box = { v: 1, to: to.key_id, from: from.key_id, epk: b64u(epk), iv: b64u(iv), ct: b64u(ct), tag: b64u(c.getAuthTag()) };
  return { ...box, sig: from.signText(mailMessage(box)) };
}
/** 서명할 글 — 머리 · 받는 · 보내는 · 내용 지문. */
export function mailMessage(box) {
  const sha = createHash("sha256").update([box.epk, box.iv, box.ct, box.tag].join(".")).digest("hex");
  return [MAIL_INFO, String(box.to), String(box.from), sha].join("\n");
}
/**
 * 받은 우편을 연다 — 보낸 컴퓨터가 믿는 목록(peers)에 있고 서명이 맞을 때만.
 *  @param {{ key_id, open: (epk, iv, ct, tag, aad) => Buffer }} me   @param {Array<{key_id, sign_pub}>} peers
 */
export function openMail(me, peers, box) {
  if (!box || box.v !== 1 || box.to !== me.key_id) throw new PairError("이 컴퓨터 앞으로 온 우편이 아닙니다.");
  const peer = peers.find((p) => p.key_id === box.from);
  if (!peer) throw new PairError("믿지 않는 컴퓨터가 보낸 우편입니다.");
  const ok = edVerify(null, Buffer.from(mailMessage(box), "utf8"), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: peer.sign_pub }, format: "jwk" }), unb64u(box.sig));
  if (!ok) throw new PairError("우편의 서명이 맞지 않습니다.");
  const plain = me.openMail(box, `${MAIL_INFO}:${box.to}:${box.from}`);
  return JSON.parse(plain.toString("utf8"));
}

// ── 틀린 번호 세기(이 컴퓨터 — 한 시간 5번) ────────────────────────────────────────────────
export function createFailCounter(limit = PAIR_FAIL_LIMIT, windowMs = PAIR_FAIL_WINDOW_MS) {
  let fails = [];
  const live = (now) => (fails = fails.filter((t) => now - t < windowMs));
  return {
    blocked: (now = Date.now()) => live(now).length >= limit,
    add: (now = Date.now()) => { live(now); fails.push(now); },
    count: (now = Date.now()) => live(now).length,
  };
}

