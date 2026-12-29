// 암호 관리(#5918) — DB 없이 도는 판정 표. 실행: npm run build && node dist/builtin-apps/passwords/server/vault.test.js
//  P 입력 판정(plan.ts) · T 일회용 번호(RFC 6238 시험 벡터) · G 사람 문(gate.ts — DB 를 타지 않는 갈래) · K 칸 고르기(tools.ts)
//  이게 틀리면: 사이트 칸이 비거나 IP · 내부 이름이 들어가 엉뚱한 곳에 값이 들어가고, 일회용 번호가 틀리고, AI 토큰이 사람 문을 지난다.
import assert from "node:assert/strict";
import { MAX_GROUP_MEMBERS, MAX_PEOPLE, normalizeGroupInput, normalizeHosts, normalizeItemInput, normalizePeople, ownerOfScope, urlAllowed } from "./plan.js";
import { parseOtpSeed, totpCode } from "./totp.js";
import { requireVaultHuman, bodyTextOf, HUMAN_ONLY } from "./gate.js";
import { useLively } from "./lively.js";
import type { VaultItem } from "./store.js";
import type { LivelyUser } from "../../../../src/context.js";

const { livelyFor } = await import(new URL("../../../../dist/apps/builtin-servers.js", import.meta.url).href) as typeof import("../../../../src/apps/builtin-servers.js");
useLively(await livelyFor("passwords"));
const { pickItem } = await import("./tools.js");

let pass = 0;
const ok = (n: string): void => { pass++; console.log(`ok  ${n}`); };
const throws = (fn: () => unknown, re: RegExp, n: string): void => { assert.throws(fn, (e: Error) => re.test(e.message)); ok(n); };

// ── P 입력 판정 ──
assert.deepEqual(normalizeHosts("https://GitHub.com/login, .google.com"), ["github.com", ".google.com"]);
ok("P1 사이트 — 주소를 적어도 호스트만 · 소문자 · 앞 점 유지");
throws(() => normalizeHosts([]), /하나 이상/, "P2 사이트가 없으면 거절");
throws(() => normalizeHosts(["10.0.0.5"]), /IP/, "P3 IP 주소 거절");
throws(() => normalizeHosts(["intranet.local"]), /내부 이름/, "P4 내부 이름 거절");
throws(() => normalizeHosts([".github.io"]), /공용 접미사/, "P5 공용 접미사의 앞 점 칸 거절(아무나의 하위 주소로 새지 않게)");
throws(() => normalizeItemInput({ title: "깃허브" , hosts: ["github.com"] }, true), /하나는/, "P6 값이 하나도 없으면 만들지 않는다");
throws(() => normalizeItemInput({ title: "x", hosts: ["github.com"], otp: "not base32!" }, true), /씨앗/, "P7 읽지 못하는 씨앗 거절");
throws(() => normalizeItemInput({ title: "x", hosts: ["github.com"], password: "a", ai_policy: "sometimes" }, true), /ai_policy/, "P8 모르는 AI 규칙 거절");
{
  const p = normalizeItemInput({ title: " 깃허브 ", hosts: "github.com", password: "  공백 포함 ", username: "  me@x.io " }, true);
  assert.equal(p.title, "깃허브");
  assert.equal(p.password, "  공백 포함 ", "비밀번호는 앞뒤 공백까지 그대로");
  assert.equal(p.username, "me@x.io");
  assert.equal(p.ai_policy, undefined, "규칙을 안 주면 저장소 기본(ask)");
  ok("P9 이름 · 아이디는 다듬고 비밀번호는 그대로");
}
{
  const p = normalizeItemInput({ password: null, otp: "" }, false);
  assert.deepEqual(p, { password: null, otp: null });
  ok("P10 고치기 — null · 빈 글은 비우기, 안 준 칸은 그대로(undefined)");
}
{
  //  P11 — 공유는 사람이 만든 공유 그룹으로만(원준 2026-12-06 «누구 맘대로 근로팀 금고»). 조직 팀으로 새로 공유하는 길은 없다.
  const G1 = "vg_11111111-1111-4111-8111-111111111111", G2 = "vg_22222222-2222-4222-8222-222222222222";
  assert.equal(ownerOfScope("me", "alice", [G1]), "member:alice");
  assert.equal(ownerOfScope(`group:${G1}`, "alice", [G1]), `group:${G1}`);
  throws(() => ownerOfScope(`group:${G2}`, "alice", [G1]), /든 공유 그룹/, "P11 내가 들지 않은 공유 그룹에는 못 만든다");
  throws(() => ownerOfScope("team:3", "alice", [G1]), /조직 팀으로 공유하는 길/, "P11b 조직 팀(team:<id>)으로는 새로 공유하지 못한다 — 그룹을 만들라고");
  throws(() => ownerOfScope("group:3", "alice", ["3"]), /scope/, "P11c 그룹 id 모양이 아니면 거절");
  ok("P12 주인 열쇠 — 나 · 든 공유 그룹");
  //  P13 그룹 입력 — 이름 다듬기 · 사람 중복 빼기 · 만드는 사람은 늘 든다 · 경계
  assert.deepEqual(normalizeGroupInput({ name: "  마케팅 계정 ", members: ["bob", "bob", " carol "] }, "alice", true), { name: "마케팅 계정", members: ["alice", "bob", "carol"] });
  assert.equal(normalizeGroupInput({ name: "x".repeat(60), members: ["alice"] }, "alice", true).name?.length, 60);
  throws(() => normalizeGroupInput({ name: "x".repeat(61), members: [] }, "alice", true), /60자/, "P13 이름 61자 거절(60자 경계)");
  throws(() => normalizeGroupInput({ name: "   ", members: [] }, "alice", true), /이름/, "P13b 빈 이름 거절");
  throws(() => normalizeGroupInput({ name: "a\nb", members: [] }, "alice", true), /제어 문자/, "P13c 줄바꿈 이름 거절");
  throws(() => normalizeGroupInput({ name: "a", members: "bob" }, "alice", true), /목록/, "P13d 사람이 목록이 아니면 거절");
  throws(() => normalizeGroupInput({ name: "a", members: ["bob; drop"] }, "alice", true), /모양/, "P13e 사람 id 모양 거절");
  assert.deepEqual(normalizeGroupInput({ name: "새 이름" }, "alice", false), { name: "새 이름" }, "고치기 — 준 것만");
  assert.deepEqual(normalizeGroupInput({}, "alice", false), {}, "고치기 — 아무것도 안 주면 빈 것");
  const many = Array.from({ length: MAX_GROUP_MEMBERS }, (_, i) => `m${i}`);
  assert.equal(normalizeGroupInput({ name: "a", members: many }, "m0", true).members?.length, MAX_GROUP_MEMBERS);
  throws(() => normalizeGroupInput({ name: "a", members: many }, "alice", true), new RegExp(`${MAX_GROUP_MEMBERS}명`), "P13f 만드는 사람까지 101명이면 거절(100명 경계)");
}
{
  //  P14 — 계정에 붙이는 사람(#6567). 값이 아니라 이름표다 — 꼴 · 수 · 길이만 본다(없는 구성원인지는 routes 가 DB 로).
  assert.deepEqual(normalizePeople(["member:alice", " name:회사 공용 ".trim(), "member:alice"]), ["member:alice", "name:회사 공용"]);
  assert.deepEqual(normalizePeople([]), [], "빈 목록 = 모두 뗀다");
  assert.equal(normalizePeople(Array.from({ length: MAX_PEOPLE }, (_, i) => `name:${i}`)).length, MAX_PEOPLE);
  assert.equal(normalizePeople([`name:${"가".repeat(40)}`]).length, 1);
  ok("P14 붙인 사람 — 구성원 · 적은 이름 · 겹치면 하나 · 비우기 · 경계 8명 · 40자");
  throws(() => normalizePeople(Array.from({ length: MAX_PEOPLE + 1 }, (_, i) => `name:${i}`)), /8명까지/, "P14b 9명은 거절");
  throws(() => normalizePeople([`name:${"가".repeat(41)}`]), /40자까지/, "P14c 41자는 거절");
  for (const v of [undefined, null, "name:a", { 0: "name:a" }]) assert.throws(() => normalizePeople(v), /사람 목록/);
  for (const v of ["alice", "team:3", "member:", "name:  ", "member:a b"]) assert.throws(() => normalizePeople([v]), (e: Error & { status?: number }) => e.status === 400, v);
  throws(() => normalizePeople(["name:a\nb"]), /줄바꿈/, "P14d 꼴이 다르거나 줄바꿈이 든 이름은 거절");
}
assert.equal(urlAllowed("https://github.com/login", ["github.com"]), true);
assert.equal(urlAllowed("http://github.com/login", ["github.com"]), false);
assert.equal(urlAllowed("https://evil-github.com/", ["github.com"]), false);
assert.equal(urlAllowed("https://accounts.google.com/", [".google.com"]), true);
assert.equal(urlAllowed("https://google.com.evil.io/", [".google.com"]), false);
assert.equal(urlAllowed("https://github.com:8443/login", ["github.com"]), false);
ok("P13 탭 주소 — https 이고 칸의 사이트일 때만(이름 끝이 같아도 다른 사이트는 아니다)");

// ── T 일회용 번호 — RFC 6238 부록 B(SHA1 · 8자리) ──
{
  const seed = parseOtpSeed("otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8&algorithm=SHA1");
  assert.ok(seed);
  for (const [t, code] of [[59, "94287082"], [1111111109, "07081804"], [1234567890, "89005924"], [20000000000, "65353130"]] as const) {
    assert.equal(totpCode(seed, t * 1000), code, `t=${t}`);
  }
  ok("T1 RFC 6238 시험 벡터(SHA1) 네 개");
  const plain = parseOtpSeed("gezd gnbv gy3t qojq gezd gnbv gy3t qojq");
  assert.ok(plain && plain.digits === 6 && plain.period === 30);
  assert.equal(totpCode(plain, 59_000), "287082");
  ok("T2 base32 글(공백 · 소문자) — 6자리 · 30초 기본");
  assert.equal(parseOtpSeed("otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQ"), null);
  assert.equal(parseOtpSeed("ABC"), null);
  ok("T3 hotp · 너무 짧은 씨앗은 받지 않는다");
}

// ── G 사람 문 ──
const req = (headers: Record<string, string> = {}) => ({ method: "GET", path: "/state", headers, body: undefined });
{
  const h = await requireVaultHuman(req(), { userId: "alice", tokenSource: "session" } as LivelyUser);
  assert.deepEqual(h, { member: "alice", via: "session", device: null });
  ok("G1 웹 로그인 세션(쿠키)은 사람");
  await assert.rejects(requireVaultHuman(req(), { userId: "alice", tokenSource: "static" } as LivelyUser), (e: Error) => e.message === HUMAN_ONLY);
  await assert.rejects(requireVaultHuman(req(), { userId: "alice" } as LivelyUser), (e: Error) => e.message === HUMAN_ONLY);
  ok("G2 정적 토큰 · 출처 모를 토큰은 거절");
  await assert.rejects(requireVaultHuman(req(), { userId: "alice", tokenSource: "session", appId: "talk" } as LivelyUser), (e: Error) => e.message === HUMAN_ONLY);
  await assert.rejects(requireVaultHuman(req(), { userId: "alice", tokenSource: "session", oauthClientId: "c1" } as LivelyUser), (e: Error) => e.message === HUMAN_ONLY);
  await assert.rejects(requireVaultHuman(req(), undefined), /인증/);
  ok("G3 앱 주체 · OAuth 클라이언트 · 신원 없음은 세션이어도 거절");
  //  데스크톱 앱의 AI 웹 칸에서 온 웹 세션은 tokenSource 가 surface 다(src/auth/ai-surface.ts).
  await assert.rejects(requireVaultHuman(req(), { userId: "alice", tokenSource: "surface" } as LivelyUser), (e: Error & { status?: number }) => e.status === 403 && e.message === HUMAN_ONLY);
  ok("G7 AI 웹 칸의 세션은 사람이 아니다");
  await assert.rejects(requireVaultHuman(req({ "x-lively-vault-sig": "zz.1.x" }), { userId: "alice", tokenSource: "static" } as LivelyUser), (e: Error) => e.message === HUMAN_ONLY);
  ok("G4 모양이 틀린 서명 머리글은 DB 를 보지 않고 버린다");
  //  기기 로그인 토큰(이름표)만으로는 사람이 아니다 — AI 가 device_approve 로 그 이름표의 토큰을 만들 수 있다(격리 리뷰 2026-12-05 1번).
  await assert.rejects(requireVaultHuman(req(), { userId: "alice", tokenSource: "db", tokenHashPrefix: "abcdef012345" } as LivelyUser), (e: Error) => e.message === HUMAN_ONLY);
  ok("G6 서명 없는 DB 토큰(기기 로그인 토큰 포함)은 거절 — 첫 기기 예외는 없다");
  assert.equal(bodyTextOf({ method: "GET", body: { a: 1 } }), "");
  assert.equal(bodyTextOf({ method: "POST", body: { b: 2, a: [1] } }), '{"b":2,"a":[1]}');
  assert.equal(bodyTextOf({ method: "POST" }), "{}");
  ok("G5 서명 본문 — GET 은 빈 글 · 그 밖은 받은 JSON 그대로(화면과 같은 규칙)");
}

// ── K 칸 고르기 ──
{
  const it = (id: string, title: string): VaultItem => ({ id, owner: "member:a", title, hosts: ["x.com"], ai_policy: "ask", note: null, fields: ["password"],
    created_by: null, updated_by: null, created_at: null, updated_at: null, last_used_at: null, store: "server", device_key: null, holders: [], people: [] });
  const items = [it("vi_1", "깃허브"), it("vi_2", "GitHub 회사"), it("vi_3", "github 회사")];
  assert.equal(pickItem(items, "vi_2").id, "vi_2");
  assert.equal(pickItem(items, " 깃허브 ").id, "vi_1");
  assert.throws(() => pickItem(items, "GITHUB 회사"), /2개/);
  assert.throws(() => pickItem(items, "없는 칸"), /vault_list/);
  ok("K1 id 그대로 · 이름(대소문자 무시)이 하나일 때만 · 겹치면 id 로 짚으라고");
}

// ── D 멀티테넌트 PK 함정(글 검사) ──
//  멀티테넌트 배포에서는 PK 가 (tenant_id, …) 로 바뀐다 — `ON CONFLICT (id)` 처럼 tenant_id 없이 충돌 대상을 적으면 맞는 제약이 없어 쓰기가 깨진다
//  (2026-12-06 CI pg 잡이 잡은 사고 · 63f0a7002). pg 시험은 단일 테넌트라 이 갈래를 못 본다 — 그래서 글로 막는다.
{
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  //  주석(// · /* */)은 뺀다 — 함정을 설명하는 주석의 «ON CONFLICT (id)» 는 SQL 이 아니다.
  const src = (rel: string): string => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const bad = (text: string): string[] => [...text.matchAll(/ON\s+CONFLICT\s*\(([^)]*)\)/gi)].map((m) => m[1]).filter((cols) => !/\btenant_id\b/.test(cols));
  for (const rel of ["store.ts", "schema.ts", "routes.ts", "pair.ts"].map((f) => `apps/builtin/passwords/server/${f}`)) assert.deepEqual(bad(src(rel)), [], `${rel} 에 tenant_id 없는 ON CONFLICT 대상`);
  assert.deepEqual(bad("INSERT … ON CONFLICT (group_id, member_id) DO NOTHING"), ["group_id, member_id"]);
  assert.deepEqual(bad("INSERT … ON CONFLICT (tenant_id, id) DO UPDATE"), []);
  assert.deepEqual(bad(src("src/vault/enabled.ts")), []);   // tenant_id 를 적은 대상은 통과(실제 파일)
  ok("D1 암호 관리 SQL 에 tenant_id 없는 ON CONFLICT 대상이 없다(검사기 자신도 잡고 · 통과시키는지 확인)");
}

// ── R 지난 기록 치우기 ──
{
  const l = await livelyFor("passwords"), swept: string[] = [];
  useLively({ ...l, db: { ...l.db, query: async (sql: string) => { if (/^DELETE/.test(sql)) swept.push(l.currentTenant()!.slug); return { rows: [{ id: 1 }], rowCount: 1 }; } } } as unknown as typeof l);
  const { logUse } = await import("./store.js"), use = { item_id: "i", member_id: "m", session_id: null, field: "password", outcome: "sent" } as const;
  try { for (const slug of ["a", "b", "a"]) await l.withTenant({ id: `ws-${slug}`, slug }, () => logUse(use)); } finally { useLively(l); }
  assert.deepEqual(swept, ["a", "b"]); ok("R1 90일 지난 기록은 워크스페이스마다 한 시간에 한 번 치운다");
}

console.log(`\nvault: ${pass} 단언 통과`);
