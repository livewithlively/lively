import test from "node:test";
import assert from "node:assert/strict";
import { namedAgent } from "./assignment.js";
import { SlackMessenger } from "./adapter.js";
import { raster } from "./profile.js";
import { messageArgs } from "./blocks.js";

const agents = [
  { key: "liv", name: "리브", is_default: true },
  { key: "sales", name: "영업팀장", is_default: false },
  { key: "ops", name: "영업팀장 보조", is_default: false },
];
const pick = (text: string) => namedAgent(text, "UBOT", agents);

test("자연어를 미리 잘라 담당자를 정하지 않는다. 명시적 식별자만 직접 지정한다", () => {
  for (const text of ["<@UBOT> 라온이나와봐", "raon이 나와바", "라온은 누구야?", "영업팀장한테 이번 주 매출 물어봐", "영업팀장 보조, 보고서", "Liv, 다음 일정"]) assert.equal(pick(text), null);
  assert.deepEqual(pick("<@UBOT> [SaLes] 매출"), { key: "sales", text: "매출" });
  assert.ok("problem" in pick("[sales]")!);
});
test("사람 멘션, 인용, 링크 이름, 일반 문장으로 담당자를 바꾸지 않는다", () => {
  for (const text of ["<@UOTHER|영업팀장> 안녕", "<@UBOT> <@UOTHER> 안녕", "영업팀장은 누구야", "지난번 영업팀장한테 받은 문서", "> 영업팀장 요청", "<https://example.org|영업팀장> 요청"]) assert.equal(pick(text), null);
});
test("없는 명시적 식별자는 묻고 멈춘다", () => {
  assert.ok("problem" in pick("[nobody] 확인")!);
});
test("담당자는 답변 본문과 분리하고 사진은 제한된 형식만 받는다", () => {
  const m = messageArgs({ text: "답변", profile: { name: "영업팀장", image: "https://example.org/avatar" } }, false);
  assert.equal(m.text, "답변");
  const blocks = m.blocks as { type: string; elements?: { text?: string }[] }[];
  assert.deepEqual(blocks.map(b => b.type), ["context", "markdown"]);
  assert.equal(blocks[0]?.elements?.[1]?.text, "영업팀장 · 에이전트");
  for (const bad of ["https://example.org", "data:image/svg+xml;base64,AA==", "data:image/png;base64,AAAA"]) assert.equal(raster(bad), null);
});

function transport(customize: boolean, failure = "") {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const slack = new SlackMessenger({
    install: "test", token: "example", bot: { user_id: "UBOT", bot_id: "BBOT", team_id: "TEAM" },
    customize, now: Date.now, api: {
      base: "https://example.org", fetch: async (url, init) => {
        calls.push({ method: url.split("/").at(-1)!, body: JSON.parse(String(init.body)) });
        return Response.json(failure && calls.length === 1 ? { ok: false, error: failure } : { ok: true, ts: "1.2" });
      },
    },
  });
  return { slack, calls };
}
const place = { channel: "C1", thread: "1.1", profile: { name: "영업팀장", image: "https://example.org/photo" } };
test("재승인한 설치는 실제 이름과 사진으로 처리 중 표시와 답을 보내고 끝에 해제한다", async () => {
  const { slack, calls } = transport(true);
  await slack.session(place, "processing", {});
  await slack.streamStart(place, "시작", "U1");
  await slack.post(place, { text: "답변" });
  await slack.session(place, "active", {});
  await slack.post({ channel: "C2", thread: "2.2" }, { text: "다른 답" });
  for (const c of calls.slice(0,3)) {
    assert.equal(c.body.username, place.profile.name);
    assert.equal(c.body.icon_url, place.profile.image);
    assert.equal(c.body.chunks, undefined);
  }
  assert.equal(calls[3]?.body.username, null);
  assert.equal(calls[3]?.body.icon_url, null);
  assert.equal(calls[4]?.body.username, undefined);
});
test("권한이 빠지면 본문 표시로 이어 쓰고 응답이 불명확할 때는 중복 발송하지 않는다", async () => {
  const { slack, calls } = transport(true, "missing_scope");
  await slack.streamStart(place, "본문", "U1");
  await slack.streamAppend(place, "1.2", "추가");
  await slack.streamStop(place, "1.2", "완료", "active");
  assert.equal(calls.length, 4);
  for (const { body } of calls.slice(1)) { assert.ok(body.chunks); assert.equal(body.username, undefined); }
  const unknown = transport(true, "internal_error");
  await assert.rejects(unknown.slack.post(place, { text: "본문" }));
  assert.equal(unknown.calls.length, 1);
});
