import assert from "node:assert/strict";
import { test } from "node:test";
import { alertPrompt, alertWindow, localTime, previousSources, defaultRule, deliverable, evidenceKey, noSuggestion, privateText, readSuggestion, ruleCommand } from "./personal-alerts.js";

test("사용량·로그인 문제는 선택한 계정의 대처 방법만 안내하고 원래 오류는 보여 주지 않는다", async () => {
  const { personalFailure } = await import("./personal-failure.js");
  const bad = { message:"내부 예시 데이터", body:{code:"account_unavailable",accountIssue:"limit_reached"} };
  const limited = personalFailure(bad,"chatgpt",true);
  assert.match(limited.text,/ChatGPT.*사용 한도/);
  assert.match(limited.text,/같은 단추/);
  assert.equal(limited.retryable,true);
  const login = personalFailure({body:{code:"login_required"}},"claude",false);
  assert.match(login.text,/Claude.*로그인/);
  assert.doesNotMatch(login.text,/단추/);
  assert.equal(login.retryable,false);
  for (const e of [null,undefined,new Error(bad.message),bad,{body:{code:bad.message}}])
    assert.doesNotMatch(personalFailure(e,"claude",true).text,/내부 예시 데이터|account_unavailable/);
});

test("명령 전체가 일치해야 내 알림이 바뀐다", () => {
  assert.deepEqual(ruleCommand("알림 켜기"), { rule: defaultRule });
  assert.deepEqual(ruleCommand("알림 설정   담당자가 없으면 알려줘"), { rule: "담당자가 없으면 알려줘" });
  assert.deepEqual(ruleCommand("알림 켜기", "일정 취소"), { rule: "일정 취소" });
  assert.deepEqual(ruleCommand("알림 초기화", "일정 취소"), { rule: defaultRule });
  assert.doesNotMatch(ruleCommand("알림 설정 담당자 sample@example.test")!.rule!, /example/);
  assert.deepEqual(ruleCommand("알림 끄기"), { rule: null });
  assert.deepEqual(ruleCommand("알림 확인"), { show: true });
  assert.equal(ruleCommand("어제 민수가 알림 끄기라고 썼어"), null);
  assert.ok(ruleCommand("알림 설정")?.error);
  assert.ok(ruleCommand("알림 설정 " + "a".repeat(401))?.error);
});
test("아무 알림이 없다는 정상 응답에 코드 블록이 붙어도 재검사하지 않는다", () => {
  for (const text of ["{}", "{  }", "```json\n{}\n```", "```JSON\n{ }\n```"]) assert.ok(noSuggestion(text));
  for (const text of ["", "null", "오류", "[]", '{"issue": "마감"}']) assert.equal(noSuggestion(text), false);
});
test("최근 내 제안에 쓴 자료 번호만 대조하고 알림 조건 속 연락처는 가린다", () => {
  assert.deepEqual(previousSources([[2, 3], [3, 5], null, [-1, 0, "4"], [1,2,3,4,5]]), [2,3,5]);
  assert.deepEqual(previousSources([[1],[2],[3],[4],[5],[6],[7]]), [1,2,3,4,5,6]);
  const p = alertPrompt(15, "담당자 확인 sample@example.test", [1,12]);
  assert.match(p, /번호 15 초과/);
  assert.match(p, /대화 번호 1, 12/);
  assert.doesNotMatch(p, /example/);
  assert.doesNotMatch(alertPrompt(1, defaultRule, []), /앞서 알린 근거/);
});

test("확인한 새 대화만 근거로 붙이고 예전 일과 없는 출처는 제안하지 않는다", () => {
  const rows = [{ id: 32, room: "제품", at: "2027-01-01 12:00", body: "금요일에 공개" },
    { id: 33, room: "홍보", at: "2027-01-01 13:00", body: "목요일에 공개한다고 올렸어요" }];
  const suggestion = (sources: number[]) => JSON.stringify({ issue: "공개일이 달라요.", next: "안내를 확인하세요.", sources });
  for (const s of [suggestion([32]), suggestion([33, 40]), "null", "없음", "{}", suggestion([])])
    assert.equal(readSuggestion(s, rows, 32), null);
  const result = readSuggestion(suggestion([33, 32, 32]), rows, 32);
  assert.deepEqual(result?.ids, [32, 33]);
  assert.match(result!.text, /금요일에 공개/);
  assert.match(result!.text, /목요일에 공개/);
});

test("개인 채널의 제안은 정해진 네 종류만 받으며 원문과 작성자가 바뀌면 다시 확인한다", () => {
  const a = {id:7, room:"영업", at:"1일", body:"담당자는 내일 결정", author:"지연"};
  const b = {id:8, room:"기획", at:"2일", body:"담당자 확인 요청"};
  for (const kind of ["checklist", "announcement", "timeline", "handoff"]) {
    const d = readSuggestion(JSON.stringify({kind,issue:"인수인계가 필요해요",next:"인계 내용을 정리해요",sources:[7,8]}),[b,a],7);
    assert.equal(d?.kind,kind);
    assert.equal(d?.revision,evidenceKey([a,b]));
  }
  for (const bad of ["send", "__proto__", "constructor", null, 5]) assert.equal(deliverable(bad),null);
  assert.notEqual(evidenceKey([a,b]),evidenceKey([{...a,author:"지수"},b]));
  assert.notEqual(evidenceKey([a,b]),evidenceKey([{...a,body:"결정됨"},b]));
});
test("인용과 결과에 든 연락처·인증 번호와 채널 호출을 가린다", () => {
  const text = privateText("문의 sample@example.test 010-0000-0000 확인 코드 234567 <!channel> 오후 3시");
  assert.doesNotMatch(text, /example|010-|234567|!channel/);
  assert.match(text,/오후 3시/);
});

test("미처리 대화는 24건씩 넘기고 그 뒤의 정정과 취소도 먼저 확인한다", () => {
  const rows = Array.from({length:31}, (_,i)=>({id:40+i,body:"확인",at:"오늘",room:"제품"}));
  const proposal = (ids: number[]) => JSON.stringify({issue:"이전 일",next:"점검",sources:ids});
  assert.equal(readSuggestion(proposal([66]),rows,40,64),null);
  assert.deepEqual(readSuggestion(proposal([59,66]),rows,40,64)?.ids,[59,66]);
  assert.equal(alertWindow(rows,40),64);
  assert.equal(alertWindow([...rows].reverse(),40),64);
  assert.equal(alertWindow([...rows,...rows],40),64);
  assert.equal(alertWindow(rows,69),70);
  assert.equal(alertWindow(rows,71),71);
  assert.match(alertPrompt(40,"출시",[],64), /64.*취소/);
  assert.equal(localTime(new Date("2026-12-31T15:05:00Z")), "2027-01-01 00:05");
});

test("이전 답글의 근거가 바뀌거나 보이지 않으면 빼고, 남은 근거는 다음 답에도 이어진다", async () => {
  const { replyContext, basisMatches } = await import("./personal-evidence.js");
  const a = { id: 13, room: "개발", at: "오늘", body: "금요일" };
  const b = { id: 42, room: "영업", at: "어제", body: "목요일" };
  const old = { question: "일정은?", answer: "금요일이에요.", basis: { ids: [13], revision: evidenceKey([a]) } };
  const current = replyContext([b], [old], [a]);
  assert.deepEqual(current.history, [old]);
  assert.deepEqual(current.basis?.ids, [13, 42]);
  assert.ok(basisMatches(current.basis!, [b,a]));
  assert.equal(basisMatches(current.basis!, [b]),false);
  assert.equal(basisMatches(current.basis!, [{...a,body:"다음 주"},b]),false);
  const changed = [{...a,body:"다음 주"}];
  assert.deepEqual(replyContext([b], [old], changed).history, []);
  assert.deepEqual(replyContext([b], [old], []).history, []);
  assert.deepEqual(replyContext([b], [old], []).basis?.ids, [42]);
  assert.deepEqual(replyContext([], [{...old,basis:current.basis}], [b]).history, []);
  assert.deepEqual(replyContext([a], [old], [a]).basis?.ids,[13]);
  assert.equal(replyContext([{...a,body:"다음 주"}], [old], [a]).changed, true);
  assert.equal(replyContext([a], [old], changed).changed, true);
  assert.equal(replyContext([a], [old], []).changed, true);
  assert.equal(replyContext([b], [old], []).changed, false);
  assert.equal(replyContext([], [], []).basis, undefined);
});

test("답글 하나를 다시 검증할 때 근거는 64개 이하이고 최근 문답이 우선이다", async () => {
  const { replyContext } = await import("./personal-evidence.js");
  const rows = Array.from({length:65},(_,i)=>({id:i+1, room:"영업",at:"오늘",body:"일정 변경"}));
  const turn = (r: typeof rows, t: string) => ({question:t,answer:"확인",basis:{ids:r.map(x=>x.id),revision:evidenceKey(r)}});
  const old=turn(rows.slice(0,40),"옛 질문"), recent=turn(rows.slice(40,64),"새 질문");
  const kept=replyContext(rows.slice(64),[old,recent],rows);
  assert.deepEqual(kept.history,[recent]);
  assert.equal(kept.basis?.ids.length,25);
  assert.deepEqual(replyContext([], [old,recent],rows).history,[old,recent]);
});
