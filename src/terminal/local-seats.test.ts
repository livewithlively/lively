import assert from "node:assert/strict";
import { test } from "node:test";
import { endSeat, holdSeat, leaseSeat, releaseSeat, reserveSeat, seatCapabilities, takeNativeSeat, type SeatDeps } from "./local-seats.js";

let clock = 1_000_000;
const pc = (freeMb: number): SeatDeps => ({ broker: null, freeMb: async () => freeMb, totalMb: 16384, cores: 8, now: () => clock });

test("바로 뜨는 자리는 컴퓨터의 실제 여유로 답하고, 같은 여유를 두 번 내주지 않는다", async () => {
  const d = pc(5120);   // 1,024MB는 컴퓨터를 쓰는 사람의 몫이다
  assert.deepEqual((await seatCapabilities({}, d)).memMb, { total: 16384, budget: 15360, reserved: 11264, free: 4096, maxPerSeat: 15360 });
  const [a, b] = await Promise.all(["at-1", "at-2"].map((attempt) => reserveSeat({ attempt, session: `box-${attempt}`, need: { cpus: 2, memMb: 3000 } }, d)));
  assert.deepEqual([a!.ok, b!.ok, !b!.ok && b!.code, !b!.ok && b!.available], [true, false, "capacity", { cpus: 8, memMb: 1096 }]);
  const caps = await seatCapabilities({}, d);
  assert.deepEqual([caps.isolated, caps.features, caps.available.memMb, caps.seats.map((s) => [s.attempt, s.session, s.state])], [false, ["reserve"], 1096, [["at-1", "box-at-1", "reserved"]]]);
  assert.ok(a!.ok);
  const again = await reserveSeat({ attempt: "at-1", session: "box-at-1", need: { cpus: 2, memMb: 3000 } }, d);
  assert.ok(again.ok); assert.equal(again.reservation.id, a!.reservation.id);
  assert.equal((await reserveSeat({ attempt: "at-1", session: "box-at-1", need: { cpus: 2, memMb: 100 } }, d) as { code?: string }).code, "conflict");
  for (const need of [{ cpus: 9 }, { memMb: 16000 }]) assert.equal((await reserveSeat({ attempt: "at-3", session: "box-c", need }, d) as { code?: string }).code, "limit");
  await releaseSeat({ attempt: "at-9", reservation: a!.reservation.id }, d);
  assert.equal((await seatCapabilities({}, d)).seats.length, 1, "다른 시도가 반납하지 못한다");
  await releaseSeat({ attempt: "at-1", reservation: a!.reservation.id }, d); await releaseSeat({ attempt: "at-1", reservation: a!.reservation.id }, d);
  assert.equal((await seatCapabilities({}, d)).available.memMb, 4096);
});

test("반납했거나 만료됐거나 다른 세션의 예약으로는 뜨지 않는다. 한 번만 쓴다", async () => {
  const d = pc(9000), take = async (attempt: string) => { const r = await reserveSeat({ attempt, session: "box-a", need: {}, ttlMs: 5000 }, d); assert.ok(r.ok); return { attempt, reservation: r.reservation.id }; };
  const one = await take("at-1");
  assert.throws(() => takeNativeSeat(one, "box-b", clock), /다시 예약/);
  assert.throws(() => takeNativeSeat({ ...one, attempt: "at-9" }, "box-a", clock), /다시 예약/);
  takeNativeSeat(one, "box-a", clock);
  assert.throws(() => takeNativeSeat(one, "box-a", clock), /다시 예약/, "한 번만 쓴다");
  const two = await take("at-2");
  assert.throws(() => takeNativeSeat(two, "box-a", clock + 5000), /다시 예약/, "만료된 뒤에 늦게 온 기동");
  // 하네스가 메모리를 쓰기 시작할 때까지는 자리를 쥐고 있는 것으로 센다. 그 사이 같은 여유를 또 내주지 않는다.
  clock += 5000;
  const caps = await seatCapabilities({}, d); assert.deepEqual([caps.available.memMb, caps.seats.length], [9000 - 1024 - 1024, 0]);
  await releaseSeat({ attempt: "at-1", reservation: one.reservation }, d); assert.equal((await seatCapabilities({}, d)).available.memMb, 6952, "쓴 예약은 반납되지 않는다");
  clock += 60_000; assert.equal((await seatCapabilities({}, d)).available.memMb, 7976);
});

test("브로커가 있으면 브로커에 묻고, 시도를 밝히지 않은 세션은 세션 번호로 채운다", async () => {
  const asked: unknown[] = [];
  const answers: Record<string, Record<string, unknown>> = {
    capabilities: { v: 1, seats: [{ session: "box-old", attempt: null, state: "running", memMb: 1536, requestMb: 768 }] }, reserve: { ok: true }, release: { ok: true }, hold: { ok: true }, lease: { ok: false, code: "late" }, end: { state: "still" } };
  const d: SeatDeps = { ...pc(0), broker: async (session, seat) => { asked.push([session, seat]); return answers[String(seat.op)]!; } };
  assert.deepEqual((await seatCapabilities({ limits: { memMb: 5120 } }, d)).seats[0], { session: "box-old", attempt: "box-old", state: "running", cpus: 0, memMb: 1536, requestMb: 768 });
  await reserveSeat({ attempt: "at-1", session: "box-a", need: { cpus: 2, memMb: 4096 }, limits: { memMb: 5120, extraMb: 5120, heldMb: 10 } }, d);
  await releaseSeat({ attempt: "at-1", reservation: "rs.n.1" }, d);
  assert.deepEqual([await holdSeat({ session: "box-a", on: true, attempt: "at-1" }, d), await leaseSeat({ session: "box-a", attempt: "at-1", until: 5, from: 3 }, d), await endSeat({ session: "box-a", attempt: "at-1" }, d)], [{ ok: true }, { ok: false, code: "late" }, { state: "still" }]);
  assert.deepEqual(asked.slice(1), [
    ["box-a", { op: "reserve", attempt: "at-1", session: "box-a", need: { cpus: 2, memMb: 4096 }, limits: { memMb: 5120, extraMb: 5120, heldMb: 10 } }],
    ["box-seat", { op: "release", attempt: "at-1", reservation: "rs.n.1" }],
    ["box-a", { op: "hold", on: true, attempt: "at-1" }], ["box-a", { op: "lease", attempt: "at-1", until: 5, from: 3 }], ["box-a", { op: "end", attempt: "at-1" }]]);
});

test("브로커가 없는 자리의 멈춤·임대·끝내기는 하지 않았다고 답한다", async () => {
  assert.deepEqual([await holdSeat({ session: "box-a", on: true }, pc(1)), await leaseSeat({ session: "box-a", attempt: "a", until: 1 }, pc(1)), await endSeat({ session: "box-a", attempt: "a" }, pc(1))], [null, null, null]);
});
