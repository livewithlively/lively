import assert from "node:assert/strict";
import { test } from "node:test";
import { alertPrompt, alertWindow, localTime, previousSources, defaultRule, deliverable, deliveryPrompt, evidenceKey, noSuggestion, privateText, promptSource, readSuggestion, repeatsOffer, ruleCommand, slackStyle } from "./personal-alerts.js";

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

test("슬랙에서 제안할 때 인용 기호만 정리하고 원문과 계산 기호를 보존한다", () => {
  const issue = JSON.stringify({ issue:"확인", next:"공지문을 정리해요.", sources:[8] });
  for (const prefix of [">", "&gt;"]) {
    const row = { id:8, room:"공지", at:"1일", body:prefix+" 예약 메일\n"+prefix+" 비교 3 > 2\n"+prefix+" " };
    const found = readSuggestion(issue, [row], 7);
    assert.ok(found?.text.includes("“예약 메일 비교 3 > 2”"));
    assert.equal(found?.revision, evidenceKey([row]));
  }
  const note = {id:8,room:"공지",at:"1일",body:"최종 일정은 오후 4시입니다. *다음을 사용하여 보냄* <@U0000100000>"};
  const shown = readSuggestion(issue,[note],7)!;
  assert.ok(shown.text.includes("“최종 일정은 오후 4시입니다.”"));
  assert.equal(shown.revision, evidenceKey([note]));
  assert.match(readSuggestion(issue,[{...note,body:"다음을 사용하여 보냄 표시가 떠요."}],7)!.text, /다음을 사용하여 보냄 표시가 떠요/);
  const raw = { id:8, room:"공지", at:"1일", body:"3 > 2\n> 인용한 글" };
  assert.match(readSuggestion(issue,[raw],7)!.text, /3 > 2 > 인용한 글/);
  const long = { ...raw, body:"봄".repeat(97)+"🌻뒤쪽 내용" };
  assert.ok(readSuggestion(issue,[long],7)?.text.endsWith("🌻…”"));
});
test("긴 채널 이름과 이모지 네 줄을 인용해도 제안 한도를 지키고 원문마다 표시한다", () => {
  const sources = [7, 8, 9, 10];
  const rows = sources.map(id => ({id, room:"봄".repeat(54) + "🌻", at:"2027-01-02 00:01", body:"🌻".repeat(100)}));
  const result = readSuggestion(JSON.stringify({ issue:"예".repeat(500), next:"시".repeat(300), sources }), rows, 6)!;
  assert.ok(result.text.length <= 1800);
  assert.ok(result.text.startsWith(result.brief + "\n\n근거가 된 대화"));
  assert.equal(result.text.split("•").length,5);
  assert.equal(Buffer.from(result.text).toString(), result.text);
});
test("대화 번호는 알림 판단 때만 주고 결과물을 쓸 때는 후속 글을 구분한다", () => {
  const row = {id:546733, room:"고객지원", at:"2027-01-01 12:34", body:"금요일로 바뀌었어요", mine:true, revision:"기록"};
  assert.equal(JSON.parse(promptSource(row,true)).id, row.id);
  for (const original of [undefined,[row.id],[1, 2]]) {
    const s = promptSource(row,false,original);
    assert.doesNotMatch(s, /546733|기록/);
    assert.equal(JSON.parse(s).followUp, original && !original.includes(row.id));
    assert.equal(JSON.parse(s).mine, true);
  }
  assert.match(slackStyle,/일반 텍스트.*채널 이름.*시각/);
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
test("맡기로 한 일과 실제 시작한 일을 구분하고 사용자가 좁힌 조건을 우선한다", () => {
  const prompt = alertPrompt(10, "청구 금액만", [], 12);
  assert.match(prompt, /mine.*맡겠/);
  assert.match(prompt, /작업 중/);
  assert.match(prompt, /조건 밖/);
  assert.match(prompt, /받을 사람/);
});
test("같은 문제를 재확인한 글은 거르고 새 근거로 위험이 커졌을 때만 다시 보낸다", () => {
  const rows = [199,200,201,202,203,204].map(id => ({id,room:"안내",body:"안내",at:"오늘"}));
  const prev = [[201,202]];
  const read = (sources: number[],change?: unknown) => readSuggestion(JSON.stringify({
    issue:"확정된 일정과 예약된 일정이 달라요.",next:"안내 메일을 작성해요.",sources,change,
  }),rows,202,203)!;
  assert.ok(repeatsOffer(read([201,202,203]),prev));
  assert.ok(repeatsOffer(read([201,202,203],{source:201,reason:"risk"}),prev));
  assert.ok(repeatsOffer(read([201,202,203],{source:203,reason:"repeat"}),prev));
  assert.ok(repeatsOffer(read([201,202,203,204],{source:204,reason:"risk"}),prev));
  assert.equal(repeatsOffer(read([201,202,203],{source:203,reason:"deadline"}),prev),false);
  assert.equal(repeatsOffer(read([201,203]),prev),false);
  assert.equal(repeatsOffer(read([201,202,203]),[]),false);
  const four = [[199,200,201,202]];
  assert.ok(repeatsOffer(read([199,201,202,203]), four));
  assert.equal(repeatsOffer(read([199,201,202,203],{source:203,reason:"risk"}),four),false);
  assert.equal(repeatsOffer(read([199,201,203]),four),false);
});
test("버튼을 누르기 전 올라온 정정은 반영하고 이미 해결된 일은 다시 만들지 않는다", () => {
  for (const kind of ["timeline", "handoff", "announcement", "checklist"] as const) {
    const prompt = deliveryPrompt(kind, "행사 안내", true);
    assert.match(prompt, /followUp.*추가로 확인/);
    assert.match(prompt, /정정.*취소/);
    assert.match(prompt, /이미 해결/);
    assert.match(prompt, /다른 주제/);
    assert.doesNotMatch(deliveryPrompt(kind), /추가로 확인한/);
  }
});
test("단추로 완성할 때 제안에 표시한 대상과 결과물을 전달하고 원문 인용은 빼 둔다", () => {
  const rows = [{id:13, room:"설명회", at:"화요일", body:"원문 인용 예시"}];
  const s = readSuggestion(JSON.stringify({kind:"announcement",issue:"안내에 오류가 있어요.",
    next:"신청자에게 보낼 안내 메일을 써요. sample@example.test",sources:[13]}), rows, 12);
  assert.ok(s);
  assert.match(s.brief, /신청자에게 보낼 안내 메일/);
  assert.doesNotMatch(s.brief, /원문 인용 예시|example/);
  assert.ok(s.text.startsWith(s.brief + "\n\n"));
  const prompt = deliveryPrompt(s.kind, s.brief);
  assert.match(prompt, /신청자에게 보낼 안내 메일/);
  assert.match(prompt, /내부/);
  assert.doesNotMatch(prompt, /팀에 바로 복사해서/);
  assert.doesNotMatch(deliveryPrompt("announcement"), /undefined/);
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

const first = { id: 11, room: "설명회", at: "23:15", body: "1월 8일에 진행해요." };
const update = { id: 12, room: "설명회", at: "23:17", body: "1월 12일로 바뀌었어요." };
const canceled = { id: 13, room: "설명회", at: "23:19", body: "행사를 취소했어요." };
const offer = { sources: [11], kind: "announcement", revision: evidenceKey([first]), brief: "신청자 대상 메일" };
const result = (rows: typeof first[]) => ({
  text: rows.at(-1)!.body,
  basis: { ids: rows.map(r => r.id), revision: evidenceKey(rows) },
});

test("버튼 한 번으로 작성 도중 도착한 정정을 반영한다. 같은 글의 순서만 다르면 다시 쓰지 않는다", async () => {
  const { finishProposal } = await import("./personal-evidence.js");
  const reads = [[first], [first, update], [update, first]];
  const instructions: string[] = [];
  const reply = await finishProposal(offer, async () => reads.shift()!, async (text, rows) => {
    instructions.push(text);
    return result(rows);
  });
  assert.deepEqual(reply, result([first, update]));
  assert.equal(instructions.length, 2);
  assert.ok(instructions.every(p => p.includes(offer.brief)));
  assert.doesNotMatch(instructions[0], /정정과 취소/);
  assert.match(instructions[1], /followUp.*정정과 취소/);
  assert.doesNotMatch(instructions[1], /글의 번호/);
  assert.equal(reads.length, 0);
});

test("정정이 계속되거나 첫 작성이 오래 걸리면 이전 결과를 보내지 않고 다시 누를 수 있다", async () => {
  const { finishProposal } = await import("./personal-evidence.js");
  for (const slow of [false, true]) {
    let count = 0;
    const reads = [[first], [first, update], [first, update, canceled]];
    const reply = await finishProposal(offer, async () => reads.shift()!, async (_, rows) => {
      count++;
      return result(rows);
    }, () => slow && count ? 6 * 60_000 : 0);
    assert.equal(count, slow ? 1 : 2);
    assert.equal(reply.retryable, true);
    assert.match(reply.text, /대화.*바뀌/);
    assert.doesNotMatch(reply.text, /1월/);
    assert.equal(reply.basis, undefined);
  }
});

test("근거가 사라지거나 원문이 고쳐졌으면 작업을 이어가지 않는다", async () => {
  const { finishProposal } = await import("./personal-evidence.js");
  for (const stale of [[], [{ ...first, body: "정정해요." }]]) {
    let count = 0;
    const reply = await finishProposal(offer, async () => count ? stale : [first],
      async (_, rows) => { count++; return result(rows); });
    assert.equal(count, 1);
    assert.match(reply.text, /원문|근거|대화/);
    assert.doesNotMatch(reply.text, /1월/);
    assert.equal(reply.basis, undefined);
    assert.ok(!reply.retryable);
  }
});

test("전송이 보류된 결과는 다시 작성하지 않고 원문과 후속 글 모두 같을 때만 보낸다", async () => {
  const { finishProposal } = await import("./personal-evidence.js");
  const saved = result([first, update]);
  const deferred = { sources: [11], prepared: saved.text, basis: saved.basis };
  const retry = (rows: typeof first[]) =>
    finishProposal(deferred, async () => rows, async () => assert.fail("재전송에 AI를 호출함"));
  assert.deepEqual(await retry([update, first]), saved);
  const changed = await retry([first, update, canceled]);
  assert.equal(changed.retryable, true);
  assert.doesNotMatch(changed.text, /1월/);
  const removed = await retry([update]);
  assert.doesNotMatch(removed.text, /1월/);
  assert.notEqual(removed.retryable, true);
  assert.equal(removed.basis, undefined);
});

test("취소를 확인한 뒤 새 잡담 때문에 취소 글이 조회 범위 밖으로 밀려나면 원래 일정으로 다시 쓰지 않는다", async () => {
  const { finishProposal } = await import("./personal-evidence.js");
  const other = Array.from({ length: 8 }, (_, i) => ({...first, id: 20 + i, body: "다른 안건 " + i}));
  const reads = [[first, canceled, ...other.slice(0, 7)], [first, ...other]];
  let calls = 0;
  const reply = await finishProposal(offer, async () => reads.shift()!, async (_, rows) => {
    calls++;
    assert.equal(calls, 1, "취소가 누락된 자료로 재작성함");
    return result(rows);
  });
  assert.equal(calls, 1);
  assert.equal(reply.basis, undefined);
  assert.match(reply.text, /확인|대화|근거/);
  assert.doesNotMatch(reply.text, /1월/);
  assert.ok(!reply.retryable);
});
