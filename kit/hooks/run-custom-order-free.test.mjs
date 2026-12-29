#!/usr/bin/env node
// run-custom 러너 «차례가 필요 없는 훅» 사양테스트(#6793) — 본문에 `lively-hook-order: free` 가 있는 훅.
//  사양: 그 훅은 러너가 뜨자마자 돌고(앞 묶음을 기다리지 않는다) 뒤 묶음도 그 훅을 기다리지 않는다. 출력 · 결정의 순서는 종전 그대로
//   (받은 순서 = sort 순)다. 표식이 없는 훅은 종전대로 묶음 차례를 지킨다. 예산이 뒤 묶음을 자르더라도 그 훅의 출력은 실린다.
//  «겹쳤나» 는 벽시계가 아니라 랑데부(meet — 상대 표식을 기다렸다가 SAW/ALONE)로 단언한다. 상대가 끝난 뒤에야 떴으면 ALONE 이다.
//  왜(2026-12-23 격리 실행 세션 실측): 지시 한 번 7.8초 중 지식 소환 2.7초(sort 10)가 자료 받기(5) · 올리기(20)와 차례로 더해졌다.
//  실행: node scripts/run-tests.mjs run-custom-order-free (하네스는 run-custom.test.mjs 와 같은 kit/testlib/run-custom-harness.mjs).
import { join } from "node:path";
import {
  ok, bad, finish, run, dbg, decisionOf, decide, UPS, wDir, sleepSrc, sayHook, meet, readLog, logHook, before,
} from "../testlib/run-custom-harness.mjs";

const FREE = "// lively-hook-order: free — 시험\n";
const noBudget = { LIVELY_HOOK_EVENT_BUDGET_MS: "0" };

// F1: 차례 없는 훅(sort 10)은 앞 묶음(sort 1)이 끝나기 전에 뜬다 — 둘이 만난다.
{
  const d = wDir("f1");
  const r = run("UserPromptSubmit", [
    { id: "f1-early", sort: 1, seed: true, timeout_sec: 10, src: meet(d, "e", "f", 1500) },
    { id: "f1-free", sort: 10, seed: true, timeout_sec: 10, src: FREE + meet(d, "f", "e", 1500) },
  ], { payload: UPS, env: noBudget });
  r.status === 0 && r.stdout.includes("e:SAW") && r.stdout.includes("f:SAW")
    ? ok("F1 차례 없는 훅은 앞 묶음이 끝나기 전에 함께 뜬다")
    : bad("F1 앞 묶음과 겹침", dbg(r));
}
// F2: 뒤 묶음(sort 20)은 차례 없는 훅(sort 10)을 기다리지 않는다 — 둘이 만난다.
{
  const d = wDir("f2");
  const r = run("UserPromptSubmit", [
    { id: "f2-free", sort: 10, seed: true, timeout_sec: 10, src: FREE + meet(d, "f", "l", 1500) },
    { id: "f2-late", sort: 20, seed: true, timeout_sec: 10, src: meet(d, "l", "f", 1500) },
  ], { payload: UPS, env: noBudget });
  r.status === 0 && r.stdout.includes("f:SAW") && r.stdout.includes("l:SAW")
    ? ok("F2 뒤 묶음은 차례 없는 훅이 끝나기를 기다리지 않는다")
    : bad("F2 뒤 묶음과 겹침", dbg(r));
}
// F3: 출력 순서는 받은 순서다 — 차례 없는 훅이 가장 늦게 끝나도 제 자리(앞 sort 뒤 · 뒤 sort 앞)에 실린다.
{
  const r = run("UserPromptSubmit", [
    { id: "f3-a", sort: 5, seed: true, src: sayHook("F3-A ") },
    { id: "f3-free", sort: 10, seed: true, timeout_sec: 10, src: FREE + sleepSrc(700) + sayHook("F3-FREE ") },
    { id: "f3-b", sort: 20, seed: true, src: sayHook("F3-B ") },
  ], { payload: UPS, env: noBudget });
  r.status === 0 && before(r.stdout, "F3-A", "F3-FREE") && before(r.stdout, "F3-FREE", "F3-B")
    ? ok("F3 차례 없는 훅의 출력은 끝난 순서가 아니라 받은 순서의 제 자리에 실린다")
    : bad("F3 출력 순서", dbg(r));
}
// F4: 표식이 없으면 종전대로 — sort 10 훅이 끝난 뒤에야 sort 20 훅이 뜬다(만나지 못한다).
{
  const d = wDir("f4");
  const r = run("UserPromptSubmit", [
    { id: "f4-mid", sort: 10, seed: true, timeout_sec: 10, src: meet(d, "m", "l", 600) },
    { id: "f4-late", sort: 20, seed: true, timeout_sec: 10, src: meet(d, "l", "m", 600) },
  ], { payload: UPS, env: noBudget });
  r.status === 0 && r.stdout.includes("m:ALONE") && r.stdout.includes("l:SAW")
    ? ok("F4 표식이 없는 훅은 종전대로 묶음 차례를 지킨다")
    : bad("F4 표식 없음 = 차례", dbg(r));
}
// F5 (경계): 표식은 낱말 그대로만 — `free` 뒤에 글자가 붙은 `freeze` 는 표식이 아니다(차례를 지킨다).
{
  const d = wDir("f5");
  const r = run("UserPromptSubmit", [
    { id: "f5-mid", sort: 10, seed: true, timeout_sec: 10, src: "// lively-hook-order: freeze\n" + meet(d, "m", "l", 600) },
    { id: "f5-late", sort: 20, seed: true, timeout_sec: 10, src: meet(d, "l", "m", 600) },
  ], { payload: UPS, env: noBudget });
  r.status === 0 && r.stdout.includes("m:ALONE")
    ? ok("F5 `freeze` 같은 다른 낱말은 표식으로 읽지 않는다")
    : bad("F5 표식 경계", dbg(r));
}
// F6: 예산이 뒤 묶음을 잘라도 차례 없는 훅의 출력은 실린다 — 잘린 훅은 종전대로 «budget» 으로 드러난다.
{
  const d = wDir("f6"); const log = join(d, "ran.log");
  const r = run("UserPromptSubmit", [
    { id: "f6-slow", sort: 1, seed: true, timeout_sec: 10, src: sleepSrc(2600) },
    { id: "f6-free", sort: 10, seed: true, timeout_sec: 10, src: FREE + sayHook("F6-FREE ") },
    { id: "f6-cut", sort: 20, seed: true, src: logHook(log, "cut") + sayHook("F6-CUT ") },
  ], { payload: UPS, env: { LIVELY_HOOK_EVENT_BUDGET_MS: "2500" } });
  r.status === 0 && r.stdout.includes("F6-FREE") && !r.stdout.includes("F6-CUT") && readLog(log) === ""
    && r.stderr.includes("[lively] hook 'f6-cut' budget")
    ? ok("F6 예산이 뒤 묶음을 잘라도 차례 없는 훅의 출력은 실린다 · 잘린 훅은 시작하지 않고 budget 으로 드러난다")
    : bad("F6 예산과 차례 없는 훅", `log=${readLog(log)} ${dbg(r)}`);
}
// F7: 결정 이벤트(PreToolUse)에서도 차례 없는 훅의 결정이 병합에 들어간다 — deny 가 이긴다.
{
  const r = run("PreToolUse", [
    { id: "f7-allow", sort: 1, seed: true, src: decide({ decision: "allow", reason: "F7-allow" }) },
    { id: "f7-free-deny", sort: 10, seed: true, src: FREE + decide({ decision: "deny", reason: "F7-deny" }) },
  ]);
  decisionOf(r) === "deny" ? ok("F7 PreToolUse 에서 차례 없는 훅의 deny 도 병합된다") : bad("F7 결정 병합", dbg(r));
}
// F8: 조직이 동시 실행을 켠 경우(concurrent)에도 같다 — 차례 없는 훅(10)과 뒤 묶음(20)이 만난다.
{
  const d = wDir("f8");
  const r = run("UserPromptSubmit", [
    { id: "f8-free", sort: 10, timeout_sec: 10, src: FREE + meet(d, "f", "l", 1500) },
    { id: "f8-late", sort: 20, timeout_sec: 10, src: meet(d, "l", "f", 1500) },
  ], { payload: UPS, env: noBudget, concurrent: true });
  r.status === 0 && r.stdout.includes("f:SAW") && r.stdout.includes("l:SAW")
    ? ok("F8 동시 실행을 켠 조직에서도 차례 없는 훅은 뒤 묶음을 막지 않는다")
    : bad("F8 concurrent + 차례 없음", dbg(r));
}
// F9: 직접 만든 훅도 본문이 밝히면 같다(표식은 본문의 선언이다 — 시드 여부를 가리지 않는다).
{
  const d = wDir("f9");
  const r = run("UserPromptSubmit", [
    { id: "f9-free", sort: 10, seed: false, timeout_sec: 10, src: FREE + meet(d, "f", "l", 1500) },
    { id: "f9-late", sort: 20, seed: false, timeout_sec: 10, src: meet(d, "l", "f", 1500) },
  ], { payload: UPS, env: noBudget });
  r.status === 0 && r.stdout.includes("f:SAW") && r.stdout.includes("l:SAW")
    ? ok("F9 직접 만든 훅도 본문에 표식이 있으면 차례 없이 돈다")
    : bad("F9 직접 훅 표식", dbg(r));
}

finish("run-custom-order-free");
