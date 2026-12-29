// 보는 사람이 없는 일이 계정 때문에 멈췄을 때 누구에게 무엇을 알리나(#6745).
//  이게 틀리면: 정기 업무가 며칠을 멈춰 있어도 아무도 모른다 · 고칠 수 없는 사람에게 간다 · 남의 계정 주인이 누구인지 드러난다.
import assert from "node:assert/strict";
import { stopNotices, tellStopped, type StopNotice, type StoppedWork } from "./stopped.js";

let n = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}\n${(e as Error).stack}`); process.exitCode = 1; } };
const FIX = "이 에이전트에 계정을 할당하거나, 관리자가 워크스페이스 계정을 등록하면 돌 수 있어요.";
const w = (o: Partial<StoppedWork> = {}): StoppedWork => ({ of: { kind: "agent", key: "raon", name: "라온" }, title: "아침 요약", code: "no_account", message: "쓸 수 있는 AI 계정이 없어요.", fix: FIX, asker: null, sponsor: "boss", expired: [], ...o });
const LOGIN = { code: "login_required", message: "AI 계정의 로그인이 풀렸어요." }, PLAN = { code: "login_required", message: "AI 계정의 구독을 쓸 수 없어요." }, out = (...ids: string[]) => ids.map((member) => ({ member, why: "login" as const })), noPlan = (member: string) => ({ member, why: "plan" as const }), who = (x: StoppedWork): string[] => stopNotices(x).map((a) => a.memberId);

await t("1 ★ 책임자에게 무엇이 왜 멈췄고 무엇을 하면 되는지 알린다 — 누르면 그 에이전트의 계정 설정이다", () => {
  assert.deepEqual(stopNotices(w()), [{ memberId: "boss", title: "라온의 정기 업무가 멈췄어요", body: `«아침 요약» 업무를 하지 못했어요. 쓸 수 있는 AI 계정이 없어요. ${FIX}`, href: "#/agents/raon?tab=settings", dedupe_key: "ai-account-stop:agent:raon:no_account" }]);
});
await t("2 부탁한 사람이 있으면 책임자가 아니라 그 사람에게 — 고칠 것은 그 사람의 AI 계정이다", () => { const [a, ...rest] = stopNotices(w({ asker: "kim" })); assert.deepEqual([a!.memberId, a!.href, rest.length], ["kim", "#/me/ai", 0]); });
await t("3 ★ 로그인이 풀린 계정의 주인에게도 알린다 — 다른 사람에게 가는 글에 주인이 누구인지 싣지 않는다", () => {
  const got = stopNotices(w({ ...LOGIN, expired: out("owner-1", "owner-2", "owner-1") })); assert.deepEqual(got.map((x) => x.memberId), ["boss", "owner-1", "owner-2"]); assert.doesNotMatch(JSON.stringify({ ...got[0], memberId: "" }), /owner/);
  assert.deepEqual([got[1]!.title, got[1]!.body, got[1]!.href], ["내 AI 계정의 로그인이 풀렸어요", "내 계정으로 하던 라온의 업무가 멈췄어요. 환경설정의 AI 계정에서 다시 로그인해 주세요.", "#/me/ai"]);
});
await t("4 ★ 받을 사람이 곧 그 주인이면 한 번만 — 다시 로그인하라고 말한다", () => { const got = stopNotices(w({ ...LOGIN, expired: out("boss") })); assert.equal(got.length, 1); assert.match(got[0]!.body, /AI 계정의 로그인이 풀렸어요\. 환경설정의 AI 계정에서 다시 로그인해 주세요\.$/); assert.equal(got[0]!.href, "#/me/ai"); });
await t("5 한도가 찼으면 풀리는 대로 다시 돈다고 말한다 · 할 일이 있으면 그것을 말한다", () => { assert.match(stopNotices(w({ code: "limit_reached", message: "쓸 수 있는 AI 계정의 한도가 찼어요.", fix: null }))[0]!.body, /한도가 풀리면 다음 차례부터 다시 돌아요\.$/); assert.ok(stopNotices(w({ code: "limit_reached", fix: FIX }))[0]!.body.endsWith(FIX)); });
await t("6 잠깐 확인하지 못한 것과 계정 탓이 아닌 것은 알리지 않는다 · 알릴 사람이 없으면 보내지 않는다", () => { for (const code of ["unknown", "timeout", "executor_lost", "ready"]) assert.deepEqual(who(w({ code, expired: out("x") })), [], code); assert.deepEqual(who(w({ sponsor: null })), []); });
await t("7 앱이 스스로 돌리는 일도 같다 — 앱의 책임자에게", () => { const [a, b] = stopNotices(w({ ...LOGIN, of: { kind: "app", key: "crm", name: "고객 관리" }, title: null, fix: "관리자가 워크스페이스 계정을 등록하면 돌 수 있어요.", expired: out("o") })); assert.deepEqual([a!.title, a!.body, a!.href, b!.body], ["고객 관리 앱의 AI 실행이 멈췄어요", "AI 계정의 로그인이 풀렸어요. 관리자가 워크스페이스 계정을 등록하면 돌 수 있어요.", "#/me/ai?for=work", "내 계정으로 하던 고객 관리 앱의 일이 멈췄어요. 환경설정의 AI 계정에서 다시 로그인해 주세요."]); });
await t("8 한 사람에게 못 알려도 나머지에게는 알리고, 던지지 않는다", async () => { const got: StopNotice[] = []; await tellStopped(w({ ...LOGIN, expired: out("o") }), async (x) => { if (x.memberId === "boss") throw new Error("막힘"); got.push(x); return { ok: true }; }); assert.deepEqual(got.map((x) => x.memberId), ["o"]); });
await t("9 ★ 구독을 쓸 수 없는 계정의 주인에게는 구독부터 확인하라고 한다 — 다시 로그인하는 것만으로는 풀리지 않는다. 로그인이 풀린 알림과 서로 막지 않는다(#6830)", () => {
  const [, a, b] = stopNotices(w({ ...PLAN, expired: [noPlan("a"), ...out("b")] }));
  assert.deepEqual([a!.memberId, a!.title, a!.href], ["a", "내 AI 계정의 구독을 쓸 수 없어요", "#/me/ai"]); assert.match(a!.body, /구독이 끝났거나 결제가 밀렸는지.*고친 뒤에는 .*다시 로그인.*다른 계정으로 로그인/);
  assert.equal(b!.title, "내 AI 계정의 로그인이 풀렸어요"); assert.notEqual(a!.dedupe_key, b!.dedupe_key);
  const own = stopNotices(w({ ...PLAN, expired: [noPlan("boss")] })); assert.equal(own.length, 1); assert.match(own[0]!.body, /구독을 쓸 수 없어요\. 구독이 끝났거나 결제가 밀렸는지.*고친 뒤에는/);
});
console.log(`\n${n} 통과`);
