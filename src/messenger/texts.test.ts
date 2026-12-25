// 메신저에 보이는 까닭(#6668) — 순수. 이게 틀리면: 채널에 있는 모두에게 누구의 계정 · 어떤 자료의 권한인지가 새거나, 까닭을 몰라 사람이 다시 시도할 수 없다.
//  표
//   T1 실행 계정에 관한 까닭은 어디서나 고정 문장   T2 모르는 까닭 · 작업 쪽 실패는 받은 문장을 옮기지 않는다   T3 신원의 까닭 — 요청한 사람에게만 그대로 · 채널에는 고정 문장
//   T6 승인 대상은 사람이 읽는 말로
//   T8 받지 못한 신호 — 까닭마다 한 문장, 사과가 겹치지 않는다
//   T7 카드 제목의 이름은 글자 그대로 — 꾸밈으로 읽히지 않는다
//   T9 팀 온보딩이 끝나기 전의 답 — 이름은 글자 그대로 · 모르면 이름 없이 · 한도나 시간 초과는 이 답으로 바꾸지 않는다
//   T4 받지 않은 요청 — 우리 쪽 고장은 까닭을 말하지 않는다   T5 규약의 실행 계정 까닭이 빠짐없이 들어 있다
import test from "node:test";
import assert from "node:assert/strict";
import { bodyText } from "./slack/blocks.js";
import { accountText, failureText, literal, mayBeWaiting, refusalText, resourceText, SORRY, taskMissed, WAITING_FOR_AI } from "./texts.js";

const LEAK = "유하나(hana@corp.example)의 «재무» 자료 토큰이 만료됐습니다";
const ACCOUNT = ["no_account", "consent_required", "use_not_allowed", "login_required", "limit_reached", "executor_off", "unsupported", "unknown"] as const;

test("T1 · T5 실행 계정의 까닭은 고정 문장이다", () => {
  for (const c of [...ACCOUNT, "account_changed", "account_unavailable"]) {
    assert.ok(accountText(c), `${c} 의 문장이 없다`);
    for (const alone of [true, false]) assert.equal(failureText(c, LEAK, true, alone).includes("유하나"), false, c);
  }
  assert.equal(refusalText("account_unavailable", LEAK).includes("유하나"), false);
});

test("T6 승인 대상 — 규약의 표기를 그대로 보이지 않는다", () => {
  assert.deepEqual(["project:6647", "source:12", "knowledge:연봉 표", "bridge:liv/C0AAAAAA", "*", "", "연봉 표 2026", "http://a.b/c"].map(resourceText), ["프로젝트 #6647", "자료 #12", "지식 연봉 표", "", "", "", "연봉 표 2026", "http://a.b/c"]);
});

//  오른쪽 꼴이 슬랙에서 왼쪽 글자 그대로 보이는 것을 Block Kit Builder 로 확인했다(2026-12-22). ⁑ 는 끼워 넣은 보이지 않는 글자다.
test("T7 글자 그대로 보일 이름", () => {
  for (const [name, want] of [
    ["a_b*c*d", "a_b\\*c\\*d"], ["_머리_ 와 __둘__", "\\_머리\\_ 와 \\_\\_둘\\_\\_"], ["`코드` ~~취소~~", "\\`코드\\` \\~\\~취소\\~\\~"], ["[글](http://a.b)", "\\[글\\](http://a.b)"],
    ["R&D &amp; &#42;", "R&D \\&amp; \\&#42;"], ["1 < 2 > 0", "1 \\<⁑ 2 \\> 0"], ["<@W999|CEO>", "\\<⁑@W999|CEO\\>"], ["분기\u202e회고\u200b", "분기회고"], ["👩\u200d💻 일지", "👩\u200d💻 일지"], ["C:\\폴더", "C:\\\\폴더"], ["https://a.b/c_d?x=1&y=2", "https://a.b/c_d?x=1&y=2"],
    ["두\n줄  이름", "두 줄 이름"], ["> 인용", "⁑\\> 인용"], ["# 제목", "⁑# 제목"], ["- 목록", "⁑- 목록"], ["1. 번호", "⁑1. 번호"], ["2026 회고 (초안)", "2026 회고 (초안)"], ["", ""],
  ] as const) assert.equal(literal(name).replaceAll("\u2060", "⁑"), want, name);
  const long = literal(`지식 «${"가".repeat(900)}*»를 지울까요?`); assert.ok(long.length < 520 && long.startsWith("지식 «가") && long.includes("…") && long.endsWith("가\\*»를 지울까요?"), "가운데를 줄여도 무엇을 묻는지 보인다");
});
//  카드가 지나는 처리(부르기 표기 끄기 · 굵은 글씨 다듬기)까지 거친 글에서, 꾸밈 글자는 모두 풀려 있고 풀린 것을 되돌리면 이름 그대로다.
//   (2026-12-22 에 마크다운 해석기 marked 로 무작위 이름 6만 개를 읽어 같은 글이 나오는 것도 따로 확인했다)
test("T7 아무 이름이나 카드에서 글자 그대로 읽힌다", () => {
  const bits = ["*", "**", "_", "__", "`", "```", "~", "~~", "[", "]", "(", ")", "<", ">", "<@U1|", "<!channel|", "<!here>", "<@W999|CEO>", "<!subteam^S1|팀>", "<#C1|일반>", "&", "&amp;", "&#42;", "\\", "!", "#", "# ", "- ", "1. ", "|", "가나", "회고", "a", "b1", " ", ".", "?", "\n", "\u202e", "»", "\""];
  let seed = 11; const pick = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (let round = 0; round < 6000; round++) {
    const name = Array.from({ length: 1 + pick(9) }, () => bits[pick(bits.length)]!).join(""), want = name.replace(/\u202e/g, "").replace(/\s+/g, " ").trim();
    const out = bodyText({ text: `**지식 «${literal(name)}»를 지울까요?**` }).replaceAll("\u2060", ""), inner = out.slice(2, -2);
    assert.ok(out.startsWith("**지식 «") && out.endsWith("»를 지울까요?**"), JSON.stringify([name, out]));
    assert.equal(inner.replace(/\\([!-/:-@[-`{-~])/g, "$1"), `지식 «${want}»를 지울까요?`, JSON.stringify([name, out]));
    assert.doesNotMatch(inner.replace(/\\[!-/:-@[-`{-~]/g, "·"), /[\\`*~[\]<>]|&#?\w+;/, JSON.stringify([name, out]));
  }
});

test("T8 받지 못한 신호 — 누구나 보는 자리라 고정 문장만", () => {
  const said = ["account_unavailable", "limit_reached", "limit", "policy_denied", "bad_input", "off", "unknown", "처음 보는 까닭"].map(taskMissed);
  for (const s of said) { assert.ok(s.startsWith("이번 일을 시작하지 못했어요. ")); assert.equal(s.includes(SORRY), false, s); }
  assert.ok(said[0]!.includes("관리자") && said[1]!.includes("한도") && said[3]!.includes("에이전트 설정") && said[4]!.includes("에이전트 설정") && said[7]!.includes("잠시 뒤"));
});

test("T2 모르는 까닭 · 작업 쪽 실패는 받은 문장을 옮기지 않는다", () => {
  for (const c of ["job_failed", "start_failed", "executor_lost", "answer_timeout", "timeout", "처음 보는 까닭"]) {
    for (const alone of [true, false]) assert.equal(/유하나|재무|토큰/.test(failureText(c, LEAK, false, alone)), false, c);
  }
  assert.ok(failureText("job_failed", "", true, false).includes("다시 요청")); assert.equal(failureText("job_failed", "", false, false).includes("다시 요청"), false);
});

test("T3 신원의 까닭은 요청한 사람에게만 그대로", () => {
  assert.equal(failureText("policy_denied", LEAK, false, true), LEAK); assert.equal(/유하나|재무/.test(failureText("policy_denied", LEAK, false, false)), false);
  assert.equal(refusalText("policy_denied", LEAK), LEAK, "받지 않은 까닭은 그 사람에게만 보인다"); assert.equal(refusalText("limit", "하던 일이 많아요"), "하던 일이 많아요");
});

test("T4 우리 쪽 고장은 까닭을 말하지 않는다", () => {
  for (const c of ["bad_input", "wrong_workspace", "no_such_run"] as const) assert.equal(refusalText(c, LEAK), SORRY);
  assert.equal(refusalText("policy_denied", "  "), SORRY);
});

test("T9 AI 계정을 아직 연결하지 않은 팀의 답", () => {
  assert.equal(WAITING_FOR_AI("이하나"), "아직 일을 시작할 수 없어요.\n이하나 님이 Lively 앱에서 AI 계정을 연결하면 바로 답할게요.");
  assert.equal(WAITING_FOR_AI(null), "아직 일을 시작할 수 없어요.\nLively 앱에서 AI 계정을 연결하면 바로 답할게요.");
  assert.ok(WAITING_FOR_AI("<!channel>*하나*").includes("\\<\u2060!channel\\>\\*하나\\* 님이"), WAITING_FOR_AI("<!channel>*하나*"));
  assert.deepEqual(["no_account", "login_required", "account_unavailable", "off", "policy_denied"].map(mayBeWaiting), [true, true, true, true, true]);
  assert.deepEqual(["limit_reached", "timeout", "job_failed", "executor_off", "unknown", "limit"].map(mayBeWaiting), [false, false, false, false, false, false]);
});
