import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectHttp, httpDeclarations } from "./direct-http.mjs";
import { capabilityRules, routeRules } from "./pair-reasons.mjs";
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

// 위의 시험은 지어낸 자료로 판정 규칙을 본다. 여기서는 실제 등록표와 소스의 주소를 사유표와 대조한다(check-pairs.mjs 와 같은 대조).
// 등록표 파일이 실제 등록과 같은지는 src/capabilities/surface-snapshot.test.ts 가 확인한다.
test("실제 등록표와 직접 등록한 주소에 사유가 빠지거나 낡은 것이 없다", () => {
  const registry = JSON.parse(readFileSync(new URL("../../src/capabilities/surface-snapshot.json", import.meta.url), "utf8"));
  const http = collectHttp(fileURLToPath(new URL("../../", import.meta.url)));
  const real = checkPairs(registry, http);
  assert.deepEqual(real.issues, []);
  assert.ok(real.counts.core > 800 && real.counts.paired > 500 && real.counts.httpOnly > 0 && real.counts.direct > 100, "저장소를 다 읽지 못했다 " + JSON.stringify(real.counts));

  // 같은 자료에서 사유를 하나씩 빼면 그 기능과 주소를 잡는다.
  const without = (groups, name) => groups.map(g => ({ ...g, names: g.names.filter(n => n !== name) })).filter(g => g.names.length);
  const feature = real.httpOnly.at(-1).name, route = real.direct.at(-1).name;
  assert.deepEqual(checkPairs(registry, http, { caps: without(capabilityRules, feature), direct: without(routeRules, route) }).issues,
    [{ issue: "unclassified-http", name: feature }, { issue: "unclassified-route", name: route }]);
  // 도구로도 열린 기능에 화면 전용 사유가 남아 있으면 잡는다.
  const opened = registry.map(c => c.name === feature ? { ...c, mcp: true } : c);
  assert.deepEqual(checkPairs(opened, http).issues, [{ issue: "stale-exception", name: feature }]);
});
