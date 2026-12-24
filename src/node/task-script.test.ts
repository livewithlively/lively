// 위탁 하네스 기동 스크립트(#1289 회귀 가드 + #1710 하네스 확장) — 프롬프트가 하네스에 **실제로** 도달하는가.
//
// 왜 이 테스트가 있나: 종전 스크립트는 `claude -p "$(cat prompt.txt)"` 로 프롬프트를 argv 에 펼쳤다.
// 리눅스는 인자 하나가 MAX_ARG_STRLEN(32×4096 = 131,072B)을 넘으면 exec 이 E2BIG 으로 죽는다.
// 그 실패는 특히 고약하다 — 하네스가 **실행조차 안 되므로** stream.jsonl 이 0줄이고, 위탁은 실패로
// 끝나며, 배치 seen 롤백 때문에 같은 프롬프트가 영원히 재시도된다(진행 0, 원인은 stderr.log 한 줄).
// 프롬프트에 자료 본문을 싣기 시작하면서(#1289) 이건 이론이 아니라 현실적 위험이 됐다.
//
// #1710 에서 위탁이 claude 전용을 벗어나며 **전달 방식이 하네스마다 갈렸다**:
//  · stdin 하네스(claude·codex) — 크기 무제한. 위 E2BIG 계약이 그대로 적용된다.
//  · argv 하네스(antigravity) — stdin 을 못 받아(`--print` 가 값을 요구) 크기 상한이 생긴다.
//    그래서 접수 시점(spawnTaskSession)에 미리 거부하고, 스크립트는 빈 프롬프트로 도는 걸 막는다.
//
// 문자열을 match 하지 않고 **스텁 하네스로 실제 실행**해 관측한다 — 스크립트가 무엇처럼 생겼나가 아니라
// 프롬프트가 정말 전달됐나·종료코드가 정말 하네스의 것인가를 본다(문구를 바꿔도 안 깨지고, 배선이
// 죽으면 반드시 깨진다).
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractResult, taskScript, HEADLESS, ARGV_PROMPT_MAX, type TaskScriptOpts } from "./tasks.js";

const ARG_MAX_STRLEN = 131_072;   // exec 인자 1개 상한(실측)
let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

// 스텁 하네스 — stdin 을 통째로 받아 파일로 남기고, argv 도 남기고, 지정 코드로 끝난다.
function setup(harness: string, prompt: string, exitCode = 0, opts?: TaskScriptOpts): { dir: string; run: () => number; got: () => string; argv: () => string } {
  const root = mkdtempSync(path.join(tmpdir(), "taskscript-"));
  const taskDir = path.join(root, "task"); mkdirSync(taskDir);
  const ws = path.join(root, "ws"); mkdirSync(ws);
  const bin = path.join(root, "stub-harness");
  writeFileSync(bin, `#!/bin/sh\ncat > "${root}/got.txt"\nprintf '%s' "$*" > "${root}/argv.txt"\nexit ${exitCode}\n`);
  chmodSync(bin, 0o755);
  writeFileSync(path.join(taskDir, "prompt.txt"), prompt);
  const script = taskScript(harness, bin, ["--model", "opus"], taskDir, opts);
  return {
    dir: taskDir,
    run: () => {
      // SHELL=/bin/true → 스크립트 끝의 `exec "${SHELL:-sh}"` 가 즉시 끝난다(대화형 셸로 매달리지 않게).
      //  stdin 은 /dev/null — argv 하네스는 리다이렉션이 없어 부모 stdin 을 물려받는데, 테스트 러너의
      //  stdin 에 매달리면 그 자체가 행이 된다(관측이 아니라 사고).
      try {
        execFileSync("/bin/sh", ["-c", script], { stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, LIVELY_TASK_WS: ws, SHELL: "/bin/true" } });
      } catch { /* 스텁이 비0 으로 끝나는 경우 — exit 파일로 판정한다 */ }
      const f = path.join(taskDir, "exit");
      return existsSync(f) ? Number(readFileSync(f, "utf8").trim()) : -1;
    },
    got: () => (existsSync(path.join(root, "got.txt")) ? readFileSync(path.join(root, "got.txt"), "utf8") : ""),
    argv: () => (existsSync(path.join(root, "argv.txt")) ? readFileSync(path.join(root, "argv.txt"), "utf8") : ""),
  };
}

// S1 — 프롬프트가 하네스에 바이트 그대로 도달한다(배선 확인: 이게 죽으면 아래 단언들이 공허해진다).
{
  const p = "안녕 — 자료 본문 포함 프롬프트\n둘째 줄";
  const s = setup("claude", p);
  assert.equal(s.run(), 0);
  assert.equal(s.got(), p, "프롬프트가 하네스 stdin 에 그대로 도달해야 한다");
  pass++; console.log("ok  S1 프롬프트가 하네스에 바이트 그대로 전달된다");
}

// S2 — 핵심. exec 인자 상한을 넘는 프롬프트에서도 하네스가 **실행되고** 전문을 받는다.
//  argv 방식이면 여기서 E2BIG 으로 하네스가 아예 안 뜬다. (stdin 하네스에만 해당하는 계약이다.)
t("S2 128KB 초과 프롬프트에서도 stdin 하네스는 실행되고 전문을 받는다(argv 였다면 E2BIG)", () => {
  const big = "가".repeat(60_000);                      // 한글 3바이트 → 180,000B
  assert.ok(Buffer.byteLength(big, "utf8") > ARG_MAX_STRLEN, "표본이 상한을 넘겨야 이 테스트가 의미가 있다");
  const s = setup("claude", big);
  assert.equal(s.run(), 0, "상한 초과 프롬프트에서 하네스가 실행조차 못 되면 배치가 영원히 재시도된다");
  assert.equal(Buffer.byteLength(s.got(), "utf8"), Buffer.byteLength(big, "utf8"), "전문이 잘리지 않고 도달해야 한다");
});

// S3 — 종료코드는 **하네스의 것**이 exit 파일에 남는다(앞 단계에 가려지지 않는다).
t("S3 하네스 종료코드가 그대로 exit 파일에 남는다", () => {
  assert.equal(setup("claude", "x", 7).run(), 7, "파이프로 이으면 앞 단계 실패가 $? 를 가린다 — 리다이렉션이어야 한다");
});

// S4 — 프롬프트 파일이 없으면 **실패가 기록된다**(무증상 무한대기 금지). **모든 하네스**에서.
//  ⚠ argv 하네스가 특히 위험하다: 명령치환은 cat 이 실패해도 빈 문자열로 계속 진행해 하네스가 그냥 돌고
//   exit 0 이 된다 → 빈 배치가 '성공'으로 집계된다. 그래서 스크립트에 파일 존재 가드가 있어야 한다.
for (const h of Object.keys(HEADLESS)) {
  t(`S4[${h}] 프롬프트 파일 부재 → 비0 이 exit 에 남는다(조용히 성공하지 않는다)`, () => {
    const s = setup(h, "x");
    execFileSync("/bin/rm", [path.join(s.dir, "prompt.txt")]);
    const code = s.run();
    assert.notEqual(code, 0, "입력이 없는데 성공으로 끝나면 빈 배치가 성공으로 집계된다");
    assert.notEqual(code, -1, "exit 파일 자체가 없으면 위탁이 타임아웃(1h)까지 '실행 중'으로 매달린다");
  });
}

// S5 — 출력 분리 유지(stdout=stream.jsonl / stderr=stderr.log). 섞이면 스트림 파싱이 깨진다.
for (const h of Object.keys(HEADLESS)) {
  t(`S5[${h}] stdout·stderr 가 각각의 파일로 분리된다`, () => {
    const s = setup(h, "x");
    s.run();
    assert.ok(existsSync(path.join(s.dir, "stream.jsonl")), "stream.jsonl 이 없으면 진행 미러가 죽는다");
    assert.ok(existsSync(path.join(s.dir, "stderr.log")), "stderr.log 가 없으면 실패 원인이 어디에도 안 남는다");
  });
}

// S6 — 플래그는 계속 argv 로 간다(모델·effort 지정이 사라지면 안 된다).
t("S6 하네스 플래그가 그대로 전달된다", () => {
  const s = setup("claude", "x");
  s.run();
  assert.match(s.argv(), /--model opus/, "플래그가 빠지면 증류기별 모델·effort 지정이 무시된다");
  assert.match(s.argv(), /--output-format stream-json/);
});

// ── #1710 하네스 확장 ────────────────────────────────────────────────────────────────
// S7 — codex 는 **서브커맨드**(exec)로 헤드리스를 돈다. 그 자리가 틀리면 codex 가 인자를 못 알아본다.
t("S7[codex] exec 서브커맨드로 실행되고 프롬프트는 stdin 으로 간다", () => {
  const p = "코덱스 위탁 프롬프트";
  const s = setup("codex", p);
  assert.equal(s.run(), 0);
  assert.equal(s.got(), p, "codex 도 stdin 으로 프롬프트를 받는다(--help: instructions are read from stdin)");
  assert.match(s.argv(), /^exec\b/, "exec 는 bin 바로 뒤 첫 인자여야 한다");
  assert.match(s.argv(), /--json/, "진행 이벤트가 JSONL 로 나와야 tail 미러가 산다");
});

// S8 — antigravity 는 stdin 을 못 받아(`--print` 가 값을 요구) 프롬프트가 **argv** 로 간다.
t("S8[antigravity] 프롬프트가 argv 로 전달된다(stdin 이 아니라)", () => {
  const p = "안티그래비티 위탁 프롬프트";
  const s = setup("antigravity", p);
  assert.equal(s.run(), 0);
  assert.ok(s.argv().includes(p), "argv 에 프롬프트가 실려야 한다 — 이 하네스는 stdin 을 거부한다");
});

// S9 — 규약을 모르는 하네스는 **열지 않는다**(추측한 argv 로 돌리면 조용히 빈 결과가 나온다).
t("S9 규약 미실측 하네스는 스크립트를 만들지 않는다", () => {
  assert.throws(() => taskScript("opencode", "opencode", [], "/tmp/x"), /지원하지 않는/);
  assert.throws(() => taskScript("shell", "", [], "/tmp/x"), /지원하지 않는/);
});

// S10 — 결과 추출은 **하네스별 스키마**로. 실측 샘플(2026-08-14)을 그대로 넣는다.
t("S10 하네스별 최종 응답 추출", () => {
  const claude = [
    '{"type":"system","subtype":"init"}',
    '{"type":"assistant","message":{"content":[{"type":"text","text":"중간"}]}}',
    '{"type":"result","result":"최종 답","is_error":false}',
  ].join("\n");
  assert.equal(HEADLESS.claude.extract(claude), "최종 답");

  const codex = [
    '{"type":"thread.started","thread_id":"019f"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"OK"}}',
    '{"type":"turn.completed","usage":{"input_tokens":1}}',
  ].join("\n");
  assert.equal(HEADLESS.codex.extract(codex), "OK", "codex 는 마지막 줄이 usage 라 거기서 뽑으면 빈 요약이 된다");

  //  한도 — 실측(org_task 31223, 2026-12-24). 샌드박스 판은 뒤에 종료 줄이 하나 더 붙는다.
  const LIMIT = "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 27th, 2026 5:26 AM.";
  const failed = (message: string): string[] => ['{"type":"thread.started","thread_id":"01a2"}', '{"type":"turn.started"}', JSON.stringify({ type: "error", message }), JSON.stringify({ type: "turn.failed", error: { message } })];
  const end = '{"type":"lvly_task_end","nonce":"n","exit_code":"exited","exit_status":"1","result":"exit-code"}';
  assert.equal(extractResult([...failed(LIMIT), end].join("\n"), "codex"), LIMIT);
  assert.equal(extractResult([...failed("unexpected status 401 Unauthorized"), end].join("\n"), "codex"), end, "한도가 아닌 실패는 종전대로 — 요약에 실으면 인증 실패 판정이 업무를 끈다");
  assert.equal(extractResult([JSON.stringify({ type: "error", message: LIMIT }), codex].join("\n"), "codex"), "OK", "답이 나온 판은 답이 요약이다");
  assert.equal(extractResult(['{"type":"item.completed","item":{"type":"agent_message","text":"자료를 읽겠습니다"}}', ...failed(LIMIT), end].join("\n"), "codex"), LIMIT, "일하다가 한도에 닿으면 앞의 말이 아니라 한도가 요약이다");

  const agy = [
    '{"event":"init","conversation_id":"6368","init":{}}',
    '{"event":"step_update","step_update":{"state":"DONE"}}',
    '{"event":"result","result":{"conversation_id":"6368","status":"SUCCESS","response":"OK\\n"}}',
  ].join("\n");
  assert.equal(HEADLESS.antigravity.extract(agy), "OK\n");

  // grok — streaming-messages-json(실측 2026-08-14, grok 1.0.3 실계정): 마지막 줄이 claude 형 result 다(#1701).
  const grok = [
    '{"type":"system","subtype":"init","session_id":"019f","model":"grok-4.6"}',
    '{"type":"assistant","message":{"id":"msg_0","role":"assistant","content":[{"type":"text","text":"2"}]}}',
    '{"type":"result","subtype":"success","is_error":false,"result":"2","session_id":"019f","stop_reason":"end_turn"}',
  ].join("\n");
  assert.equal(HEADLESS.grok.extract(grok), "2");

  // 남의 스키마로 읽으면 빈 값 — 하네스를 안 들고 다니면 요약이 통째로 사라진다는 뜻이다.
  assert.equal(HEADLESS.claude.extract(agy), "", "claude 파서로 agy 스트림을 읽으면 아무것도 못 뽑는다");
  assert.equal(HEADLESS.antigravity.extract(claude), "", "그 반대도 마찬가지");
  assert.equal(HEADLESS.antigravity.extract(grok), "", "grok 스트림을 agy 파서로 읽어도 마찬가지");
});

// S11 — argv 하네스의 프롬프트 상한은 exec 실측 상한(131,072B)보다 **작아야** 한다(인자·환경 몫 여유).
t("S11 argv 하네스 프롬프트 상한이 exec 상한보다 안전하게 작다", () => {
  assert.ok(ARGV_PROMPT_MAX < ARG_MAX_STRLEN, "상한이 exec 한계 이상이면 가드가 아무것도 막지 못한다");
  assert.ok(Object.values(HEADLESS).some((s) => s.promptViaArgv), "argv 하네스가 하나도 없으면 이 상한은 죽은 코드다");
});

// ── #1631 승인 자세는 호출자가 정한다 ───────────────────────────────────────────────
// 왜: 우회 플래그가 각 run 문자열에 **박혀** 있어 "우회는 항상 켜짐"이 구조였다. 위탁(사람이 안 보는 배치)엔
//  맞지만, 리브는 사람이 화면에서 보고 있는 대화형이라 승인 없이 셸·파일을 만지게 두면 안 된다.
//  그래서 축을 세웠는데, 이 축에는 **양방향 실패**가 있다:
//   ① 우회가 조용히 꺼지면 → 위탁이 승인 프롬프트에서 영원히 매달린다(타임아웃까지 '실행 중'. 가장 나쁜 실패).
//   ② 우회가 조용히 켜지면 → 리브가 사람 앞에서 승인 없이 파일을 만진다.
//  둘 다 **스크립트를 눈으로 봐선 안 보인다** → 스텁 하네스 argv 로 실측한다.
//
// | # | 하네스 | opts | 기대 |
// |---|---|---|---|
// | S12 | 4종 전부 | 미전달(위탁 기본) | 그 하네스의 우회 플래그가 argv 에 **도달** |
// | S13 | 4종 전부 | bypassPermissions:false | 우회 플래그가 argv 에 **없음** |
// | S14 | claude | 양쪽 | 켜면 종전과 **바이트 동일**, 끄면 그 자리에 공백만 남고 이중 공백 없음 |
// | S15 | claude·codex | false | 우회를 꺼도 프롬프트 전달·exit 규약은 그대로 |
// | S16 | 4종 전부 | — | bypassFlag 가 비어 있지 않다(빈 값이면 축이 죽어 ①이 무증상으로 난다) |

const BYPASS: Array<[string, string]> = [
  ["claude", "--dangerously-skip-permissions"],
  ["codex", "--dangerously-bypass-approvals-and-sandbox"],
  ["antigravity", "--dangerously-skip-permissions"],
  ["grok", "--always-approve"],
];

t("S12 기본(위탁)은 하네스별 우회 플래그가 실제로 하네스에 도달한다", () => {
  for (const [harness, flag] of BYPASS) {
    const s = setup(harness, "x");
    s.run();
    assert.ok(s.argv().includes(flag),
      `${harness}: 우회 플래그가 안 갔다 — 위탁이 승인 프롬프트에서 매달린다(argv=${s.argv()})`);
  }
});

t("S13 bypassPermissions:false 면 우회 플래그가 하네스에 가지 않는다", () => {
  for (const [harness, flag] of BYPASS) {
    const s = setup(harness, "x", 0, { bypassPermissions: false });
    s.run();
    assert.ok(!s.argv().includes(flag),
      `${harness}: 우회 플래그가 갔다 — 리브가 사람 앞에서 승인 없이 돈다(argv=${s.argv()})`);
  }
});

t("S14 우회를 켜면 종전 스크립트와 바이트 동일, 끄면 이중 공백이 안 생긴다", () => {
  const on = taskScript("claude", "/b/claude", ["--model", "opus"], "/t");
  assert.ok(on.includes('--verbose --dangerously-skip-permissions < "/t/prompt.txt"'),
    "위탁의 기존 명령줄이 한 글자라도 바뀌면 안 된다(이 리팩터의 계약)");
  const off = taskScript("claude", "/b/claude", ["--model", "opus"], "/t", { bypassPermissions: false });
  assert.ok(off.includes('--verbose < "/t/prompt.txt"'),
    "우회를 끈 자리에 공백이 하나만 남아야 한다 — 이중 공백은 배선을 잘못 이었다는 신호다");
});

t("S15 우회를 꺼도 프롬프트 전달·종료코드 규약은 그대로다", () => {
  for (const harness of ["claude", "codex"]) {
    const p = `${harness} 우회 없는 프롬프트`;
    const s = setup(harness, p, 3, { bypassPermissions: false });
    assert.equal(s.run(), 3, `${harness}: 종료코드가 하네스의 것이 아니면 실패가 어디에도 안 남는다`);
    assert.equal(s.got(), p, `${harness}: 우회를 껐다고 프롬프트가 새면 안 된다`);
  }
});

t("S16 모든 하네스가 우회 플래그를 선언한다(빈 값이면 축이 죽는다)", () => {
  for (const [key, spec] of Object.entries(HEADLESS)) {
    assert.ok(spec.bypassFlag && spec.bypassFlag.startsWith("--"),
      `${key}: bypassFlag 가 없다 — 위탁이 우회 없이 돌아 승인 프롬프트에서 매달린다`);
  }
});

// ── 자격 리스는 명령줄이 아니라 파일로(#4422) — 엣지 S17~S22 ─────────────────────────────────────────────
//  종전엔 리스를 tmux `-e K=V` 로 펼쳐, 판 생성이 실패하면 오류 문장("Command failed: <argv>")에 토큰이 통째로 실렸다.
//  이제 스크립트가 작업 폴더의 자격 파일을 읽어 하네스 env 로 올리고 지운다. 스텁 하네스가 **받은 env** 를 파일로 남겨 관측한다.
const LEASE = "CLAUDE_CODE_OAUTH_TOKEN";
function leaseSetup(value: string | null, exitCode = 0): { run: () => number; got: () => string | null; leaseLeft: () => boolean; leftDuringRun: () => boolean; script: string; stderr: () => string } {
  const root = mkdtempSync(path.join(tmpdir(), "taskscript-lease-"));
  const taskDir = path.join(root, "task"); mkdirSync(taskDir);
  const ws = path.join(root, "ws"); mkdirSync(ws);
  const bin = path.join(root, "stub-harness");
  //  set 여부까지 본다 — 빈 값과 «안 실림» 을 가른다(${VAR+x}).
  //  하네스가 **도는 동안** 자격 파일이 아직 있나도 남긴다 — 하네스(와 그 도구·에이전트 셸)는 작업 폴더를 읽을 수 있다.
  writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\nif [ -n "\${${LEASE}+x}" ]; then printf '%s' "$${LEASE}" > "${root}/env.txt"; fi\n`
    + `if [ -e "${taskDir}/.lease-${LEASE}" ]; then echo present > "${root}/during.txt"; fi\nexit ${exitCode}\n`);
  chmodSync(bin, 0o755);
  writeFileSync(path.join(taskDir, "prompt.txt"), "p");
  if (value !== null) writeFileSync(path.join(taskDir, `.lease-${LEASE}`), value, { mode: 0o600 });
  const script = taskScript("claude", bin, [], taskDir, { leaseEnv: [LEASE] });
  return {
    script,
    run: () => {
      //  사후 검시 셸(`exec $SHELL`)을 스텁으로 바꿔 **그 셸이 받은 env** 도 남긴다 — 값이 거기 남으면 안 된다.
      const post = path.join(root, "post-shell");
      writeFileSync(post, `#!/bin/sh\nif [ -n "\${${LEASE}+x}" ]; then echo set > "${root}/post.txt"; else echo unset > "${root}/post.txt"; fi\n`);
      chmodSync(post, 0o755);
      try {
        execFileSync("/bin/sh", ["-c", script], { stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, LIVELY_TASK_WS: ws, SHELL: post, [LEASE]: "" } });
      } catch { /* exit 파일로 판정 */ }
      assert.equal(readFileSync(path.join(root, "post.txt"), "utf8").trim(), "unset", "사후 검시 셸에 리스 값이 남았다");
      const f = path.join(taskDir, "exit");
      return existsSync(f) ? Number(readFileSync(f, "utf8").trim()) : -1;
    },
    got: () => (existsSync(path.join(root, "env.txt")) ? readFileSync(path.join(root, "env.txt"), "utf8") : null),
    leaseLeft: () => existsSync(path.join(taskDir, `.lease-${LEASE}`)),
    leftDuringRun: () => existsSync(path.join(root, "during.txt")),
    stderr: () => (existsSync(path.join(taskDir, "stderr.log")) ? readFileSync(path.join(taskDir, "stderr.log"), "utf8") : ""),
  };
}
//  ⚠ 부모 env 에 같은 이름을 **빈 값으로** 심어 둔다(위 run) — 파일을 안 읽었는데 부모 값이 새어 들어와 «도달» 로 오인하지 않게.

t("S17 리스 파일의 값이 하네스 env 에 도달하고, 실행 뒤 파일은 지워진다", () => {
  const v = "sk-ant-oat01-" + "A".repeat(60);
  const s = leaseSetup(v);
  assert.equal(s.run(), 0);
  assert.equal(s.got(), v, "리스 값이 하네스 env 에 그대로 도달해야 한다(배선)");
  assert.equal(s.leaseLeft(), false, "읽은 자격 파일이 공유 작업 폴더에 남았다");
  assert.equal(s.leftDuringRun(), false, "하네스가 도는 동안 자격 파일이 남아 있었다 — 판 안 에이전트가 작업 폴더에서 읽을 수 있다");
});
t("S18 리스 파일이 없으면 하네스가 뜨지 않고 비0 이 exit 에 남는다(조용한 성공 금지)", () => {
  const s = leaseSetup(null);
  const code = s.run();
  assert.notEqual(code, 0, "자격 없이 하네스가 돌면 디스크 로그인 자격으로 조용히 폴백한다(#1289 의 무증상)");
  assert.notEqual(code, -1, "exit 파일은 남아야 한다 — 없으면 타임아웃까지 매달린다");
  assert.equal(s.got(), null, "하네스가 실행됐다");
  assert.ok(s.stderr().length > 0, "왜 못 떴는지가 stderr.log 에 남아야 한다");
});
t("S19 리스가 없으면 종전 스크립트와 바이트 동일", () => {
  const before = taskScript("claude", "/b/claude", ["--model", "opus"], "/t");
  assert.equal(taskScript("claude", "/b/claude", ["--model", "opus"], "/t", { leaseEnv: [] }), before, "빈 목록");
  assert.equal(taskScript("claude", "/b/claude", ["--model", "opus"], "/t", { leaseEnv: undefined }), before, "미지정");
  assert.ok(!before.includes(".lease-") && !before.includes("unset"), "리스 없는 위탁에 리스 조각이 끼었다");
});
t("S20 값의 셸 메타문자·공백·따옴표·내부 개행이 재해석 없이 그대로 도달한다", () => {
  const pwn = path.join(mkdtempSync(path.join(tmpdir(), "taskscript-pwn-")), "pwn");   // 고정 경로 금지 — 회귀가 남긴 파일이 다음 판을 물들인다
  const v = `a b"c'd$(touch ${pwn})\`touch ${pwn}\`;f|g&h\ni*j`;
  const s = leaseSetup(v);
  assert.equal(s.run(), 0);
  assert.equal(s.got(), v, "값이 셸에 재해석됐다(인용 누락)");
  assert.ok(!existsSync(pwn), "값 속 명령치환이 실행됐다");
});
t("S21 스크립트 문자열에는 값이 없고 이름·경로뿐이다", () => {
  const v = "sk-ant-oat01-" + "B".repeat(60);
  const s = leaseSetup(v);
  assert.ok(!s.script.includes(v), "리스 값이 스크립트(= tmux 명령줄)에 실렸다");
  assert.ok(s.script.includes(LEASE), "배선 — 이름은 실려야 읽을 수 있다");
  assert.throws(() => taskScript("claude", "/b", [], "/t", { leaseEnv: ["X; rm -rf /"] }), /규칙 밖/, "규칙 밖 이름은 스크립트를 만들지 않는다");
});
t("S22 하네스가 실패해도 파일은 지워지고 종료코드는 하네스의 것이다", () => {
  const s = leaseSetup("sk-ant-oat01-" + "C".repeat(60), 3);
  assert.equal(s.run(), 3);
  assert.equal(s.leaseLeft(), false);
});

console.log(`task-script.test: ok (${pass})`);
