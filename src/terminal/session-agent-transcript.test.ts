import { strict as assert } from "node:assert";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareSwitch, readConvertItems, type SwitchIo } from "./session-switch-ai.js";

const user = "방금 요청을 이어 주세요.";
const answer = "공개 답변은 그대로 남깁니다.";
const hidden = "비공개표식";
const at = "2026-12-31T01:23:45.000Z";
const lines = (...rows: object[]) => rows.map(r => JSON.stringify({ timestamp: at, ...r }) + "\n").join("");
const claude = lines(
  { type: "user", message: { role: "user", content: user } },
  { type: "system", text: hidden },
  { type: "user", origin: {kind:"task-notification"}, message: {role:"user", content:hidden} },
  { type: "attachment", attachment: { type: "queued_command", origin:{ kind:"auto-continuation" }, prompt:hidden } },
  { type: "user", isMeta: true, message: { role: "user", content: hidden } },
  { type: "user", message: { role: "user", content: "<teammate-message>" + hidden } },
  { type: "user", isCompactSummary: true, message: { role: "user", content: hidden } },
  { type: "assistant", message: { role: "assistant", content: [
    { type: "thinking", thinking: hidden }, { type: "tool_use", name: "pinned", id: "t", input: { text: hidden } },
  ] } },
  { type: "user", message: { role: "user", content: [
    { type: "tool_result", tool_use_id: "t", content: hidden }, { type: "text", text: "<system-reminder>" + hidden + "</system-reminder>" },
  ] } },
  { type: "assistant", isSidechain: true, message: { role: "assistant", content: [{ type: "text", text: hidden }] } },
  { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: answer }] } },
);
const message = (role: string, text: string) => ({ type: "response_item", payload: { type: "message", role,
  content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] } });
const codex = lines(
  { type: "session_meta", payload: { instructions: hidden } },
  message("developer", hidden), message("user", "# AGENTS.md instructions\n" + hidden),
  message("user", user), { type: "event_msg", payload: { type: "user_message", message: user } },
  { type: "response_item", payload: { type: "function_call", name: "pinned", call_id: "t", arguments: hidden } },
  { type: "response_item", payload: { type: "function_call_output", call_id: "t", output: hidden } },
  { type: "response_item", payload: { type: "reasoning", summary: hidden } },
  message("assistant", answer),
);
function src(bytes: Buffer) {
  return { size: bytes.length, read: async (a: number, z: number) => bytes.subarray(a, z) };
}

for (const [from, body] of Object.entries({ claude, codex })) for (const to of ["claude", "codex"]) {
  test("담당 교체 시 원본은 두고 사람과 나눈 문답만 새 대화로 옮긴다 · " + from + " → " + to, async t => {
    const dir = await mkdtemp(join(tmpdir(), "agent-handoff-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const old = join(dir, "private-source.jsonl");
    await writeFile(old, body);
    const io: SwitchIo = {
      open: async () => ({ src: src(await readFile(old)), file: old, remote: to === "codex", close: async () => {} }),
      put: async (b, id) => {
        const file = join(dir, id + ".jsonl");
        await writeFile(file, b, { flag: "wx" });
        return { file, undo: () => rm(file) };
      },
      stop: async () => {},
    };
    const next = await prepareSwitch(io, {
      from, to, cwd: dir, labelOf: h => h, settleMs: 0, earlierFiles: ["/older.jsonl"], agentChange: true,
    });
    assert.equal(await readFile(old, "utf8"), body);
    assert.notEqual(next.file, old);
    const written = await readFile(next.file);
    assert.ok(!/비공개표식|private-source|older\.jsonl|tool_use|tool_result|function_call|isMeta":true|"role":"developer"/.test(written.toString()));
    assert.equal(next.whole, true);
    assert.deepEqual((await readConvertItems(src(written), to)).items.map(it => [it.k, "text" in it ? it.text : ""]),
      [["user", user], ["ai", answer]]);
  });
}

for (const harness of ["claude", "codex"]) {
  test(`담당 전환은 글자 수나 변환 예산으로 보이는 문답을 줄이지 않는다 · ${harness}`, async () => {
    const longUser = "첫 질문" + "가".repeat(42500) + " 가운데 요청 " + "나".repeat(18000) + "질문 끝";
    const longAnswer = "답변 시작" + "다".repeat(28600) + " 가운데 설명 " + "라".repeat(31000) + "답변 끝";
    const bytes = Buffer.from(harness === "claude"
      ? lines({type:"user",message:{role:"user",content:longUser}}, {type:"assistant",message:{role:"assistant",content:longAnswer}})
      : lines(message("user",longUser),message("assistant",longAnswer)));
    const read = await readConvertItems(src(bytes), harness, 128, true);
    assert.equal(read.skipped, 0);
    assert.deepEqual(read.items.map(it => "text" in it && it.text.length),[longUser.length,longAnswer.length]);
    let saved = Buffer.alloc(0) as Buffer;
    const result = await prepareSwitch({
      open: async () => ({src:src(bytes),file:null,remote:true,close:async()=>{}}),
      put: async b => { saved=b; return {file:"new.jsonl",undo:async()=>{}}; },
      stop:async()=>{},
    },{from:harness,to:harness,agentChange:true,cwd:"/",labelOf:h=>h,settleMs:0});
    assert.equal(result.whole,true);
    assert.equal(result.converted.report.saysCut,0);
    assert.ok(result.converted.report.tokens > 110000);
    const again = await readConvertItems(src(saved),harness,undefined,true);
    const words = again.items.map(it=>"text" in it && it.text);
    assert.equal(words.length,2);
    assert.ok(words[0]===longUser && words[1]===longAnswer);
    // 다른 담당에게 넘기지 않는 기존 실행 도구 교체는 원래 용량 정책을 따른다.
    assert.equal((await readConvertItems(src(bytes),harness,128)).skipped,bytes.length-128);
  });
}
