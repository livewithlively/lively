// 암호 관리(#5918) — 일회용 번호(TOTP, RFC 6238). 씨앗은 암호 관리 칸에만 있고, 번호는 넣는 그 순간 서버가 만들어 기기 앞으로 잠가 보낸다.
//  씨앗은 base32 글(JBSW Y3DP …) 또는 otpauth://totp/…?secret=…&digits=…&period=…&algorithm=… 둘 다 받는다.
import { createHmac } from "node:crypto";

export interface OtpSeed { secret: Buffer; digits: number; period: number; algo: "sha1" | "sha256" | "sha512" }

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32(s: string): Buffer | null {
  const t = s.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  if (!t || /[^A-Z2-7]/.test(t)) return null;
  let bits = 0, val = 0;
  const out: number[] = [];
  for (const ch of t) {
    val = (val << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return out.length >= 10 ? Buffer.from(out) : null;   // 80비트 미만은 씨앗이 아니라 오타다
}

/** 씨앗 글 → 쓸 수 있는 씨앗. 못 읽으면 null. */
export function parseOtpSeed(input: string): OtpSeed | null {
  const s = String(input || "").trim();
  if (!s) return null;
  if (/^otpauth:\/\//i.test(s)) {
    let u: URL;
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

/** 지금(nowMs)의 번호. */
export function totpCode(seed: OtpSeed, nowMs = Date.now()): string {
  const counter = Math.floor(nowMs / 1000 / seed.period);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(seed.algo, seed.secret).update(msg).digest();
  const off = (h[h.length - 1] as number) & 0x0f;
  const bin = (((h[off] as number) & 0x7f) << 24) | ((h[off + 1] as number) << 16) | ((h[off + 2] as number) << 8) | (h[off + 3] as number);
  return String(bin % 10 ** seed.digits).padStart(seed.digits, "0");
}
