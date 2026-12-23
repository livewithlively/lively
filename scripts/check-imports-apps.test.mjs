// #6759 — 앱 경계 검사(check-imports.mjs ④)가 실제로 잡는지 작은 트리로 본다. 레포 자체의 판정은 check-imports.test.mjs 가 한다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-imports.mjs");
/** 옮긴 앱 둘과 코어 · 셸 파일 하나씩이 있는 트리에 files 를 얹어 돌린다. */
function run(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "imports-"));
  const base = { "src/core.ts": "export const a = 1;\n", "web/shell.ts": "export const b = 1;\n", "web/app-ui.ts": "const SCREENS = ['one'];\n", "apps/builtin/one/ui/main.ts": "export const c = 1;\n", "apps/builtin/two/server/index.ts": "export const d = 1;\n",
    "apps/builtin/one/lively-app.json": "{}", "apps/builtin/two/lively-app.json": "{}" };
  try {
    for (const [p, body] of Object.entries({ ...base, ...files })) { mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); writeFileSync(path.join(dir, p), body); }
    const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
    return { ok: r.status === 0, out: r.stderr.split("\n").filter((l) => !l.startsWith("⚠")).join("\n") };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const TABLE = { "apps/builtin/two/server/schema.ts": "// create table only when missing\nexport const d = `CREATE TABLE IF NOT EXISTS two_note(id int); CREATE UNLOGGED TABLE public.\"two_log\"(id int)`;\n" };
test("앱의 표를 그 앱이 쓰거나, 다른 곳이 이름만 적거나, 시험이 읽으면 통과한다", () => {
  const r = run({ ...TABLE, "apps/builtin/two/server/index.ts": 'export const d = "select * from two_note join two_notebook using (id)";\n',
    "src/core.ts": 'export const a = ["two_note"], b = "select * from two_notebook", c = { two_note: 1 }, d = (t: string) => `delete from only ${t}`;\n// update two_note 로 고치지 않는다\n/* from two_note */\n', "web/shell.ts": 'import {\n  b as x,\n} from "two_note";\nexport { x as b } from "two_note";\n', "apps/builtin/one/ui/main.ts": "export const c = `CREATE TABLE shown(id int)`, d = `select 1 from shown`;\n", "web/more.ts": "export const e = `select 1 from shown`;\n", "src/core.test.ts": 'export const a = "select * from two_note";\n' });
  assert.deepEqual(r, { ok: true, out: "" });
});

test("타입만 가져오거나 자기 폴더 안에서 부르면 통과한다", () => {
  const r = run({ "apps/builtin/two/server/index.ts": 'import type { X } from "../../../../src/core.js";\nimport type { PoolClient } from "pg";\nexport let y: import("../../../../src/core.js").Y, z: typeof import("../../../../src/core.js");\nimport { t } from "../shared/t.js";\nexport const d: X = await import("../shared/t.js");\n', "apps/builtin/two/shared/t.ts": "export const t = 1;\n" });
  assert.deepEqual(r, { ok: true, out: "" });
});

for (const [name, files, want] of [
  ["앱 → 코어", { "apps/builtin/two/server/index.ts": 'import { a } from "../../../../src/core.js";\nexport const d = a;\n' }, /lively 손잡이로.*two\/server\/index\.ts -> src\/core\.js/],
  ["앱 → 셸, 늦게 불러오기", { "apps/builtin/one/ui/main.ts": 'export const c = () => import("../../../../web/shell.js");\n' }, /one\/ui\/main\.ts -> web\/shell\.js/],
  ["앱 → 다른 앱", { "apps/builtin/one/ui/main.ts": 'export { d } from "../../two/server/index.js";\n' }, /one\/ui\/main\.ts -> apps\/builtin\/two/],
  ["코어 → 앱", { "src/core.ts": 'import "../apps/builtin/two/server/index.js";\n' }, /등록부로 부른다.*src\/core\.ts/],
  ["셸 → 앱, 늦게 불러오기", { "web/shell.ts": 'export const b = () => import("../apps/builtin/one/ui/main.js");\n' }, /web\/shell\.ts -> apps\/builtin\/one/],
  ["앱이 DB 를 늦게 직접 연다", { "apps/builtin/two/server/index.ts": 'export const d = () => import("pg");\n' }, /lively\.db 로만/],
  ["코드가 있는 앱의 매니페스트가 화면 파일을 가리킨다", { "apps/builtin/one/lively-app.json": '{"ui":{"pages":[{"entry":"ui/index.html"}]}}' }, /코드 폴더의 파일을 가리킨다: "ui\/index\.html"/],
  ["앱이 DB 를 다른 묶음으로 연다", { "apps/builtin/two/server/index.ts": 'export { drizzle as d } from "drizzle-orm/node-postgres";\n' }, /lively\.db 로만/],
  ["코드가 있는 앱의 매니페스트가 ./ 를 붙여 화면 파일을 가리킨다", { "apps/builtin/one/lively-app.json": '{"web":{"root":"./ui/"}}' }, /코드 폴더의 파일을 가리킨다: "\.\/ui\/"/],
  ["빌드된 앱을 상대 경로로 불러온다", { "src/core.ts": 'export const a = () => import("../builtin-apps/one/server.mjs");\n' }, /불러오는 파일은 src\/apps\/builtin-servers\.ts, .* 뿐.*src\/core\.ts/],
  ["앱이 DB 를 직접 연다", { "apps/builtin/two/server/index.ts": 'import pg from "pg";\nexport const d = pg;\n' }, /lively\.db 로만/],
  ["빌드된 앱을 다른 파일이 불러온다", { "src/core.ts": 'export const a = ["builtin-apps", "one"];\n' }, /불러오는 파일은 src\/apps\/builtin-servers\.ts, .* 뿐.*src\/core\.ts/],
  ["지은 화면을 다른 파일이 불러온다", { "web/shell.ts": 'export const b = () => import("./apps/one/ui/main.js");\n' }, /불러오는 파일은 .*web\/app-ui\.ts 뿐.*web\/shell\.ts/],
  ["지은 화면을 다른 파일이 계산한 주소로 불러온다", { "web/shell.ts": "export const b = (id: string) => import(`./apps/${id}/ui/main.js`);\n" }, /불러오는 파일은 .*web\/app-ui\.ts 뿐.*web\/shell\.ts/],
  ["지은 화면을 다른 파일이 절대 경로로 불러온다", { "web/shell.ts": 'export const b = "/ui/app/apps/one/ui/main.js";\n' }, /불러오는 파일은 .*web\/app-ui\.ts 뿐.*web\/shell\.ts/],
  ["목록에서 주석으로 뺀 화면", { "web/app-ui.ts": "const SCREENS = [/* 'one', */\n  // 'one',\n];\n" }, /앱 one 의 화면이 web\/app-ui\.ts 의 SCREENS 에 없다/],
  ["코어가 앱의 표를 읽는다", { ...TABLE, "src/core.ts": 'export const a = "select 1 from two_note n where n.id = 1";\n' }, /앱 two 의 표 two_note .*src\/core\.ts/],
  ["다른 앱이 앱의 표에 쓴다", { ...TABLE, "apps/builtin/one/server/index.ts": "export const c = `INSERT INTO\n  two_note(id) VALUES (1)`;\n" }, /앱 two 의 표 two_note .*one\/server\/index\.ts/],
  ["코어가 앱의 표를 비운다", { ...TABLE, "src/core.ts": "export const a = `truncate two_log`;\n" }, /앱 two 의 표 \w+ .*src\/core\.ts/],
  ["코어가 스키마와 따옴표를 붙여 앱의 표를 읽는다", { ...TABLE, "src/core.ts": "export const a = `select 1 from \"public\".\"two_note\"`;\n" }, /앱 two 의 표 \w+ .*src\/core\.ts/],
  ["코어가 앱의 표에 색인을 단다", { ...TABLE, "src/core.ts": "export const a = `create index if not exists i on two_note(id)`;\n" }, /앱 two 의 표 \w+ .*src\/core\.ts/],
  ["코어가 앱의 표를 잠근다", { ...TABLE, "src/core.ts": "export const a = `lock table two_note`;\n" }, /앱 two 의 표 \w+ .*src\/core\.ts/],
  ["코어가 앱의 표를 통째로 읽는다", { ...TABLE, "src/core.ts": "export const a = `copy two_note to stdout`;\n" }, /앱 two 의 표 \w+ .*src\/core\.ts/],
  ["코어가 앱의 표를 고친다", { ...TABLE, "src/core.ts": 'export const a = \'ALTER TABLE IF EXISTS public."two_note" ADD COLUMN x int\';\n' }, /앱 two 의 표 two_note .*src\/core\.ts/],
  ["목록에 없는 화면", { "web/app-ui.ts": "const SCREENS = [];\n" }, /앱 one 의 화면이 web\/app-ui\.ts 의 SCREENS 에 없다/],
  ["목록에는 있는데 화면이 없는 앱", { "web/app-ui.ts": "const SCREENS = ['one', 'two'];\n" }, /화면이 없는 앱이 있다: two/],
  ["코드 입구가 없는 새 앱", { "apps/builtin/three/lively-app.json": "{}" }, /새 앱 three 에 코드 입구/],
  ["옮겼는데 예외 목록에 남은 앱", { "apps/builtin/ai-session/server/index.ts": "export const x = 1;\n", "apps/builtin/ai-session/lively-app.json": "{}" }, /ai-session 은\(는\) 이미 옮겼다/],
]) test(`막는다: ${name}`, () => {
  const r = run(files);
  assert.equal(r.ok, false);
  assert.match(r.out, want);
});
