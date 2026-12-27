// 암호 관리(#5918) — 다른 컴퓨터 승인 · 동기화를 두세 컴퓨터로 끝까지 돌린다. 실행: node desktop/main/vault-pair-desk.test.mjs
//  서버는 나르기만 한다고 보고 배열로 흉내 낸다(서버 쪽 규칙은 apps/builtin/passwords/server/pair.ts 시험).
//  엣지 표:
//   D1 번호가 맞으면 — B 가 A 의 칸(값 포함) · 지운 표를 받고, 서로 믿는 컴퓨터가 되고, A 의 다른 믿는 컴퓨터(C)도 B 를 믿게 된다(알림 우편)
//   D2 번호가 틀리면 — 꾸러미 없음 · 한 번 센다 · 같은 승인은 다시 답할 수 없다 · 한 시간 5번이면 승인을 멈춘다(경계 4번은 아직 됨)
//   D3 B 는 승인 한 건에 번호를 한 번만 · 넣은 적 없는 승인의 꾸러미는 받지 않는다 · 모양 틀린 승인 번호 · 자기 자신 · 열쇠 모양
//   D4 동기화 — A 가 고치면 B 에 간다 · 받은 것은 되보내지 않는다 · 보낸 뒤 sent 로 지운다(모르는 표는 false) · 보낸 뒤 바뀐 것은 남는다 · 지우기도 간다
//   D5 우편 거르기 — 끊긴 컴퓨터가 보낸 것은 버린다 · 모르는(연결된) 컴퓨터 것은 남긴다 · 알림이 같은 묶음에 있으면 그 뒤에 연다 · 서명 틀림은 버리고 적용 안 함
//   D6 연결 끊김 — 서버 목록에 내 열쇠가 없으면 아무것도 빼지 않는다 · 있으면 없는 컴퓨터를 뺀다
//   D7 알림이 빠지지 않는다 — 바로 올리기가 실패해도 다음 동기화가 다시 보낸다(주인공에게는 안 감) · 올린 뒤(sent) 지운다 · 첫 짝은 남길 것 없음
//   D8 남겨 두는 우편 — 시계가 앞선 바뀜은 버리지 않고 남겼다가 시계가 따라오면 적용 · 모르는 컴퓨터 것 · 앞선 것 모두 7일(서버 시각) 지나면 치운다
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createVaultKeys } from "./vault-device.mjs";
import { createLocalVault } from "./vault-local.mjs";
import { createPairDesk, MAIL_KEEP_MS } from "./vault-pair-desk.mjs";
import { createFailCounter, PAIR_FAIL_LIMIT, PairError, sealMail } from "./vault-pair.mjs";

let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const memIo = () => { let f = null; return { read: () => f, write: (s) => { f = s; }, encrypt: (s) => Buffer.from(s, "utf8"), decrypt: (b) => b.toString("utf8"), available: () => true }; };
const who = { origin: "https://g.example", member: "alice", ws: "" };
const computer = (name, now) => {
  const keys = createVaultKeys(memIo()), local = createLocalVault(memIo());
  const fails = createFailCounter();
  return { name, keys, local, fails, id: keys.identity(), desk: createPairDesk({ keys, local, label: () => name, fails, ...(now ? { now } : {}) }) };
};
const pid = () => `vp_${randomUUID()}`;
const pub = (c) => ({ ...c.id, label: c.name });
const input = (title, password, host = "github.com") => ({ title, hosts: [host], values: { username: "a", password }, ai_policy: "ask" });
const keysOf = (c) => c.local.peers(who).map((p) => p.key_id).sort();
/** 서버 우편함 흉내 — to 별로 쌓고, 읽으면 [{id, box}]. */
const postbox = () => {
  const box = [];
  return {
    post: (boxes) => { for (const b of boxes) box.push({ id: `vm_${randomUUID()}`, to: b.to, box: JSON.parse(JSON.stringify(b)) }); },
    read: (c) => box.filter((m) => m.to === c.id.key_id).map(({ id, box: b }) => ({ id, box: b })),
    ack: (ids) => { for (const id of ids) { const i = box.findIndex((m) => m.id === id); if (i >= 0) box.splice(i, 1); } },
    size: () => box.length,
  };
};
/** 승인 한 번 — A 가 old, B 가 new. code 를 주면 B 가 그 번호를 넣는다(기본 = A 창의 번호). */
function pairUp(A, B, code) {
  const id = pid();
  const a = A.desk.approve({ pair_id: id, peer: pub(B), who });
  const b = B.desk.enter({ pair_id: id, peer: pub(A), y_a: a.y_a, code: code ?? a.code, who });
  const r = A.desk.answer({ pair_id: id, y_b: b.y_b, mac_b: b.mac_b });
  return { id, a, b, r };
}
/** 한 컴퓨터의 동기화 한 번(화면이 하는 일) — 우편 읽기 → sync → 올리기 → sent → ack. */
function syncOnce(c, pb, active) {
  const r = c.desk.sync({ who, inbox: pb.read(c), active });
  pb.post(r.outbox);
  c.desk.sent(r.token);
  pb.ack(r.done);
  return r;
}

// D1
{
  const A = computer("맥북"), B = computer("사무실 PC"), C = computer("집 PC");
  const g = A.local.create(input("깃허브", "pw-gh"), who);
  const n = A.local.create({ ...input("노션", "pw-no", "notion.so"), values: { otp: "JBSWY3DPEHPK3PXP" } }, who);
  const gone = A.local.create(input("옛것", "x", "old.example"), who);
  A.local.remove(gone.id, who);
  //  C 는 먼저 A 와 짝이다
  const pc = pairUp(A, C);
  assert.equal(pc.r.ok, true);
  C.desk.receive({ pair_id: pc.id, bundle: pc.r.bundle });
  assert.deepEqual(pc.r.announce, [], "첫 짝 — 알릴 다른 컴퓨터가 없다");
  //  이제 B
  const { id, r } = pairUp(A, B);
  assert.equal(r.ok, true);
  assert.equal(r.count, 2);
  assert.equal(r.announce.length, 1, "A 의 다른 믿는 컴퓨터(C)에게 알림");
  assert.equal(r.announce[0].to, C.id.key_id);
  const got = B.desk.receive({ pair_id: id, bundle: r.bundle });
  assert.equal(got.items.length, 2);
  assert.equal(B.local.get(g.id, who).values.password, "pw-gh", "★ 값이 B 에 왔다");
  assert.equal(B.local.get(n.id, who).values.otp, "JBSWY3DPEHPK3PXP");
  assert.equal(B.local.get(gone.id, who), null);
  assert.equal(B.local.applyRemote({ op: "put", item: { ...A.local.transferable(g.id, who), id: gone.id, updated_at: new Date(Date.now() - 1000).toISOString() } }, who).why, "deleted", "★ 지운 표도 왔다 — 옛 저장이 되살아나지 않는다");
  assert.deepEqual(keysOf(B), [A.id.key_id, C.id.key_id].sort(), "B 는 A 와 C 를 믿는다");
  assert.ok(keysOf(A).includes(B.id.key_id), "A 는 B 를 믿는다");
  assert.ok(!keysOf(C).includes(B.id.key_id), "C 는 아직 B 를 모른다");
  assert.equal(B.local.takePending(who).length, 0, "받은 것은 되보내지 않는다");
  //  C 가 알림 우편을 받는다
  const pb = postbox();
  pb.post(r.announce);
  const active = [A.id.key_id, B.id.key_id, C.id.key_id];
  const cs = syncOnce(C, pb, active);
  assert.deepEqual(cs.peers_added, [B.id.key_id]);
  assert.ok(keysOf(C).includes(B.id.key_id), "★ 알림으로 C 도 B 를 믿는다");
  ok("D1 번호가 맞으면 — 칸 · 값 · 지운 표 · 서로 믿기 · 다른 믿는 컴퓨터에게 알림");
}

// D2
{
  const A = computer("맥북"), B = computer("새 PC");
  A.local.create(input("깃허브", "pw"), who);
  const id = pid();
  const a = A.desk.approve({ pair_id: id, peer: pub(B), who });
  const wrongCode = String((Number(a.code) + 1) % 1_000_000).padStart(6, "0");
  const b = B.desk.enter({ pair_id: id, peer: pub(A), y_a: a.y_a, code: wrongCode, who });
  const r = A.desk.answer({ pair_id: id, y_b: b.y_b, mac_b: b.mac_b });
  assert.equal(r.ok, false); assert.equal(r.wrong, true);
  assert.equal(r.bundle, undefined, "★ 틀리면 꾸러미가 없다");
  assert.equal(A.fails.count(), 1, "한 번 센다");
  assert.deepEqual(keysOf(A), [], "믿지 않는다");
  assert.throws(() => A.desk.answer({ pair_id: id, y_b: b.y_b, mac_b: b.mac_b }), PairError, "★ 같은 승인은 다시 답할 수 없다(번호 맞히기 되풀이 금지)");
  const g = pid(); const ga = A.desk.approve({ pair_id: g, peer: pub(B), who });
  assert.equal(A.desk.answer({ pair_id: g, y_b: "AAAA", mac_b: "x" }).wrong, true, "모양 틀린 Y 도 틀린 것으로 센다");
  for (let i = A.fails.count(); i < PAIR_FAIL_LIMIT - 1; i++) {
    const x = pid(); A.desk.approve({ pair_id: x, peer: pub(B), who }); A.desk.answer({ pair_id: x, y_b: ga.y_a, mac_b: "AAAA" });
  }
  assert.equal(A.fails.count(), PAIR_FAIL_LIMIT - 1);
  const last = pid();
  assert.doesNotThrow(() => A.desk.approve({ pair_id: last, peer: pub(B), who }), "4번까지는 아직 된다");
  A.desk.answer({ pair_id: last, y_b: ga.y_a, mac_b: "AAAA" });
  assert.throws(() => A.desk.approve({ pair_id: pid(), peer: pub(B), who }), /한 시간/, "★ 5번이면 승인을 멈춘다");
  ok("D2 번호가 틀리면 — 꾸러미 없음 · 센다 · 다시 답 못 함 · 5번이면 멈춤");
}

// D3
{
  const A = computer("맥북"), B = computer("새 PC"), X = computer("남");
  const { id, a, r } = (() => { const id = pid(); const a = A.desk.approve({ pair_id: id, peer: pub(B), who }); return { id, a, r: null }; })();
  B.desk.enter({ pair_id: id, peer: pub(A), y_a: a.y_a, code: a.code, who });
  assert.throws(() => B.desk.enter({ pair_id: id, peer: pub(A), y_a: a.y_a, code: a.code, who }), /이미/, "★ 번호는 한 번만");
  void r;
  //  넣은 적 없는 승인의 꾸러미
  const other = pairUp(A, X);
  assert.throws(() => B.desk.receive({ pair_id: other.id, bundle: other.r.bundle }), PairError, "★ 넣은 적 없는 승인의 꾸러미는 받지 않는다");
  assert.throws(() => A.desk.approve({ pair_id: "vp_1", peer: pub(B), who }), /승인 번호/);
  assert.throws(() => A.desk.approve({ pair_id: pid(), peer: pub(A), who }), /자신/);
  assert.throws(() => A.desk.approve({ pair_id: pid(), peer: { ...pub(B), enc_pub: "x" }, who }), /모양|읽지 못했습니다/);
  assert.throws(() => B.desk.enter({ pair_id: pid(), peer: pub(A), y_a: a.y_a, code: "12345", who }), PairError, "번호는 6자리");
  ok("D3 번호는 한 번 · 넣은 적 없는 꾸러미 거절 · 모양 · 자기 자신");
}

// D4 · D5 · D6
{
  const A = computer("맥북"), B = computer("사무실 PC"), C = computer("집 PC"), S = computer("남");
  const g = A.local.create(input("깃허브", "v1"), who);
  const p1 = pairUp(A, B); B.desk.receive({ pair_id: p1.id, bundle: p1.r.bundle });
  const pb = postbox();
  const active = [A.id.key_id, B.id.key_id, C.id.key_id];

  // D4
  //  우편에 그대로 실리면 바로 눈에 띄는 표지 — 조각으로 이어 만든다(시크릿 검사가 고엔트로피 리터럴을 자격증명으로 오인한다).
  const SECRET = ["pw", "MARK", "7f3c9e2a41b8"].join("-");
  A.local.update(g.id, { values: { username: "a", password: SECRET } }, who);
  const as = A.desk.sync({ who, inbox: [], active });
  assert.equal(as.outbox.length, 1, "B 한 대에게");
  assert.equal(as.outbox[0].to, B.id.key_id);
  assert.ok(!JSON.stringify(as.outbox).includes(SECRET), "★ 우편에 값이 그대로 보이지 않는다(잠김)");
  A.local.update(g.id, { title: "깃허브 회사" }, who);   // 올리기 전 또 고침 — sent 뒤에도 남아야 한다
  pb.post(as.outbox);
  assert.equal(A.desk.sent(as.token), true);
  assert.equal(A.desk.sent(as.token), false, "같은 표는 한 번");
  assert.equal(A.desk.sent("모르는표"), false);
  assert.deepEqual(A.local.takePending(who).map((x) => x.kind), ["put"], "★ 보낸 뒤 바뀐 것은 남는다");
  const bs = syncOnce(B, pb, active);
  assert.equal(bs.applied.length, 1);
  assert.equal(B.local.get(g.id, who).values.password, SECRET, "★ A 가 고친 것이 B 에 갔다");
  assert.equal(bs.outbox.length, 0, "★ 받은 것은 되보내지 않는다");
  assert.equal(pb.size(), 0, "읽은 우편은 지운다");
  syncOnce(A, pb, active); syncOnce(B, pb, active);
  assert.equal(B.local.get(g.id, who).title, "깃허브 회사");
  B.local.remove(g.id, who);
  syncOnce(B, pb, active);
  const ar = syncOnce(A, pb, active);
  assert.deepEqual(ar.removed, [g.id]);
  assert.equal(A.local.get(g.id, who), null, "★ B 에서 지운 것이 A 에서도 지워진다");
  ok("D4 동기화 — 고치기 · 지우기가 간다 · 되보내지 않음 · sent 는 그때 것만");

  // D5
  const fromS = S.desk; S.local.addPeer(pub(A), who, S.id.key_id);
  S.local.create(input("가짜", "evil", "evil.example"), who);
  const sOut = fromS.sync({ who, inbox: [], active: [S.id.key_id, A.id.key_id] }).outbox;   // S 가 A 앞으로 잠근 우편(서명은 S)
  assert.equal(sOut.length, 1);
  //  C 를 A 와 짝지은 알림이 B 에게 갈 차례 — 그 전에 C 가 B 에게 보낸 우편이 먼저 와 있다
  const p2 = pairUp(A, C); C.desk.receive({ pair_id: p2.id, bundle: p2.r.bundle });
  C.local.create(input("씨", "c1", "c.example"), who);
  const cOut = C.desk.sync({ who, inbox: [], active }).outbox.filter((b) => b.to === B.id.key_id);
  assert.equal(cOut.length, 1, "C 는 꾸러미로 B 를 안다");
  const mail = (b) => ({ id: `vm_${randomUUID()}`, box: JSON.parse(JSON.stringify(b)) });
  const fromC = mail(cOut[0]), note = mail(p2.r.announce.find((b) => b.to === B.id.key_id));
  const stranger = mail({ ...cOut[0], from: S.id.key_id });
  const r1 = B.desk.sync({ who, inbox: [stranger], active: [...active, S.id.key_id] });
  assert.ok(!r1.done.includes(stranger.id) && r1.applied.length === 0, "모르는(연결된) 컴퓨터 것은 남긴다");
  const r2 = B.desk.sync({ who, inbox: [stranger], active });
  assert.ok(r2.done.includes(stranger.id), "★ 끊긴 컴퓨터가 보낸 것은 버린다");
  //  B 는 C 보다 먼저 짝이 됐다 — C 는 꾸러미로 B 를 알지만 B 는 알림으로 처음 C 를 안다. 알림이 C 의 우편보다 뒤에 있다.
  const r3 = B.desk.sync({ who, inbox: [fromC, note], active });
  assert.deepEqual(r3.peers_added, [C.id.key_id], "알림으로 C 를 믿게 된다");
  assert.ok(r3.done.includes(fromC.id), "★ 알림이 뒤에 있어도 같은 동기화에서 C 의 우편을 연다");
  assert.equal(B.local.list(who).some((it) => it.title === "씨"), true, "C 의 저장이 B 에 왔다");
  //  알림이 뒤에 오는 경우 — 아직 C 를 모르는 D
  const D = computer("노트북");
  const p3 = pairUp(A, D); D.desk.receive({ pair_id: p3.id, bundle: p3.r.bundle });
  const E = computer("태블릿");
  const p4 = pairUp(A, E); E.desk.receive({ pair_id: p4.id, bundle: p4.r.bundle });
  E.local.create(input("이", "e1", "e.example"), who);
  const all = [...active, D.id.key_id, E.id.key_id];
  const eToD = E.desk.sync({ who, inbox: [], active: all }).outbox.find((b) => b.to === D.id.key_id);
  assert.ok(eToD, "E 는 꾸러미로 D 를 안다");
  const announceE = p4.r.announce.find((b) => b.to === D.id.key_id);
  const r4 = D.desk.sync({ who, inbox: [mail(eToD), mail(announceE)], active: all });
  assert.deepEqual(r4.peers_added, [E.id.key_id]);
  assert.equal(r4.done.length, 2, "★ 알림이 뒤에 있어도 같은 동기화에서 연다");
  assert.equal(D.local.list(who).some((it) => it.title === "이"), true);
  //  서명 틀림
  const forged = mail({ ...cOut[0], sig: sOut[0].sig });
  const r5 = B.desk.sync({ who, inbox: [forged], active });
  assert.ok(r5.done.includes(forged.id) && r5.applied.length === 0, "★ 서명 틀림은 버리고 적용하지 않는다");
  ok("D5 우편 거르기 — 끊긴 · 모르는 · 늦은 알림 · 서명 틀림");

  // D6
  const before = keysOf(B);
  B.desk.sync({ who, inbox: [], active: [A.id.key_id] });
  assert.deepEqual(keysOf(B), before, "★ 서버 목록에 내 열쇠가 없으면 빼지 않는다");
  B.desk.sync({ who, inbox: [], active: [B.id.key_id, A.id.key_id] });
  assert.deepEqual(keysOf(B), [A.id.key_id], "목록에 없는 컴퓨터를 뺀다");
  ok("D6 연결 끊김 — 내 열쇠 없는 목록은 무시 · 있으면 뺀다");
}
// D7
{
  const A = computer("맥북"), B = computer("사무실 PC"), C = computer("집 PC");
  A.local.create(input("깃허브", "pw"), who);
  const pc = pairUp(A, C); C.desk.receive({ pair_id: pc.id, bundle: pc.r.bundle });
  assert.equal(A.local.takePending(who).filter((x) => x.kind === "peer").length, 0, "첫 짝 — 알릴 다른 컴퓨터가 없으니 남길 것도 없다");
  assert.equal(A.desk.sent(pc.r.announce_token), true, "빈 알림 표도 한 번은 받는다");
  const pb = postbox();
  const active = [A.id.key_id, B.id.key_id, C.id.key_id];
  const { id, r } = pairUp(A, B); B.desk.receive({ pair_id: id, bundle: r.bundle });
  //  바로 올리기가 실패했다 — announce 를 올리지 못했고 sent(announce_token) 도 부르지 않았다
  const as = syncOnce(A, pb, active);
  const toC = as.outbox.filter((b) => b.to === C.id.key_id), toB = as.outbox.filter((b) => b.to === B.id.key_id);
  assert.equal(toC.length, 1, "★ 다음 동기화가 C 에게 알림을 다시 보낸다");
  assert.equal(toB.length, 0, "알림의 주인공(B)에게는 보내지 않는다");
  const cs = syncOnce(C, pb, active);
  assert.deepEqual(cs.peers_added, [B.id.key_id], "★ C 가 B 를 믿게 된다");
  assert.equal(A.local.takePending(who).length, 0, "올린 뒤(sent) 지운다");
  assert.equal(A.desk.sync({ who, inbox: [], active }).outbox.length, 0, "다시 보내지 않는다");
  //  바로 올리기가 성공한 경우 — sent(announce_token) 뒤에는 남지 않는다
  const D = computer("노트북");
  const pd = pairUp(A, D); D.desk.receive({ pair_id: pd.id, bundle: pd.r.bundle });
  assert.equal(pd.r.announce.length, 2, "B · C 에게 바로 올릴 알림");
  pb.post(pd.r.announce);
  assert.equal(A.desk.sent(pd.r.announce_token), true);
  assert.equal(A.local.takePending(who).length, 0, "★ 올린 알림은 다시 보내지 않는다");
  ok("D7 알림이 빠지지 않는다 — 실패하면 다음 동기화에 다시 · 주인공 빼고 · 올린 뒤 지운다");
}

// D8
{
  let clock = Date.now();
  const A = computer("맥북"), B = computer("사무실 PC", () => clock), S = computer("남");
  const g = A.local.create(input("깃허브", "v1"), who);
  const p = pairUp(A, B); B.desk.receive({ pair_id: p.id, bundle: p.r.bundle });
  const active = [A.id.key_id, B.id.key_id, S.id.key_id];
  const fromA = { key_id: A.id.key_id, signText: (t) => A.keys.signMail(t) };
  const ahead = new Date(clock + 60 * 60_000).toISOString();   // A 의 시계가 한 시간 앞섰다
  const box = sealMail(pub(B), fromA, { op: "put", item: { ...A.local.transferable(g.id, who), title: "깃허브 앞선 시계", updated_at: ahead } });
  const m = { id: `vm_${randomUUID()}`, box: JSON.parse(JSON.stringify(box)), at: new Date(clock).toISOString() };
  const r1 = B.desk.sync({ who, inbox: [m], active });
  assert.ok(!r1.done.includes(m.id), "★ 시계가 앞선 바뀜은 버리지 않고 남긴다");
  assert.equal(B.local.get(g.id, who).title, "깃허브", "아직 적용하지 않는다");
  clock += 61 * 60_000;
  const r2 = B.desk.sync({ who, inbox: [m], active });
  assert.ok(r2.done.includes(m.id), "시계가 따라오면 연다");
  assert.equal(B.local.get(g.id, who).title, "깃허브 앞선 시계", "★ 그때 적용한다");
  //  모르는(연결된) 컴퓨터가 보낸 것 — 7일 안은 남기고, 지나면 치운다
  const fromS = { key_id: S.id.key_id, signText: (t) => S.keys.signMail(t) };
  const sm = (at) => ({ id: `vm_${randomUUID()}`, box: JSON.parse(JSON.stringify(sealMail(pub(B), fromS, { op: "del", id: g.id, at: clock }))), at });
  const fresh = sm(new Date(clock - MAIL_KEEP_MS + 60_000).toISOString()), old = sm(new Date(clock - MAIL_KEEP_MS - 60_000).toISOString()), noAt = sm(undefined);
  const r3 = B.desk.sync({ who, inbox: [fresh, old, noAt], active });
  assert.ok(!r3.done.includes(fresh.id) && !r3.done.includes(noAt.id), "7일 안(또는 때를 모름)은 남긴다");
  assert.ok(r3.done.includes(old.id), "★ 7일 지난 모르는 컴퓨터 우편은 치운다");
  assert.ok(B.local.get(g.id, who), "모르는 컴퓨터 것은 적용하지 않는다");
  //  앞선 바뀜도 7일 지나면 치운다(시계가 영영 앞선 컴퓨터가 우편함 앞자리를 막지 않게)
  const far = sealMail(pub(B), fromA, { op: "put", item: { ...A.local.transferable(g.id, who), updated_at: new Date(clock + 30 * 24 * 3600_000).toISOString() } });
  const fm = { id: `vm_${randomUUID()}`, box: JSON.parse(JSON.stringify(far)), at: new Date(clock - MAIL_KEEP_MS - 1).toISOString() };
  assert.ok(B.desk.sync({ who, inbox: [fm], active }).done.includes(fm.id), "★ 오래 남은 앞선 바뀜은 치운다");
  ok("D8 남겨 두는 우편 — 앞선 시계는 기다렸다 적용 · 모르는 · 앞선 것 7일 뒤 치움");
}
console.log(`\nvault-pair-desk: ${pass} 묶음 통과`);
