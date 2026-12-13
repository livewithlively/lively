// #6174 후속 — 라이블리가 오래 안 본 세션에 넣는 확인 글(«[라이블리 자동 확인] …»)은 사람이 한 말이 아니다.
//  종전엔 그 글이 세션 주인의 말처럼 섰다: 대화창의 말풍선 · 세션 줄의 «내가 마지막으로 한 말» · 질문 목록 · 대화 검색 색인.
//  사양: 머리말로 시작하는 글은 그 네 자리에서 사람 말로 세지 않는다. 대화창은 통째로 숨기지 않고 구분선으로 세운다(답만 덩그러니 서지 않게).
//  틀리면 티가 크다:
//   🔴 사람 말로 세면 — 사람이 하지 않은 말이 그 사람의 말로 남고, 대화 검색이 그 글을 «내가 한 말» 로 찾아 준다.
//   🔴 사람이 친 비슷한 글까지 거르면 — 진짜 질문이 목록 · 검색에서 사라진다.
//  잣대가 여러 벌이다(서버 · 화면 · 키트가 서로를 가져오지 못한다) — 이 시험이 모두를 서버의 실제 확인 글에 대조한다
//   (질문 목록 · 대화 검색 · 세션 제목 · 세션 줄 · 대화창/발자취 · 조직 훅 두 사본).
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { STALE_REMINDER_HEAD, STALE_REMINDER_TEXT } from "./session-stop-rule.js";
import { INJECTED_RE, renderTranscript } from "../terminal/terminal-transcript.js";
import { extractConvMessages } from "../v6/conv-search.js";
import { firstUserPromptTitle } from "../v6/session-log-store.js";
import type { ChatLine } from "../terminal/harness-io/chat-line.js";

const src = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
/** 화면 소스에서 `export const <이름> = /…/;` 의 정규식을 그대로 꺼낸다(화면 모듈은 서버 시험이 가져올 수 없다). */
function webRegex(file: string, name: string): RegExp {
  const m = new RegExp(`export const ${name} = /(.+)/;`).exec(src(file));
  assert.ok(m, `${file} 에 ${name} 이 있다`);
  return new RegExp(m![1]);
}
const ASK = webRegex("web/lib/ask-text.ts", "INJECTED_RE");
const TRAIL = webRegex("web/session-trail.ts", "AUTO_CHECK_RE");
//  키트 훅의 판정(사람 말에 반응하는 조직 훅이 보는 값) — 키트 · 플러그인 두 사본. 러너가 쓰는 함수 그대로 부른다.
const hookRuler = async (rel: string): Promise<RegExp> => {
  const m = await import(new URL(`../../${rel}`, import.meta.url).href) as { isInjectedPrompt: (p: string) => boolean };
  return { test: (t: string) => m.isInjectedPrompt(t) } as unknown as RegExp;
};
const RULERS: Array<[string, RegExp]> = [["서버 질문 목록 · 대화 검색", INJECTED_RE], ["세션 줄 둘째 줄", ASK], ["대화창 · 발자취", TRAIL],
  ["조직 훅(키트)", await hookRuler("kit/hooks/prompt-origin.mjs")], ["조직 훅(플러그인)", await hookRuler("plugins/lively/hooks/prompt-origin.mjs")]];

test("C1 확인 글 전문은 모든 잣대에서 사람 말이 아니다 — 서버가 실제로 넣는 글로 잰다", () => {
  assert.ok(STALE_REMINDER_TEXT.startsWith(STALE_REMINDER_HEAD + " "), "배선 — 확인 글이 머리말로 시작한다");
  for (const [where, re] of RULERS) assert.equal(re.test(STALE_REMINDER_TEXT), true, where);
});
test("C2 앞에 빈 줄 · 공백이 붙어도 같다(터미널에 붙여 넣으며 생긴다)", () => {
  for (const [where, re] of RULERS) assert.equal(re.test(`\n  ${STALE_REMINDER_TEXT}`), true, where);
});
test("C3 사람이 친 비슷한 글은 사람 말이다 — 머리말이 없거나 · 글 중간에 있다", () => {
  const human = ["라이블리 자동 확인이 뭐야?", `아까 온 글 ${STALE_REMINDER_HEAD} 이거 뭐야`, "[라이블리] 자동 확인 꺼 줘", "[자동 확인] 이건 내가 쓴 말"];
  for (const t of human) for (const [where, re] of RULERS) assert.equal(re.test(t), false, `${where} — ${t}`);
});
test("C4 질문 목록 — 확인 글은 사람 질문으로 서지 않고 · 앞뒤의 사람 질문은 그대로 선다", () => {
  const line = (o: unknown) => JSON.stringify(o);
  const jsonl = [
    line({ type: "user", timestamp: "2026-12-13T00:00:00Z", message: { role: "user", content: "배포 상태 알려 줘" } }),
    line({ type: "assistant", timestamp: "2026-12-13T00:00:05Z", message: { role: "assistant", content: [{ type: "text", text: "배포는 끝났습니다" }] } }),
    line({ type: "user", timestamp: "2026-12-14T00:00:00Z", message: { role: "user", content: STALE_REMINDER_TEXT } }),
    line({ type: "assistant", timestamp: "2026-12-14T00:00:05Z", message: { role: "assistant", content: [{ type: "text", text: "없음" }] } }),
    line({ type: "user", timestamp: "2026-12-14T01:00:00Z", message: { role: "user", content: "그럼 다음 일 하자" } }),
  ].join("\n");
  const users = renderTranscript(jsonl).filter((x) => x.role === "user").map((x) => x.text);
  assert.deepEqual(users, ["배포 상태 알려 줘", "그럼 다음 일 하자"]);
});
test("C5 대화 검색 색인 — 확인 글이 사람 말로 들어가지 않는다", () => {
  const lines: ChatLine[] = [
    { type: "user", timestamp: "2026-12-13T00:00:00Z", message: { role: "user", content: "배포 상태 알려 줘" } },
    { type: "user", timestamp: "2026-12-14T00:00:00Z", message: { role: "user", content: [{ type: "text", text: STALE_REMINDER_TEXT }] } },
  ];
  const said = extractConvMessages(lines).filter((m) => m.role === "user").map((m) => m.text);
  assert.deepEqual(said, ["배포 상태 알려 줘"]);
});
test("C6 발자취 · 되감기 배선 — 사람 말 판정(notHumanSay)이 확인 글 잣대를 지난다", () => {
  //  대화창(말풍선 대신 구분선 · 두 길)은 실제 화면을 띄워 잰다 — scripts/chat-auto-check-runtime.test.mjs. 발자취는 그 시험이 보지 않는다.
  const code = (s: string) => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  assert.match(code(src("web/session-trail.ts")), /export const notHumanSay = [^\n]*AUTO_CHECK_RE\.test\(t\)/);
});
test("C7 세션 제목 — 확인 글이 첫 사람 말 자리에 와도 제목이 되지 않는다(압축 뒤 새 대화 파일)", () => {
  const line = (o: unknown) => JSON.stringify(o);
  const cont = line({ type: "user", message: { role: "user", content: "This session is being continued from a previous conversation…" } });
  const remind = line({ type: "user", message: { role: "user", content: STALE_REMINDER_TEXT } });
  const said = line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "없음" }] } });
  const human = line({ type: "user", message: { role: "user", content: "배포 상태 알려 줘" } });
  assert.equal(firstUserPromptTitle([cont, remind, said, human].join("\n")), "배포 상태 알려 줘");
  assert.equal(firstUserPromptTitle([remind, said].join("\n")), null, "확인 글뿐이면 제목이 없다(uuid 로 남는다)");
  assert.equal(firstUserPromptTitle(line({ type: "user", message: { role: "user", content: "[라이블리 자동 확인] 이 뭐야?" } }).replace("[라이블리", "아까 [라이블리")),
    "아까 [라이블리 자동 확인] 이 뭐야?", "사람이 그 낱말을 쓴 말은 제목이 된다");
});
