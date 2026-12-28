// 붙여 넣은 토큰의 확인 결과가 «연결됨» 을 정하는 규칙(#6921). DB · 네트워크 불요.
//   실행: npm run build && node dist/org/credentials/token-check.test.js
//  겨누는 고장(2026-12-28): 앱이 방금 거절한 토큰도 «저장돼 있다» 는 이유로 «연결됨» 이었고, 온보딩이 다음 앱으로 넘어갔다.
import assert from "node:assert/strict";
import { TOKEN_CHECK_KEY, blocksLink, checkDue, firstCheck, isCheckedToken, nextCheck, standingOf, tokenCheckOf, withoutTokenCheck, type TokenCheckState } from "./token-check.js";
import { memberCollectProbe, routeFactsOf, CONNECT_APPS } from "../../capabilities/connect-status.js";
import { decideRoutes } from "../connect-routes.js";
import type { Capability } from "../../capabilities/types.js";
import type { LivelyUser } from "../../context.js";

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };
const NOW = new Date("2026-12-28T00:00:00Z");
const row = (state: TokenCheckState | null, o: Record<string, unknown> = {}) =>
  ({ kind: "figma_token", has_secret: true, meta: state ? { [TOKEN_CHECK_KEY]: { state, at: NOW.toISOString(), message: state } } : {}, ...o });

await t("새 토큰 — 받아들이면 ok · 거절하면 rejected · 못 물어봤으면 unchecked", () => {
  assert.equal(firstCheck({ ok: true, token: "accepted", message: "" }, NOW).state, "ok");
  assert.equal(firstCheck({ ok: false, token: "rejected", message: "" }, NOW).state, "rejected");
  assert.equal(firstCheck({ ok: null, message: "" }, NOW).state, "unchecked");
  assert.equal(firstCheck({ ok: false, token: "accepted", message: "" }, NOW).state, "ok", "범위만 빠진 살아 있는 토큰을 거절로 적으면 쓰던 연결이 끊긴다");
});
await t("★ 다시 물었는데 닿지 못하면 앞의 판정을 바꾸지 않는다 — 때만 새로 적는다", () => {
  const later = new Date(NOW.getTime() + 1000);
  for (const state of ["ok", "rejected", "unchecked", "untested"] as const) {
    const prev = { state, at: NOW.toISOString(), message: "앞" };
    assert.deepEqual(nextCheck(prev, { ok: null, message: "못 물어봄" }, later), { ...prev, at: later.toISOString() }, state);
  }
  assert.equal(nextCheck(null, { ok: null, message: "" }, later).state, "untested", "기록이 없던 토큰은 이미 쓰던 연결이다");
  assert.equal(nextCheck({ state: "ok", at: "", message: "" }, { ok: false, token: "rejected", message: "" }, later).state, "rejected");
  assert.equal(nextCheck({ state: "rejected", at: "", message: "" }, { ok: true, token: "accepted", message: "" }, later).state, "ok");
});
await t("연결로 치지 않는 것은 거절 · 미확인뿐 — 기록 없음과 untested 는 종전대로 연결이다", () => {
  const seen = (["ok", "rejected", "unchecked", "untested"] as const).map((state) => blocksLink({ state, at: "", message: "" }));
  assert.deepEqual(seen, [false, true, true, false]);
  assert.equal(blocksLink(null), false);
});
await t("다시 묻는 때 — 기록 없음은 지금 · 미확인은 20초 · 거절은 한 시간 · 통한 것은 하루(경계 포함)", () => {
  const at = NOW.getTime();
  const due = (state: TokenCheckState, ms: number) => checkDue({ state, at: NOW.toISOString(), message: "" }, at + ms);
  assert.equal(checkDue(null, at), true);
  assert.deepEqual([due("unchecked", 19_999), due("unchecked", 20_000)], [false, true]);
  assert.deepEqual([due("rejected", 3_599_999), due("rejected", 3_600_000)], [false, true]);
  assert.deepEqual([due("ok", 86_399_999), due("ok", 86_400_000)], [false, true]);
  assert.equal(checkDue({ state: "ok", at: "엉뚱한 글", message: "" }, at), true);
});
await t("칸이 여럿이면 쓸 수 있는 칸 하나로 연결이다 — 모두 막혔을 때만 까닭을 말하고, 기다리면 풀릴 쪽을 먼저 말한다", () => {
  assert.deepEqual(standingOf([], "figma_token"), { held: false, check: null });
  assert.deepEqual(standingOf([row("rejected", { has_secret: false })], "figma_token"), { held: false, check: null });
  assert.equal(standingOf([row("rejected")], "figma_token").check?.state, "rejected");
  assert.equal(standingOf([row("rejected"), row("ok")], "figma_token").check, null);
  assert.equal(standingOf([row("rejected"), row(null)], "figma_token").check, null);
  assert.equal(standingOf([row("rejected"), row("unchecked")], "figma_token").check?.state, "unchecked");
  assert.deepEqual(standingOf([row("rejected")], "clickup_token"), { held: false, check: null }, "다른 앱의 칸을 세면 안 된다");
});
await t("[GitHub 연결]의 토큰 묶음은 확인 대상이 아니다 — 같은 칸을 쓰지만 만료 갱신은 앱 연결이 맡는다", () => {
  assert.equal(isCheckedToken("github_pat", {}), true);
  assert.equal(isCheckedToken("github_pat", { expires_at: 1 }), false);
  assert.equal(isCheckedToken("github_pat", { token_type: "bearer" }), false);
  for (const kind of ["figma_token", "clickup_token", "zotero_token", "gitlab_pat"]) assert.equal(isCheckedToken(kind), true, kind);
  for (const kind of ["claude_setup_token", "linear_app", "slack_oauth", ""]) assert.equal(isCheckedToken(kind), false, kind);
});
await t("사용자가 보낸 meta 의 확인 칸은 걷어 내고, 모르는 모양은 기록 없음으로 읽는다", () => {
  assert.deepEqual(withoutTokenCheck({ auth_header: "X", [TOKEN_CHECK_KEY]: { state: "ok" } }), { auth_header: "X" });
  for (const bad of [null, undefined, {}, { [TOKEN_CHECK_KEY]: "ok" }, { [TOKEN_CHECK_KEY]: { state: "좋음" } }]) assert.equal(tokenCheckOf(bad as never), null);
});

//  상태 — 앱의 상태 도구 → 사실 → 길. 화면과 AI 가 읽는 값까지 한 번에 본다.
const me = { userId: "me" } as LivelyUser;
const routeOf = async (state: Record<string, unknown>) => {
  const caps = [{ name: "org_figma_collect", handler: async () => state } as unknown as Capability];
  const p = await memberCollectProbe(caps, "figma")(me);
  const spec = CONNECT_APPS.find((a) => a.app === "figma")!;
  const d = decideRoutes(routeFactsOf(spec, p, { managed: false, canRegister: true, canCollect: true } as never));
  return { p, route: d.routes.find((r) => r.kind === "token")! };
};
await t("★ 거절된 토큰은 «연결됨(set_scope)» 이 아니라 reconnect 이고, 왜인지와 할 말이 함께 온다", async () => {
  const { p, route } = await routeOf({ enabled: false, member: null, member_connected: null, me_connected: false, me_token_check: { state: "rejected", message: "토큰이 거부됐어요." } });
  assert.equal(p.me_connected, false);
  assert.deepEqual([route.state, route.token_check, route.token_note], ["reconnect", "rejected", "토큰이 거부됐어요."]);
  assert.equal(p.note, "토큰이 거부됐어요.");
});
await t("★ 아직 확인하지 못한 토큰도 연결됨이 아니다 — 거절과 다른 말로 온다", async () => {
  const { route } = await routeOf({ enabled: false, member: null, member_connected: null, me_connected: false, me_token_check: { state: "unchecked", message: "아직" } });
  assert.deepEqual([route.state, route.token_check], ["reconnect", "unchecked"]);
});
await t("통한 토큰은 종전 그대로 — 토큰 칸이 붙지 않는다", async () => {
  const { route } = await routeOf({ enabled: false, member: null, member_connected: null, me_connected: true, me_token_check: null });
  assert.deepEqual([route.state, route.token_check, route.token_note], ["set_scope", undefined, undefined]);
});
await t("★ 거절된 토큰으로 돌던 내 수집기는 «모으는 중» 이 아니고, 지워졌다가 아니라 거절됐다고 말한다", async () => {
  const { p, route } = await routeOf({ enabled: true, member: "me", member_connected: false, me_connected: false, me_token_check: { state: "rejected", message: "거부" } });
  assert.deepEqual([p.collecting, p.note, route.state], [false, "거부", "reconnect"]);
});
await t("남의 연결로 모으는 중이면 내 토큰이 거절돼도 «모으는 중» 이다", async () => {
  const { p, route } = await routeOf({ enabled: true, member: "other", member_connected: true, me_connected: false, me_token_check: { state: "rejected", message: "거부" } });
  assert.deepEqual([p.collecting, p.note, route.state], [true, null, "collecting"]);
});

console.log(`\n${pass} passed`);
