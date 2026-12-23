// 링크 미리보기 카드 — 어느 링크를 알아보고 · 어느 자리에서 물러나고 · 카드에 무엇이 실리나.
// 실행: npm run build && node --test dist/org/bridge/slack/unfurl-plan.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { answersLinks, cardOf, excerptOf, isLinkShared, linkTargetOf, unfurlPlan, UNFURL_MAX } from "./unfurl-plan.js";
import type { SocketEnvelope } from "./plan.js";

const GW = "https://gw.test";
const BOT = { user_id: "UBOT", bot_id: "BBOT", team_id: "T1" };
const K = `${GW}/ui/#/k/plan-1`;
const env = (event: Record<string, unknown> = {}, o: Record<string, unknown> = {}): SocketEnvelope => ({
  envelope_id: "e", type: "events_api",
  payload: { type: "event_callback", team_id: "T1", event_id: "Ev1", is_ext_shared_channel: false, ...o,
    event: { type: "link_shared", channel: "C1", user: "U1", message_ts: "1.1", source: "conversations_history", links: [{ domain: "gw.test", url: K }], ...event } },
});
const skipOf = (e: SocketEnvelope, places: string[] = []): string | null => { const p = unfurlPlan(e, { places }, BOT, GW); return "skip" in p ? p.skip : null; };

test("화면 주소 → 가리키는 것", () => {
  const cases: Array<[string, unknown]> = [
    [K, { kind: "knowledge", name: "plan-1" }],
    [`${GW}/ui#/k/plan-1`, { kind: "knowledge", name: "plan-1" }],
    [`${GW}/ui/#/k/%EA%B8%B0%ED%83%80-%28a%29?x=1`, { kind: "knowledge", name: "기타-(a)" }],
    [`${GW}/ui/#/projects2/p/12`, { kind: "project", id: 12 }],
    [`${GW}/ui/#/projects2/t/34?tab=a`, { kind: "project", id: 34 }],
    [`${GW}/ui/#/projects2/p/__demo__`, null],
    [`${GW}/ui/#/projects2/l/5`, null],
    [`${GW}/ui/`, null],
    [`${GW}/ui/?lvly_ws=other#/k/plan-1`, null],
    [`${GW}/preview/3/ui/#/k/plan-1`, null],
    ["https://evil.test/ui/#/k/plan-1", null],
    ["https://gw.test.evil.test/ui/#/k/plan-1", null],
    [`${GW}/ui/#/k/%E0%A4%A`, null],
    ["그냥 글", null],
  ];
  for (const [url, want] of cases) assert.deepEqual(linkTargetOf(url, GW), want, url);
});

test("스스로 답하는 다리 — events 에 적었고 넘길 앱이 없다", () => {
  assert.equal(answersLinks({ events: ["link_shared"], app_id: "" }), true);
  assert.equal(answersLinks({ events: ["link_shared"], app_id: "policy" }), false, "앱이 받던 다리는 그대로 앱이 받는다");
  assert.equal(answersLinks({ events: ["*"], app_id: "" }), false);
  assert.equal(isLinkShared(env()), true);
  assert.equal(isLinkShared(env({ type: "message" })), false);
});

test("물러나는 자리 — 다른 회사와 함께 쓰는 채널 · 여부를 모름 · 쓰는 중 · 다른 팀 · 고르지 않은 채널", () => {
  assert.equal(skipOf(env()), null);
  assert.ok(skipOf(env({}, { is_ext_shared_channel: true })));
  assert.ok(skipOf(env({}, { is_ext_shared_channel: undefined })), "말하지 않으면 함께 쓰는 채널로 본다");
  assert.ok(skipOf(env({ channel: "COMPOSER", source: "composer" })));
  assert.ok(skipOf(env({}, { team_id: "T2" })));
  assert.ok(skipOf(env(), ["C9"]));
  assert.equal(skipOf(env(), ["C1"]), null);
  assert.ok(skipOf(env({ links: [{ url: "https://other.test/" }] })));
  assert.ok(skipOf(env({ links: undefined })));
});

test("같은 링크는 한 번 · 상한까지", () => {
  const p = unfurlPlan(env({ links: [K, K, ...Array.from({ length: 9 }, (_, i) => `${K}-${i}`)].map((url) => ({ url })) }), { places: [] }, BOT, GW);
  assert.ok("links" in p);
  assert.equal(p.links.length, UNFURL_MAX);
  assert.equal(new Set(p.links.map((l) => l.url)).size, UNFURL_MAX);
});

test("발췌 — 첫 문단만, 표식 없이", () => {
  assert.equal(excerptOf("---\ntitle: x\n---\n<!-- 주석 -->\n# 제목\n\n> 인용\n\n**결론**은 [문서](https://a.b)와 [[이름|라벨]]이다.\n둘째 줄.\n\n다음 문단"), "결론은 문서와 라벨이다. 둘째 줄.");
  assert.equal(excerptOf("```sql\nselect 1\n```\n| a | b |\n|---|---|\n\n- 첫 항목\n- 둘째"), "첫 항목 둘째");
  assert.equal(excerptOf("# 제목만\n"), "");
  assert.equal([...excerptOf("가".repeat(1000))].length, 280);
  assert.equal(excerptOf("첫 줄\n" + "가".repeat(279) + "\n셋째 줄"), "첫 줄 " + "가".repeat(275) + "…", "상한을 넘으면 뒤 줄을 읽지 않아도 줄임표가 붙는다");
  assert.equal(excerptOf("보이는 글\n\n<!-- 닫지 않은 주석"), "보이는 글");
});

test("발췌 · 제목 — 닫히지 않은 표식이 수십만 자 이어져도 이벤트 루프를 오래 막지 않는다", () => {
  const started = performance.now();
  for (const mark of ["[", "![", "[[", "[a](", "<!-- ", "`", "**"]) {
    const long = mark.repeat(300_000 / mark.length);
    excerptOf(long);
    excerptOf(`${long.slice(0, 3000)}\n`.repeat(100));
    cardOf(K, { title: long, body: "", label: "l" });
  }
  assert.ok(performance.now() - started < 3_000, "표식 수의 제곱으로 느려졌다");
});

test("카드 — 제목의 슬랙 표기는 글자가 되고, 본문의 부르기는 plain_text 에만 실린다", () => {
  const c = cardOf(K, { title: "<!channel> A & B", body: "<!here> 본문", label: "라이블리 지식" }) as { blocks: Array<{ text?: { type: string; text: string } }> };
  assert.equal(c.blocks[0]!.text!.text, `*<${K}|&lt;!channel&gt; A &amp; B>*`);
  assert.deepEqual({ type: c.blocks[1]!.text!.type, text: c.blocks[1]!.text!.text }, { type: "plain_text", text: "<!here> 본문" });
  assert.equal((cardOf(K, { title: "t", body: "", label: "l" }) as { blocks: unknown[] }).blocks.length, 2, "본문이 없으면 발췌 칸도 없다(슬랙은 빈 글을 거절한다)");
  assert.match(JSON.stringify(cardOf(K, { title: " ** ", body: "", label: "라이블리 지식" })), /\|라이블리 지식>/, "빈 제목도 거절당한다 — 이름표로 갈음");
});
