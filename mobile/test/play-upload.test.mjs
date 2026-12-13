// Play 업로드 스크립트의 순수 부분 — 서비스 계정 읽기 · JWT 단언(RS256)이 구글이 요구하는 모양이고 서명이 그 키로 검증되는지.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { readServiceAccount, signedAssertion } from "../scripts/play-upload.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = { client_email: "ci@lively-play.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }), token_uri: "https://oauth2.googleapis.com/token" };

test("U1 서비스 계정 — 내용으로 받고, 빠진 칸 · JSON 아님은 거절", () => {
  assert.equal(readServiceAccount(JSON.stringify({ ...SA, token_uri: undefined })).token_uri, "https://oauth2.googleapis.com/token");
  assert.throws(() => readServiceAccount("not json"), /JSON/);
  assert.throws(() => readServiceAccount(JSON.stringify({ client_email: "x" })), /private_key/);
});

test("U2 JWT 단언 — RS256 · 범위 androidpublisher · 1시간 · 그 키로 서명이 검증된다", () => {
  const jwt = signedAssertion(SA, 1_800_000_000);
  const [h, b, s] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "RS256", typ: "JWT" });
  const body = JSON.parse(Buffer.from(b, "base64url"));
  assert.equal(body.iss, SA.client_email);
  assert.equal(body.scope, "https://www.googleapis.com/auth/androidpublisher");
  assert.equal(body.aud, SA.token_uri);
  assert.equal(body.exp - body.iat, 3600);
  assert.ok(createVerify("RSA-SHA256").update(`${h}.${b}`).verify(publicKey, Buffer.from(s, "base64url")));
});
