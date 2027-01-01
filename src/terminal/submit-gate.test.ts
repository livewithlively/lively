// 담당이 바뀌어 다시 열어야 하는 대화의 Enter를 거르는 규칙. 실제 연결 세 갈래는 held-input.pg-test 가 본다.
import assert from "node:assert/strict";
import test from "node:test";
import { HELD, submitGate, unsent } from "./submit-gate.js";

const PASTE = "\x1b[200~가\r나\x1b[201~", OPEN = "\x1b[200~끝나지 않은\r글";
test("보내는 Enter만 뺀다. Shift+Enter와 붙여넣은 글 안의 줄바꿈은 남긴다", () => {
  for (const [from, to] of [["\r", ""], ["글\r", "글"], ["\r\r", ""], ["\x1b\r", "\x1b\r"], ["가\x1b\r나\r", "가\x1b\r나"], [PASTE, PASTE], [PASTE + "\r", PASTE], ["\r" + PASTE + "\r다", PASTE + "다"], [OPEN, OPEN], ["\n", "\n"], ["", ""]] as const) assert.equal(unsent(from), to, JSON.stringify(from));
});

const key = (d: unknown) => ({ t: "i", d });
function gate(held: () => Promise<boolean>) {
  const got: unknown[] = []; let told = 0;
  const put = submitGate((m: { t?: unknown; d?: unknown }) => { got.push(m?.d ?? m?.t ?? m); }, held, () => { told++; });
  return { put, got, told: () => told };
}
const pause = (ms = 5) => new Promise((ok) => setTimeout(ok, ms));

test("Enter가 아닌 입력은 묻지 않고 그 자리에서 넘긴다", () => {
  let asked = 0; const g = gate(async () => { asked++; return true; });
  for (const m of [key("글"), key("\x1b\r"), key(PASTE), key("\x1b"), key(undefined), { t: "r" }, null as never]) g.put(m);
  assert.equal(asked, 0); assert.equal(g.got.length, 7); assert.equal(g.told(), 0);
});

test("답을 기다리는 동안 온 입력은 온 순서대로 뒤에 넘기고, Enter마다 다시 묻는다", async () => {
  const answers: Array<(v: boolean) => void> = [];
  const g = gate(() => new Promise((ok) => answers.push(ok)));
  for (const m of [key("가\r"), key("나"), { t: "r" }, key("\r"), key("다")]) g.put(m);
  await pause(); assert.deepEqual(g.got, []); assert.equal(answers.length, 1);
  answers[0]!(false); await pause(); assert.deepEqual(g.got, ["가\r", "나", "r"]); assert.equal(answers.length, 2);
  answers[1]!(true); await pause(); assert.deepEqual(g.got, ["가\r", "나", "r", "다"]); assert.equal(g.told(), 1);
  g.put(key("라")); assert.equal(g.got.at(-1), "라", "비운 뒤에는 다시 바로 넘긴다");
});

test("확인하지 못하면 막지 않는다. 답이 오지 않아도 1초 뒤에는 넘긴다", async () => {
  for (const held of [() => Promise.reject(new Error("끊김")), () => { throw new Error("끊김"); }]) {
    const g = gate(held); g.put(key("\r")); await pause(); assert.deepEqual(g.got, ["\r"]); assert.equal(g.told(), 0);
  }
  const g = gate(() => new Promise(() => {})), from = Date.now();
  g.put(key("\r")); g.put(key("뒤"));
  while (g.got.length < 2) await pause(20);
  assert.deepEqual(g.got, ["\r", "뒤"]); assert.ok(Date.now() - from < 3_000);
});

test("화면에 보내는 신호는 한 줄이다. 이 신호를 모르는 옛 화면은 그 줄을 지나친다", () => {
  assert.equal(JSON.parse(HELD).t, "held"); assert.equal(HELD.indexOf("\n"), HELD.length - 1); assert.ok(!HELD.startsWith("%"));
});
