// #5965 — 처음 설정을 마치면 계정 서버에 알린다(앱에서 처음 승인한 멤버십의 문이 닫혀 웹도 열린다).
//
//  한 번 놓치면 그 사람은 웹에서 영영 «앱에서 이어 하기» 만 본다. 그래서 여기서 잠그는 것은 둘이다:
//   ① «키마다 성공할 때까지, 실패하면 간격을 두고» 의 판정(createOnceSignal — 순수, 표로 돈다)
//   ② 그 판정이 실제로 물려 있는 자리(처음 설정 반영 · 부팅) — 매니지드 경로는 계정 서버가 있어야 도는 통합 경로라
//      유닛으로 끝까지 못 몬다. 분기와 순서를 소스에서 못박는다(선례: managed-workspace-surface.test.ts).
//
// ── 엣지 표 ──────────────────────────────────────────────────────────────────
//   C1 처음 보냄 · 성공                      → 1회
//   C2 같은 키 다시                          → 추가로 보내지 않는다
//   C3 보낼 곳 없음 → 간격-1ms / 간격 정각   → 안 물음 / 다시 확인(그새 이어졌으면 보낸다 · 보낸 뒤엔 끝)
//   C4 실패 → 간격-1ms / 간격 정각           → 안 보냄 / 다시 보냄
//   C5 도는 중 같은 키                       → 겹쳐 보내지 않는다
//   C6 다른 사람 · 다른 워크스페이스         → 각각 1회
//   C7 빈 키                                 → 보내지 않는다
//   C8 기억 상한 직전 / 도달                 → 안 비움 / 비우고 새 키를 보낸다
//   C9 배선                                  → 완료 표식 뒤 · 부팅은 «끝냈다» 일 때만 · 두 자리 모두 기다리지 않는다 · 폴백은 «끝냈다» 가 아니다
import { strict as assert } from "node:assert";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createOnceSignal, APP_ONBOARDED_RETRY_MS, APP_ONBOARDED_NONE_RETRY_MS, APP_ONBOARDED_KEYS_MAX } from "./managed-cp.js";

function mk(o: { answer?: (key: string, n: number) => boolean | Error; retryMs?: number; max?: number } = {}) {
  let clock = 1_000_000;
  const sent: Array<{ key: string; arg: string }> = [];
  const gate = createOnceSignal<string>({
    now: () => clock, retryMs: o.retryMs, max: o.max,
    async send(key, arg) {
      sent.push({ key, arg });
      const a = o.answer ? o.answer(key, sent.filter((s) => s.key === key).length) : true;
      if (a instanceof Error) throw a;
      return a;
    },
  });
  return { gate, sent, advance: (ms: number) => { clock += ms; } };
}

test("C1·C2 처음엔 보내고, 보낸 사람은 다시 묻지 않는다", async () => {
  const { gate, sent } = mk();
  assert.equal(await gate.signal("ws\nkim", "u1"), "sent");
  assert.deepEqual(sent, [{ key: "ws\nkim", arg: "u1" }]);
  for (let i = 0; i < 3; i++) assert.equal(await gate.signal("ws\nkim", "u1"), "skipped");
  assert.equal(sent.length, 1, "이미 알린 사람을 다시 보냈다");
});

test("C3 ★ 보낼 곳이 없으면(셀프호스트 · 계정 미연결) 간격 동안은 다시 묻지 않고, 간격이 지나면 다시 확인한다", async () => {
  //  1·2번째 확인은 «없음», 3번째에는 계정이 이어져 있다 — 영영 안 물으면 그 사람의 문은 재시작까지 안 닫힌다.
  const { gate, sent, advance } = mk({ answer: (_k, n) => n >= 3 });
  assert.equal(await gate.signal("ws\nkim", "u"), "none");
  advance(APP_ONBOARDED_NONE_RETRY_MS - 1);
  assert.equal(await gate.signal("ws\nkim", "u"), "skipped", "간격 전에 다시 물었다 — 셀프호스트가 부팅마다 조회한다");
  assert.equal(sent.length, 1);
  advance(1);
  assert.equal(await gate.signal("ws\nkim", "u"), "none", "간격이 지나도 다시 확인하지 않는다");
  assert.equal(sent.length, 2);
  advance(APP_ONBOARDED_NONE_RETRY_MS);
  assert.equal(await gate.signal("ws\nkim", "u"), "sent", "그새 이어진 계정에 알리지 못했다");
  advance(APP_ONBOARDED_NONE_RETRY_MS * 10);
  assert.equal(await gate.signal("ws\nkim", "u"), "skipped", "알린 뒤에도 다시 보낸다");
  assert.equal(sent.length, 3);
  assert.ok(APP_ONBOARDED_NONE_RETRY_MS > APP_ONBOARDED_RETRY_MS, "«없음» 을 실패보다 자주 확인한다");
});

test("C4 ★ 실패하면 간격을 두고 다시 보낸다 — 간격 전에는 두드리지 않고, 정각에는 다시 간다", async () => {
  const { gate, sent, advance } = mk({ answer: (_k, n) => (n === 1 ? new Error("CP down") : true) });
  assert.equal(await gate.signal("ws\nkim", "u"), "failed");
  advance(APP_ONBOARDED_RETRY_MS - 1);
  assert.equal(await gate.signal("ws\nkim", "u"), "skipped");
  assert.equal(sent.length, 1, "간격 전에 다시 보냈다 — 계정 서버가 죽었을 때 부팅마다 두드린다");
  advance(1);
  assert.equal(await gate.signal("ws\nkim", "u"), "sent");
  assert.equal(sent.length, 2, "간격이 지났는데 다시 안 보냈다 — 놓친 신호가 영영 안 간다");
  advance(APP_ONBOARDED_RETRY_MS * 3);
  assert.equal(await gate.signal("ws\nkim", "u"), "skipped");
  assert.equal(sent.length, 2);
  // 계속 실패하면 간격마다 한 번씩만
  const down = mk({ answer: () => new Error("down"), retryMs: 1000 });
  for (let i = 0; i < 5; i++) { await down.gate.signal("k", "u"); await down.gate.signal("k", "u"); down.advance(1000); }
  assert.equal(down.sent.length, 5);
  assert.equal(APP_ONBOARDED_RETRY_MS, 5 * 60 * 1000);
});

test("C5 같은 사람의 신호가 도는 중에 또 오면 겹쳐 보내지 않는다", async () => {
  let release: (v: boolean) => void = () => {};
  const sent: string[] = [];
  const gate = createOnceSignal<string>({ send: (key) => { sent.push(key); return new Promise<boolean>((r) => { release = r; }); } });
  const first = gate.signal("ws\nkim", "u");
  assert.equal(await gate.signal("ws\nkim", "u"), "skipped");
  release(true);
  assert.equal(await first, "sent");
  assert.deepEqual(sent, ["ws\nkim"]);
});

test("C6·C7 사람마다 · 워크스페이스마다 따로 센다 — 빈 키는 보내지 않는다", async () => {
  const { gate, sent } = mk();
  for (const k of ["a\nkim", "a\nlee", "b\nkim"]) assert.equal(await gate.signal(k, "u"), "sent");
  assert.equal(sent.length, 3, "한 사람이 다른 워크스페이스에서 마친 것을 «이미 알림» 으로 삼켰다");
  assert.equal(await gate.signal("", "u"), "skipped");
  assert.equal(sent.length, 3);
});

test("C8 기억 상한 — 직전에는 그대로, 도달하면 비우고 새 사람을 보낸다(다시 한 번씩 알릴 뿐이다)", async () => {
  const { gate, sent } = mk({ max: 3 });
  await gate.signal("k1", "u"); await gate.signal("k2", "u");
  assert.equal(gate.size(), 2);
  assert.equal(await gate.signal("k3", "u"), "sent");
  assert.equal(gate.size(), 3, "상한 전에 비웠다");
  assert.equal(await gate.signal("k1", "u"), "skipped", "상한에 찼다고 이미 아는 사람까지 비웠다");
  assert.equal(await gate.signal("k4", "u"), "sent");
  assert.equal(gate.size(), 1, "상한을 넘겨 계속 쌓는다");
  assert.equal(await gate.signal("k1", "u"), "sent");
  assert.equal(sent.length, 5);
  assert.ok(APP_ONBOARDED_KEYS_MAX >= 1000);
  // 꽉 찼을 때 «이미 아는 사람의 재시도» 는 비우지 않는다 — 비우면 재시도 한 번에 전원을 다시 알린다
  const full = mk({ max: 2, retryMs: 1000, answer: (k, n) => (k === "bad" && n === 1 ? new Error("down") : true) });
  assert.equal(await full.gate.signal("bad", "u"), "failed");
  assert.equal(await full.gate.signal("good", "u"), "sent");
  full.advance(1000);
  assert.equal(await full.gate.signal("bad", "u"), "sent");
  assert.equal(await full.gate.signal("good", "u"), "skipped", "재시도 하나가 기억을 통째로 비웠다");
  assert.equal(full.sent.length, 3);
});

// ── C9 배선 ─────────────────────────────────────────────────────────────────
function repoRoot(): string {
  let d = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(d, "package.json"))) return d;
    d = path.dirname(d);
  }
  throw new Error("레포 뿌리를 찾지 못했다");
}
const ROOT = repoRoot();
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8");
const CP = read("src/capabilities/delivery/managed-cp.ts");
const WELCOME = read("src/capabilities/delivery/welcome.ts");
const WHOAMI = read("src/capabilities/whoami.ts");
const FIRST_RUN = read("src/org/delivery/first-run.ts");

test("C9a ★ 처음 설정 반영이 완료 표식을 찍은 뒤에 계정 서버에 알린다", () => {
  const apply = WELCOME.slice(WELCOME.indexOf('restRead("me_welcome_apply"'));
  const call = 'void import("./managed-cp.js").then(({ signalAppOnboarded }) => signalAppOnboarded(user)).catch(';
  const mark = apply.indexOf("onboarded: true,"), signal = apply.indexOf(call), ret = apply.indexOf("return { ok: true, created, skipped,");   // 뒤의 칸은 판마다 다르다 — 앞머리만 고정한다
  assert.ok(mark > 0, "완료 표식을 못 찾았다 — 아래 순서 단언이 무의미해진다");
  assert.ok(signal > mark, "완료 표식보다 먼저 알린다(또는 안 알린다) — 끝내지 못한 설정으로 문이 닫힌다");
  assert.ok(ret > signal, "응답을 돌려준 뒤에 알린다");
  assert.doesNotMatch(apply.slice(mark, ret), /await [^\n]*signalAppOnboarded/, "처음 설정의 «끝냈다» 답이 계정 서버를 기다린다");
});

test("C9b 부팅(me)은 «끝냈다» 는 서버의 사실이 있을 때만, 기다리지 않고 알린다", () => {
  assert.match(WHOAMI, /if \(memberId && \(welcome as \{ onboarded\?: boolean \}\)\.onboarded === true\) \{\s*\n\s*void import\("\.\/delivery\/managed-cp\.js"\)\.then\(\(\{ signalAppOnboarded \}\) => signalAppOnboarded\(u as LivelyUser\)\)\.catch\(/,
    "부팅이 신호를 다시 보내지 않는다 — 끝내던 순간의 신호가 유실되면 그 사람은 웹에 영영 못 들어온다");
  assert.doesNotMatch(WHOAMI, /await [^\n]*signalAppOnboarded/, "부팅이 계정 서버를 기다린다");
  // 못 읽었을 때의 폴백은 «끝냈다» 가 아니다
  for (const m of WHOAMI.matchAll(/\{ firstRun: false, pending: false, lockSession: null([^}]*)\}/g)) assert.doesNotMatch(m[1], /onboarded: true/, "모를 때의 폴백이 «끝냈다» 고 말한다");
  assert.equal([...WHOAMI.matchAll(/\{ firstRun: false, pending: false, lockSession: null/g)].length, 2);
  assert.match(FIRST_RUN, /onboarded: !!facts\.onboardedAt,/);
  assert.match(FIRST_RUN, /if \(!memberId\) return \{ firstRun: false, pending: false, lockSession: null, onboarded: false, cardHidden: false \};/);
});

test("C9c 신호는 계정 서버의 완료 창구로, 워크스페이스를 키에 넣고, 계정 id 는 서버가 뽑는다", () => {
  const fn = CP.slice(CP.indexOf("const appOnboardedGate"), CP.indexOf("// ── CP 응답 모양"));
  assert.ok(fn.length > 200, "신호 함수를 못 잘랐다");
  assert.match(fn, /const t = await resolveCpTarget\(user, \{ optional: true \}\);\s*\n\s*if \(!t\) return false;/, "셀프호스트에서 던진다");
  assert.match(fn, /await callCp\(t, "\/api\/tenant\/app-onboarded", \{\}, \{ timeoutMs: 8_000 \}\);/, "본문에 무언가를 싣는다(계정 id 는 callCp 가 신원에서 뽑아 싣는다)");
  assert.match(fn, /const key = `\$\{currentTenant\(\)\?\.slug \?\? ""\}\\n\$\{userId\}`;/, "키에 워크스페이스가 없다 — 한 프로세스가 여러 워크스페이스를 받는다");
  assert.match(fn, /if \(!userId\) return "skipped";/);
  assert.doesNotMatch(fn, /throw /, "신호가 던진다 — 처음 설정 반영이 계정 서버 장애로 실패한다");
});
