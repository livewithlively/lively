// «멤버 토큰 수집기 토글» 순수 규칙 잠금(#2247). DB·네트워크 불요.
//   실행: npm run build && node dist/capabilities/member-collect.test.js
//  겨누는 고장: ① 자격 없이 켜져 «켜짐인데 0건» ② 범위 없이 켜져 크론이 매 주기 실패 ③ 끄기가 자격 유무에 막힘.
import assert from "node:assert/strict";
import { memberCollectPlan, scopeSatisfied, normalizeScopeInput, memberInstanceKey, findMemberCollector, unitManagedOnSave } from "./member-collect.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

t("끄기는 자격·범위와 무관하게 늘 된다(전임자가 나간 수집기도 끌 수 있어야 한다)", () => {
  assert.equal(memberCollectPlan({ enabled: false, meConnected: false, scopeOk: false }), "disable");
});
t("자격이 없으면 needs_connect — 범위가 있어도 켜지 않는다", () => {
  assert.equal(memberCollectPlan({ enabled: true, meConnected: false, scopeOk: true }), "needs_connect");
});
t("자격은 있는데 범위가 비면 needs_scope — 켜지 않는다(크론 실패 로그 방지)", () => {
  assert.equal(memberCollectPlan({ enabled: true, meConnected: true, scopeOk: false }), "needs_scope");
});
t("둘 다 있으면 enable", () => {
  assert.equal(memberCollectPlan({ enabled: true, meConnected: true, scopeOk: true }), "enable");
});
t("scopeSatisfied — 범위 요구가 없으면 늘 참, 있으면 키 중 하나라도 차야 참(공백은 빈 것)", () => {
  assert.equal(scopeSatisfied({}, {}), true);
  assert.equal(scopeSatisfied({ requireScope: true, scopeKeys: ["file_keys", "team_ids"] }, {}), false);
  assert.equal(scopeSatisfied({ requireScope: true, scopeKeys: ["file_keys", "team_ids"] }, { file_keys: "   " }), false);
  assert.equal(scopeSatisfied({ requireScope: true, scopeKeys: ["file_keys", "team_ids"] }, { team_ids: "123" }), true);
});
t("normalizeScopeInput — 표에 있는 키만, 배열은 줄바꿈으로 합친다(폴더 경로에는 공백이 들어간다), 모르는 키는 버린다", () => {
  const r = normalizeScopeInput({ scopeKeys: ["file_keys", "team_ids"] }, { file_keys: ["https://figma.com/file/a", " https://figma.com/file/b "], team_ids: " 9 ", token_source: "member:evil" });
  assert.deepEqual(r, { file_keys: "https://figma.com/file/a\nhttps://figma.com/file/b", team_ids: "9" });
  assert.deepEqual(normalizeScopeInput({ scopeKeys: ["x"] }, "nope"), {});
});
t("memberInstanceKey — 사람마다 하나인 앱은 사람마다 다른 커서 자리, 아니면 하나(종전 그대로)", () => {
  assert.equal(memberInstanceKey({ instance: "lively-member", perMember: true }, "kim"), "lively-member:kim");
  assert.notEqual(memberInstanceKey({ instance: "lively-member", perMember: true }, "kim"), memberInstanceKey({ instance: "lively-member", perMember: true }, "lee"));
  assert.equal(memberInstanceKey({ instance: "lively-member" }, "kim"), "lively-member", "워크스페이스에 하나인 앱의 커서를 옮기면 전량 재수집이 난다");
});
// ── (#5999) 수집기는 인증 하나에 하나 — 구성원마다 제 수집기를 찾는다 ──
const col = (instance_key: string, token_source: string, preset_key = "github") => ({ preset_key, instance_key, config: { token_source } });
t("findMemberCollector — 그 사람 전용 키의 수집기를 찾는다 · 남의 것은 내 것이 아니다", () => {
  const all = [col("lively-member:kim", "member:kim"), col("lively-member:lee", "member:lee")];
  assert.equal(findMemberCollector(all, "github", "lively-member", "lee")?.instance_key, "lively-member:lee");
  assert.equal(findMemberCollector(all, "github", "lively-member", "park"), undefined);
});
t("findMemberCollector — 옛 단일 수집기는 지금 주인의 것이다(읽은 위치를 잇는다) · 다른 사람이 켜면 갈아끼우지 않고 따로 생긴다", () => {
  const all = [col("lively-member", "member:kim")];
  assert.equal(findMemberCollector(all, "github", "lively-member", "kim")?.instance_key, "lively-member");
  assert.equal(findMemberCollector(all, "github", "lively-member", "lee"), undefined, "남의 옛 수집기를 내 것으로 잡으면 켤 때 그 사람 수집이 내 연결로 바뀐다");
});
t("findMemberCollector — 주인 없는 옛 단일 수집기(붙여 넣은 토큰)는 누구의 것도 아니다 · 다른 프리셋·다른 묶음은 안 섞인다", () => {
  const all = [col("lively-member", ""), col("lively-member:kim", "member:kim", "gitlab"), col("lively-memberX:kim", "member:kim")];
  assert.equal(findMemberCollector(all, "github", "lively-member", "kim"), undefined);
});
t("unitManagedOnSave — 새로 만드는 수집기만 단위 관리로 · 이미 돌던 수집기는 다시 켜도 종전 방식 그대로(표시를 건드리지 않는다)", () => {
  assert.deepEqual(unitManagedOnSave(undefined), { unit_managed: true });
  assert.deepEqual(unitManagedOnSave({ id: 7 }), {}, "기존 워크스페이스의 수집기가 다시 켜기만으로 새 방식으로 넘어가면 수집 범위·공개범위가 바뀐다");
  assert.deepEqual(unitManagedOnSave(undefined, false), {}, "단위 관리 대상이 아닌 앱(ClickUp · Zotero)은 새로 만들어도 아니다");
});
t("findMemberCollector — 연결이 비워진 내 전용 수집기도 내 것이다(다시 켜면 그 수집기를 잇는다)", () => {
  const all = [col("lively-member:kim", "")];
  assert.equal(findMemberCollector(all, "github", "lively-member", "kim")?.instance_key, "lively-member:kim");
});
console.log(`\n${pass} passed`);
