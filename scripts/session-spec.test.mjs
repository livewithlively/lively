// 세션 정보의 «CPU와 메모리» 줄(#6705) — 서버 응답을 고를 사양과 문장으로 옮기는 규칙. 화면 빌드 산출물로 잰다.
import assert from "node:assert/strict";
import { test } from "node:test";
const { creditText, gb, killedText, specChoices, specOutcome, usageText } = await import(new URL("../public/app/lib/session-spec.js", import.meta.url).href);

const central = (o = {}) => ({ status: "observed", cpus: 1.5, memMb: 2560, usedMb: 1229, base: { cpus: 1.5, memMb: 2560 }, available: { cpus: 1.75, memMb: 5120 }, ...o });
const keys = (r) => specChoices(r).choices.map((c) => c.key);

test("서버가 지금 줄 수 있다고 한 값 안에서만 고른다", () => {
  const all = specChoices(central());
  assert.deepEqual(all.choices.map((c) => c.label), ["기본 2.5GB · 1.5코어", "3.8GB · 1.75코어", "5GB · 1.75코어"]);
  assert.deepEqual([all.current, all.choices[0].need, all.choices[2].need], ["base", null, { memMb: 5120, cpus: 1.75 }]);
  assert.deepEqual(keys(central({ available: { cpus: 1.75, memMb: 4000 } })), ["base", "half"]);
  assert.deepEqual(keys(central({ available: { cpus: 1.75, memMb: 2560 } })), ["base"]);
});

test("지금 사양을 있는 그대로 고른 상태로 보인다", () => {
  assert.equal(specChoices(central({ memMb: 5120, cpus: 1.75 })).current, "twice");
  const other = specChoices(central({ memMb: 3000, cpus: 1.5 }));
  assert.deepEqual([other.current, other.choices[0].label, other.choices.length], ["now", "지금 2.9GB · 1.5코어", 4]);
});

test("상한이 없는 실행에는 고를 것을 내지 않고 쓰는 양만 보인다", () => {
  const native = { status: "observed", enforced: false, usedMb: 900, available: { cpus: 10, memMb: 9000 } };
  assert.deepEqual([keys(native), usageText(native), usageText({ status: "observed", usedMb: null }), gb(1024)], [[], "0.9GB 사용 중", "", "1GB"]);
});

test("바뀌지 않은 결과를 성공으로 말하지 않는다", () => {
  assert.deepEqual(specOutcome(central({ status: "applied", memMb: 5120 })), { ok: true, text: "사양을 바꿨습니다. 지금 5GB · 1.5코어입니다." });
  assert.equal(specOutcome({ status: "restart-required", appliesAt: "next-turn" }).ok, true);
  assert.match(specOutcome({ status: "releasing", appliesAt: "when-free" }).text, /자동으로 돌려줍니다/);
  assert.match(specOutcome({ status: "releasing", appliesAt: null }).text, /다시 기본 사양을 골라/);
  assert.equal(specOutcome(central({ status: "releasing", appliesAt: "when-free", targetMemMb: 1024 })).text, "메모리는 아직 쓰는 중이라 그대로입니다. 사용이 줄면 1GB로 자동으로 줄어듭니다.");
  assert.match(specOutcome(central({ status: "releasing", appliesAt: "when-free", targetMemMb: 2560 })).text, /^CPU를 돌려줬습니다/, "기본까지 돌려주는 것은 전과 같이 말한다");
  for (const r of [{ status: "restart-required", reason: "memory-in-use", appliesAt: null }, { status: "capacity", reason: "node-memory" }, { status: "capacity", reason: "workspace-memory" },
    { status: "limit" }, { status: "stale" }, { status: "reconcile-required" }, { status: "unsupported", reason: "node-update-required" }]) {
    const said = specOutcome(r);
    assert.equal(said.ok, false, r.status); assert.ok(said.text.endsWith("다.") || said.text.endsWith("요."), said.text);
  }
});

test("메모리가 모자라 종료한 프로그램과, 여유가 있는 다른 컴퓨터를 알린다", () => {
  const now = Date.parse("2026-12-22T09:00:00Z"), at = now - 5 * 60_000;
  assert.equal(killedText(central({ oomKills: 1, lastKilled: { name: "node", memMb: 2568, at } }), now), "메모리가 모자라 종료한 프로그램: node · 2.5GB · 5분 전");
  assert.deepEqual([killedText(central(), now), killedText(central({ lastKilled: null }), now)], ["", ""]);
  const place = [{ place: { kind: "central" }, cpus: 1.75, memMb: 5120 }];
  for (const r of [{ status: "capacity", reason: "node-memory" }, { status: "capacity", reason: "workspace-memory" }, { status: "limit" }]) {
    assert.match(specOutcome({ ...r, alternatives: place }).text, /\[사용하는 컴퓨터\]를 바꾸면/); assert.doesNotMatch(specOutcome({ ...r, alternatives: [] }).text, /사용하는 컴퓨터/);
  }
});

test("라이블리 서버의 세션은 고르기 전에 크레딧이 몇 배로 줄어드는지 보이고, 지금 사양의 속도는 줄 아래에 적는다", () => {
  const paid = (o = {}) => central({ credit: { perHour: 1 }, ...o }), labels = (r) => specChoices(r).choices.map((c) => c.label);
  assert.deepEqual(labels(paid()), ["기본 2.5GB · 1.5코어", "3.8GB · 1.75코어 · 크레딧 1.5배", "5GB · 1.75코어 · 크레딧 2배"]);
  const twice = paid({ memMb: 5120, cpus: 1.75, credit: { perHour: 2 } });
  assert.deepEqual(labels(twice), ["기본 2.5GB · 1.5코어", "3.8GB · 1.75코어 · 크레딧 1.5배", "5GB · 1.75코어"], "고른 칸에는 다시 적지 않는다");
  assert.equal(creditText(twice), "이 사양은 1시간에 컴퓨팅 크레딧이 2씩 줄어듭니다");
  assert.deepEqual([creditText(paid()), creditText(central()), creditText(paid({ credit: { perHour: 1.04 } }))], ["", "", ""], "기본 속도면 말하지 않는다");
  //  작은 사양 — 캐시를 뺀 양을 보이고, 언제 기본 속도가 되는지까지 말한다. 넘겨 쓰는 동안은 기본 속도라 말할 것이 없다.
  const small = (now, perHour, o = {}) => paid({ usedMb: 716, heldMb: 320, small: { memMb: 640, now }, credit: { perHour }, ...o });
  assert.equal(usageText(small(true, 0.5)), "0.3GB 사용 중");
  assert.equal(creditText(small(true, 0.5)), "지금은 1시간에 컴퓨팅 크레딧이 0.5씩 줄어듭니다. 메모리를 640MB보다 많이 쓰는 동안은 1씩 줄어듭니다");
  assert.deepEqual([creditText(small(false, 1)), creditText(small(true, 1)), creditText(small(true, 1.17))], ["", "", "이 사양은 1시간에 컴퓨팅 크레딧이 1.2씩 줄어듭니다"]);
  assert.deepEqual(labels(small(true, 0.5)), labels(paid()), "고를 수 있는 사양은 그대로다");
  assert.equal(specOutcome({ ...twice, status: "applied" }).text, "사양을 바꿨습니다. 지금 5GB · 1.75코어입니다. 이 사양은 1시간에 컴퓨팅 크레딧이 2씩 줄어듭니다.");
});

test("코어가 많이 남아도, 크레딧을 쓰는 세션은 CPU를 고른 배수까지만 함께 늘린다", () => {
  const wide = { cpus: 1, memMb: 2560, base: { cpus: 1, memMb: 2560 }, available: { cpus: 7.75, memMb: 5120 } }, cpus = (r) => specChoices(r).choices.map((c) => c.need?.cpus ?? null);
  assert.deepEqual(cpus(central({ ...wide, credit: { perHour: 1 } })), [null, 1.5, 2]);
  assert.deepEqual(specChoices(central({ ...wide, credit: { perHour: 1 } })).choices.map((c) => c.label), ["기본 2.5GB · 1코어", "3.8GB · 1.5코어 · 크레딧 1.5배", "5GB · 2코어 · 크레딧 2배"]);
  assert.deepEqual(cpus(central(wide)), [null, 7.75, 7.75], "내 컴퓨터의 세션은 남는 만큼 다 준다");
});
