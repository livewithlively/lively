// 완료 표시(보드의 «완료된 항목 표시» · 전폭 태스크 목록의 [Closed])가 새로고침 뒤에도 남는가 (#6950, GitHub 이슈 #2309).
//  종전: 메모리에만 있어 새로고침하면 꺼졌다. 이제 사람이 켜고 끈 값은 이 브라우저(localStorage `pjv:closedView`)에 남는다.
//  보드가 스스로 켜는 자리(아카이브로 들어갈 때 · 검색 결과 «N개 더 보기»)는 사람이 고른 값이 아니라 저장하지 않는다.
//
//  실제 web/projects/state.ts 를 묶어(core.js 만 대역) 경우마다 새로 불러온다 — 새로 불러오기 = 새로고침.
//  누르는 자리(보드의 두 스위치 · 전폭 목록의 [Closed])가 이 값을 저장하는지는 hub-tasks-done-runtime.test.mjs 의 H9 가 본다.
import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const KEY = "pjv:closedView";
const code = (await build({
  entryPoints: [join(root, "web/projects/state.ts")], bundle: true, format: "esm", write: false, logLevel: "silent",
  plugins: [{ name: "core-stub", setup(b) {
    b.onResolve({ filter: /\/core\.js$/ }, () => ({ path: "core", namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const api = async () => ({}); export const state = {};" }));
  } }],
})).outputFiles[0].text;

let n = 0;
/** 저장소를 세우고 state.ts 를 새로 불러온다(= 새로고침). */
async function reload(store) {
  globalThis.localStorage = store;
  return import("data:text/javascript;base64," + Buffer.from(code + "\n//" + (n++)).toString("base64"));
}
const memory = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, dump: () => JSON.parse(m.get(KEY) || "null") }; };
const shown = (S) => [S.pjvProjClosedView.done, S.pjvClosedView.tasks, S.pjvClosedView.subtasks];

test("E1 저장값이 없으면 프로젝트 · 태스크 · 하위 태스크 모두 꺼진 채 시작한다", async () => {
  assert.deepEqual(shown(await reload(memory())), [false, false, false]);
});

test("E2 태스크를 켜고 새로고침 → 태스크와 하위 태스크가 켜진 채, 프로젝트는 꺼진 채", async () => {
  const store = memory();
  (await reload(store)).pjvSetTasksClosed(true);
  assert.deepEqual(shown(await reload(store)), [false, true, true]);
});

test("E3 프로젝트를 켜고 새로고침 → 프로젝트만 켜진 채", async () => {
  const store = memory();
  (await reload(store)).pjvSetProjectsClosed(true);
  assert.deepEqual(shown(await reload(store)), [true, false, false]);
});

test("E4 깨진 저장본 · 모르는 모양 · 참이 아닌 값 → 모두 꺼짐", async () => {
  for (const raw of ["{", "null", "3", "\"x\"", "[]", "{}", "{\"projects\":\"true\",\"tasks\":1}"])
    assert.deepEqual(shown(await reload(memory({ [KEY]: raw }))), [false, false, false], raw);
});

test("E5 보드가 스스로 켠 프로젝트 표시는 저장되지 않는다 — 그 뒤 사람이 태스크를 켜도 태스크만 저장된다", async () => {
  const store = memory();
  const S = await reload(store);
  S.pjvProjClosedView.done = true;   // board.ts 아카이브 · «N개 더 보기» 가 하는 일
  S.pjvSetTasksClosed(true);
  assert.deepEqual(shown(S), [true, true, true], "지금 화면에는 둘 다 보인다");
  assert.deepEqual(shown(await reload(store)), [false, true, true], "새로고침하면 사람이 켠 것만 남는다");
});

test("E6 저장소를 못 쓰는 브라우저 — 던지지 않고 지금 화면만 바뀐다", async () => {
  const deny = () => { throw new Error("denied"); };
  const S = await reload({ getItem: deny, setItem: deny, removeItem: deny });
  assert.deepEqual(shown(S), [false, false, false]);
  S.pjvSetTasksClosed(true); S.pjvSetProjectsClosed(true);
  assert.deepEqual(shown(S), [true, true, true]);
});

test("E7 껐다가 새로고침 → 꺼진 채", async () => {
  const store = memory({ [KEY]: JSON.stringify({ projects: true, tasks: true }) });
  const S = await reload(store);
  assert.deepEqual(shown(S), [true, true, true]);
  S.pjvSetTasksClosed(false); S.pjvSetProjectsClosed(false);
  assert.deepEqual(shown(await reload(store)), [false, false, false]);
});
