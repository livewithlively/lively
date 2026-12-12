// ChatGPT 앱 → 기록에 적을 업무 앱 줄의 **순수 판정** (#5999 · 설계 #4930 §3) — DB · codex 없이.
//  픽스처의 기본 앱 여섯은 codex-cli 0.172.0 `app/installed` 실측 모양(2026-12-13 맥 · 읽기 전용)이다.
//
//  엣지 표(사양 → 시나리오, 행마다 단언 하나 이상)
//   T1 표 — 앱 16개 · 이름과 키가 겹치지 않는다 · id 는 디렉터리 모양            T2 Claude 커넥터와 겹치는 앱은 이름 글자가 같다
//   A1 기본 앱만(부를 수 있어도) → 줄 0개                                          A2 표 밖 앱이 업무 앱과 섞여 오면 업무 앱만
//   A3 callable → connected                                                       A4 enabled 인데 callable 아님 → unknown
//   A5 enabled 아님 → unknown(needs-auth 로 적지 않는다)                           A6 목록에 없는 앱은 줄이 안 나온다(저장이 removed 로 내린다)
//   A7 이름은 표의 것 — runtimeName 이 달라도                                      A8 같은 앱 두 번 → 앞의 것
//   A9 id 가 글자가 아님 · 빔 · 객체 기본 속성 이름 → 버림                         A10 null · undefined · 빈 목록 → []
//   O1 전부 꺼짐(기본 앱 포함) → 참      O2 하나라도 켜져 있으면 거짓      O3 빈 목록 → 거짓(«없다» 지 «꺼졌다» 가 아니다)
import assert from "node:assert/strict";
import { CHATGPT_WORK_APPS, chatgptAppsAllOff, chatgptConnectorsOf } from "./chatgpt-apps.js";
import { CONNECTOR_OF_APP } from "./connector-names.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

const SLACK = "asdk_app_69a1d78e929881919bba0dbda1f6436d";
const NOTION = "asdk_app_69c18c28f1188191bf5b8445c4ab0a2e";
const GMAIL = "connector_2128aebfecb84f64a069897515042a44";
const app = (id: unknown, runtimeName: string, enabled: unknown, callable: unknown) => ({ id, runtimeName, enabled, callable });
/** 실측 0.172.0 — ChatGPT 계정이면 누구나 달고 있는 OpenAI 기본 앱. */
const DEFAULT_APPS = [
  app("connector_20205bf7d4e99a89d7154bb849718324", "Sites", true, true),
  app("connector_openai_chatgpt_pets", "Pets", true, true),
  app("connector_openai_codex_document_control", "Codex Document Control", true, true),
  app("connector_openai_hotline", "Hotline", true, true),
  app("connector_openai_pages", "ChatGPT Space", true, true),
  app("connector_openai_plugin_management", "Plugin Management", true, true),
];

t("T1 표 — 업무 앱 16개 · 이름과 키가 겹치지 않고 · id 는 디렉터리 모양이다", () => {
  const ids = Object.keys(CHATGPT_WORK_APPS);
  assert.equal(ids.length, 16);
  for (const id of ids) assert.match(id, /^(asdk_app|connector)_[0-9a-f]{32}$/, id);
  const names = ids.map((id) => CHATGPT_WORK_APPS[id].name), keys = ids.map((id) => CHATGPT_WORK_APPS[id].key);
  assert.equal(new Set(names).size, names.length, "이름이 겹친다 — 두 id 가 한 줄로 합쳐진다");
  assert.equal(new Set(keys).size, keys.length, "앱 키가 겹친다");
  for (const k of keys) assert.match(k, /^[a-z][a-z0-9-]*$/, k);
  //  기록 표의 app 칸 모양(member-ai-connectors.ts APP_RE) 안이어야 저장이 버리지 않는다.
  for (const n of names) assert.match(n, /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/, n);
});

t("T2 Claude 커넥터와 겹치는 앱은 이름 글자가 같다(현황판이 lower(app) 로 두 제공자 줄을 합친다)", () => {
  const nameOfKey = new Map(Object.values(CHATGPT_WORK_APPS).map((a) => [a.key, a.name]));
  let both = 0;
  for (const [key, claudeName] of Object.entries(CONNECTOR_OF_APP)) {
    const mine = nameOfKey.get(key);
    if (mine === undefined) continue;
    both++;
    assert.equal(mine, claudeName, key);
  }
  assert.ok(both >= 4, `겹치는 앱이 ${both}개뿐이다 — 견주는 표가 비었다`);
});

t("A1 OpenAI 기본 앱만 있으면(전부 부를 수 있어도) 적을 줄이 없다", () => {
  assert.deepEqual(chatgptConnectorsOf(DEFAULT_APPS), []);
});

t("A2 표 밖 앱이 업무 앱과 섞여 오면 업무 앱만 남는다", () => {
  const consumer = app("asdk_app_00000000000000000000000000000000", "Some Game", true, true);
  assert.deepEqual(chatgptConnectorsOf([DEFAULT_APPS[0], app(SLACK, "Slack", true, true), consumer, ...DEFAULT_APPS.slice(1)]),
    [{ app: "Slack", status: "connected" }]);
});

t("A3 부를 수 있으면(callable) connected", () => {
  assert.deepEqual(chatgptConnectorsOf([app(GMAIL, "Gmail", true, true)]), [{ app: "Gmail", status: "connected" }]);
});

t("A4 켜져 있는데(enabled) 부를 수 없으면 unknown", () => {
  assert.deepEqual(chatgptConnectorsOf([app(SLACK, "Slack", true, false)]), [{ app: "Slack", status: "unknown" }]);
});

t("A5 꺼져 있으면(enabled 아님) unknown — needs-auth 로 적지 않는다", () => {
  assert.deepEqual(chatgptConnectorsOf([app(SLACK, "Slack", false, false)]), [{ app: "Slack", status: "unknown" }]);
  //  참이 아닌 값(문자열 · 빠짐)을 «부를 수 있다» 로 읽지 않는다.
  assert.deepEqual(chatgptConnectorsOf([app(SLACK, "Slack", true, "true"), { id: NOTION }]),
    [{ app: "Slack", status: "unknown" }, { app: "Notion", status: "unknown" }]);
});

t("A6 목록에 없는 업무 앱은 줄이 나오지 않는다(지어내지 않는다 — 저장이 removed 로 내린다)", () => {
  const out = chatgptConnectorsOf([app(SLACK, "Slack", true, true), ...DEFAULT_APPS]);
  assert.deepEqual(out.map((c) => c.app), ["Slack"]);
});

t("A7 이름은 표의 것이다 — runtimeName 이 달라도 id 로 맞춘다", () => {
  assert.deepEqual(chatgptConnectorsOf([app("connector_5f3c8c41a1e54ad7a76272c89e2554fa", "gdrive (work)", true, true)]),
    [{ app: "Google Drive", status: "connected" }]);
});

t("A8 같은 앱이 두 번 오면 앞의 것을 쓴다", () => {
  assert.deepEqual(chatgptConnectorsOf([app(SLACK, "Slack", true, false), app(SLACK, "Slack", true, true)]), [{ app: "Slack", status: "unknown" }]);
});

t("A9 id 가 글자가 아니거나 · 비었거나 · 객체 기본 속성 이름이면 버린다", () => {
  assert.deepEqual(chatgptConnectorsOf([
    app(42, "Slack", true, true), app("", "Slack", true, true), app(null, "Slack", true, true),
    app("constructor", "x", true, true), app("__proto__", "x", true, true), app("toString", "x", true, true),
  ]), []);
});

t("A10 목록이 null · undefined · 빈 배열이면 []", () => {
  assert.deepEqual(chatgptConnectorsOf(null), []);
  assert.deepEqual(chatgptConnectorsOf(undefined), []);
  assert.deepEqual(chatgptConnectorsOf([]), []);
});

const off = (a: ReturnType<typeof app>) => ({ ...a, enabled: false, callable: false });

t("O1 설치된 앱이 기본 앱까지 전부 꺼져 있으면 «전부 꺼짐» 이다(실측: features.apps=false 의 모양)", () => {
  assert.equal(chatgptAppsAllOff(DEFAULT_APPS.map(off)), true);
  assert.equal(chatgptAppsAllOff([...DEFAULT_APPS.map(off), off(app(SLACK, "Slack", true, true))]), true);
});

t("O2 하나라도 켜져 있으면 «전부 꺼짐» 이 아니다(업무 앱만 꺼 둔 사람)", () => {
  assert.equal(chatgptAppsAllOff([...DEFAULT_APPS, off(app(SLACK, "Slack", true, true))]), false);
  assert.equal(chatgptAppsAllOff([DEFAULT_APPS[0], ...DEFAULT_APPS.slice(1).map(off)]), false);
});

t("O3 빈 목록은 «전부 꺼짐» 이 아니다 — 설치된 앱이 없는 것이다", () => {
  assert.equal(chatgptAppsAllOff([]), false);
});

console.log(`\n${pass} passed`);
