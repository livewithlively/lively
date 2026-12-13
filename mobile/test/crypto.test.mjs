// 셸의 해시 · 난수(src/shell/crypto.mjs) — 순수 JS SHA-256 이 node:crypto 와 같은 값을 내는지, PKCE · 설치 신원의 모양이
//  계정 서버와 맞춘 계약(kit/client-core/account.mjs)과 같은지 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes as nodeRandom } from "node:crypto";
import { sha256, s256, b64url, uuidv4, newLoginKeys, newInstallationSecret } from "../src/shell/crypto.mjs";
import { INSTALLATION_ID_RE, INSTALLATION_SECRET_RE, mobileLoginUrl } from "../../kit/client-core/account.mjs";

const hex = (b) => Buffer.from(b).toString("hex");

test("C1 SHA-256 — 길이 0~300 바이트 전부 node:crypto 와 같다(64 바이트 블록 경계 · 길이 칸 경계 포함)", () => {
  for (let n = 0; n <= 300; n++) {
    const data = new Uint8Array(nodeRandom(n));
    assert.equal(hex(sha256(data)), createHash("sha256").update(data).digest("hex"), `길이 ${n}`);
  }
});

test("C2 SHA-256 — 큰 입력(1MB)도 같다", () => {
  const data = new Uint8Array(nodeRandom(1 << 20));
  assert.equal(hex(sha256(data)), createHash("sha256").update(data).digest("hex"));
});

test("C3 PKCE S256 — RFC 7636 부록 B 의 시험 값", () => {
  assert.equal(s256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("C4 base64url — 덧붙임 없음 · +/ 대신 -_", () => {
  assert.equal(b64url(new Uint8Array([0xfb, 0xff, 0xfe])), "-__-");
  assert.equal(b64url(new Uint8Array([])), "");
});

test("C5 로그인 열쇠 — 계정 서버가 받는 모양(challenge 43자 · state 16~128자)이고 challenge = S256(verifier)", () => {
  for (let i = 0; i < 50; i++) {
    const k = newLoginKeys();
    assert.match(k.verifier, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(k.challenge, s256(k.verifier));
    assert.equal(k.challenge, createHash("sha256").update(k.verifier).digest("base64url"));
    assert.match(k.state, /^[A-Za-z0-9_-]{16,128}$/);
    assert.ok(mobileLoginUrl({ base: "https://app.lvly.io", challenge: k.challenge, state: k.state }), "공유 코어가 이 열쇠로 로그인 주소를 짓는다");
  }
});

test("C6 설치 신원 — id 는 UUID v4, 비밀은 43자(공유 코어 INSTALLATION_*_RE)이고 매번 다르다", () => {
  const ids = new Set(), secrets = new Set();
  for (let i = 0; i < 200; i++) {
    const id = uuidv4(), secret = newInstallationSecret();
    assert.match(id, INSTALLATION_ID_RE);
    assert.match(secret, INSTALLATION_SECRET_RE);
    ids.add(id); secrets.add(secret);
  }
  assert.equal(ids.size, 200);
  assert.equal(secrets.size, 200);
});
