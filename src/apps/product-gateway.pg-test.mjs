// #6933 실제 제품 화면 검사. 외부 계정이나 실행기를 연결하지 않는다.
// 새 시험 DB와 격리한 로그인만 쓴다. 화면의 요청은 가로채지 않는다.
import "../../scripts/test-apps-root.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { findChrome, waitDevtoolsPort, withCloneOff } from "../../scripts/headless-chrome.mjs";
import { productRoot, withProductGateway } from "./product-test-gateway.mjs";
import { openRecallSession, withRecallEmbeddings } from "./product-recall.pg-test.mjs";

const chrome = findChrome();
const dist = p => import(pathToFileURL(path.join(productRoot, "dist", p)).href);
const user = "product-tester";
const doc = { title: "상품 검수 기준", body_md: "포장에 앞서 수량을 확인합니다." };
const agent = "package-reviewer";
const taskTitle = "주문 수량 확인";


async function withFixture({ home, dsn, client, base }, inspect) {
  // 웹 인증은 세션 통합 시험과 같은 내부 발급 경로다. 모든 저장소를 빈 시험 DB로 돌린 뒤 처음 불러온다.
  const scoped = {
    ITEMS_DATABASE_URL: dsn, LIVELY_WORKSPACE_REGISTRY: "off", LIVELY_NO_SCHEDULER: "1",
    TERMINAL_ROOT_SHARED: path.join(home, "shared"), TERMINAL_ROOT_PERSONAL: path.join(home, "personal"),
  };
  const original = Object.fromEntries(Object.keys(scoped).map(k => [k, process.env[k]]));
  Object.assign(process.env, scoped);
  let pool;
  try {
    const { itemsPool, installTenantResolver } = await dist("db/client.js");
    pool = itemsPool;
    const { SINGLE_TENANT_ID } = await dist("db/tenant-column.js");
    installTenantResolver(() => SINGLE_TENANT_ID);
    const { upsertMember, appendLivProfile } = await dist("org/store/members.js");
    const { mintToken } = await dist("org/store/tokens.js");
    const { ensureDefaultAgent } = await dist("v6/record/default-agent.js");
    const record = await dist("v6/record/index.js");
    const scopes = ["items", "context", "memory", "admin", "runtime"];
    await upsertMember({
      id: user, display_name: "시험 관리자", state: "active",
      identities: [{ system: "lvly_account", external_id: user }], scopes,
    }, "pgt");
    await appendLivProfile(user, { shareGuideSeen: true, welcomeFilmSeen: true, introSeen: true, onboarded: true });
    const login = label => mintToken({
      userId: user, memberId: user, scopes, followMemberScopes: true, label, expiresInSec: 600,
    }, "pgt");
    const { token } = await login("device-cli");
    await ensureDefaultAgent({ sponsor: user });
    await record.call("agent_define", { surface: "web", member: user, admin: true }, {
      reason: "화면 시험", apply: true, key: agent, name: "검수 담당", sponsor_member: user,
      like_member: true, charter_md: "포장 기준을 확인합니다.", requesters: [{ kind: "all" }],
    });
    // 같은 책임자도 사람의 기기 로그인 없이 화면 표식만 보내면 집계를 받지 못한다.
    const service = await login("화면 통합 시험");
    const denied = await fetch(base + "/api/ui/record/memory/progress?agent=" + agent, {
      headers: { authorization: "Bearer " + service.token, "x-lively-client": "web-ui" },
    });
    assert.equal(denied.status, 403, "사람의 로그인 없이 리더 검토 현황을 읽을 수 없어야 합니다.");
    await denied.body?.cancel();
    const me = await fetch(base + "/api/ui/me", { headers: { authorization: "Bearer " + token } });
    assert.equal(me.status, 200, "시험 사용자 로그인");
    const { product_apps } = await me.json();
    assert.equal(product_apps.filter(p => p.enabled).length, 7);
    await client.query("INSERT INTO category(key,name) VALUES ('inspection','상품 검수')");
    const { rows: [project] } = await client.query(
      "INSERT INTO project(level,name,status,created_by) VALUES('project','포장 검사','active',$1) RETURNING id", [user]);
    await client.query("INSERT INTO project_member(project_id,member_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [project.id, user]);
    const { rows: [task] } = await client.query(
      "INSERT INTO project(level,name,status,created_by,parent_id) VALUES('task',$1,'todo',$2,$3) RETURNING id",
      [taskTitle, user, project.id]);
    return await inspect({ token, workspaceId: SINGLE_TENANT_ID, project: Number(project.id), task: Number(task.id) });
  } finally {
    await pool?.end();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// 요청과 응답의 본문은 보관하지 않는다. 세 제품의 식별자와 상태만 대조한다.
const products = ["agent-record", "company-brain", "projects"];
const instancePath = "/api/ui/app-instances";
function observeInstance(log, packet, base) {
  if (packet.method === "Network.requestWillBeSent") {
    const { request, requestId } = packet.params;
    if (!request.url.startsWith(base + instancePath) || new URL(request.url).pathname !== instancePath) return;
    const appId = request.method === "POST" && request.postData ? JSON.parse(request.postData).app_id : null;
    log.set(requestId, { method: request.method, app: products.includes(appId) ? appId : null, status: null });
  }
  if (packet.method === "Network.responseReceived") {
    const entry = log.get(packet.params.requestId);
    if (entry) entry.status = packet.params.response.status;
  }
}

async function registered(client, { wait, instanceLog }) {
  const finished = () => [...instanceLog.values()].filter(r => r.status !== null);
  await wait("앱 목록과 제품별 화면 등록 응답", () => finished().some(r => r.method === "GET") &&
    products.every(id => finished().some(r => r.app === id)));
  const failed = finished().filter(r => ![200, 201, 304].includes(r.status));
  assert.deepEqual(failed, [], instancePath + " · " + failed.map(r => [r.method, r.app || "목록", r.status].join(" ")).join(", "));
  const { rows } = await client.query(
    "SELECT app_id, subject_kind, subject_ref FROM org_app_instance WHERE owner_member=$1 ORDER BY app_id", [user]);
  assert.deepEqual(rows, products.map(id => ({ app_id: id, subject_kind: "singleton", subject_ref: id })));
}

// 한 번만 쓰는 프로필에서 게이트웨이가 실제로 내려 준 화면과 응답을 확인한다.
// 개발자 도구로 전역 값을 바꾸거나 응답을 꾸미지 않는다. 시험용 로그인만 먼저 설정한다.
async function inBrowser({ home, base }, login, inspect) {
  const profile = path.join(home, "profile");
  const child = spawn(chrome, withCloneOff([
    "--headless", "--remote-debugging-port=0", "--no-sandbox", "--disable-dev-shm-usage",
    "--no-first-run", "--disable-default-apps", "--disable-background-networking", "--disable-extensions",
    "--no-default-browser-check", "--disable-sync", "--disable-component-update", "--disable-gpu",
    "--use-mock-keychain", "--password-store=basic", "--user-data-dir=" + profile,
    "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=127.0.0.1", "--window-size=1280,870", "about:blank",
  ]), { env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
     FONTCONFIG_PATH: process.env.FONTCONFIG_PATH, LANG: process.env.LANG }, stdio: "ignore" });
  const exited = once(child, "close");
  let ws;
  const pending = new Map(), instanceLog = new Map(), seen = [], failed = [];
  let scriptCount = 0, progressFromWeb = false;
  try {
    const port = await waitDevtoolsPort(profile);
    const pages = await fetch("http://127.0.0.1:" + port + "/json/list").then(r => r.json());
    ws = new WebSocket(pages.find(page => page.type === "page").webSocketDebuggerUrl);
    await once(ws, "open");
    let n = 0;
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++n;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("크롬 응답 시간 초과 · " + method)); }, 20_000);
      pending.set(id, packet => {
        clearTimeout(timer);
        pending.delete(id);
        if (packet.error) reject(new Error("크롬 명령 실패 · " + method));
        else resolve(packet.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.addEventListener("message", event => {
      const packet = JSON.parse(event.data);
      if (packet.id) pending.get(packet.id)?.(packet);
      observeInstance(instanceLog, packet, base);
      if (packet.method === "Network.requestWillBeSent" &&
          packet.params.request.url === base + "/api/ui/record/memory/progress?agent=" + agent) {
        progressFromWeb = Object.entries(packet.params.request.headers).some(([key, value]) =>
          key.toLowerCase() === "x-lively-client" && value === "web-ui");
      }
      if (packet.method === "Network.responseReceived") {
        const { url, status } = packet.params.response;
        if (url.startsWith(base + "/") && packet.params.type === "Script") scriptCount++;
        if (url.startsWith(base + "/") && status >= 400) failed.push(packet.params.type + " " + status + " " + new URL(url).pathname.split("/").slice(0, 4).join("/"));
        if (url.startsWith(base + "/api/ui/")) seen.push({ path: new URL(url).pathname, view: new URL(url).searchParams.get("view"), status });
      }
    });
    const evaluate = async expression => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error("브라우저에서 확인할 요소를 찾지 못했습니다.");
      return r.result?.value;
    };
    const wait = async (name, predicate, ms = 20_000) => {
      // 첫 진입 시 기본 화면과 문서 편집기를 차례로 읽는다. 모듈이 실제로 도착할 때만 기다림을 연장한다.
      const deadline = Date.now() + 180_000;
      let until = Date.now() + ms, loaded = scriptCount;
      do {
        if (await predicate()) return;
        if (loaded !== scriptCount) {
          loaded = scriptCount;
          until = Math.min(deadline, Math.max(until, Date.now() + 25_000));
        }
        await delay(120);
      } while (Date.now() < until);
      const state = await evaluate(`(() => {
        const frames = Array.from(document.querySelectorAll("iframe")).map(f => f.contentDocument).filter(Boolean);
        return [location.hash.split("?")[0].slice(0, 42), new URLSearchParams(location.hash.split("?")[1]).get("project_id"), document.readyState, frames.length, frames.map(d => d.readyState).join(","), ...[document, ...frames].map(d =>
          Array.from(d.querySelectorAll("h1,h2,h3,main,[role=dialog]")).map(n => n.className).filter(s => /^[a-zA-Z0-9 -]{1,42}$/.test(s)).slice(0, 6).join(", "))];
      })()`).catch(() => []);
      assert.fail(name + " · 시간 초과. 화면 " + state.join(" / ") + " · 스크립트 " + scriptCount + " · 오류 " + failed.slice(-4).join(", ") + " · 최근 응답 " + seen.slice(-4).map(r => r.status).join(", "));
    };
    const click = async (name, selector) => {
      // 글꼴이나 왼쪽 목록이 표시되며 좌표가 이동하는 도중에 다음 화면을 누르지 않는다.
      const locate = () => evaluate(`(async () => {
        const el = ${selector};
        if (!el || el.disabled) return;
        el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        const center = () => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return { x: x + width / 2, y: y + height / 2 };
        };
        const before = center();
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        const hit = center();
        if (el.isConnected && hit.x === before.x && hit.y === before.y &&
            el.contains(document.elementFromPoint(hit.x, hit.y))) return hit;
      })()`);
      let point;
      await wait(name, async () => {
        point = await locate();
        if (!point) return false;
        await send("Input.dispatchMouseEvent", { ...point, type: "mouseMoved" });
        const final = await locate();
        return final && point.x === final.x && point.y === final.y;
      });
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { ...point, type, buttons: type === "mousePressed" ? 1 : 0, button: "left", clickCount: 1 });
      }
    };
    const go = async hash => {
      await evaluate("location.hash = " + JSON.stringify(hash));
    };
    const watched = (path, name, view) => {
      const start = seen.length;
      return async () => {
        const received = () => seen.slice(start).find(r => r.path === path && (!view || r.view === view));
        await wait(name, received);
        assert.ok(received().status >= 200 && received().status < 300, name + " · " + received().status);
      };
    };
    await send("Network.enable");
    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `if (location.origin === ${JSON.stringify(base)}) localStorage.setItem("lively_ui_token", ${JSON.stringify(login)});`,
    });
    await inspect({ send, evaluate, click, wait, go, watched, instanceLog, progressFromWeb: () => progressFromWeb });
  } finally {
    ws?.close();
    child.kill("SIGTERM");
    const grace = setTimeout(() => child.kill("SIGKILL"), 4000);
    try { await exited; } finally { clearTimeout(grace); }
  }
}

// 프로덕션 코드와 같은 편집기를 사용해 지식 한 건을 저장하고, 제품을 나가지 않은 채 원문과 처리 기록을 조회한다.
const q = JSON.stringify;
const docs = "[document,...Array.from(document.querySelectorAll('iframe')).filter(f => f.getClientRects().length).map(f => f.contentDocument).filter(Boolean)]";
const first = selector => docs + ".flatMap(d => [...d.querySelectorAll(" + q(selector) + ")]).find(e => e.getClientRects().length)";
const named = (selector, name) => "Array.from(document.querySelectorAll(" + q(selector) + ")).find(e => e.getClientRects().length && e.textContent.trim() === " + q(name) + ")";
const nav = (page, label) => page.click(label, named(".v2-product-nav a", label));

async function brain({ client, base }, page) {
  const { send, evaluate, click, wait, go, watched } = page;
  const title = first("h1.wk-doc-title[contenteditable=true]");
  await send("Page.navigate", { url: base + "/ui/#/knowledge/new?category=inspection" });
  // 첫 화면은 모듈과 편집기를 함께 읽는다.
  await wait("새 지식 작성", () => evaluate("!!(" + title + ")"), 75_000);
  await evaluate(title + ".focus()");
  const saved = watched("/api/ui/knowledge", "지식 저장");
  await send("Input.insertText", { text: doc.title });
  for (const type of ["keyDown", "keyUp"]) {
    await send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  }
  await send("Input.insertText", { text: doc.body_md });
  await saved();
  const find = async () => (await client.query(
    "SELECT name, version FROM knowledge WHERE title=$1 AND body_md LIKE $2", [doc.title, "%" + doc.body_md + "%"])).rows;
  await wait("지식 제목과 본문 저장", async () => (await find()).length > 0);
  const rows = await find();
  assert.equal(rows.length, 1);
  const key = rows[0].name;
  await go("#/app/company-brain");
  const row = "Array.from(document.querySelectorAll('.v2-wk-row')).find(r => r.dataset.doc === " + q(key) + " && r.textContent.includes(" + q(doc.title) + "))";
  const opened = watched("/api/ui/knowledge/" + encodeURIComponent(key), "저장한 지식 본문");
  await click("방금 저장한 지식", row + "?.querySelector('.c-name a')");
  await opened();
  const selected = () => wait("지식 본문과 선택 유지", () => evaluate(
    "Array.from(document.querySelectorAll('.v2-wk-peek')).some(e => e.dataset.doc === " + q(key) + " && e.innerText.includes(" + q(doc.body_md) + "))"));
  await selected();
  for (const [section, path, view] of [
    ["자료", "/api/ui/sources"], ["수집 · 증류", "/api/ui/org/pipeline"],
    ["세션 기록", "/api/ui/brain/session-history", "records"], ["지식 소환", "/api/ui/brain/session-history", "recall"],
  ]) {
    const received = watched(path, section, view);
    await nav(page, section);
    await received();
    if (section === "자료") await wait("원문 자료 목록", () => evaluate("!!(" + first(".v2-src-empty, .v2-srd-none") + ")"));
    if (section === "수집 · 증류") await wait("수집과 증류 현황", () => evaluate(
      docs + ".some(d => d.body?.innerText.includes('수집기') && d.body?.innerText.includes('증류'))"));
    if (view) await wait(section + " 본문", () => evaluate(
      first(".ctx-history") + "?.innerText.includes(" + q(view === "records" ? "저장하고 읽은 지식" : "소환한 지식과 제외한 지식") + ")"));
  }
  await nav(page, "지식");
  await selected();
  await go("#/k/" + encodeURIComponent(key));
  await wait("옛 주소로 같은 지식 열기", () => evaluate(
    first("h1.wk-doc-title") + "?.textContent === " + q(doc.title) + " && " +
    first(".wk-doc-body") + "?.innerText.includes(" + q(doc.body_md) + ")"));
  // 편집기가 보류한 저장은 화면을 옮길 때도 끝날 수 있으므로 원문까지 다시 연 뒤 판을 읽는다.
  const latest = await find();
  assert.equal(latest.length, 1);
  assert.equal(latest[0].name, key);
  return { name: key, version: Number(latest[0].version) };
}

// A01. 저장자는 관리자, 소환은 일반 구성원 소유의 대화다. 두 사람이 같은 문서와 판을 읽는지 대조한다.
async function checkRecall({ client, base }, { token, workspaceId }, stored) {
  assert.ok(stored, "앞 단계 편집기에서 저장한 지식이 필요합니다.");
  const { name, version } = stored;
  const reader = "inspection-reader";
  const scopes = ["items", "context", "memory"];
  const { upsertMember } = await dist("org/store/members.js");
  const { mintToken } = await dist("org/store/tokens.js");
  await upsertMember({
    id: reader, display_name: "검수 담당자", state: "active",
    identities: [{ system: "lvly_account", external_id: reader }], scopes,
  }, "pgt");
  const login = await mintToken({
    userId: reader, memberId: reader, scopes, followMemberScopes: true, label: "device-cli", expiresInSec: 600,
  }, "pgt");
  const api = async (actor, path, input) => {
    const response = await fetch(base + "/api/ui/" + path, {
      method: input ? "POST" : "GET",
      headers: { authorization: "Bearer " + actor, "x-lively-client": "web-ui", "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 200, path + " 요청 실패");
    return response.json();
  };
  await api(login.token, "apps/company-brain/grant", {});
  // 훅이 중단되거나 입력 전체가 차단된 경우도 실패해야 한다. 두 번 모두 받을 공개 지식을 함께 둔다.
  const control = "inspection-public-label";
  const saved = await api(token, "knowledge", {
    name: control, category: "inspection", type: "reference", title: "상품 검수 라벨",
    body_md: "송장 번호는 상자 윗면에 붙입니다.",
  });
  assert.equal(saved.knowledge?.name, control, "공개 지식 등록");
  const query = async (sql, params) => (await client.query(sql, params)).rows;
  await query("UPDATE knowledge SET visibility='members' WHERE name=$1", [name]);
  await query("INSERT INTO knowledge_member(name,subject_kind,member_id) VALUES($1,'member',$2),($1,'member',$3)", [name,user,reader]);
  const [defaultAgent] = await query("SELECT a.key FROM agent_default d JOIN agent a ON a.id=d.agent_id");
  await withRecallEmbeddings(query, async () => {
    const { runEmbeddingBackfill } = await dist("v6/embedding-backfill.js");
    const indexed = await runEmbeddingBackfill();
    assert.equal(indexed.ok, true, "시험 지식의 임베딩 저장 실패 " + (indexed.reason ?? ""));
    const session = await openRecallSession({
      dist, q: query, here: run => run(), workspaceId, member: reader, agent: defaultAgent.key,
      id: "box-inspection-reader-693301a0", hook: true, base,
      prompt: "상품 검수 전에 수량과 포장 라벨을 어떻게 확인해야 하나요?",
    });
    const history = async count => {
      // 게이트웨이는 소환 응답을 먼저 보내고 기록을 비동기로 남긴다.
      const until = Date.now() + 8_000;
      do {
        const result = await api(login.token, "brain/session-history?view=recall&session_id=" + session.id);
        assert.ok(Array.isArray(result.entries), "소환 기록 목록을 받지 못했습니다.");
        const seen = result.entries.filter(e => e.name === control && e.kind === "recalled");
        if (seen.length >= count) return result.entries;
        await delay(100);
      } while (Date.now() < until);
      assert.fail("공개 지식의 " + count + "번째 소환 기록이 없습니다.");
    };
    const receive = async () => {
      const text = await session.receive();
      assert.ok(text.includes(control), "같은 세션에서 공개 지식을 계속 받아야 합니다.");
      return text;
    };
    const first = await receive();
    assert.ok(first.includes(name) && first.includes(doc.title), "편집기에서 저장한 지식이 소환 훅에 없습니다.");
    const recorded = await history(1);
    const entry = recorded.find(row => row.kind === "recalled" && row.name === name);
    assert.ok(entry, "소환 기록에 편집기에서 저장한 지식이 없습니다.");
    assert.equal(entry.session_id, session.id, "소환이 일어난 대화");
    assert.equal(entry.version, version, "소환 당시 지식의 판");
    assert.equal(entry.current_version, version, "화면에서 최종 저장한 판");

    const removed = await query("DELETE FROM knowledge_member WHERE name=$1 AND subject_kind='member' AND member_id=$2 RETURNING name", [name,reader]);
    assert.equal(removed.length, 1);
    const second = await receive();
    assert.ok(!second.includes(name) && !second.includes(doc.title) && !second.includes(doc.body_md),
      "열람 권한을 거둔 문서가 훅에 실렸습니다.");
    const remaining = await history(2);
    assert.ok(!remaining.some(entry => entry.name === name), "열람 권한을 거둔 문서가 소환 기록에 남았습니다.");
    const original = await api(token, "knowledge/" + encodeURIComponent(name));
    assert.equal(original.knowledge.version, version, "작성자는 같은 판을 계속 볼 수 있어야 합니다.");
    assert.ok(original.knowledge.body_md.includes(doc.body_md));
  }, input => input.includes("상품 검수"));
}

async function projects({ project, task }, page) {
  const { wait, go, evaluate, watched } = page;
  const detail = "#/projects2/p/" + project;
  const work = () => wait("프로젝트에서 과업 확인", () => evaluate(
    docs + ".some(d => Array.from(d.querySelectorAll('.pjv-trow-title')).some(el => el.innerText.includes(" + q(taskTitle) + ")))"));
  await go(detail);
  await work();
  for (const [label, route, ready] of [["계획", "#/agile", "#aj-planView .aj-bar"], ["스크럼", "#/agile/scrum", "#aj-scrumView:not([hidden])"]]) {
    await wait(label + "에 연결된 프로젝트", () => evaluate(named(".v2-product-nav a", label) + "?.getAttribute('href') === " + q(route + "?project_id=" + project)));
    await nav(page, label);
    await wait(label + "에서 프로젝트 선택 유지", () => evaluate(
      "location.hash.split('?')[0] === " + q(route) + " && new URLSearchParams(location.hash.split('?')[1]).get('project_id') === " +
      q(String(project)) + " && !!(" + first(ready) + ")"));
  }
  await nav(page, "프로젝트");
  await work();
  const read = watched("/api/ui/v6/tasks/" + task + "/work-results", "과업의 완료 조건과 실행 결과");
  await go("#/projects2/t/" + task);
  await read();
  await wait("과업 옛 주소와 실행 결과", () => evaluate(
    docs + ".some(d => d.body?.innerText.includes(" + q(taskTitle) + ") && d.querySelector('.pjv-tm-work')?.innerText.includes('기록된 실행 결과가 없습니다.'))"));
}

async function agentPage({ task }, page) {
  const { wait, go, evaluate, click, watched, send } = page;
  await go("#/app/agent-record");
  await click("담당 선택", first("a.ag-card[href*='" + agent + "']"));
  const work = named(".ag-tabs button", "업무와 호출");
  await click("업무와 호출", work);
  await nav(page, "세션");
  await nav(page, "이력");
  await wait("세션 이력", () => evaluate("location.hash.startsWith('#/app/sessions')"));
  await nav(page, "에이전트");
  await wait("담당과 선택한 업무 화면 복원", () => evaluate(
    "location.hash.startsWith('#/agents/" + agent + "?tab=work') && !!(" + work + ")"));
  await click("기억과 성장", named(".ag-tabs button", "기억과 성장"));
  const tile = title => "Array.from(document.querySelectorAll('.ag-tile')).find(n => n.querySelector('h3')?.textContent === " + q(title) + ")";
  for (const [heading, endpoint, expected] of [
    ["나와 대화하며 남긴 기억", "/api/ui/knowledge", "아직 남긴 기억이 없습니다."],
    ["리더 검토 현황", "/api/ui/record/memory/progress", "0건"],
  ]) {
    const loaded = watched(endpoint, heading);
    await click(heading, tile(heading) + "?.querySelector('button')");
    await loaded();
    await wait(heading + " 본문", () => evaluate(tile(heading) + "?.innerText.includes(" + q(expected) + ")"));
  }
  assert.ok(page.progressFromWeb(), "리더 검토 현황을 웹 화면에서 요청해야 합니다.");
  await click("업무와 호출", work);
  const duty = tile("업무 편집"), add = first("[aria-label='새 업무']");
  await wait("업무 목록", () => evaluate("!!(" + add + ")"));
  const duties = watched("/api/ui/record/agents/" + agent + "/duties", "담당 업무 조회");
  await click("새 업무", add);
  await duties();
  for (const [field, value] of [
    ["업무 이름", "수량 검토"], ["업무 내용", "상품 검수 기준에 맞춰 수량을 확인합니다."],
    ["연결할 과업 번호", String(task)], ["업무 변경 이유", "업무와 과업 연결 확인"],
  ]) {
    await click(field, first("[aria-label='" + field + "']"));
    await send("Input.insertText", { text: value });
  }
  const check = watched("/api/ui/record/agents/" + agent + "/duty/preview", "과업에 연결할 업무 미리보기");
  await click("미리보기", "Array.from(" + duty + ".querySelectorAll('button')).find(e => e.textContent === '미리보기')");
  await check();
  await wait("승인 여부와 연결된 과업", () => evaluate(
    "((tile) => /바로 반영|승인 필요/.test(tile.innerText) && tile.innerText.includes(" + q("과업 #" + task) + "))(" + duty + ")"));
}

// 담당 기능만 꺼 둔 웍스. 같은 앱의 세션과 자동화는 열리고, 담당 화면에서는 이유를 보고 다시 켤 수 있어야 한다.
async function agentsOff({ base }, { token }, page) {
  const { send, evaluate, click, wait, go } = page;
  const off = await fetch(base + "/api/ui/org/agent-record", {
    method: "POST", headers: { authorization: "Bearer " + token, "x-lively-client": "web-ui", "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(off.status, 200, "에이전트 끄기");
  const blocked = first("[data-blocked]");
  await go("#/app/terminal");
  // 다시 읽는 동안에는 옛 문서에 보낸 명령이 실패한다. 새 문서가 선 뒤에 다음 화면으로 간다.
  await evaluate("window.beforeReload = true");
  await send("Page.reload");
  await wait("다시 읽은 화면", () => evaluate("!window.beforeReload && document.readyState === 'complete'").catch(() => false));
  for (const [route, menu] of [["#/app/terminal", "세션,목록"], ["#/app/sessions", "세션,이력"], ["#/archive", "세션,지난 세션"], ["#/automation", "자동화"]]) {
    await go(route);
    await wait(menu + " 열기", () => evaluate(
      "Array.from(document.querySelectorAll('.v2-product-nav')).filter(n => n.getClientRects().length).flatMap(n => [...n.querySelectorAll('[aria-current]')]).map(a => a.textContent).join() === " + q(menu)));
    assert.equal(await evaluate("!!(" + blocked + ")"), false, menu + " 화면이 막혔습니다.");
  }
  assert.equal(await evaluate("!!(" + first(".v2-product-nav a[href^='#/agents']") + ")"), false, "꺼 둔 담당 메뉴");
  await go("#/agents");
  await wait("담당 화면이 닫힌 이유", () => evaluate(blocked + "?.innerText.includes('에이전트의 담당과 업무가 꺼져 있습니다')"));
  await click("앱 속성 열기", blocked + "?.querySelector('button')");
  await click("담당 기능 켜기", first("[aria-label='담당 에이전트와 업무 켜기']"));
  await click("켜기 확인", "Array.from(document.querySelectorAll('.st-ask button')).find(b => b.textContent === '켜기')");
  await wait("켠 뒤 담당 목록", () => evaluate("!(" + blocked + ") && !!(" + first("a.ag-card[href*='" + agent + "']") + ")"));
}

test("새 웍스에서 지식 저장과 소환 조회, 프로젝트와 계획 전환, 담당별 업무 연결 미리보기를 확인한다",
  { skip: chrome ? false : "크롬이 설치된 곳에서 실행합니다." }, async t => {
    await withProductGateway(gateway => withFixture(gateway, async fixture => {
      let stored;
      await inBrowser(gateway, fixture.token, async page => {
        await t.test("편집기로 지식 저장, 자료 및 수집·증류 상태, 세션 기록과 소환 목록, 옛 주소 확인", async () => {
          stored = await brain(gateway, page);
        });
        await t.test("프로젝트와 계획·스크럼 전환, 과업 완료 조건 및 결과 조회", () => projects(fixture, page));
        await t.test("담당과 업무 화면 복원, 기억 검토 화면, 과업을 연결한 업무 미리보기", () => agentPage(fixture, page));
        await t.test("세 앱 등록과 본인 소유 단일 화면 대조", () => registered(gateway.client, page));
        await t.test("에이전트를 꺼도 세션·지난 세션·자동화를 열고, 담당 화면에서 다시 켠다", () => agentsOff(gateway, fixture, page));
      });
      await t.test("A01 편집기로 저장한 지식을 대화에서 소환하고, 열람 권한을 거두면 훅과 기록에서 제외한다",
        () => checkRecall(gateway, fixture, stored));
    }));
  });
