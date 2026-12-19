// Electron 판 고정 (#6595) — 사양은 electron-pin.mjs 머리말. 엣지 표 R1~R11.
//  R11 은 실제 desktop/package.json · package-lock.json 을 읽는다 — 판을 올리는 변경이 회귀가 든 판 · 재지 않은 판을 실으면 여기서 멈춘다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { ELECTRON_IME_MEASURED, ELECTRON_MIN_VERSION, electronPinProblems, versionBelow } from "./electron-pin.mjs";

const same = (v) => ({ declared: v, lockDeclared: v, installed: v });

test("R1 잰 판 하나로 선언 · 잠금 · 까는 판이 같으면 문제없다", () => {
  assert.deepEqual(electronPinProblems(same("43.9.2")), []);
});

test("R2 · R3 범위 선언은 거절한다 — 까는 판이 멀쩡해도", () => {
  for (const spec of ["^43.9.2", "~43.9.2", ">=43.9.2", "43.x", "43.9", "latest", "43.9.2 || 43.10.0", " 43.9.2", "v43.9.2"]) {
    const got = electronPinProblems({ declared: spec, lockDeclared: spec, installed: "43.9.2" });
    assert.ok(got.includes("range"), `${JSON.stringify(spec)} → ${got}`);
  }
});

test("R4 잠금 파일의 선언이 다르면 거절한다", () => {
  assert.deepEqual(electronPinProblems({ declared: "43.9.2", lockDeclared: "^43.10.0", installed: "43.9.2" }), ["lock-declared"]);
});

test("R5 잠금 파일이 까는 판이 선언과 다르면 거절한다 — 그 판이 끊기는 판이면 그것도 말한다", () => {
  assert.deepEqual(electronPinProblems({ declared: "43.9.2", lockDeclared: "43.9.2", installed: "43.10.0" }), ["lock-installed", "ime-broken"]);
});

test("R6 입력기 연결이 끊기는 판은 정확히 고정해도 거절한다", () => {
  for (const v of ["43.10.0", "43.10.1", "45.8.2"]) assert.deepEqual(electronPinProblems(same(v)), ["ime-broken"], v);
});

test("R7 재지 않은 판은 거절한다 — 끊기는 판 바로 아래 · 위 · 다른 큰 판", () => {
  for (const v of ["43.9.3", "43.9.1", "43.10.2", "43.11.0", "44.0.0", "45.8.3"]) assert.deepEqual(electronPinProblems(same(v)), ["unmeasured"], v);
});

test("R8 잰 판이어도 보안 키 PIN 수정보다 낮으면 거절한다(#6477)", () => {
  assert.deepEqual(electronPinProblems(same("43.3.0")), ["too-old"]);
});

test("R9 경계 — 판은 숫자로 견준다", () => {
  assert.equal(versionBelow("43.7.6", ELECTRON_MIN_VERSION), false, "최소 판 자신은 낮지 않다");
  assert.equal(versionBelow("43.7.5", ELECTRON_MIN_VERSION), true);
  assert.equal(versionBelow("43.6.99", ELECTRON_MIN_VERSION), true);
  assert.equal(versionBelow("42.99.99", ELECTRON_MIN_VERSION), true);
  assert.equal(versionBelow("43.10.0", "43.9.2"), false, "글자로 견주면 43.10.0 이 43.9.2 보다 낮아진다");
  assert.equal(versionBelow("43.9.2", "43.10.0"), true);
  assert.equal(versionBelow("44.0.0", ELECTRON_MIN_VERSION), false);
  //  최소 판은 재지 않은 판이다 — 낮지는 않지만 실을 수는 없다.
  assert.deepEqual(electronPinProblems(same(ELECTRON_MIN_VERSION)), ["unmeasured"]);
  assert.deepEqual(electronPinProblems(same("43.7.5")), ["unmeasured", "too-old"]);
});

test("R10 선언 · 잠금이 없거나 비면 던지지 않고 거절한다", () => {
  for (const input of [undefined, {}, same(undefined), same(""), same(null), same(43), { declared: "43.9.2" }, { declared: "43.9.2", lockDeclared: "43.9.2" }]) {
    let got;
    assert.doesNotThrow(() => { got = electronPinProblems(input); });
    assert.ok(got.length > 0, JSON.stringify(input));
  }
  //  선언만 있고 잠금이 없다 — 까는 판을 모른다.
  assert.deepEqual(electronPinProblems({ declared: "43.9.2" }), ["lock-declared", "lock-installed", "unmeasured"]);
  //  표에 든 이름이 아닌 것(객체의 타고난 이름)은 잰 판이 아니다.
  assert.ok(electronPinProblems(same("constructor")).includes("unmeasured"));
  assert.ok(electronPinProblems(same("toString")).includes("unmeasured"));
});

test("표 — 잰 판은 ok · broken 둘뿐이고, 실어도 되는 판이 하나는 있다", () => {
  const rows = Object.entries(ELECTRON_IME_MEASURED);
  for (const [v, r] of rows) {
    assert.match(v, /^\d+\.\d+\.\d+$/, v);
    assert.ok(r === "ok" || r === "broken", `${v}: ${r}`);
  }
  assert.ok(rows.some(([v]) => electronPinProblems(same(v)).length === 0), "실을 수 있는 판이 없다");
});

test("R11 실제 desktop/package.json · package-lock.json 이 싣는 판은 문제가 없다", () => {
  const read = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
  const pkg = read("../package.json");
  const lock = read("../package-lock.json");
  const input = {
    declared: pkg.devDependencies?.electron,
    lockDeclared: lock.packages?.[""]?.devDependencies?.electron,
    installed: lock.packages?.["node_modules/electron"]?.version,
  };
  //  배선 — 읽은 값이 비어 있으면 아래 단언이 «문제 있음» 으로라도 걸리지만, 무엇을 읽었는지 먼저 본다.
  assert.equal(typeof input.declared, "string", "desktop/package.json 에 electron 선언이 없다");
  assert.equal(typeof input.installed, "string", "desktop/package-lock.json 에 electron 이 없다");
  assert.deepEqual(electronPinProblems(input), [], `Electron ${input.installed}(선언 ${input.declared}) — 판을 바꾸려면 desktop/tools/ime-probe 로 재고 electron-pin.mjs 의 표에 적는다`);
});
