// #7101. 이동이 접혀 윈도우에서 이어 가는 경우와 중앙에 도착한 경우.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sendKeysPlan, type SendKeysOpts } from "./send-keys.js";
import { sendWhenInputReady, type FirstPromptRuntime } from "./session-first-prompt.js";
import { sendReadyRow } from "../sessions/session-outbox.js";

const failed = "[라이블리] 다른 컴퓨터로 옮기지 못했습니다. 지금 자리에서 그대로 이어 갑니다. 이어서 할 일: 검증하고 알려 주세요.";
const moved = "[라이블리] 실행하는 컴퓨터를 옮겼습니다(가 → 나). 같은 대화입니다.\n\n이어서 할 일: 한글 확인";
const rule = "─".repeat(60);
const box = (text: string) => [rule, "› " + text, "", rule, "  gpt-5.4 default · ~"].join("\n");
const empty = box("Ask a follow-up question");
const left = box(failed.slice(0, 22) + "\n  " + failed.slice(22));

async function send(text: string, after: (string | null)[] = [empty], before: string[] = [empty], commands: string[] = []) {
  let now = 0, reads = 0, enters = 0;
  const plans: ReturnType<typeof sendKeysPlan>[] = [];
  const io: FirstPromptRuntime = {
    peek: async () => {
      const pane = !plans.length ? before.shift() ?? empty : after[Math.min(reads++, after.length - 1)];
      if (pane === null) throw new Error("unreadable");
      return { pane, paneCmd: commands.shift() ?? "codex" };
    },
    sleep: async ms => { now += ms; }, now: () => now,
    send: async (id, s, opts?: SendKeysOpts) => { plans.push(sendKeysPlan(id, s, "psmux.exe", opts)); },
    trustKeys: { enter: async () => { enters++; }, down: async () => { assert.fail(); } },
  };
  const result = await sendWhenInputReady("box-7101", text, "codex", io);
  await new Promise(r => setImmediate(r));
  assert.equal(plans.length, 1);
  return { plan: plans[0], enters, reads, result };
}

const decode = (argv: string[]) => String.fromCodePoint(...argv.slice(3).map(Number));
for (const n of [0, 499, 500, 501, 512, 1001, 2000]) {
  test("이동 실패 후 윈도우에서 글과 엔터를 함께 읽는다 · " + n, async () => {
    const text = failed.padEnd(n, "가") + "😀";
    const { plan, enters } = await send(text);
    for (const argv of plan.keys) {
      assert.ok(argv.length <= 3 + 512);
      assert.match(decode(argv), /^\x1b\[200~[^\x1b]+\x1b\[201~$/u);
    }
    assert.equal(plan.keys.map(decode).map(s => s.slice(6,-6)).join(""), text);
    assert.equal(decode(plan.enter), "\r");
    assert.equal(enters, 0);
  });
}

test("붙여넣기 끝 표지가 본문에 있어도 조기 종료하지 않는다", async () => {
  const { plan } = await send(failed + "\x1b[201~뒤");
  assert.equal(decode(plan.keys[0]), "\x1b[200~" + failed + "뒤\x1b[201~");
});

test("중앙 도착 후 후속 지시를 한 번 붙여넣고 실제 기록으로 확정한다", async () => {
  const calls: string[] = [];
  const outcome = await sendReadyRow({kind:"prompt", text:moved}, "codex", {
    type: async (s, opts) => { calls.push(opts?.paste ? s : "keys"); return {next:"echo"}; },
    peek: async () => { throw Error(); }, enter: async () => { assert.fail(); },
  }, async s => { assert.equal(s, moved.replace("\n\n"," ")); return "confirmed"; });
  assert.deepEqual(calls,[moved]);
  assert.deepEqual(outcome,{kind:"mark",status:"delivered"});
});

test("같은 지시가 남아 있으면 본문은 그대로 두고 엔터만 한 번 누른다", async () => {
  const { enters, reads } = await send(failed,[left]);
  assert.equal(enters,1);
  assert.equal(reads,2);
});
test("대화상자와 사용자의 초안이 사라지고 나서 보낸다", async () => {
  const r = await send(failed,[empty],["› 1. Trust this folder?",box("사람이 쓰는 중")]);
  assert.equal(r.result,"held");
});
for (const [name, pane] of Object.entries({
  empty, different:box(failed+" 수정"), partial:box(failed.slice(-38)), unreadable:null,
  history:left+"\n"+empty, busy:"• Working (2s • esc to interrupt)\n"+left,
  dialog:left+"\n› 1. Yes", unknown:"› "+failed, changed:box(failed.replace("그대로","그 대로")),
})) test("재확인 때 엔터 금지 · "+name, async () => {
  const r = await send(failed,[left,pane]);
  assert.equal(r.enters,0);
  assert.ok(r.reads >= 2);
});
for (const shell of ["bash", "pwsh.exe", "powershell", "cmd.exe"]) {
  test("이전 코덱스 화면만 남은 셸에는 쓰지 않는다 · " + shell, async () => {
    const r = await send(failed, [left], [empty], [shell, shell, "codex", "codex", "codex", shell]);
    assert.equal(r.result, "held");
    assert.equal(r.enters, 0);
  });
}
test("일반 지시와 명령에 추가 입력이 없다", async () => {
  for (const text of ["일반 지시", "/model", "!pwd"]) {
    const r = await send(text);
    assert.equal(decode(r.plan.keys[0]),text);
    assert.equal(r.reads,0);
    assert.equal(r.enters,0);
  }
});
