// 셸이 쓰는 난수 · 해시 — 로그인 PKCE 의 verifier · challenge · state 와 설치 신원(id · 비밀).
//
//  왜 WebCrypto(crypto.subtle) 를 쓰지 않나: subtle 은 «보안 출처» 에서만 열린다. 셸이 도는 자리 중 iOS 의 앱 자체 화면은
//   `capacitor://localhost` 라는 사설 스킴이고, WKWebView 가 그것을 보안 출처로 치는지는 판마다 다르다. 로그인 단추는 바로 그 화면에 있다.
//   그래서 SHA-256 을 순수 JS 로 둔다 — iOS · 안드로이드 · 우리 웹 어느 문서에서도 같은 값이 나온다(시험이 node:crypto 와 견준다).
//  난수는 crypto.getRandomValues — 이것은 보안 출처가 아니어도 열려 있다.

/** n 바이트 난수. */
export function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

/** 바이트 → base64url(덧붙임 없음). */
export function b64url(bytes) {
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** UUID v4 — 설치 id. crypto.randomUUID 도 보안 출처 전용이라 직접 짓는다(RFC 9562 §5.4). */
export function uuidv4() {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ── SHA-256 (FIPS 180-4) ─────────────────────────────────────────────────────────
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** 바이트 → SHA-256(32바이트). */
export function sha256(data) {
  const len = data.length;
  const total = ((len + 9 + 63) >> 6) << 6;               // 1 바이트(0x80) + 8 바이트(길이)를 붙여 64 의 배수로
  const m = new Uint8Array(total);
  m.set(data);
  m[len] = 0x80;
  const bits = len * 8;
  const view = new DataView(m.buffer);
  view.setUint32(total - 8, Math.floor(bits / 0x100000000));
  view.setUint32(total - 4, bits >>> 0);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, H[i]);
  return out;
}

/** PKCE S256 challenge = base64url(SHA-256(verifier 의 ASCII)) — RFC 7636 §4.2. */
export function s256(verifier) {
  return b64url(sha256(new TextEncoder().encode(String(verifier))));
}

/** 로그인 한 판의 열쇠 셋 — verifier 는 교환에만, challenge · state 는 주소에 싣는다(account.mjs 의 모양과 같은 길이). */
export function newLoginKeys() {
  const verifier = b64url(randomBytes(32));                // 43자
  return { verifier, challenge: s256(verifier), state: b64url(randomBytes(18)) };   // state 24자
}

/** 설치 비밀 — 32바이트 base64url(43자 · account.mjs INSTALLATION_SECRET_RE). */
export function newInstallationSecret() {
  return b64url(randomBytes(32));
}
