import assert from "node:assert/strict";
import test from "node:test";
import { startTokenImport, tokenImports } from "../public/app/lib/import-collection.js";
import { parseFigmaFileKey } from "../dist/connectors/figma.js";
const good = { supported: true, ok: true };
const noProbe = { supported: false, ok: null };
const rejected = { supported: true, ok: false, token: "rejected" };
async function check(app, verdict, { host = "", file = "", list, response } = {}) {
  const calls = [];
  const message = await startTokenImport(async (path, options) => {
    calls.push([path, options && JSON.parse(options.body)]);
    return options ? (response ?? { ok: true, enabled: true }) :
      (list === undefined ? { freeform: false, options: [{ id: "one" }] } : list);
  }, app, verdict, host, file);
  return { calls, message };
}
test("확인 실패·미응답은 수집하지 않는다", async () => {
  assert.equal(Object.keys(tokenImports).length, 5);
  for (const { app } of Object.values(tokenImports)) {
    for (const verdict of [undefined, { supported: true, ok: null }, { supported: true, ok: false }, rejected, noProbe]) {
      assert.deepEqual((await check(app, verdict)).calls, []);
    }
  }
});
test("클릭업·조테로는 처음만 켜고 기존 설정 유지와 예약 누락을 구분해 알린다", async () => {
  for (const app of ["clickup", "zotero"]) {
    const result = await check(app, good, { response: { ok: true, kept: true, enabled: false } });
    assert.deepEqual(result.calls.slice(-1), [[`/api/ui/org/${app}/collect`, { enabled: true, only_if_new: true, scope: {} }]]);
    assert.match(result.message, /유지/);
  }
  const result = await check("zotero", good, { response: { ok: true, enabled: true, distiller: { job_plan: { uncovered: true } } } });
  assert.match(result.message, /예약/);
});
test("저장소 앱은 실제 접근 가능한 목록부터 확인한다", async () => {
  for (const app of ["github", "gitlab"]) {
    const list = { freeform: false, options: [{ id: "project" }] };
    assert.equal((await check(app, good, { host: "example.invalid", list })).calls.length, 0);
    for (const empty of [null, { freeform: true, options: list.options }, { freeform: false, options: [] }]) {
      assert.equal((await check(app, good, { list: empty })).calls.length, 1);
    }
    const { calls } = await check(app, good, { list });
    assert.deepEqual(calls.map(c => c[0]), [`/api/ui/org/${app}/collect/options`, `/api/ui/org/${app}/collect`]);
    assert.equal(calls[1][1].only_if_new, true);
  }
});
test("피그마는 명시한 파일 하나만 모은다", async () => {
  for (const file of ["", "invalid", "https://www.figma.com/design/abc/title", "https://elsewhere.invalid/file/Abcd123456"]) {
    assert.deepEqual((await check("figma", good, { file })).calls, []);
  }
  for (const file of ["Abcd123456", "https://www.figma.com/design/Abcd123456/title?node-id=12"]) {
    const { calls } = await check("figma", good, { file });
    assert.equal(calls[0][1].scope.file_keys, parseFigmaFileKey(file));
  }
});
test("조테로 계정이 있어도 읽을 수 있는 라이브러리가 없으면 켜지 않는다", async () => {
  for (const list of [null, { freeform: true, options: [] }, { freeform: false, options: [] }]) {
    assert.deepEqual((await check("zotero", good, { list })).calls, [["/api/ui/org/zotero/collect/options", undefined]]);
  }
});
