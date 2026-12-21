// 구성원이 끈 «내 AI 계정으로 모으기» — 순수부(org/connect-ai-off.ts) 사양 (#5999 · 윤상민 2026-12-14 «클로드로 연결돼 있는데 해제 왜 못하냐»).
//  실행: npm run build && node dist/org/connect-ai-off.test.js
//
//  엣지 표(입력 → 기대)
//   O1 앱 키 대응 — 구글의 Claude · ChatGPT 길은 gmail · 슬랙은 두 길 모두 slack(#6533) · 노션은 Claude 만 · 길이 없는 (앱, 제공자)는 null · 대소문자 · 공백
//   O2 저장된 줄 → 단위 쪽 쌍 — 구글에서 claude 를 끈 줄은 (그 사람, claude, gmail) · 모르는 제공자 · 길이 없는 앱 · 빈 배열 · null 은 버린다
//   O3 색인 — 단위의 앱 키로 맞는다(gmail) · 커넥터 이름으로도 맞는다(«Gmail» · 대소문자 · 공백) · 다른 앱 · 다른 사람 · 다른 제공자는 안 맞는다
//   O4 색인이 비면 어느 단위에도 끈 제공자가 없다(종전)
//   O5 두 제공자를 다 끈 사람 — 제공자 순서대로(claude 먼저)
//   O6 SQL 조각 — 표의 모든 (앱, 제공자, 단위 앱)을 싣고 · 부르는 쪽의 식을 그대로 꽂는다
//   O7 거절 말 — 앱 이름과 AI 이름이 사람 말로 · «대신 켜지 말라» 와 켜는 도구 이름이 들어 있다
import assert from "node:assert/strict";
import {
  AI_ROUTE_APPS, aiOffExistsSql, aiOffHas, aiOffIndex, aiOffPairs, aiOffProvidersFor, aiOffRunMessage, aiRouteAppOf,
} from "./connect-ai-off.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

t("O1 앱 키 대응 — 구글의 두 길은 gmail · 슬랙의 두 길은 slack · 노션은 Claude 만 · 길이 없으면 null", () => {
  assert.equal(aiRouteAppOf("google", "claude"), "gmail");
  assert.equal(aiRouteAppOf("google", "chatgpt"), "gmail");
  assert.equal(aiRouteAppOf("slack", "claude"), "slack");
  assert.equal(aiRouteAppOf("notion", "claude"), "notion");
  assert.equal(aiRouteAppOf("slack", "chatgpt"), "slack");
  assert.equal(aiRouteAppOf("notion", "chatgpt"), null, "노션에는 ChatGPT 길이 없다");
  assert.equal(aiRouteAppOf("github", "claude"), null, "깃허브에는 ai 길이 없다");
  assert.equal(aiRouteAppOf("gmail", "claude"), null, "★ 단위의 앱 키(gmail)는 가져오기의 앱 키가 아니다 — 대응은 한 방향이다");
  assert.equal(aiRouteAppOf(" Google ", "claude"), "gmail", "앞뒤 공백 · 대소문자를 접는다");
  assert.deepEqual(Object.keys(AI_ROUTE_APPS).sort(), ["dropbox", "google", "notion", "onedrive", "outlook", "slack"]);
  //  (#6546) 드롭박스 — 두 제공자 모두 «dropbox» 다(Claude 의 Dropbox 커넥터 · ChatGPT 의 Dropbox 앱 — chatgpt-apps 표의 key).
  assert.equal(aiRouteAppOf("dropbox", "claude"), "dropbox");
  assert.equal(aiRouteAppOf("dropbox", "chatgpt"), "dropbox");
});

t("O2 저장된 줄 → 단위 쪽 쌍 — 모르는 제공자 · 길이 없는 앱 · 빈 줄은 버린다", () => {
  assert.deepEqual(aiOffPairs([{ member_id: "a", app: "google", ai_off: ["claude"] }]), [{ member_id: "a", provider: "claude", unit_app: "gmail" }]);
  assert.deepEqual(aiOffPairs([{ member_id: "a", app: "google", ai_off: ["chatgpt", "claude"] }]).map((p) => `${p.provider}:${p.unit_app}`), ["chatgpt:gmail", "claude:gmail"]);
  assert.deepEqual(aiOffPairs([
    { member_id: "a", app: "google", ai_off: ["gemini", 7, null] },   // 모르는 제공자
    { member_id: "a", app: "notion", ai_off: ["chatgpt"] },           // 그 제공자의 길이 없는 앱
    { member_id: "a", app: "github", ai_off: ["claude"] },            // ai 길이 없는 앱
    { member_id: "a", app: "notion", ai_off: [] },
    { member_id: "a", app: "notion", ai_off: null },
  ]), []);
});

t("O3 색인 — 단위의 앱 키로도, 커넥터 이름으로도 맞는다 · 다른 앱 · 다른 사람 · 다른 제공자는 안 맞는다", () => {
  const idx = aiOffIndex(aiOffPairs([{ member_id: "a", app: "google", ai_off: ["claude"] }]));
  assert.deepEqual(aiOffProvidersFor(idx, "a", { app: "gmail", connector: null }), ["claude"], "단위의 앱 키");
  assert.deepEqual(aiOffProvidersFor(idx, "a", { app: "gmail", connector: "Gmail" }), ["claude"]);
  assert.deepEqual(aiOffProvidersFor(idx, "a", { app: "mail-x", connector: " gmail " }), ["claude"], "★ 앱 키가 달라도 커넥터 이름이 같으면 그 사람이 끈 것이다");
  assert.deepEqual(aiOffProvidersFor(idx, "a", { app: "slack", connector: "Slack" }), [], "다른 앱");
  assert.deepEqual(aiOffProvidersFor(idx, "a", { app: "gdrive", connector: "Google Drive" }), [], "구글 드라이브는 지메일 길이 아니다");
  assert.deepEqual(aiOffProvidersFor(idx, "b", { app: "gmail", connector: "Gmail" }), [], "다른 사람");
  assert.equal(aiOffHas(idx, "a", "claude", "gmail"), true);
  assert.equal(aiOffHas(idx, "a", "chatgpt", "gmail"), false, "★ Claude 만 껐다 — ChatGPT 길은 켜져 있다");
  assert.equal(aiOffHas(idx, "a", "claude", "slack"), false);
});

t("O4 색인이 비면 어느 단위에도 끈 제공자가 없다", () => {
  assert.deepEqual(aiOffProvidersFor(aiOffIndex([]), "a", { app: "gmail", connector: "Gmail" }), []);
});

t("O5 두 제공자를 다 끈 사람 — 제공자 순서대로(claude 먼저)", () => {
  const idx = aiOffIndex(aiOffPairs([{ member_id: "a", app: "google", ai_off: ["chatgpt", "claude"] }]));
  assert.deepEqual(aiOffProvidersFor(idx, "a", { app: "gmail" }), ["claude", "chatgpt"]);
});

t("O6 SQL 조각 — 표의 모든 (앱, 제공자, 단위 앱)을 싣고 부르는 쪽의 식을 그대로 꽂는다", () => {
  const sql = aiOffExistsSql("p.member_id", "u.app", "$5").replace(/\s+/g, " ");
  for (const [app, by] of Object.entries(AI_ROUTE_APPS)) for (const [prov, unit] of Object.entries(by)) assert.ok(sql.includes(`('${app}','${prov}','${unit}')`), `${app}/${prov}`);
  assert.match(sql, /^EXISTS \(SELECT 1 FROM member_connect_pref cp JOIN \(VALUES /);
  assert.ok(sql.includes("cp.member_id = p.member_id") && sql.includes("ar.provider = $5::text") && sql.includes("ar.unit_app = u.app"));
  assert.ok(sql.includes("cp.ai_off @> ARRAY[ar.provider]"), "끈 제공자 칸을 본다");
});

t("O7 거절 말 — 무엇을 껐는지 사람 말로 · 대신 켜지 말라 · 켜는 도구 이름", () => {
  const m = aiOffRunMessage("gmail", "claude");
  assert.ok(m.includes("Claude") && m.includes("Gmail") && m.includes("꺼 두었습니다"));
  assert.ok(m.includes("대신 켜지 말고") && m.includes("me_connect_route_set"));
  assert.ok(aiOffRunMessage("gmail", "chatgpt").includes("ChatGPT"));
});

console.log(`connect-ai-off: ${pass} passed`);
