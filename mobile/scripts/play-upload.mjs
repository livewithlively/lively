#!/usr/bin/env node
// 안드로이드 앱 묶음(.aab)을 Google Play 의 테스트 트랙에 올린다 — CI(release-mobile.yml)가 부른다. 외부 패키지 없이 node 내장만.
//
//  Play Developer API v3 «edits» 한 판: 편집 열기 → 묶음 올리기 → 트랙에 그 판 번호(versionCode)를 싣기 → 확정.
//  자격은 서비스 계정 JSON(PLAY_SERVICE_ACCOUNT_JSON) — Play Console ▸ 사용자 및 권한 에서 그 계정에 «앱 출시» 권한을 줘야 한다.
//
//  ⚠ 알아 둘 Play 쪽 규칙(코드로 못 넘는 것):
//   · **첫 묶음은 Play Console 화면에서 손으로** 올려야 한다 — 앱이 한 번도 묶음을 받은 적이 없으면 API 업로드가 거절된다.
//   · 아직 출시된 적 없는 앱(초안 앱)에는 status "draft" 인 출시만 만들 수 있다 — 그래서 기본값이 draft 다.
//     첫 출시를 콘솔에서 마친 뒤에는 PLAY_RELEASE_STATUS=completed 로 바로 테스터에게 나가게 할 수 있다.
//
//  env: PLAY_SERVICE_ACCOUNT_JSON(내용 또는 파일 경로) · PLAY_PACKAGE(기본 io.lvly.mobile) · PLAY_TRACK(기본 internal)
//       PLAY_RELEASE_STATUS(draft | completed, 기본 draft) · 인자 1 = .aab 경로
import { createSign } from "node:crypto";
import { readFileSync, existsSync, statSync } from "node:fs";

const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const UPLOAD = "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";

/** 서비스 계정 JSON(내용 또는 경로) → { client_email, private_key, token_uri }. 모양이 아니면 던진다. */
export function readServiceAccount(raw) {
  const text = existsSync(String(raw || "")) ? readFileSync(String(raw), "utf8") : String(raw || "");
  let j;
  try { j = JSON.parse(text); } catch { throw new Error("PLAY_SERVICE_ACCOUNT_JSON 이 JSON 이 아니다"); }
  if (!j.client_email || !j.private_key) throw new Error("서비스 계정 JSON 에 client_email · private_key 가 없다");
  return { client_email: j.client_email, private_key: j.private_key, token_uri: j.token_uri || "https://oauth2.googleapis.com/token" };
}

/** OAuth 2.0 JWT bearer 단언(RS256) — RFC 7523. 순수(시계만 받는다). */
export function signedAssertion(sa, nowSec = Math.floor(Date.now() / 1000)) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "RS256", typ: "JWT" });
  const body = b64({ iss: sa.client_email, scope: SCOPE, aud: sa.token_uri, iat: nowSec, exp: nowSec + 3600 });
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(sa.private_key).toString("base64url");
  return `${head}.${body}.${sig}`;
}

async function call(url, init, what) {
  const res = await fetch(url, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 본문이 JSON 이 아니다 */ }
  if (!res.ok) {
    const msg = json && json.error ? `${json.error.status || ""} ${json.error.message || ""}`.trim() : text.slice(0, 400);
    throw new Error(`${what} 실패(${res.status}): ${msg}`);
  }
  return json;
}

async function main() {
  const aab = process.argv[2];
  if (!aab || !existsSync(aab)) throw new Error(`올릴 .aab 가 없다: ${aab}`);
  const pkg = process.env.PLAY_PACKAGE || "io.lvly.mobile";
  const track = process.env.PLAY_TRACK || "internal";
  const status = process.env.PLAY_RELEASE_STATUS === "completed" ? "completed" : "draft";
  const sa = readServiceAccount(process.env.PLAY_SERVICE_ACCOUNT_JSON);

  const tok = await call(sa.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signedAssertion(sa) }),
  }, "구글 인증");
  const auth = { authorization: `Bearer ${tok.access_token}` };

  const edit = await call(`${API}/${pkg}/edits`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{}" }, "편집 열기");
  console.log(`편집 ${edit.id} — ${pkg} · ${(statSync(aab).size / 1048576).toFixed(1)}MB 올리는 중`);
  const bundle = await call(`${UPLOAD}/${pkg}/edits/${edit.id}/bundles?uploadType=media`, {
    method: "POST", headers: { ...auth, "content-type": "application/octet-stream" }, body: readFileSync(aab),
  }, "묶음 올리기");
  console.log(`묶음 versionCode ${bundle.versionCode}`);
  await call(`${API}/${pkg}/edits/${edit.id}/tracks/${track}`, {
    method: "PUT", headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ track, releases: [{ versionCodes: [String(bundle.versionCode)], status }] }),
  }, `트랙 ${track} 싣기`);
  await call(`${API}/${pkg}/edits/${edit.id}:commit`, { method: "POST", headers: auth }, "확정");
  console.log(`✓ Play ${track} 트랙에 versionCode ${bundle.versionCode} (${status === "draft" ? "초안 — Play Console 에서 [출시] 를 눌러야 테스터에게 간다" : "테스터에게 바로 나간다"})`);
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
