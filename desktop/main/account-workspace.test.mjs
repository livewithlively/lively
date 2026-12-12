import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceEnterRequest, workspaceExchange, accountHomeNavigation, accountLoginNavigation, pickWorkspace, parseLastWorkspace } from "./account-workspace.mjs";

const cp = "https://app.lvly.io";
const id = "244ae282-255c-4cdb-843c-26c250e366a8";
const enter = `${cp}/ws/${id}/enter`;
const exchange = "https://soltimal-adce.app.lvly.io/api/ui/session/exchange?code=secret";

test("계정 서버가 지정한 워크스페이스만 앱 안으로 들어간다", () => {
  assert.deepEqual(workspaceEnterRequest(enter, cp), { id, hash: null });
  assert.deepEqual(workspaceEnterRequest(`${enter}?to=%23%2Fs%2Fabc`, cp), { id, hash: "#/s/abc" });
  assert.deepEqual(workspaceEnterRequest(`${enter}?to=https%3A%2F%2Fevil.example`, cp), { id, hash: null });
  assert.equal(workspaceEnterRequest("", cp), null);
  assert.equal(workspaceEnterRequest(`https://evil.example/ws/${id}/enter`, cp), null);
  assert.equal(workspaceEnterRequest(`https://user:pass@app.lvly.io/ws/${id}/enter`, cp), null);
  assert.equal(workspaceEnterRequest(`${cp}/ws/${id}/delete`, cp), null);
  assert.equal(workspaceEnterRequest(`${cp}/ws/not-an-id/enter`, cp), null);
  assert.deepEqual(workspaceEnterRequest(`${enter}?to=${encodeURIComponent('#/' + 'a'.repeat(498))}`, cp), { id, hash: '#/' + 'a'.repeat(498) });
  assert.deepEqual(workspaceEnterRequest(`${enter}?to=${encodeURIComponent('#/' + 'a'.repeat(499))}`, cp), { id, hash: null });
});

test("계정 서버가 만든 테넌트 세션 교환 주소만 앱 창에 싣는다", () => {
  assert.deepEqual(workspaceExchange(exchange, cp), {
    exchangeUrl: exchange, gatewayUrl: "https://soltimal-adce.app.lvly.io", uiUrl: "https://soltimal-adce.app.lvly.io/ui/",
  });
  for (const bad of ["", `${cp}/api/ui/session/exchange?code=x`, "https://evil.example/api/ui/session/exchange?code=x",
    "https://soltimal-adce.app.lvly.io/ui/?code=x", "https://soltimal-adce.app.lvly.io/api/ui/session/exchange",
    "https://nested.soltimal-adce.app.lvly.io/api/ui/session/exchange?code=x",
    "https://soltimal-adce.app.lvly.io:444/api/ui/session/exchange?code=x",
    "https://user:pass@soltimal-adce.app.lvly.io/api/ui/session/exchange?code=x"]) {
    assert.equal(workspaceExchange(bad, cp), null, bad);
  }
  assert.deepEqual(workspaceExchange("http://127.0.0.1:9001/api/ui/session/exchange?code=x", "http://127.0.0.1:9000"), {
    exchangeUrl: "http://127.0.0.1:9001/api/ui/session/exchange?code=x", gatewayUrl: "http://127.0.0.1:9001", uiUrl: "http://127.0.0.1:9001/ui/",
  });
});

test("계정 로그인 완료는 계정 홈으로 이동했을 때만 인정한다", () => {
  assert.equal(accountHomeNavigation(`${cp}/home`, cp), true);
  assert.equal(accountHomeNavigation(`${cp}/home?tab=workspaces`, cp), true);
  for (const bad of [`${cp}/homepage`, `${cp}/login`, `https://evil.example/home`,
    `https://user:pass@app.lvly.io/home`, "not a url"]) {
    assert.equal(accountHomeNavigation(bad, cp), false, bad);
  }
});

// ── #5965 2026-12-07 «창은 하나» — 로그인된 사람은 곧장 워크스페이스로 간다 ─────────────────────────
//  AW1~AW3 = 로그인 화면 도착(accountLoginNavigation) · AW4~AW8 = 열 곳 고르기(pickWorkspace) · AW9 = 지난번 곳 파일(parseLastWorkspace)
const id2 = "11111111-2222-3333-4444-555555555555";
const id3 = "33333333-2222-3333-4444-555555555555";

test("AW1 워크스페이스 창이 계정 서버의 로그인 화면에 다다랐다 = 계정 세션이 죽었다는 신호", () => {
  assert.equal(accountLoginNavigation(`${cp}/login`, cp), true);
  assert.equal(accountLoginNavigation(`${cp}/login?next=%2Fhome`, cp), true, "되돌아갈 곳이 붙어도 로그인 화면이다");
});

test("AW2 ★ 다른 출처 · 계정정보가 박힌 주소 · 비슷한 경로는 로그인 화면이 아니다 — 남의 페이지가 앱의 세션을 지우게 하지 않는다", () => {
  for (const bad of [`https://evil.example/login`, `https://user:pass@app.lvly.io/login`, `${cp}/login/x`, `${cp}/loginx`, `${cp}/home`,
    `https://acme.app.lvly.io/login`, `http://app.lvly.io/login`, "", null, "not a url"]) {
    assert.equal(accountLoginNavigation(bad, cp), false, String(bad));
  }
});

test("AW3 로그인 화면 판정과 계정 홈 판정은 겹치지 않는다(한 주소가 둘 다면 세션을 지우고 동시에 입장한다)", () => {
  for (const u of [`${cp}/login`, `${cp}/home`, `${cp}/`]) assert.ok(!(accountLoginNavigation(u, cp) && accountHomeNavigation(u, cp)), u);
});

test("AW4 지정한 곳(wanted)이 먼저다 — 지난번 곳 · 목록보다 앞선다, 대문자는 소문자 정본으로", () => {
  assert.deepEqual(pickWorkspace({ wanted: id.toUpperCase(), last: id2, list: [{ id: id2 }] }), { id, from: "wanted" });
});

test("AW5 지정이 없으면 지난번 곳 — 목록을 모르면(null) 그대로 믿고, 목록에 있으면 그곳", () => {
  assert.deepEqual(pickWorkspace({ last: id, list: null }), { id, from: "last" });
  assert.deepEqual(pickWorkspace({ last: id }), { id, from: "last" });
  assert.deepEqual(pickWorkspace({ last: id, list: [{ id: id2 }, { id: id.toUpperCase() }] }), { id, from: "last" });
});

test("AW6 ★ 목록을 아는데 지난번 곳이 거기 없으면 쓰지 않는다 — 다른 계정이 앞사람의 워크스페이스를 두드리지 않는다", () => {
  assert.deepEqual(pickWorkspace({ last: id, list: [{ id: id2 }] }), { id: id2, from: "only" });
  assert.equal(pickWorkspace({ last: id, list: [] }), null);
  //  2026-12-10 — 여럿이어도 계정 홈에 세우지 않는다(그 화면을 없앴다). 지난번 곳을 못 쓰면 목록에서 고른다(AW7).
  assert.deepEqual(pickWorkspace({ last: id, list: [{ id: id2 }, { id: id3 }] }), { id: id2, from: "recent" }, "앞사람의 워크스페이스(지난번 곳)를 골랐거나 계정 홈으로 갔다");
});

test("AW7 하나뿐이면 그곳 · 없거나 모르면 null — 같은 id 가 겹쳐 와도 하나로 센다", () => {
  assert.deepEqual(pickWorkspace({ list: [{ id }] }), { id, from: "only" });
  assert.deepEqual(pickWorkspace({ list: [{ id }, { id: id.toUpperCase() }] }), { id, from: "only" }, "같은 곳이 둘로 세어졌다");
  assert.equal(pickWorkspace({ list: [] }), null);
  assert.equal(pickWorkspace({}), null);
  assert.equal(pickWorkspace(), null);
});

//  2026-12-10(상민) — 계정 서버의 계정 홈(/home)을 없앴다. 워크스페이스가 여럿인데 지난번 곳 기록이 없으면(새 컴퓨터 · 기록 파일 손상 ·
//   그 팀에서 빠짐) 앱이 그 웹 화면을 띄워 고르게 했다. 이제 앱이 목록에서 직접 고른다 — 계정 서버가 로그인 뒤 보내는 곳과 같은 규칙이다.
test("AW7b ★ 여럿이면 계정 서버가 «마지막에 들어간 곳» 으로 적어 둔 곳(last_entered_at 이 가장 늦은 것) — 계정 홈으로 가지 않는다", () => {
  const list = [{ id, last_entered_at: "2026-12-01T00:00:00.000Z" }, { id: id2, last_entered_at: "2026-12-09T08:00:00.000Z" }, { id: id3, last_entered_at: null }];
  assert.deepEqual(pickWorkspace({ list }), { id: id2, from: "recent" });
  assert.deepEqual(pickWorkspace({ list: [...list].reverse() }), { id: id2, from: "recent" }, "차례가 바뀌자 다른 곳을 골랐다");
});

test("AW7c 들어간 기록이 하나도 없으면 목록의 첫째(계정 서버가 준 차례) — 깨진 시각은 기록 없음으로 친다", () => {
  assert.deepEqual(pickWorkspace({ list: [{ id }, { id: id2 }] }), { id, from: "recent" });
  assert.deepEqual(pickWorkspace({ list: [{ id, last_entered_at: "언제" }, { id: id2, last_entered_at: 12 }] }), { id, from: "recent" });
  assert.deepEqual(pickWorkspace({ list: [{ id, last_entered_at: "언제" }, { id: id2, last_entered_at: "2026-12-09T08:00:00.000Z" }] }), { id: id2, from: "recent" });
  //  꼴이 아닌 항목은 후보가 아니다(AW8) — 시각이 가장 늦어도 고르지 않는다
  assert.deepEqual(pickWorkspace({ list: [{ id: "nope", last_entered_at: "2026-12-10T00:00:00.000Z" }, { id }, { id: id2 }] }), { id, from: "recent" });
});

test("AW7d 지정한 곳 · 지난번 곳이 있으면 여럿이어도 그쪽이 먼저다(이 컴퓨터에서 쓰던 곳이 계정 서버의 기록보다 앞선다)", () => {
  const list = [{ id, last_entered_at: "2026-12-01T00:00:00.000Z" }, { id: id2, last_entered_at: "2026-12-09T08:00:00.000Z" }];
  assert.deepEqual(pickWorkspace({ last: id, list }), { id, from: "last" });
  assert.deepEqual(pickWorkspace({ wanted: id, last: id2, list }), { id, from: "wanted" });
});

test("AW8 꼴이 UUID 가 아닌 값은 없는 것으로 친다(파일 · 서버 응답이 깨졌어도 주소에 아무 글이나 싣지 않는다)", () => {
  assert.deepEqual(pickWorkspace({ wanted: "../admin", last: id }), { id, from: "last" });
  assert.deepEqual(pickWorkspace({ wanted: 42, last: "x", list: [{ id: "nope" }, null, { id: id2 }, {}] }), { id: id2, from: "only" });
  assert.equal(pickWorkspace({ last: `${id}/../x`, list: null }), null);
});

test("AW9 지난번 곳 파일 — id 와 주소만 읽고, 손상 · 꼴이 아니면 없음", () => {
  assert.deepEqual(parseLastWorkspace(JSON.stringify({ id: id.toUpperCase(), gateway: "https://acme.app.lvly.io/" })), { id, gateway: "https://acme.app.lvly.io" });
  assert.deepEqual(parseLastWorkspace(JSON.stringify({ id, gateway: "javascript:alert(1)" })), { id, gateway: null }, "꼴이 아닌 주소를 실었다");
  assert.deepEqual(parseLastWorkspace(JSON.stringify({ id, gateway: "https://a.b/$(rm -rf)" })), { id, gateway: null });
  assert.deepEqual(parseLastWorkspace(JSON.stringify({ id })), { id, gateway: null });
  for (const bad of ["", null, undefined, "not json", "[]", "{}", JSON.stringify({ id: "x" }), JSON.stringify({ id: 3, gateway: "https://a.b" })]) {
    assert.equal(parseLastWorkspace(bad), null, String(bad));
  }
});
