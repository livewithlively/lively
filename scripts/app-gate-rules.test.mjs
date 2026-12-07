#!/usr/bin/env node
// #5965 앱 문 — «무엇을 띄울까» 의 판정(web/lib/app-gate-rules.ts). 순수 함수라 표로 돈다.
//
//  가입과 워크스페이스 만들기는 웹에서, 그 뒤는 데스크톱 앱에서 잇는다. 브라우저에서 아직 앱을 거치지 않은 사람에게는 홈 위 모달
//  (동료 초대 → 앱 받기 → 소개 → 앱에서 이어 하기)을 띄워 잠그고, 앱에서는 소개를 안 넘긴 처음 오는 사람에게 소개부터 보여 준다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  R. 무엇을 띄울까 — 상태 × 브라우저/앱 × 처음 설정 대상 × 초대 가능 × 저장된 자리 × 소개 넘김
//   R1  상태 없음(브라우저 · 앱)                                   → 없음
//   R2  브라우저 · 대기 · 초대 가능 · 저장 없음                    → 잠금 · 초대
//   R3  브라우저 · 대기 · 초대 불가 · 저장 없음                    → 잠금 · 앱 받기
//   R4  브라우저 · 대기 · 저장=앱 받기                             → 잠금 · 앱 받기
//   R5  브라우저 · 대기 · 저장=소개 3장                            → 잠금 · 소개 3장
//   R6  저장=소개, 장 번호 경계: 마지막 장(4) · 장 수(5) · 음수 · 소수 → 4 · 0 · 0 · 0
//   R7  브라우저 · 대기 · 저장=초대인데 지금은 초대 불가           → 잠금 · 앱 받기
//   R8  브라우저 · 대기 · 저장=앱에서 이어 하기                    → 잠금 · 앱에서 이어 하기
//   R9  브라우저 · 대기 · 소개 넘김 · 저장 없음                    → 잠금 · 앱에서 이어 하기
//   R10 브라우저 · 마침                                            → 없음
//   R11 앱 · 처음 · 소개 안 넘김 · 저장 없음(상태는 마침 — 앱 입장이 먼저 닫는다) → 소개 0장
//   R12 앱 · 처음 · 저장=소개 2장                                  → 소개 2장
//   R13 앱 · 처음 · 저장=앱 받기(웹에서 소개 전에 멈춤)            → 소개 0장
//   R14 앱 · 처음 · 저장=앱에서 이어 하기                          → 없음
//   R15 앱 · 처음 · 소개 넘김                                      → 없음
//   R16 앱 · 처음 아님                                             → 없음
//  T. 남기는 자리 — 처음 설정의 진행 칸에 얹는다
//   T1  초대 · 앱 받기 · 소개 · 앞선 진행 없음                     → 장면 intro + gate
//   T2  앱에서 이어 하기 · 앞선 진행 없음                          → 장면 name + gate
//   T3  앞선 진행이 더 나아감(upload)                              → 그 장면 · 상태 그대로 + gate(덮어쓰면 이름부터 다시 묻는다)
//   T4  앞선 진행이 이름 장면(이름을 적어 둠)                      → 적어 둔 것 유지 + 장면은 걸음대로
//   T5  앞선 진행 undefined · null                                 → T1 과 같다
//  S. 저장된 자리 읽기 — 정상 / 모르는 장면 · 객체 아님 → null / 장 번호가 깨짐 → 0 · 소수는 내림
//  U. 앞선 진행 읽기 — 정상 / 장면 없음 · 상태가 배열 · 객체 아님 → null
//  N. 다음 걸음 — 초대 → 앱 받기 → 소개 → 앱에서 이어 하기 → (그대로)
//  E. 초대 주소 — E1 쉼표 E2 공백·줄바꿈·세미콜론 E3 대문자·중복 E4 모양 아님 E5 내 주소 E6 빈 글 E7 내 주소 모름
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const out = mkdtempSync(path.join(tmpdir(), "app-gate-rules-"));
execFileSync(path.join(path.resolve(import.meta.dirname, ".."), "node_modules/.bin/tsc"),
  [path.join(root, "web/lib/app-gate-rules.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const { gatePlan, gateProgress, nextGateStep, parseInviteEmails, readGateSaved, readPrior, clampSlide, GATE_STEPS } = await import(path.join(out, "app-gate-rules.js"));

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

const SLIDES = 5;
const web = (o = {}) => ({ state: "pending", inDesktop: false, firstRun: true, canInvite: true, saved: null, introSeen: false, slides: SLIDES, ...o });
const app = (o = {}) => ({ state: "done", inDesktop: true, firstRun: true, canInvite: false, saved: null, introSeen: false, slides: SLIDES, ...o });
const NONE = { mode: "none" };
const lock = (step, slide = 0) => ({ mode: "web-lock", step, slide });

t("R1 ★ 상태가 없으면 아무것도 띄우지 않는다 — 브라우저든 앱이든(셀프호스트 · 이 정책 전의 구성원 · 못 읽음)", () => {
  assert.deepEqual(gatePlan(web({ state: null })), NONE);
  assert.deepEqual(gatePlan(app({ state: null })), NONE);
});
t("R2 ★ 브라우저 · 대기 · 관리자 · 처음 — 잠그고 동료 초대부터", () => assert.deepEqual(gatePlan(web()), lock("invite")));
t("R3 ★ 브라우저 · 대기 · 초대할 수 없는 사람 — 잠그고 앱 받기부터(초대 장면은 없다)", () => assert.deepEqual(gatePlan(web({ canInvite: false })), lock("get")));
t("R4 브라우저 · 대기 · 앱 받기에서 나갔다 — 앱 받기에서 잇는다", () => assert.deepEqual(gatePlan(web({ saved: { step: "get", slide: 0 } })), lock("get")));
t("R5 ★ 브라우저 · 대기 · 소개 3장에서 나갔다 — 그 장에서 잇는다", () => assert.deepEqual(gatePlan(web({ saved: { step: "intro", slide: 3 } })), lock("intro", 3)));
t("R6 ★ 장 번호 경계 — 마지막 장(4)은 그대로, 장 수(5) · 음수 · 소수는 첫 장", () => {
  assert.deepEqual(gatePlan(web({ saved: { step: "intro", slide: 4 } })), lock("intro", 4));
  assert.deepEqual(gatePlan(web({ saved: { step: "intro", slide: 5 } })), lock("intro", 0));
  assert.deepEqual(gatePlan(web({ saved: { step: "intro", slide: -1 } })), lock("intro", 0));
  assert.deepEqual(gatePlan(web({ saved: { step: "intro", slide: 2.5 } })), lock("intro", 0));
  assert.equal(clampSlide(4, 5), 4); assert.equal(clampSlide(5, 5), 0); assert.equal(clampSlide(0, 0), 0);
});
t("R7 초대에서 나갔는데 지금은 초대할 수 없다(역할이 바뀜) — 앱 받기로", () => assert.deepEqual(gatePlan(web({ canInvite: false, saved: { step: "invite", slide: 0 } })), lock("get")));
t("R8 ★ [온보딩 이어서 하기] 를 누른 뒤 브라우저로 돌아왔다 — «앱에서 이어 하기» 에 선다(처음부터 다시 돌지 않는다)", () => {
  assert.deepEqual(gatePlan(web({ saved: { step: "handoff", slide: 0 } })), lock("handoff"));
});
t("R9 소개를 다른 기기에서 이미 넘겼다 — 저장된 자리가 없어도 «앱에서 이어 하기»", () => {
  assert.deepEqual(gatePlan(web({ introSeen: true })), lock("handoff"));
  assert.deepEqual(gatePlan(web({ introSeen: true, saved: { step: "get", slide: 0 } })), lock("handoff"));
});
t("R10 ★ 브라우저 · 마침 — 띄우지 않는다(앱을 거친 사람은 웹도 쓴다). 처음 설정 대상이어도 마찬가지", () => {
  assert.deepEqual(gatePlan(web({ state: "done" })), NONE);
  assert.deepEqual(gatePlan(web({ state: "done", saved: { step: "intro", slide: 2 } })), NONE);
});
t("R11 ★ 앱 · 처음 오는 사람 · 소개를 아직 안 넘김 — 소개 모달(첫 장). 문이 이미 닫혀 있어도 뜬다(앱 입장이 먼저 닫는다)", () => {
  assert.deepEqual(gatePlan(app()), { mode: "app-intro", slide: 0 });
  assert.deepEqual(gatePlan(app({ state: "pending" })), { mode: "app-intro", slide: 0 });
});
t("R12 ★ 앱 · 웹에서 소개 2장까지 봤다 — 그 장부터", () => assert.deepEqual(gatePlan(app({ saved: { step: "intro", slide: 2 } })), { mode: "app-intro", slide: 2 }));
t("R13 앱 · 웹에서 소개 전에 멈췄다(초대 · 앱 받기) — 소개 첫 장", () => {
  assert.deepEqual(gatePlan(app({ saved: { step: "get", slide: 0 } })), { mode: "app-intro", slide: 0 });
  assert.deepEqual(gatePlan(app({ saved: { step: "invite", slide: 3 } })), { mode: "app-intro", slide: 0 });
});
t("R14 ★ 앱 · 웹에서 [온보딩 이어서 하기] 까지 눌렀다 — 소개를 다시 띄우지 않는다", () => assert.deepEqual(gatePlan(app({ saved: { step: "handoff", slide: 0 } })), NONE));
t("R15 앱 · 소개를 이미 넘겼다 — 띄우지 않는다", () => assert.deepEqual(gatePlan(app({ introSeen: true })), NONE));
t("R16 ★ 앱 · 처음 설정 대상이 아니다(이미 쓰던 사람) — 띄우지 않는다", () => assert.deepEqual(gatePlan(app({ firstRun: false })), NONE));

t("T1 초대 · 앱 받기 · 소개에서 남기는 자리 — 처음 설정의 인사 장면에 얹는다", () => {
  for (const step of ["invite", "get", "intro"]) assert.deepEqual(gateProgress(step, 2), { scene: "intro", state: { scene: "intro", gate: { step, slide: 2 } } });
});
t("T2 ★ [온보딩 이어서 하기] 뒤에 남기는 자리 — 이름 장면(앱에서 처음 설정을 열면 인사를 건너뛴다)", () => {
  assert.deepEqual(gateProgress("handoff", 0), { scene: "name", state: { scene: "name", gate: { step: "handoff", slide: 0 } } });
});
t("T3 ★ 처음 설정을 더 나아간 사람의 자리는 건드리지 않는다 — 문 자리만 얹는다", () => {
  const prior = { scene: "upload", state: { scene: "upload", name: "김하나", nameSet: true, uploaded: 3 } };
  for (const step of ["get", "intro", "handoff"]) {
    assert.deepEqual(gateProgress(step, 1, prior), { scene: "upload", state: { scene: "upload", name: "김하나", nameSet: true, uploaded: 3, gate: { step, slide: 1 } } });
  }
  assert.deepEqual(prior.state, { scene: "upload", name: "김하나", nameSet: true, uploaded: 3 }, "받은 진행을 고쳐 쓴다");
});
t("T4 이름 장면에 머문 진행 — 적어 둔 것은 지키고 장면은 걸음대로", () => {
  const prior = { scene: "name", state: { scene: "name", name: "김하나", nameSet: false } };
  assert.deepEqual(gateProgress("intro", 0, prior), { scene: "intro", state: { scene: "intro", name: "김하나", nameSet: false, gate: { step: "intro", slide: 0 } } });
  assert.deepEqual(gateProgress("handoff", 0, prior), { scene: "name", state: { scene: "name", name: "김하나", nameSet: false, gate: { step: "handoff", slide: 0 } } });
});
t("T5 앞선 진행이 없으면(undefined · null) T1 과 같다", () => {
  assert.deepEqual(gateProgress("get", 0, null), gateProgress("get", 0));
  assert.deepEqual(gateProgress("get", 0, undefined), { scene: "intro", state: { scene: "intro", gate: { step: "get", slide: 0 } } });
});

t("S 저장된 자리 읽기 — 정상은 그대로, 모르는 장면 · 객체 아님은 null, 깨진 장 번호는 0 · 소수는 내림", () => {
  assert.deepEqual(readGateSaved({ step: "intro", slide: 3 }), { step: "intro", slide: 3 });
  for (const bad of [null, undefined, "intro", 3, {}, { step: "welcome", slide: 1 }, { step: 1 }, { slide: 2 }]) assert.equal(readGateSaved(bad), null, JSON.stringify(bad));
  assert.deepEqual(readGateSaved({ step: "get" }), { step: "get", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "intro", slide: "3" }), { step: "intro", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "intro", slide: NaN }), { step: "intro", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "intro", slide: -2 }), { step: "intro", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "intro", slide: 2.9 }), { step: "intro", slide: 2 });
});
t("U 앞선 진행 읽기 — 장면과 상태(객체)가 있을 때만", () => {
  assert.deepEqual(readPrior({ at: "x", scene: "upload", state: { a: 1 } }), { scene: "upload", state: { a: 1 } });
  for (const bad of [null, undefined, "x", {}, { scene: "upload" }, { scene: "", state: {} }, { scene: "upload", state: [] }, { scene: "upload", state: null }, { state: { a: 1 } }]) {
    assert.equal(readPrior(bad), null, JSON.stringify(bad));
  }
});
t("N 다음 걸음 — 초대 → 앱 받기 → 소개 → 앱에서 이어 하기, 끝에서는 그대로", () => {
  assert.deepEqual([...GATE_STEPS], ["invite", "get", "intro", "handoff"]);
  assert.equal(nextGateStep("invite"), "get"); assert.equal(nextGateStep("get"), "intro");
  assert.equal(nextGateStep("intro"), "handoff"); assert.equal(nextGateStep("handoff"), "handoff");
});

t("E1·E2 초대 주소 — 쉼표 · 공백 · 줄바꿈 · 세미콜론으로 나눈다", () => {
  assert.deepEqual(parseInviteEmails("a@x.com, b@x.com", "me@x.com").ok, ["a@x.com", "b@x.com"]);
  assert.deepEqual(parseInviteEmails("a@x.com\nb@x.com;c@x.com  d@x.com", "me@x.com").ok, ["a@x.com", "b@x.com", "c@x.com", "d@x.com"]);
});
t("E3 대문자는 소문자로, 같은 주소는 한 번만", () => {
  assert.deepEqual(parseInviteEmails("A@X.com, a@x.com,a@x.COM", null), { ok: ["a@x.com"], bad: [], self: false });
});
t("E4 ★ 이메일 모양이 아닌 조각은 보내지 않고 따로 돌려준다", () => {
  assert.deepEqual(parseInviteEmails("a@x.com, 김하나, b@x, @x.com", null), { ok: ["a@x.com"], bad: ["김하나", "b@x", "@x.com"], self: false });
});
t("E5 ★ 내 주소는 초대 목록에 넣지 않는다(대소문자 무관)", () => {
  assert.deepEqual(parseInviteEmails("Me@X.com, a@x.com", "me@x.com"), { ok: ["a@x.com"], bad: [], self: true });
  assert.deepEqual(parseInviteEmails("me@x.com", " ME@x.com "), { ok: [], bad: [], self: true });
});
t("E6 빈 글 · 구분자뿐 — 아무것도 없다", () => {
  for (const s of ["", "  ", ",;\n", null, undefined]) assert.deepEqual(parseInviteEmails(s, "me@x.com"), { ok: [], bad: [], self: false });
});
t("E7 내 주소를 모르면(null · 빈 값) 내 주소 판정을 하지 않는다", () => {
  assert.deepEqual(parseInviteEmails("me@x.com", null), { ok: ["me@x.com"], bad: [], self: false });
  assert.deepEqual(parseInviteEmails("me@x.com", ""), { ok: ["me@x.com"], bad: [], self: false });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
