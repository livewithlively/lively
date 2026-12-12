// per-user 자격 vault(P1, #746) 단위 체크 — kind/scope_key 정규화(순수). 저장·해소 체인은 실 pg 통합(scripts/integration/member-secret-pg.mjs).
// 실행: npm run build && node dist/org/credentials/member-secret-store.test.js
import assert from "node:assert/strict";
import {
  normalizeKind, normalizeScopeKey, memberOwner, GATEWAY_OWNER,
  setMemberSecret, getMemberSecret, resolveMemberSecret, deleteMemberSecret, listSecretsByKindPublic, getMemberSecretPublic,
  setReservedSecret, getReservedSecret, getReservedSecretPublic, listReservedSecretsPublic, deleteReservedSecret,
} from "./member-secret-store.js";
import {
  RESERVED_KINDS, DB_SOURCE_PASSWORD_KIND, isReservedKind, selfCredentialTargetVerdict, ADMIN_ONLY_KINDS, KIND_RE,
} from "./member-secret-rules.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

t("normalizeKind: 소문자·숫자·_ 통과, 대문자 소문자화", () => {
  assert.equal(normalizeKind("gitlab_pat"), "gitlab_pat");
  assert.equal(normalizeKind("Slack_User_Token"), "slack_user_token");
});
t("normalizeKind: 형식 위반 throw(공백·특수문자·빈값·과길이)", () => {
  for (const bad of ["", "a b", "kind!", "has-dash", "x".repeat(41)]) {
    assert.throws(() => normalizeKind(bad), /kind 형식 오류/, `should reject: ${bad}`);
  }
});
t("normalizeScopeKey: 빈값(단일) 허용, host/account 형태 통과", () => {
  assert.equal(normalizeScopeKey(""), "");
  assert.equal(normalizeScopeKey(undefined), "");
  assert.equal(normalizeScopeKey("git.example.com"), "git.example.com");
  assert.equal(normalizeScopeKey("123456789012:ap-northeast-2"), "123456789012:ap-northeast-2");
});
t("normalizeScopeKey: 인젝션 표면 문자 throw(공백·슬래시·따옴표)", () => {
  for (const bad of ["a b", "a/b", "a'b", "x".repeat(121)]) {
    assert.throws(() => normalizeScopeKey(bad), /scope_key 형식 오류/, `should reject: ${bad}`);
  }
});
t("owner 헬퍼", () => {
  assert.equal(memberOwner("u1"), "member:u1");
  assert.equal(GATEWAY_OWNER, "gateway");
});

// ── 예약 kind(#5999) — 일반 길은 DB 에 닿기도 전에 거절한다(이 시험은 DB 없이 돈다 — 닿았다면 연결 오류로 다르게 죽는다) ──
//  사양: 예약 kind 는 일반 함수로 쓰기 · 지우기 = 던짐, 읽기 = 없음(null · 빈 목록). 대소문자 · 앞뒤 공백을 바꿔도 같다.
//   전용 함수(…Reserved…)는 반대로 예약 kind 만 받는다. 값은 어느 오류 문장에도 없다.
t("예약 kind: DB 소스 비밀번호가 들어 있고 · 금고 kind 글자 규칙에 맞고 · 관리자 전용 kind 와 겹치지 않는다", () => {
  assert.equal(DB_SOURCE_PASSWORD_KIND, "db_source_password");
  assert.ok(RESERVED_KINDS.has(DB_SOURCE_PASSWORD_KIND));
  for (const k of RESERVED_KINDS) {
    assert.ok(KIND_RE.test(k), `${k} 는 금고 kind 글자가 아니다`);
    assert.equal(ADMIN_ONLY_KINDS.has(k), false, `${k} 가 관리자 전용 kind 에도 있다 — org_credential_set 으로 열린다는 뜻이 된다`);
  }
});
t("isReservedKind: 대소문자 · 앞뒤 공백을 바꿔도 예약이다 · 다른 kind 는 아니다", () => {
  for (const k of ["db_source_password", " db_source_password ", "DB_SOURCE_PASSWORD", "Db_Source_Password\n"]) assert.equal(isReservedKind(k), true, JSON.stringify(k));
  for (const k of ["gitlab_pat", "db_source", "db_source_passwords", "", null, undefined, 42]) assert.equal(isReservedKind(k), false, JSON.stringify(k));
});
t("본인 금고 판정: 예약 kind 는 reserved — 관리자 전용(admin-only)과 다른 답이다", () => {
  assert.deepEqual(selfCredentialTargetVerdict("db_source_password", "analytics"), { ok: false, reason: "reserved" });
  assert.deepEqual(selfCredentialTargetVerdict(" DB_SOURCE_PASSWORD ", ""), { ok: false, reason: "reserved" });
  assert.deepEqual(selfCredentialTargetVerdict("aws_role_arn", ""), { ok: false, reason: "admin-only" }, "종전 답은 그대로");
  assert.deepEqual(selfCredentialTargetVerdict("gitlab_pat", "gitlab.com"), { ok: true, kind: "gitlab_pat", scope_key: "gitlab.com" }, "종전 답은 그대로");
});

const MARK = "pw-UNIT-MARKER-51ab";
const rejects = async (p: Promise<unknown>, re: RegExp, what: string): Promise<void> => {
  let msg: string | null = null;
  try { await p; } catch (e) { msg = String((e as Error)?.message); }
  assert.ok(msg !== null, `${what} — 던져야 한다`);
  assert.match(msg!, re, what);
  assert.equal(msg!.includes(MARK), false, `${what} — 오류 문장에 값이 실렸다`);
};
for (const kind of ["db_source_password", " DB_SOURCE_PASSWORD "]) {
  await rejects(setMemberSecret(GATEWAY_OWNER, kind, "analytics", { secret: MARK }, "t"), /전용 길/, `일반 쓰기(${kind.trim()})`);
  await rejects(setMemberSecret(memberOwner("u1"), kind, "analytics", { secret: MARK }, "t"), /전용 길/, `일반 쓰기 — 구성원 칸(${kind.trim()})`);
  await rejects(deleteMemberSecret(GATEWAY_OWNER, kind, "analytics"), /전용 길/, `일반 지우기(${kind.trim()})`);
  assert.equal(await getMemberSecret(GATEWAY_OWNER, kind, "analytics"), null);
  assert.equal(await resolveMemberSecret(null, kind, { scopeKey: "analytics", allowFallback: true }), null);
  assert.deepEqual(await listSecretsByKindPublic(kind), []);
  assert.equal(await getMemberSecretPublic(GATEWAY_OWNER, kind, "analytics"), null);
}
pass++;
console.log("ok  예약 kind: 일반 쓰기 · 지우기는 던지고, 일반 읽기 · 목록은 «없음» 이다(DB 에 닿기 전에 · 값은 오류에 없다)");

await rejects(setReservedSecret(GATEWAY_OWNER, "gitlab_pat", "gitlab.com", MARK, "t"), /예약 kind 가 아닙니다/, "전용 쓰기에 일반 kind");
await rejects(getReservedSecret(GATEWAY_OWNER, "gitlab_pat", "gitlab.com"), /예약 kind 가 아닙니다/, "전용 읽기에 일반 kind");
await rejects(getReservedSecretPublic(GATEWAY_OWNER, "aws_role_arn", "x"), /예약 kind 가 아닙니다/, "전용 공개 읽기에 일반 kind");
await rejects(listReservedSecretsPublic(GATEWAY_OWNER, "gitlab_pat"), /예약 kind 가 아닙니다/, "전용 목록에 일반 kind");
await rejects(deleteReservedSecret(GATEWAY_OWNER, "gitlab_pat", "gitlab.com"), /예약 kind 가 아닙니다/, "전용 지우기에 일반 kind");
await rejects(setReservedSecret(GATEWAY_OWNER, "db_source_password", "", MARK, "t"), /scope_key 형식 오류/, "전용 쓰기 — 빈 scope_key");
await rejects(setReservedSecret(GATEWAY_OWNER, "db_source_password", "a\u0000b", MARK, "t"), /scope_key 형식 오류/, "전용 쓰기 — 제어 문자");
await rejects(setReservedSecret(GATEWAY_OWNER, "db_source_password", "x".repeat(201), MARK, "t"), /scope_key 형식 오류/, "전용 쓰기 — 너무 긴 scope_key");
await rejects(setReservedSecret(GATEWAY_OWNER, "db_source_password", "analytics", "   ", "t"), /비어/, "전용 쓰기 — 빈 값");
pass++;
console.log("ok  전용 함수: 예약 kind 만 받고 · scope_key 가 비었거나 제어 문자 · 과길이면 던진다(DB 에 닿기 전에)");

console.log(`\nmember-secret-store tests: ${pass} passed`);
