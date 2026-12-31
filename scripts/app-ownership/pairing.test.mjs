import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectHttp, httpDeclarations } from "./direct-http.mjs";
import { checkPairs } from "./pairing.mjs";

const empty = { routes: [], db: [], fallbacks: [], dynamic: [], enterprise: [] };
const paired = { name: "lookup", mcp: true, rest: ["GET /api/ui/lookup"] };
const browser = { name: "answer", mcp: false, rest: ["GET /api/ui/prompt", "POST /api/ui/answer"] };
const human = { kind: "human", why: "본인이 직접 답한다.", names: ["answer"] };
const run = (registry, caps, http = empty, direct = []) => checkPairs(registry, http, { caps, direct });
const failures = (...args) => run(...args).issues.map(x => x.issue);

test("직접 등록, 별도 도구, 기능 이름과 주소를 서로 다른 단위로 비교한다", () => {
  const http = { ...empty, db: [{ name: "db_schema" }], routes: [{ name: "GET /api/ui/watch" }] };
  const report = run([paired, browser], [human], http, [{ ...human, names: [http.routes[0].name] }]);
  assert.deepEqual(report.issues, []);
  assert.equal(report.counts.paired, 1);
  assert.equal(report.counts.dbTools, 1);
  assert.equal(report.counts.httpOnlyPaths, 2);
  assert.equal(report.counts.httpOnly, 1);
  assert.equal(report.counts.direct, 1);
  assert.equal(report.httpOnly[0].why, human.why);
});

test("새 예외와 만료된 예외는 자동으로 지나가지 않는다", () => {
  assert.deepEqual(failures([browser], []), ["unclassified-http"]);
  assert.deepEqual(failures([], [], { ...empty, db: [{ name: "db_new" }] }), ["unclassified-db-tool"]);
  assert.deepEqual(failures([], [], { ...empty, dynamic: [{ file: "src/demo.ts", expression: "route" }] }),
    ["unclassified-dynamic"]);
  assert.deepEqual(failures([], [human]), ["unknown-capability"]);
  assert.deepEqual(failures([browser], [human, human]), ["duplicate-reason"]);
  assert.deepEqual(failures([{ ...browser, mcp: true }], [human]), ["stale-exception"]);
  assert.deepEqual(failures([{ ...paired, rest: [] }], []), ["missing-api"]);
  assert.deepEqual(failures([{ ...browser, rest: false }], []), ["no-entry"]);
  assert.deepEqual(failures([browser], [{ ...human, related: ["absent"] }]), ["missing-related-tool"]);
  assert.deepEqual(failures([paired, browser], [{ ...human, related: ["lookup"] }]), []);
});

test("직접 마운트한 주소와 상용판이 없을 때의 안내 응답을 중복으로 세지 않는다", () => {
  const route = { name: paired.rest[0] };
  const extra = { ...empty, enterprise: [paired], fallbacks: [route] };
  const rules = [{ ...human, kind: "fallback", names: [route.name] }];
  assert.deepEqual(failures([], [], extra, rules), []);
  assert.deepEqual(failures([], [], { ...extra, enterprise: [] }, rules), ["no-fallback-target"]);
  assert.deepEqual(failures([paired], [], { ...empty, routes: [route] }), ["duplicate-mount", "unclassified-route"]);
});

test("주석, 상수, 반복문과 프로젝트 경로, 자격 확인 전용 경로를 구분한다", () => {
  const result = httpDeclarations(visit => {
    visit("src/test-routes.ts", [
      '// app.get("/api/ui/comment", forbidden)',
      'const at = "/api/ui/files";',
      'app.put(at + "/begin", run);',
      'for (const [path, op] of [["/placed", update], ["/merged", update]] as const) app.post(at + path, op);',
      'app.use("/api/ui/login", limit);',
      'app.get("/api/ui/enterprise", eeRequired);',
      'app.get("/outside", show);',
      'app.get(unknown(), show);',
      'mountProjectRoutes(app, auth, {prefix: "/api/ui/projects"});',
      'app.get(`${prefix}/:id/rules`, read);',
    ].join("\n"));
    visit("apps/builtin/passwords/server/routes.ts", 'get("/state", run);');
    visit("apps/builtin/passwords/server/gate.ts", 'export const VAULT_BASE="/api/ui/vault";');
    visit("src/ee/capabilities/demo.ts",
      'const feature={name:"report",expose:{mcp:true,rest:[{method:"GET",paths:["/api/ui/enterprise"]}]}};');
  });
  assert.deepEqual(result.routes.map(r => r.name), [
    "PUT /api/ui/files/begin", "POST /api/ui/files/placed", "POST /api/ui/files/merged",
    "GET /api/ui/projects/:id/rules", "GET /api/ui/vault/state",
  ]);
  assert.deepEqual(result.dynamic.map(r => r.expression), ["unknown()"]);
  assert.deepEqual(result.fallbacks.map(r => r.name), ["GET /api/ui/enterprise"]);
  assert.deepEqual(result.enterprise[0].rest, ["GET /api/ui/enterprise"]);
  assert.equal(result.enterprise[0].mcp, true);
});

// check-pairs.mjs 와 같은 검사를 이 저장소에 한다. 짝이 없는 API · 도구는 pair-reasons.mjs 에 사유가 있어야 한다.
test("이 저장소의 API 와 도구에 사유 없이 짝이 빠진 것이 없다", () => {
  const core = JSON.parse(readFileSync(new URL("../../src/capabilities/surface-snapshot.json", import.meta.url), "utf8"));
  const { counts, issues } = checkPairs(core, collectHttp(fileURLToPath(new URL("../../", import.meta.url))));
  assert.ok(counts.core > 800 && counts.paired > 500 && counts.direct > 100, "저장소를 읽었다 " + JSON.stringify(counts));
  assert.deepEqual(issues, []);
});
