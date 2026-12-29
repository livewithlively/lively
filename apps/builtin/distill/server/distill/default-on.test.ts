import { coreModule } from "../core.test.js";
import test from "node:test";
import assert from "node:assert/strict";
import { importDraft, NO_IMPORT_DRAFT } from "./import-presets.js";
import { mailLaneForRun } from "../jobs/distill.js";
import type { DistillerRow } from "./distiller.js";
import { sourceKindOf } from "../core.js";

const { connectors } = await coreModule<typeof import("../../../../../src/connectors/index.js")>("connectors/index.js");
const { collectorDefaultVisibility } = await coreModule<typeof import("../../../../../src/org/collect/unit-plan.js")>("org/collect/unit-plan.js");

test("가져오기 앱의 실제 저장 종류와 기본 증류기 범위가 맞는다", () => {
  for (const app of ["slack", "gmail", "outlook", "gdrive", "onedrive", "dropbox", "gcalendar", "figma", "zotero", "github", "gitlab", "linear", "database"]) {
    const draft = importDraft(app, "collector");
    assert.ok(draft, app);
    assert.equal(draft.enabled, false);
    assert.ok(Array.isArray(draft.match_kinds) && draft.match_kinds.includes(sourceKindOf(app)), app);
    assert.ok(!draft.match_system || draft.match_system === app);
    assert.ok(draft.criteria_md?.includes("derived_from") && draft.format_md?.includes("출처"), app);
    assert.equal(draft.priority, -10);
  }
  for (const app of ["clickup", "notion", "calendar", "unknown"]) assert.equal(importDraft(app, "collector"), null);
});

test("모든 수집기는 기본 정리 규칙이 있거나 없는 까닭이 적혀 있다", () => {
  for (const app of Object.keys(connectors)) {
    const draft = importDraft(app, "collector");
    assert.notEqual(!!draft, app in NO_IMPORT_DRAFT, `${app}: 규칙을 만들거나 NO_IMPORT_DRAFT 에 까닭을 적는다`);
    //  종류가 «그 밖(other)» 이면 규칙이 이름 모를 자료까지 집거나, 제 자료를 다른 규칙에 빼앗긴다.
    if (draft) assert.ok(sourceKindOf(app) !== "other" && draft.match_kinds!.includes(sourceKindOf(app)), app);
  }
});

test("처음부터 볼 사람이 정해진 앱의 규칙은 그 회차를 돌리는 사람의 눈으로 자료를 고른다", () => {
  for (const app of Object.keys(connectors)) {
    const draft = importDraft(app, "collector");
    if (!draft || collectorDefaultVisibility("folder", app) !== "me" && !["gmail", "outlook", "database"].includes(app)) continue;
    assert.equal(mailLaneForRun({ ...draft, requester: null } as unknown as DistillerRow, "me").requester, "me", `${app}: 공개 자료만 읽어 하나도 정리되지 않는다`);
  }
});

test("대화는 답글까지, 문서는 개별로 판단하고 두 메일함은 별도로 설정한다", () => {
  for (const app of ["slack", "gmail", "outlook", "gdrive"]) {
    const draft = importDraft(app, "collector")!;
    assert.equal(draft.match_system, app);
    assert.equal(draft.thread_aware, app !== "gdrive");
    assert.equal(draft.min_chars, 0);
    assert.equal(draft.exclude_bots, app === "slack");
  }
  for (const app of ["onedrive", "dropbox", "gcalendar"]) assert.equal(importDraft(app, "collector")!.thread_aware, false, app);
  assert.equal(new Set(["gdrive", "onedrive", "dropbox", "gcalendar"].map((a) => importDraft(a, "collector")!.key)).size, 4);
  assert.notEqual(importDraft("gmail", "collector")!.key, importDraft("outlook", "collector")!.key);
});

test("구성원 수집은 슬랙과 메일 규칙을 재사용하고 노션 자료만 별도로 처리한다", () => {
  for (const app of ["slack", "gmail"]) assert.deepEqual(importDraft(app, "member_ai"), importDraft(app, "collector"));
  const notion = importDraft("notion", "member_ai")!;
  assert.equal(notion.match_system, "notion");
  assert.deepEqual(notion.match_kinds, ["notion_doc"]);
  assert.equal(notion.thread_aware, false);
});

test("세 이슈 앱은 하나를 공유하며 취소·닫힘·해결과 실제 반영을 구분한다", () => {
  const drafts = ["github", "gitlab", "linear"].map(app => importDraft(app, "collector")!);
  assert.deepEqual(drafts.map(d => d.key), Array(3).fill("issue-threads"));
  assert.match(drafts[0]!.criteria_md!, /취소.*해결/);
  assert.match(importDraft("figma", "collector")!.criteria_md!, /해결 표시/);
  assert.match(importDraft("zotero", "collector")!.criteria_md!, /저자의 결론/);
});
