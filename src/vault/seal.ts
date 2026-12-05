// 암호 관리(#5918) — 값을 **기기 열쇠**로 잠그는 자리. 서버는 잠그기만 하고, 여는 것은 그 기기의 데스크톱 앱(desktop/main/vault-device.mjs)뿐이다.
//
//  왜 잠가 보내나: 값은 게이트웨이 → 브라우저 중계(src/browser/relay.ts) → 화면(web/v2/browser-host.ts) → 데스크톱 앱 메인으로 간다.
//   중계의 화면 자리는 구성원 토큰이면 붙을 수 있다(AI 세션 토큰 포함) — 그 길에 값을 그대로 실으면 AI 가 화면인 척 붙어 받아 간다.
//   그래서 값은 그 사람이 등록한 기기의 X25519 공개 열쇠로 잠근다. 개인 열쇠는 맥 키체인(Electron safeStorage)으로 잠긴 채 그 기기에만 있다.
//
//  잠금 방식(ECIES): 일회용 X25519 열쇠쌍 → 공유 비밀 → HKDF-SHA256(salt = 일회용 공개 ‖ 받는 공개, info = SEAL_INFO) → AES-256-GCM.
//   AAD = "lively-vault-fill-v1:<key_id>" — 다른 기기 앞으로 잠근 상자를 이 기기 상자로 바꿔 끼우지 못한다.
//   상자 안(평문 JSON)에 값과 함께 «넣어도 되는 호스트 · 칸 · 만료 · 기록 번호» 를 싣는다 — 기기는 상자 안의 호스트만 믿는다.
//   ⚠ 상자는 «누가 잠갔나» 를 증명하지 않는다(일회용 열쇠 ECIES) — 기기 공개 열쇠를 아는 쪽은 상자를 만들 수 있다. 그래도 상자를 기기에
//    넣는 길은 게이트웨이의 browser_fill_secret 하나뿐이라(중계 명령은 서버만 만든다) 지금은 성립한다. 공개 열쇠는 API 로 내보내지 않는다
//    (routes.ts /state 가 뺀다 · 표는 db_query 에서 막힘). 상자를 다른 길로 받게 되면 서버 서명을 더한다(격리 리뷰 2026-12-05 4번).
//  ⚠ 데스크톱 쪽(desktop/main/vault-device.mjs)이 같은 규칙으로 연다 — 한쪽만 바꾸면 열리지 않는다(scripts/vault-seal-parity.test.mjs 가 맞춰 본다).
import {
  createCipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, verify as edVerify, type KeyObject,
} from "node:crypto";

export const SEAL_INFO = "lively-vault-fill-v1";
export interface SealedBox { v: 1; epk: string; iv: string; ct: string; tag: string }

/** 상자 안 — 기기가 열어 보는 것. value 말고는 비밀이 아니지만, 바꿔치기를 막으려고 같이 잠근다. */
export interface FillPayload {
  v: 1;
  value: string;
  field: "username" | "password" | "otp";
  hosts: string[];
  item: string;            // 사람이 볼 이름(묻기 창에 그대로 뜬다)
  policy: "always" | "ask";
  use: number;             // vault_use.id — 기기의 답을 이 기록에 맞춘다
  exp: number;             // ms — 이 시각이 지나면 기기가 열지 않는다(되풀이 막기)
}

const RAW_RE = /^[A-Za-z0-9_-]{43}$/;   // 32바이트 base64url(채움 없음)
const unb64u = (s: string): Buffer => Buffer.from(s, "base64url");

function okpPublic(crv: "X25519" | "Ed25519", raw: string): KeyObject {
  if (!RAW_RE.test(raw)) throw new Error("기기 공개 열쇠의 모양이 맞지 않습니다(32바이트 base64url)");
  return createPublicKey({ key: { kty: "OKP", crv, x: raw }, format: "jwk" });
}

/** 공개 열쇠가 쓸 수 있는 모양인가(등록 때 본다). */
export function validPublicKey(crv: "X25519" | "Ed25519", raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try { okpPublic(crv, raw); return true; } catch { return false; }
}

/** 기기 열쇠 번호 — 서명 공개 열쇠의 지문 앞 24자. 데스크톱도 같은 식으로 제 번호를 안다(상태를 맞출 필요가 없다). */
export function keyIdOf(signPub: string): string {
  return createHash("sha256").update(unb64u(signPub)).digest("hex").slice(0, 24);
}

export const fillAad = (keyId: string): string => `${SEAL_INFO}:${keyId}`;

/** 받는 기기의 X25519 공개 열쇠로 잠근다. */
export function seal(recipientPub: string, plain: Buffer, aad: string): SealedBox {
  const recip = okpPublic("X25519", recipientPub);
  const eph = generateKeyPairSync("x25519");
  const epk = String(eph.publicKey.export({ format: "jwk" }).x);
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: recip });
  const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([unb64u(epk), unb64u(recipientPub)]), SEAL_INFO, 32));
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { v: 1, epk, iv: iv.toString("base64url"), ct: ct.toString("base64url"), tag: c.getAuthTag().toString("base64url") };
}

/** 기기 앞으로 값 상자 하나. */
export function sealFill(dev: { key_id: string; enc_pub: string }, p: FillPayload): SealedBox {
  return seal(dev.enc_pub, Buffer.from(JSON.stringify(p), "utf8"), fillAad(dev.key_id));
}

/** Ed25519 서명 확인 — 기기가 «이 요청은 등록된 내 기기의 라이블리 화면이 보냈다» 를 증명할 때. */
export function verifySig(signPub: string, message: string, sig: string): boolean {
  try { return edVerify(null, Buffer.from(message, "utf8"), okpPublic("Ed25519", signPub), unb64u(sig)); } catch { return false; }
}

/** 요청 서명 글 — 메서드 · 경로 · 시각 · 본문 지문. 데스크톱 메인이 같은 글에 서명한다(vault-device.mjs requestMessage). */
export function requestMessage(method: string, path: string, ts: number, bodySha: string): string {
  return ["lively-vault-req-v1", method.toUpperCase(), path, String(ts), bodySha].join("\n");
}
/** 등록 글 — 등록하는 기기가 제 서명 열쇠를 쥐고 있음을 보인다(남의 공개 열쇠를 제 것처럼 올리지 못하게). */
export function registerMessage(memberId: string, ts: number, encPub: string, signPub: string): string {
  return ["lively-vault-register-v1", memberId, String(ts), encPub, signPub].join("\n");
}
export const sha256Hex = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");
