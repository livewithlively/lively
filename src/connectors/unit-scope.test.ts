// 단위 관리 수집기의 실행 범위(#5999) — 순수 판정. 목록 조회·저장은 org/collect/unit-readers.pg-test.mjs 가 실 Postgres 로 본다.
//
// 사양: 수집기는 «맡은 단위» 만 읽는다. 수집기의 읽은 위치는 하나라, 마지막으로 읽은 쪽이 이 수집기가 아닌 단위는 따로 한 판을 돈다.
// 엣지 표:
//  S1 맡은 단위가 없으면 판이 없다(빈 범위는 «전부» 로 읽히므로 돌리지 않는다)
//  S2 전부 내가 읽던 단위면 한 판(cursor)
//  S3 넘어온 단위(읽은 위치 있음)와 처음 읽는 단위(없음)는 서로 다른 판 — 묶으면 넘어온 단위까지 처음부터 다시 읽는다
//  S4 full 이면 전부 한 판(위치 없이)
//  O1 범위 덮어쓰기 — 깃허브는 저장소 이름 · 슬랙은 채널 id 와 이름 둘 다(옛 검색 스윕은 이름으로만 거른다)
//  O2 단위가 없거나 모르는 프리셋이면 덮지 않는다(null)
//  O3 공백·쉼표가 든 낱말은 범위 칸을 깨므로 넣지 않는다
//  C1 사람이 적어 둔 포함 범위가 비면 전부 읽는다 · 차 있으면 그 안만(이름·id · # · 대소문자 · 하이픈 무시)
//  C2 제외 범위는 포함보다 먼저다
//  C3 모르는 프리셋은 전부 wanted
import test from "node:test";
import assert from "node:assert/strict";
import { checkInstallationScope, planUnitPasses, scopeOverlayFor, splitByConfiguredScope, unitScopeSupported } from "./unit-scope.js";
import type { CollectorUnit } from "../org/collect/unit-readers.js";

const u = (ref: string, o: Partial<CollectorUnit> = {}): CollectorUnit => ({
  id: ref.length, app: "github", instance: "github.com", ref, name: ref, kind: "repo", read_at: null, last_item_at: null, mine: false, ...o,
});

test("S1 맡은 단위가 없으면 판이 없다", () => {
  assert.deepEqual(planUnitPasses([]), []);
});
test("S2 전부 내가 읽던 단위면 한 판(cursor)", () => {
  const p = planUnitPasses([u("a/x", { mine: true, read_at: "2026-12-01T00:00:00Z" }), u("a/y", { mine: true })]);
  assert.equal(p.length, 1); assert.equal(p[0].kind, "cursor"); assert.equal(p[0].units.length, 2);
});
test("S3 내가 읽던 것 · 넘어온 것 · 처음 읽는 것은 서로 다른 판", () => {
  const p = planUnitPasses([
    u("a/mine", { mine: true }), u("a/moved", { read_at: "2026-12-01T00:00:00Z" }), u("a/moved2", { last_item_at: "2026-11-30T00:00:00Z" }), u("a/new"),
  ]);
  assert.deepEqual(p.map((x) => [x.kind, x.units.map((y) => y.ref)]), [
    ["cursor", ["a/mine"]], ["takeover", ["a/moved", "a/moved2"]], ["takeover", ["a/new"]],
  ]);
});
test("S4 full 이면 전부 한 판", () => {
  const p = planUnitPasses([u("a/mine", { mine: true }), u("a/new")], { full: true });
  assert.equal(p.length, 1); assert.equal(p[0].kind, "takeover"); assert.equal(p[0].units.length, 2);
});

test("O1 범위 덮어쓰기 — 깃허브는 저장소 이름 · 슬랙은 채널 id 와 이름 둘 다", () => {
  assert.deepEqual(scopeOverlayFor("github", [u("org/x"), u("org/y")]), { repos: "org/x org/y" });
  assert.deepEqual(scopeOverlayFor("slack", [{ ref: "C01", name: "#general" }, { ref: "C02", name: null }]), { channels: "C01 general C02" });
  assert.deepEqual(scopeOverlayFor("linear", [{ ref: "ENG", name: "Engineering (ENG)" }]), { teams: "ENG" });
});
test("O2 단위가 없거나 모르는 프리셋이면 덮지 않는다", () => {
  assert.equal(scopeOverlayFor("github", []), null);
  assert.equal(scopeOverlayFor("gdrive", [u("folder1")]), null);
  assert.equal(unitScopeSupported("gdrive"), false);
  assert.equal(unitScopeSupported("gitlab"), true);
});
test("O3 공백·쉼표가 든 낱말은 넣지 않는다", () => {
  assert.deepEqual(scopeOverlayFor("slack", [{ ref: "C01", name: "team chat" }]), { channels: "C01" });
});

const vis = (ref: string, name: string | null = ref) => ({ ref, name, kind: "repo" as const });
test("C1 포함 범위가 비면 전부 · 차 있으면 그 안만", () => {
  const all = splitByConfiguredScope("github", {}, [vis("org/x"), vis("org/y")]);
  assert.equal(all.wanted.length, 2); assert.equal(all.rest.length, 0);
  const some = splitByConfiguredScope("github", { repos: "Org/X" }, [vis("org/x"), vis("org/y")]);
  assert.deepEqual(some.wanted.map((x) => x.ref), ["org/x"]); assert.deepEqual(some.rest.map((x) => x.ref), ["org/y"]);
  const slack = splitByConfiguredScope("slack", { channels: "#Dev-Ops, C02" }, [
    { ref: "C01", name: "devops", kind: "channel" }, { ref: "C02", name: "random", kind: "channel" }, { ref: "C03", name: "etc", kind: "channel" }]);
  assert.deepEqual(slack.wanted.map((x) => x.ref), ["C01", "C02"]);
});
test("깃랩은 하이픈을 포함한 전체 프로젝트 경로로 구분한다", () => {
  const selected = splitByConfiguredScope("gitlab", { projects: "https://git.example/team/web-ui.git" },
    [vis("team/web-ui"), vis("team/webui"), vis("new/web-ui")]);
  assert.deepEqual(selected.wanted.map(x => x.ref), ["team/web-ui"]);
});
test("C2 제외 범위는 포함보다 먼저다", () => {
  const r = splitByConfiguredScope("slack", { channels: "", noise_exclude: "alerts" }, [
    { ref: "C01", name: "alerts", kind: "channel" }, { ref: "C02", name: "dev", kind: "channel" }]);
  assert.deepEqual(r.wanted.map((x) => x.ref), ["C02"]); assert.deepEqual(r.rest.map((x) => x.ref), ["C01"]);
  const both = splitByConfiguredScope("slack", { channels: "alerts dev", noise_exclude: "alerts" }, [
    { ref: "C01", name: "alerts", kind: "channel" }, { ref: "C02", name: "dev", kind: "channel" }]);
  assert.deepEqual(both.wanted.map((x) => x.ref), ["C02"]);
});
test("C3 모르는 프리셋은 전부 wanted", () => {
  const r = splitByConfiguredScope("gdrive", { folders: "x" }, [vis("f1")]);
  assert.equal(r.wanted.length, 1); assert.equal(r.rest.length, 0);
});

test("깃허브의 빈 설치와 범위 불일치는 0건 성공으로 처리하지 않는다", () => {
  const cfg = { github_installation_id: "17", repos: "https://github.com/Team/front-end.git" };
  const check = (refs: string[]) => {
    const items = refs.map(ref => ({ ref, name: ref, kind: "repo" as const }));
    const { wanted } = splitByConfiguredScope("github", cfg, items);
    checkInstallationScope("github", cfg, wanted);
    return wanted.map(u => u.ref);
  };
  assert.throws(() => check([]), /저장소/);
  assert.throws(() => check(["old/repo","team/frontend"]), /저장소/);
  assert.deepEqual(check(["team/front-end","team/frontend"]), ["team/front-end"]);
  checkInstallationScope("github", {}, []);
});
