// 암호 관리(#5918) — 다른 컴퓨터 승인(CPace 번호 확인) · 꾸러미 · 믿는 컴퓨터끼리의 우편. 실행: node desktop/main/vault-pair.test.mjs
//  원준 2026-12-06 «다른 컴퓨터 접근 … 계정은 ㅇㅇ 코드 보고 확인 가능한 방식으로» · «우리 서버에 개인 비번 안오는 방식 · 너도 못봐야함».
//  엣지 표(사양: 페어링 사양 C · M 행):
//   C1 같은 번호 · 같은 채널 → 두 쪽 열쇠 같고 확인값 맞음     C2 번호 한 자리 다름 → 확인값 틀림 · 꾸러미 못 엶
//   C3 서버가 한쪽 열쇠를 제 것으로 바꿔 끼움(채널 다름) → 실패  C4 받은 Y 가 0 · 저차 점 · 길이 틀림 → 거절
//   C5 Elligator2 — @noble/curves 에서 뽑은 고정 벡터 16개와 같다 · 결과가 곡선 위 점이다
//   C6 번호 모양(6자리 숫자 외 · 공백/하이픈은 걷어냄)  C7 번호 경계 000000 · 999999 · newCode 는 늘 6자리
//   B1 꾸러미 — 다른 승인 번호(sid)로는 못 연다 · 한 바이트 바뀌면 못 연다
//   M1 믿는 컴퓨터의 서명 우편 → 연다    M2 믿지 않는 열쇠 · 서명 틀림 · 내용 바뀜 · 남 앞 우편 → 버린다
//   K1 이 컴퓨터 열쇠는 우편 머리가 아닌 글에 서명하지 않는다(화면이 아무 글이나 서명받지 못하게)
//   F1 틀린 번호 세기 — 한 시간 5번이면 막고, 한 시간 지나면 풀린다(경계)
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import {
  PairError, channelInfo, cpace, createFailCounter, elligator2, generator, newCode, normalizeCode, openBundle, openMail, sealBundle, sealMail,
  PAIR_FAIL_LIMIT, PAIR_FAIL_WINDOW_MS,
} from "./vault-pair.mjs";
import { createVaultKeys } from "./vault-device.mjs";

let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const memIo = () => { let f = null; return { read: () => f, write: (s) => { f = s; }, encrypt: (s) => Buffer.from(s, "utf8"), decrypt: (b) => b.toString("utf8"), available: () => true }; };
const device = () => { const k = createVaultKeys(memIo()); return { k, id: k.identity() }; };
const A = device(), B = device(), S = device();
const ci = channelInfo(A.id, B.id);
const run = (codeA, codeB, ciA = ci, ciB = ci, sid = "vp_1") => {
  const a = cpace("A", codeA, ciA, sid), b = cpace("B", codeB, ciB, sid);
  const fa = a.finish(b.Y), fb = b.finish(a.Y);
  return { fa, fb, macOk: fa.checkMacB(fb.macB()), same: fa.bundleKey.equals(fb.bundleKey) };
};

// C1 · C2 · C3
{
  const r = run("123456", "123456");
  assert.ok(r.macOk && r.same, "같은 번호 · 같은 채널");
  const w = run("123456", "123457");
  assert.ok(!w.macOk && !w.same, "★ 번호 한 자리 다르면 확인값이 틀린다");
  const box = sealBundle(r.fa.bundleKey, "vp_1", { items: [] });
  assert.throws(() => openBundle(w.fb.bundleKey, "vp_1", box), PairError, "틀린 번호로는 꾸러미를 못 연다");
  const m = run("123456", "123456", channelInfo(A.id, S.id), ci);
  assert.ok(!m.macOk && !m.same, "★ 서버가 B 열쇠를 제 것(S)으로 바꿔 끼우면 실패한다");
  const m2 = run("123456", "123456", ci, channelInfo(S.id, B.id));
  assert.ok(!m2.macOk && !m2.same, "A 열쇠를 바꿔 끼워도 실패한다");
  const s = run("123456", "123456", ci, ci, "vp_1"); const s2 = cpace("B", "123456", ci, "vp_2");
  assert.ok(!s.fa.checkMacB(s2.finish(cpace("A", "123456", ci, "vp_1").Y).macB()), "다른 승인 번호(sid)의 확인값은 맞지 않는다");
  ok("C1–C3 같은 번호만 맞는다 · 한 자리 차이 · 열쇠 바꿔 끼우기 · 다른 승인 번호는 실패");
}
// C4
{
  const a = () => cpace("A", "123456", ci, "vp_1");
  const lowOrder = ["0000000000000000000000000000000000000000000000000000000000000000", "0100000000000000000000000000000000000000000000000000000000000000",
    "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800", "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157"];
  for (const hex of lowOrder) assert.throws(() => a().finish(Buffer.from(hex, "hex").toString("base64url")), PairError, `저차 점 ${hex.slice(0, 8)} 거절`);
  assert.throws(() => a().finish(Buffer.alloc(31).toString("base64url")), PairError, "31바이트 거절");
  assert.throws(() => a().finish("not-base64!!"), PairError);
  ok("C4 받은 Y 가 0 · 저차 점 · 길이 틀림이면 거절");
}
// C5 — @noble/curves _map_to_curve_elligator2_curve25519 에서 뽑은 값(u → x, 16진). 이 레포는 그 꾸러미에 기대지 않는다.
{
  const V = [["0", "0"], ["1", "555555555555555555555555555555555555555555555555555555555552db9c"], ["2", "638e38e38e38e38e38e38e38e38e38e38e38e38e38e38e38e38e38e38e3249b3"],
    ["7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffec", "555555555555555555555555555555555555555555555555555555555552db9c"],
    ["3ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff6", "555555555555555555555555555555555555555555555555555555555552db9c"],
    ["517751557c288160a1e37f74001709a796b8e84a131bb0cc6134fb3deb50dd7a", "79475d23058b3dcff7ddde1d338666f9b3579ced393a00fa32f6ebde12f255ac"],
    ["37888554674edf218563068cb988a1d9c461a59673f9a5b05f414093a792f8f8", "dc5f46f0b08ce8e38b3e17aa12fcd400df5255a6838fe5d62ecbd36d178835a"],
    ["784eb7e8638d6c1414b5f59c56b1655ae0f4908b119ddb5fd89219c33251c1e8", "6f4d971a1bff02e67d99ec4ee5282cd957c8e6f17ec5211b940aebf01d38c59e"],
    ["1e746786dfb2aca6014526b8b06ddee44e5e6d5e03d9a824990785441102484a", "47846c4c126a1ea502590a9b6dbbbd29d4120da4c63812b9ccdf77e476b7aedb"],
    ["3d6ecd14a70c8719eb685b3ad399496585b3a530c4508f1e6388726c444fc20e", "5a54e41de2d16d693f07d1810b635577278f6da5ad3b6e33e52ffa86bd9ad6fc"],
    ["6c8cded818bf54593907b7bb4cd6b886c4fa3866571a93523a30e06c0352ae9", "19cf5b32aa14adf2a93dd8394c61871efa9cb6e5e10c7b68dff3158425acc2d1"],
    ["4a763155b9e93db1a28416c6269d6bc4a432b5aae81f132aaa31b60c6ddd8740", "8de9e3041cecabfd97dd8bcbb58f4892806bc1570c3e22c606f658d2fa19c05"],
    ["17f874408d54123ce4d54fdb4108a9c3569e7743d89c22ca10ecc01789576ef0", "5974ffe6d7fe497539730b4b407b9963b4d8d0683b7a4f82ad4b66a26e12ce9e"],
    ["4f23b6c88a026fe1a43ba1055228109d42bcddec99819245c5503ea834e315d7", "2fd339f74885c08b623172fead1b1b8811d61856f964fe43d6527486b697f15c"],
    ["198bd8abcd4cf4e116f67f25a0086975d6a3a0f83dc070d4b117f6a86a5d33ef", "2baacd64be8d84eba4ec24e8cd221c0683e483d0eab3660628fa3e2b76f0f6d7"],
    ["42517e94feec4ec77a21fa9e16376d568eabcd03340fc4c2e43eaa2bab4a48a", "5ff43e2e1e5e7c7ee44a99abdd1ae2462a6a20e209a0d73392855a5e860aed8f"]];
  for (const [u, x] of V) assert.equal(elligator2(BigInt("0x" + u)).toString(16), x, `elligator2(${u.slice(0, 8)})`);
  //  곡선 위 점인가 — x³ + Jx² + x 가 제곱수
  const P = 2n ** 255n - 19n, J = 486662n;
  const pw = (b, e) => { let r = 1n; b %= P; while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; };
  for (let i = 0; i < 20; i++) {
    const x = elligator2(BigInt(randomInt(1, 2 ** 47)) * 1234567891n % P);
    const g = (x * x % P * x + J * x % P * x + x) % P;
    assert.ok(g === 0n || pw(g, (P - 1n) / 2n) === 1n, "곡선 위 점");
  }
  const g1 = generator("123456", ci, Buffer.from("vp_1")), g2 = generator("123457", ci, Buffer.from("vp_1"));
  assert.equal(g1.length, 32); assert.ok(!g1.equals(g2), "번호가 다르면 생성점이 다르다"); assert.equal(g1[31] & 0x80, 0);
  ok("C5 Elligator2 — 고정 벡터 16개 · 곡선 위 점 · 번호마다 다른 생성점");
}
// C6 · C7
{
  for (const [raw, want] of [["000000", "000000"], ["999999", "999999"], [" 123-456 ", "123456"], ["12 34 56", "123456"]]) assert.equal(normalizeCode(raw), want);
  for (const bad of ["12345", "1234567", "12a456", "", null, "１２３４５６", "123456\n7"]) assert.throws(() => normalizeCode(bad), PairError, `거절 ${JSON.stringify(bad)}`);
  for (let i = 0; i < 200; i++) assert.match(newCode(), /^\d{6}$/);
  assert.ok(run("000000", "000000").macOk && run("999999", "999999").macOk, "경계 번호도 맞는다");
  assert.throws(() => channelInfo({ ...A.id, key_id: "zz" }, B.id), PairError, "열쇠 모양이 틀리면 채널을 만들지 않는다");
  ok("C6 · C7 번호 모양 · 경계 · newCode 6자리 · 열쇠 모양");
}
// B1
{
  const r = run("424242", "424242", ci, ci, "vp_9");
  const box = sealBundle(r.fa.bundleKey, "vp_9", { items: [{ id: "x", values: { password: "p" } }] });
  assert.deepEqual(openBundle(r.fb.bundleKey, "vp_9", box), { items: [{ id: "x", values: { password: "p" } }] });
  assert.throws(() => openBundle(r.fb.bundleKey, "vp_8", box), PairError, "다른 승인 번호로는 못 연다");
  const flipped = { ...box, ct: Buffer.from(Buffer.from(box.ct, "base64url").map((b, i) => (i === 0 ? b ^ 1 : b))).toString("base64url") };
  assert.throws(() => openBundle(r.fb.bundleKey, "vp_9", flipped), PairError, "한 바이트 바뀌면 못 연다");
  assert.throws(() => openBundle(r.fb.bundleKey, "vp_9", { ...box, tag: box.tag.slice(0, 10) }), PairError, "짧은 꼬리표 거절");
  ok("B1 꾸러미 — 승인 번호에 묶임 · 바뀌면 못 엶 · 짧은 꼬리표 거절");
}
// M1 · M2 · K1
{
  const from = (d) => ({ key_id: d.id.key_id, signText: (t) => d.k.signMail(t) });
  const me = { key_id: B.id.key_id, openMail: (box, aad) => B.k.openMail(box, aad) };
  const box = sealMail(B.id, from(A), { op: "put", id: "vi_1" });
  assert.deepEqual(openMail(me, [A.id], box), { op: "put", id: "vi_1" }, "믿는 컴퓨터의 우편은 연다");
  assert.throws(() => openMail(me, [S.id], box), PairError, "★ 믿지 않는 컴퓨터가 보낸 우편은 버린다");
  const forged = { ...sealMail(B.id, from(S), { op: "del", id: "vi_1" }), from: A.id.key_id };
  assert.throws(() => openMail(me, [A.id], forged), PairError, "★ 믿는 컴퓨터 이름을 사칭한 우편(서명 틀림)은 버린다");
  const tampered = { ...box, ct: Buffer.from(Buffer.from(box.ct, "base64url").map((b, i) => (i === 0 ? b ^ 1 : b))).toString("base64url") };
  assert.throws(() => openMail(me, [A.id], tampered), PairError, "내용이 바뀌면 서명이 맞지 않는다");
  assert.throws(() => openMail({ key_id: S.id.key_id, openMail: (b, a) => S.k.openMail(b, a) }, [A.id], box), PairError, "남 앞 우편");
  assert.throws(() => A.k.signMail("lively-vault-local-v1\nx"), /서명할 수 없는/, "★ 우편 머리가 아닌 글에는 서명하지 않는다");
  assert.throws(() => A.k.signMail("x\nlively-vault-mail-v1\n"), /서명할 수 없는/);
  ok("M1 · M2 · K1 우편 — 믿는 컴퓨터만 · 사칭 · 바뀐 내용 · 남 앞 · 우편 머리만 서명");
}
// F1
{
  const F = createFailCounter();
  const t0 = 1_000_000;
  for (let i = 0; i < PAIR_FAIL_LIMIT - 1; i++) F.add(t0 + i);
  assert.equal(F.blocked(t0 + 10), false, "4번까지는 막지 않는다");
  F.add(t0 + 10);
  assert.equal(F.blocked(t0 + 11), true, "★ 5번이면 막는다");
  assert.equal(F.blocked(t0 + PAIR_FAIL_WINDOW_MS - 1), true, "한 시간 안은 계속 막는다");
  assert.equal(F.blocked(t0 + PAIR_FAIL_WINDOW_MS + 10), false, "한 시간 지나면 풀린다");
  ok("F1 틀린 번호 — 한 시간 5번 · 경계");
}
console.log(`\nvault-pair: ${pass} 묶음 통과`);
