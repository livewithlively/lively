// 하네스 세션 I/O 어댑터 — 계약 테스트 (#1746). "모든 하네스가 모든 축을 답한다"를 표로 못박는다(harness-registry 원칙).
//  하나라도 빠지면 그 하네스의 세션 화면이 **조용히 반쪽**이 된다(#1475 "한 군데 빠져 조용히 안 감"). 사양: spec §A.
import assert from "node:assert/strict";
import { HARNESSES } from "../catalog.js";
import { HARNESS_IO, harnessIo, chatIoCaps, READABLE_HARNESSES, isChatAction } from "./adapter.js";
import { KNOWN_HARNESSES } from "../../sessions/session-share.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

t("[A1] 카탈로그(catalog.ts HARNESSES)의 모든 하네스에 어댑터가 있다 — 새 하네스를 카탈로그에만 넣으면 여기서 잡힌다", () => {
  for (const h of HARNESSES) assert.ok(harnessIo(h.key), `어댑터 없음: ${h.key}`);
});
// 키트 레지스트리(kit/hooks/harness-registry.mjs, 런타임 의존 0)의 목록과도 같은 우주를 본다 — 배포물 경계 때문에 dynamic import.
const reg = await import(new URL("../../../kit/hooks/harness-registry.mjs", import.meta.url).href) as { HARNESS_IDS: string[] };
t("[A2] 키트 레지스트리(HARNESS_IDS)의 모든 하네스에도 어댑터가 있다", () => {
  assert.ok(reg.HARNESS_IDS.length >= 5, "레지스트리가 비었다(배선 확인)");
  for (const id of reg.HARNESS_IDS) assert.ok(harnessIo(id), `어댑터 없음: ${id}`);
});
t("[A3] 모든 어댑터가 모든 축을 답한다(null 도 답이다 — undefined 는 '빠뜨림')", () => {
  for (const a of HARNESS_IO) {
    assert.equal(typeof a.key, "string"); assert.equal(typeof a.label, "string");
    assert.equal(typeof a.roots, "function", `${a.key}.roots`);
    assert.ok(a.filePattern instanceof RegExp, `${a.key}.filePattern`);
    assert.ok("pathFor" in a && (a.pathFor === null || typeof a.pathFor === "function"), `${a.key}.pathFor`);
    assert.ok("parse" in a && (a.parse === null || typeof a.parse === "function"), `${a.key}.parse`);
    assert.ok("answer" in a && (a.answer === null || typeof a.answer === "function"), `${a.key}.answer`);
    //  #4135 — 화면 사실 축. 하나라도 빠지면 그 하네스의 웹 터미널이 **클로드 기준으로** 움직인다(조용한 반쪽).
    assert.equal(typeof a.term, "object", `${a.key}.term`);
    for (const f of ["appMouse", "choiceNeedsEnter", "pastePlaceholder", "copyBridge", "pasteBurst", "permModes"] as const) assert.equal(typeof a.term[f], "boolean", `${a.key}.term.${f}`);
    assert.ok(a.term.startDialogRe === null || a.term.startDialogRe instanceof RegExp, `${a.key}.term.startDialogRe`);
    assert.ok(Array.isArray(a.roots(["/home/x"], "yoon")), `${a.key}.roots 는 배열`);
    //  #6302 — 대화 폴더의 형제 축. 빠뜨리면 사슬이 그 하네스의 폴더를 어떻게 읽을지 모른다(종전엔 claude 규칙을 모두에게 댔다).
    assert.ok("siblings" in a && (a.siblings === null || (typeof a.siblings.idOf === "function" && typeof a.siblings.perCwd === "boolean")), `${a.key}.siblings`);
  }
});

t("[A3b] #6302 대화 폴더의 형제 — 작업 폴더의 칸인 claude 만 형제를 이 세션의 것으로 본다 · codex 는 날짜 칸이라 이름만 읽는다", () => {
  const id = "01a2752c-fc1f-7cf1-8e91-3c4afcf1f1e0";
  assert.equal(harnessIo("claude")!.siblings?.perCwd, true);
  assert.equal(harnessIo("claude")!.siblings?.idOf(`${id}.jsonl`), id);
  assert.equal(harnessIo("codex")!.siblings?.perCwd, false, "codex 날짜 칸엔 그날 그 홈의 모든 대화가 있다");
  assert.equal(harnessIo("codex")!.siblings?.idOf(`rollout-2026-12-15T00-30-12-${id}.jsonl`), id, "실측 이름 꼴");
  assert.equal(harnessIo("codex")!.siblings?.idOf(`${id}.jsonl`), null, "rollout 이름이 아니면 모른다");
  assert.equal(harnessIo("codex")!.siblings?.idOf(`rollout-2026-12-15-${id}.jsonl`), null, "시각 칸이 없으면 모른다");
  for (const k of ["grok", "antigravity", "cursor", "opencode", "shell"]) assert.equal(harnessIo(k)!.siblings, null, `${k} — 대화마다 폴더가 따로거나 미실측`);
});
//  cursor(#4927) 는 실파일이 아니라 번들 작성기 코드로 형식을 확인한 파서다(harness-io/cursor.ts 머리말) — 승인 UI 는 없다.
t("[A4] 파서 — claude·antigravity·codex·grok·cursor 는 읽고, opencode·shell 은 아직 못 읽는다(있는 척 안 한다)", () => {
  assert.deepEqual([...READABLE_HARNESSES].sort(), ["antigravity", "claude", "codex", "cursor", "grok"]);
  assert.deepEqual(chatIoCaps("cursor"), { read: true, answer: false });
  assert.deepEqual(chatIoCaps("claude"), { read: true, answer: true });
  assert.deepEqual(chatIoCaps("grok"), { read: true, answer: false });      // 승인 UI 미실측 → 화면이 버튼을 안 그린다
  assert.deepEqual(chatIoCaps("antigravity"), { read: true, answer: false });
  //  #4135 — 승인 UI 를 실측했다(2026-09-24, codex 0.153.4 `--ask-for-approval on-request`): 커서가 «1. Yes, proceed»
  //   에 놓인 채 뜨고 꼬리가 "Press enter to confirm or esc to cancel" 이다 → Enter=승인·Esc=거부. 그래서 화면이 버튼을 그린다.
  assert.deepEqual(chatIoCaps("codex"), { read: true, answer: true });
  assert.deepEqual(chatIoCaps("opencode"), { read: false, answer: false });
  assert.deepEqual(chatIoCaps("shell"), { read: false, answer: false });
});
t("[A5] 모르는 하네스는 claude 로 추측하지 않는다 — read/answer 둘 다 false, 어댑터 null", () => {
  assert.deepEqual(chatIoCaps(undefined), { read: false, answer: false });
  assert.deepEqual(chatIoCaps("nope"), { read: false, answer: false });
  assert.equal(harnessIo("nope"), null); assert.equal(harnessIo(""), null);
  assert.ok(harnessIo("CLAUDE"), "대소문자는 무시(키는 소문자 규약)");
});
t("[A6] claude 승인 키 — approve=Enter · deny/interrupt=Escape (Claude Code 대화상자 실측)", () => {
  const c = harnessIo("claude")!;
  assert.equal(c.answer!("approve"), "Enter"); assert.equal(c.answer!("deny"), "Escape"); assert.equal(c.answer!("interrupt"), "Escape");
  assert.equal(harnessIo("grok")!.answer, null); assert.equal(harnessIo("antigravity")!.answer, null);
});
t("[A7] 규약 경로(pathFor) — claude·grok·antigravity 는 (cwd, convId)로 만들 수 있다 · 잡 id 는 null", () => {
  assert.equal(harnessIo("claude")!.pathFor!("/r", { cwd: "/Users/a/.x/w", convId: "u-1" }), "/r/-Users-a--x-w/u-1.jsonl");
  assert.equal(harnessIo("grok")!.pathFor!("/r", { cwd: "/Users/a/w", convId: "019f" }), "/r/%2FUsers%2Fa%2Fw/019f/updates.jsonl");
  assert.equal(harnessIo("antigravity")!.pathFor!("/r", { cwd: "/w", convId: "abcd" }), "/r/abcd/.system_generated/logs/transcript_full.jsonl");
  assert.equal(harnessIo("claude")!.pathFor!("/r", { cwd: "/w", convId: "../etc" }), null);
  assert.equal(harnessIo("grok")!.pathFor!("/r", { cwd: "/w", convId: "a/b" }), null);
  assert.equal(harnessIo("antigravity")!.pathFor!("/r", { cwd: "", convId: "" }), null);
  assert.equal(harnessIo("codex")!.pathFor, null, "codex 는 파일 이름에 시각이 들어 규약으로 못 만든다");
});
t("[A8] 세션 공유(중앙 캡처) 선택지는 '읽을 수 있는 하네스'에서 파생된다 + codex(종전 선택지) 유지 · opencode 는 밖", () => {
  for (const k of READABLE_HARNESSES) assert.ok(KNOWN_HARNESSES.includes(k), `KNOWN_HARNESSES 에 ${k} 없음`);
  assert.ok(KNOWN_HARNESSES.includes("codex"));
  assert.ok(!KNOWN_HARNESSES.includes("opencode"), "파서 없는 opencode 는 선택지 밖('못 지킬 켜기' 금지)");
});
t("[A9] 동작 어휘 — approve|deny|interrupt 만", () => {
  assert.equal(isChatAction("approve"), true); assert.equal(isChatAction("deny"), true); assert.equal(isChatAction("interrupt"), true);
  assert.equal(isChatAction("Enter"), false); assert.equal(isChatAction(""), false); assert.equal(isChatAction(undefined), false);
});

console.log(`harness-io/adapter: ${pass} passed`);
