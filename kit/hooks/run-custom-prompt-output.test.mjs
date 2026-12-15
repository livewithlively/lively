import { answer, bad, finish, ok, run, sayHook } from "../testlib/run-custom-harness.mjs";

const event = "UserPromptSubmit";
const prompt = { session_id: "prompt-session", hook_event_name: event, prompt: "확인" };
const codexPrompt = { ...prompt, turn_id: "codex-turn", transcript_path: null };
const context = '[관련 팀 지식]\n"인용문"과 줄바꿈';

function expectContext(name, result, expected) {
  const output = answer(result);
  if (result.status === 0 && output?.hookEventName === event && output.additionalContext === expected) {
    ok(name);
  } else {
    bad(name, `exit=${result.status} stdout=${Buffer.byteLength(result.stdout)} bytes, context=${output?.additionalContext?.length ?? 0} chars`);
  }
}

const hook = { id: "prompt-context", src: sayHook(context) };
expectContext("코덱스 기존 배선의 대괄호 안내문이 정상 주입된다",
  run(event, [hook], { payload: codexPrompt }), context);
expectContext("클로드용 배선을 가져온 코덱스도 같은 안내문을 받는다",
  run(event, [hook], { payload: codexPrompt, env: { LIVELY_HARNESS: "claude" } }), context);
expectContext("턴 식별자 없이도 지정된 코덱스 배선은 작동한다",
  run(event, [hook], { payload: prompt, env: { LIVELY_HARNESS: "codex" } }), context);

const control = {
  decision: "block",
  reason: "클로드 훅의 기존 차단 사유",
  hookSpecificOutput: { hookEventName: event, additionalContext: context },
};
const claude = run(event, [{ id: "claude-control", src: sayHook(JSON.stringify(control)) }], { payload: prompt });
if (claude.status === 0 && claude.stdout.trim() === JSON.stringify(control)) {
  ok("클로드 프롬프트 훅의 차단 결정과 맥락을 보존한다");
} else {
  bad("클로드 프롬프트 훅의 차단 결정과 맥락 보존", `exit=${claude.status}`);
}

const empty = run(event, [], { payload: codexPrompt });
if (empty.status === 0 && empty.stdout === "") ok("전달할 맥락이 없으면 출력 없이 끝난다");
else bad("전달할 맥락이 없을 때 무출력", `exit=${empty.status} stdout=${empty.stdout.length}`);

const longContext = "[시작]\n" + "한글".repeat(100_000) + "\n[끝]";
const longHook = { id: "long-context", src: 'process.stdout.write("[시작]\\n" + "한글".repeat(100_000) + "\\n[끝]");' };
expectContext("긴 코덱스 맥락은 마지막 글자까지 전달된다",
  run(event, [longHook], { payload: codexPrompt, env: { LIVELY_HARNESS: "codex" } }), longContext);

finish("run-custom prompt output");
