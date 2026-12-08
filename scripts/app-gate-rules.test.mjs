#!/usr/bin/env node
// #5965 앱 문 — «무엇을 띄울까» 의 판정(web/lib/app-gate-rules.ts). 순수 함수라 표로 돈다.
//
//  가입과 워크스페이스 만들기는 웹에서, 그 뒤는 데스크톱 앱에서 잇는다. 브라우저에서 아직 앱을 거치지 않은 사람에게는 홈 위 모달
//  (동료 초대 → 앱 받기 → 받는 중 → 설치 안내 → 앱에서 이어 하기)을 띄워 잠근다. 앱에서는 모달을 띄우지 않는다(2026-12-08 원준 —
//  처음 오는 사람은 곧장 연결 화면으로 간다).
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  R. 무엇을 띄울까 — 상태 × 브라우저/앱 × 초대 가능 × 저장된 자리
//   R1  상태 없음(브라우저 · 앱)                                   → 없음
//   R2  브라우저 · 대기 · 초대 가능 · 저장 없음                    → 잠금 · 초대
//   R3  브라우저 · 대기 · 초대 불가 · 저장 없음                    → 잠금 · 앱 받기
//   R4  브라우저 · 대기 · 저장=앱 받기                             → 잠금 · 앱 받기
//   R5  브라우저 · 대기 · 저장=받는 중 · 설치 안내                  → 그 자리 그대로
//   R6  브라우저 · 대기 · 저장=옛 «설치 안내(intro)»(옛 장 번호 무엇이든) → 잠금 · 설치 안내(받기를 이미 누른 자리다)
//   R7  브라우저 · 대기 · 저장=초대인데 지금은 초대 불가           → 잠금 · 앱 받기
//   R8  브라우저 · 대기 · 저장=앱에서 이어 하기                    → 잠금 · 앱에서 이어 하기
//   R10 브라우저 · 마침                                            → 없음
//   R11 앱 — 처음이든 아니든 · 저장이 무엇이든 · 대기든 마침이든    → 없음(앱에는 모달이 없다)
//  T. 남기는 자리 — 처음 설정의 진행 칸에 얹는다
//   T1  초대 · 앱 받기 · 앞선 진행 없음                            → 장면 intro + gate(장 번호는 늘 0)
//   T2  받는 중 · 설치 안내 · 앱에서 이어 하기 · 앞선 진행 없음     → 장면 name + gate(받기를 눌렀다)
//   T3  앞선 진행이 더 나아감(ai)                                  → 그 장면 · 상태 그대로 + gate
//   T4  앞선 진행이 이름 장면(이름을 적어 둠)                      → 적어 둔 것 유지 + 장면은 걸음대로
//   T5  앞선 진행 undefined · null                                 → T1 과 같다
//   T6  올린 파일 — 수와 «다 올라갔나» 를 얹는다 / 0 이면 칸을 만들지 않는다
//   T7  올린 파일 수는 줄이지 않는다 — 이 탭이 모르는 올리기(앞선 진행에 더 큰 수)는 그 수와 그 «끝» 을 지킨다
//   T8  경계 — 앞선 수와 정확히 같으면 이 탭의 «끝» 이 이긴다
//  G. 올린 파일 읽기 — 정상 / 수 없음 · 0 · 음수 · 글자 → 0 · 끝 아님 / 수 0 인데 끝=true → 끝 아님 / 소수는 내림
//  S. 저장된 자리 읽기 — 정상 / 옛 intro → install / 모르는 장면 · 객체 아님 → null / 장 번호가 깨짐 → 0 · 소수는 내림
//  U. 앞선 진행 읽기 — 정상 / 장면 없음 · 상태가 배열 · 객체 아님 → null
//  N. 다음 걸음 — 초대 → 앱 받기 → 받는 중 → 설치 안내 → 앱에서 이어 하기 → (그대로)
//  D. 받은 양의 얼굴
//   D1  보내는 중 + 전체를 안다           → 퍼센트(내림) · 받은 양 · 전체
//   D2  경계 — 99.99% 는 99(100 은 «다 받음» 상태에서만) · 받은 양이 전체를 넘어도 99 · 전체로 자른다
//   D3  시작(starting) · 받은 양 0        → 0%
//   D4  전체를 모른다(null · 0)           → 받은 양만
//   D5  다 받음 / 끊김 / 원본에서 직접    → done / stopped / blind
//   D6  모름(unknown · 못 읽음 null · 모르는 상태 글자) — 기다린 시간이 한도 이하면 waiting, 넘으면 blind(경계: 정확히 한도 = waiting)
//   D7  받은 양이 숫자가 아님 · 음수      → 0 으로
//  B. 바이트 — 0 · 음수 · NaN → 0.0 MB / 10 MB 아래 소수 한 자리 / 10 MB 부터 내림 정수 / 1024 MB 부터 GB
//  I. 설치 안내 — 맥 · 윈도우가 다르고(파일 이름) 마지막 걸음은 둘 다 «라이블리 열기» / 그 밖은 받는 곳 안내 / 걸음은 셋
//  P. 진행 번호 꼴 — 16~64자 영숫자 · _ · -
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
const M = await import(path.join(out, "app-gate-rules.js"));
const { gatePlan, gateProgress, nextGateStep, parseInviteEmails, readGateSaved, readPrior, GATE_STEPS } = M;
//  새 함수는 이름으로 꺼낸다 — 고치기 전 코드에는 없어서, 없으면 그 행이 «함수가 아니다» 로 빨갛게 떨어진다.
const { readGateUpload, dlFace, fmtBytes, installSteps, PID_RE, DL_WAIT_MS } = M;

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

const web = (o = {}) => ({ state: "pending", inDesktop: false, firstRun: true, canInvite: true, saved: null, ...o });
const app = (o = {}) => ({ state: "done", inDesktop: true, firstRun: true, canInvite: false, saved: null, ...o });
const NONE = { mode: "none" };
const lock = (step) => ({ mode: "web-lock", step });

t("R1 ★ 상태가 없으면 아무것도 띄우지 않는다 — 브라우저든 앱이든(셀프호스트 · 이 정책 전의 구성원 · 못 읽음)", () => {
  assert.deepEqual(gatePlan(web({ state: null })), NONE);
  assert.deepEqual(gatePlan(app({ state: null })), NONE);
});
t("R2 ★ 브라우저 · 대기 · 관리자 · 처음 — 잠그고 동료 초대부터", () => assert.deepEqual(gatePlan(web()), lock("invite")));
t("R3 ★ 브라우저 · 대기 · 초대할 수 없는 사람 — 잠그고 앱 받기부터(초대 장면은 없다)", () => assert.deepEqual(gatePlan(web({ canInvite: false })), lock("get")));
t("R4 브라우저 · 대기 · 앱 받기에서 나갔다 — 앱 받기에서 잇는다", () => assert.deepEqual(gatePlan(web({ saved: { step: "get", slide: 0 } })), lock("get")));
t("R5 ★ 브라우저 · 대기 · 받는 중 · 설치 안내에서 나갔다 — 그 자리에서 잇는다", () => {
  assert.deepEqual(gatePlan(web({ saved: { step: "recv", slide: 0 } })), lock("recv"));
  assert.deepEqual(gatePlan(web({ saved: { step: "install", slide: 0 } })), lock("install"));
});
t("R6 ★ 옛 «설치 안내(intro)» 에서 나간 사람 — 설치 안내에 선다(받기를 이미 눌렀다). 옛 장 번호는 판정에 쓰지 않는다", () => {
  for (const slide of [0, 3, 4, 99, -1, 2.5]) assert.deepEqual(gatePlan(web({ saved: readGateSaved({ step: "intro", slide }) })), lock("install"), String(slide));
});
t("R7 초대에서 나갔는데 지금은 초대할 수 없다(역할이 바뀜) — 앱 받기로", () => assert.deepEqual(gatePlan(web({ canInvite: false, saved: { step: "invite", slide: 0 } })), lock("get")));
t("R8 ★ [라이블리 앱 열기] 를 누른 뒤 브라우저로 돌아왔다 — «앱에서 이어 하기» 에 선다(처음부터 다시 돌지 않는다)", () => {
  assert.deepEqual(gatePlan(web({ saved: { step: "handoff", slide: 0 } })), lock("handoff"));
});
t("R10 ★ 브라우저 · 마침 — 띄우지 않는다(앱을 거친 사람은 웹도 쓴다). 처음 설정 대상이어도 마찬가지", () => {
  assert.deepEqual(gatePlan(web({ state: "done" })), NONE);
  assert.deepEqual(gatePlan(web({ state: "done", saved: { step: "install", slide: 2 } })), NONE);
});
t("R11 ★ 앱에는 모달이 없다 — 처음이든 아니든, 웹에서 어디까지 왔든, 문이 대기든 마침이든", () => {
  for (const state of ["done", "pending"]) for (const firstRun of [true, false]) {
    for (const saved of [null, { step: "invite", slide: 0 }, { step: "get", slide: 0 }, { step: "recv", slide: 0 }, { step: "install", slide: 2 }, { step: "handoff", slide: 0 }]) {
      assert.deepEqual(gatePlan(app({ state, firstRun, saved })), NONE, JSON.stringify({ state, firstRun, saved }));
    }
  }
});

t("T1 초대 · 앱 받기에서 남기는 자리 — 처음 설정의 인사 장면에 얹는다(장 번호는 늘 0)", () => {
  for (const step of ["invite", "get"]) assert.deepEqual(gateProgress(step), { scene: "intro", state: { scene: "intro", gate: { step, slide: 0 } } });
});
t("T2 ★ 받기를 누른 뒤(받는 중 · 설치 안내 · 앱에서 이어 하기)에 남기는 자리 — 인사 다음 장면", () => {
  for (const step of ["recv", "install", "handoff"]) assert.deepEqual(gateProgress(step), { scene: "name", state: { scene: "name", gate: { step, slide: 0 } } });
});
t("T3 ★ 처음 설정을 더 나아간 사람의 자리는 건드리지 않는다 — 문 자리만 얹는다", () => {
  const prior = { scene: "ai", state: { scene: "ai", name: "김하나", nameSet: true, uploaded: 3 } };
  for (const step of ["get", "recv", "install", "handoff"]) {
    assert.deepEqual(gateProgress(step, prior), { scene: "ai", state: { scene: "ai", name: "김하나", nameSet: true, uploaded: 3, uploadDone: false, gate: { step, slide: 0 } } });
  }
  assert.deepEqual(prior.state, { scene: "ai", name: "김하나", nameSet: true, uploaded: 3 }, "받은 진행을 고쳐 쓴다");
});
t("T4 이름 장면에 머문 진행 — 적어 둔 것은 지키고 장면은 걸음대로", () => {
  const prior = { scene: "name", state: { scene: "name", name: "김하나", nameSet: false } };
  assert.deepEqual(gateProgress("get", prior), { scene: "intro", state: { scene: "intro", name: "김하나", nameSet: false, gate: { step: "get", slide: 0 } } });
  assert.deepEqual(gateProgress("handoff", prior), { scene: "name", state: { scene: "name", name: "김하나", nameSet: false, gate: { step: "handoff", slide: 0 } } });
});
t("T5 앞선 진행이 없으면(undefined · null) T1 과 같다", () => {
  assert.deepEqual(gateProgress("get", null), gateProgress("get"));
  assert.deepEqual(gateProgress("get", undefined), { scene: "intro", state: { scene: "intro", gate: { step: "get", slide: 0 } } });
});
t("T6 ★ 받는 동안 올린 파일 — 수와 «다 올라갔나» 를 얹는다. 올린 것이 없으면 칸을 만들지 않는다", () => {
  assert.deepEqual(gateProgress("recv", null, { uploaded: 4, uploadDone: false }).state, { scene: "name", uploaded: 4, uploadDone: false, gate: { step: "recv", slide: 0 } });
  assert.deepEqual(gateProgress("install", null, { uploaded: 4, uploadDone: true }).state, { scene: "name", uploaded: 4, uploadDone: true, gate: { step: "install", slide: 0 } });
  for (const up of [null, undefined, { uploaded: 0, uploadDone: false }, { uploaded: 0, uploadDone: true }]) {
    assert.deepEqual(gateProgress("recv", null, up).state, { scene: "name", gate: { step: "recv", slide: 0 } }, JSON.stringify(up));
  }
});
t("T7 ★ 올린 파일 수는 줄이지 않는다 — 이 탭이 모르는 올리기가 앞선 진행에 있으면 그 수와 그 «끝» 을 지킨다", () => {
  const prior = { scene: "name", state: { scene: "name", uploaded: 9, uploadDone: true } };
  assert.deepEqual(gateProgress("install", prior, { uploaded: 2, uploadDone: false }).state, { scene: "name", uploaded: 9, uploadDone: true, gate: { step: "install", slide: 0 } });
  assert.deepEqual(gateProgress("install", prior, null).state, { scene: "name", uploaded: 9, uploadDone: true, gate: { step: "install", slide: 0 } });
  //  이 탭이 더 올렸다 — 이 탭의 수와 «끝» 이 이긴다(아직 올라가는 중이면 끝이 아니다)
  assert.deepEqual(gateProgress("install", prior, { uploaded: 12, uploadDone: false }).state, { scene: "name", uploaded: 12, uploadDone: false, gate: { step: "install", slide: 0 } });
});
t("T8 경계 — 앞선 수와 정확히 같으면 이 탭의 «끝» 이 이긴다(하나 적으면 앞선 것이 이긴다)", () => {
  const prior = { scene: "name", state: { scene: "name", uploaded: 5, uploadDone: false } };
  assert.equal(gateProgress("install", prior, { uploaded: 5, uploadDone: true }).state.uploadDone, true);
  assert.equal(gateProgress("install", prior, { uploaded: 4, uploadDone: true }).state.uploadDone, false);
  assert.equal(gateProgress("install", prior, { uploaded: 4, uploadDone: true }).state.uploaded, 5);
});

t("G 올린 파일 읽기 — 수가 없거나 0 · 음수 · 글자면 «올린 것 없음», 수 없이 끝만 있으면 끝이 아니다, 소수는 내림", () => {
  assert.deepEqual(readGateUpload({ uploaded: 3, uploadDone: true }), { uploaded: 3, uploadDone: true });
  assert.deepEqual(readGateUpload({ uploaded: 3 }), { uploaded: 3, uploadDone: false });
  assert.deepEqual(readGateUpload({ uploaded: 3, uploadDone: "true" }), { uploaded: 3, uploadDone: false });
  assert.deepEqual(readGateUpload({ uploaded: 3.9, uploadDone: true }), { uploaded: 3, uploadDone: true });
  for (const bad of [null, undefined, "x", 7, [], {}, { uploaded: 0, uploadDone: true }, { uploaded: -2, uploadDone: true }, { uploaded: "3", uploadDone: true }, { uploaded: NaN, uploadDone: true }, { uploadDone: true }]) {
    assert.deepEqual(readGateUpload(bad), { uploaded: 0, uploadDone: false }, JSON.stringify(bad));
  }
});

t("S 저장된 자리 읽기 — 정상은 그대로, 옛 intro 는 설치 안내로, 모르는 장면 · 객체 아님은 null, 깨진 장 번호는 0 · 소수는 내림", () => {
  for (const step of ["invite", "get", "recv", "install", "handoff"]) assert.deepEqual(readGateSaved({ step, slide: 3 }), { step, slide: 3 }, step);
  assert.deepEqual(readGateSaved({ step: "intro", slide: 3 }), { step: "install", slide: 3 });
  for (const bad of [null, undefined, "intro", 3, {}, { step: "welcome", slide: 1 }, { step: 1 }, { slide: 2 }, { step: "constructor" }, { step: "toString" }, { step: "__proto__" }]) assert.equal(readGateSaved(bad), null, JSON.stringify(bad));
  assert.deepEqual(readGateSaved({ step: "get" }), { step: "get", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "install", slide: "3" }), { step: "install", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "install", slide: NaN }), { step: "install", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "install", slide: -2 }), { step: "install", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "install", slide: 2.9 }), { step: "install", slide: 2 });
});
t("U 앞선 진행 읽기 — 장면과 상태(객체)가 있을 때만", () => {
  assert.deepEqual(readPrior({ at: "x", scene: "upload", state: { a: 1 } }), { scene: "upload", state: { a: 1 } });
  for (const bad of [null, undefined, "x", {}, { scene: "upload" }, { scene: "", state: {} }, { scene: "upload", state: [] }, { scene: "upload", state: null }, { state: { a: 1 } }]) {
    assert.equal(readPrior(bad), null, JSON.stringify(bad));
  }
});
t("N 다음 걸음 — 초대 → 앱 받기 → 받는 중 → 설치 안내 → 앱에서 이어 하기, 끝에서는 그대로", () => {
  assert.deepEqual([...GATE_STEPS], ["invite", "get", "recv", "install", "handoff"]);
  assert.equal(nextGateStep("invite"), "get"); assert.equal(nextGateStep("get"), "recv"); assert.equal(nextGateStep("recv"), "install");
  assert.equal(nextGateStep("install"), "handoff"); assert.equal(nextGateStep("handoff"), "handoff");
});

const MB = 1024 * 1024;
t("D1 ★ 보내는 중 · 전체를 안다 — 퍼센트는 내림, 받은 양과 전체를 함께", () => {
  assert.deepEqual(dlFace({ state: "sending", sent: 78 * MB, total: 210 * MB }, 500), { kind: "progress", pct: 37, sent: 78 * MB, total: 210 * MB });
  assert.deepEqual(dlFace({ state: "sending", sent: 1, total: 3 }, 0), { kind: "progress", pct: 33, sent: 1, total: 3 });
});
t("D2 ★ 경계 — 100 은 «다 받음» 상태에서만이다: 99.99% 도, 받은 양이 전체와 같거나 넘어도 99", () => {
  assert.equal(dlFace({ state: "sending", sent: 9999, total: 10000 }, 0).pct, 99);
  assert.deepEqual(dlFace({ state: "sending", sent: 10000, total: 10000 }, 0), { kind: "progress", pct: 99, sent: 10000, total: 10000 });
  assert.deepEqual(dlFace({ state: "sending", sent: 12000, total: 10000 }, 0), { kind: "progress", pct: 99, sent: 10000, total: 10000 });
  assert.equal(dlFace({ state: "sending", sent: 9900, total: 10000 }, 0).pct, 99);
  assert.equal(dlFace({ state: "sending", sent: 9899, total: 10000 }, 0).pct, 98);
});
t("D3 시작했고 아직 받은 것이 없다 — 0%", () => {
  assert.deepEqual(dlFace({ state: "starting", sent: 0, total: 500 }, 0), { kind: "progress", pct: 0, sent: 0, total: 500 });
});
t("D4 전체를 모른다(null · 0) — 받은 양만 보인다", () => {
  assert.deepEqual(dlFace({ state: "sending", sent: 5 * MB, total: null }, 0), { kind: "counting", sent: 5 * MB });
  assert.deepEqual(dlFace({ state: "sending", sent: 5 * MB, total: 0 }, 0), { kind: "counting", sent: 5 * MB });
});
t("D5 ★ 다 받음 · 끊김 · 원본에서 직접 받는 중 — 받은 양 · 기다린 시간과 무관하다", () => {
  for (const w of [0, 999999]) {
    assert.deepEqual(dlFace({ state: "done", sent: 1, total: 9 }, w), { kind: "done" });
    assert.deepEqual(dlFace({ state: "aborted", sent: 1, total: 9 }, w), { kind: "stopped" });
    assert.deepEqual(dlFace({ state: "direct", sent: 0, total: null }, w), { kind: "blind" });
  }
});
t("D6 ★ 시작을 못 봤다(unknown · 못 읽음 · 모르는 글자) — 한도까지는 기다림, 넘으면 «모른다» (경계: 정확히 한도는 아직 기다림)", () => {
  assert.equal(DL_WAIT_MS, 8000);
  for (const p of [{ state: "unknown", sent: 0, total: null }, null, { state: "weird", sent: 5, total: 9 }]) {
    assert.deepEqual(dlFace(p, 0), { kind: "waiting" }, JSON.stringify(p));
    assert.deepEqual(dlFace(p, DL_WAIT_MS), { kind: "waiting" }, JSON.stringify(p));
    assert.deepEqual(dlFace(p, DL_WAIT_MS + 1), { kind: "blind" }, JSON.stringify(p));
  }
});
t("D7 받은 양이 숫자가 아니거나 음수면 0 으로 본다", () => {
  for (const sent of [NaN, -5, Infinity]) assert.equal(dlFace({ state: "sending", sent, total: 100 }, 0).sent, 0, String(sent));
  assert.deepEqual(dlFace({ state: "sending", sent: NaN, total: null }, 0), { kind: "counting", sent: 0 });
});

t("B 바이트 — 10 MB 아래는 소수 한 자리, 10 MB 부터 내림 정수, 1024 MB 부터 GB(경계 포함)", () => {
  for (const z of [0, -1, NaN]) assert.equal(fmtBytes(z), "0.0 MB", String(z));
  assert.equal(fmtBytes(1.5 * MB), "1.5 MB");
  assert.equal(fmtBytes(10 * MB - 1), "10.0 MB");
  assert.equal(fmtBytes(10 * MB), "10 MB");
  assert.equal(fmtBytes(210.9 * MB), "210 MB");
  assert.equal(fmtBytes(220242487), "210 MB", "지금 맥 설치 파일의 크기");
  assert.equal(fmtBytes(1024 * MB - 1), "1023 MB");
  assert.equal(fmtBytes(1024 * MB), "1.0 GB");
  assert.equal(fmtBytes(1536 * MB), "1.5 GB");
});

t("I ★ 설치 안내 — 맥과 윈도우는 파일이 다르다. 걸음은 셋이고 마지막은 «라이블리 열기»", () => {
  const mac = installSteps("mac"), win = installSteps("win");
  assert.equal(mac.length, 3); assert.equal(win.length, 3);
  assert.match(mac[0].d, /\.dmg/); assert.doesNotMatch(mac.map((x) => x.d).join(" "), /\.exe/);
  assert.match(win[0].d, /Lively-Setup\.exe/); assert.doesNotMatch(win.map((x) => x.d).join(" "), /\.dmg|응용 프로그램/);
  assert.match(mac[1].d, /응용 프로그램/);
  assert.equal(mac[2].t, win[2].t);
  for (const x of [...mac, ...win]) { assert.ok(x.t.trim()); assert.ok(x.d.trim()); }
  //  그 밖(리눅스 · 모름) — 받는 곳에서 고르라고 한다. 맥 · 윈도우의 파일 이름을 말하지 않는다.
  for (const os of ["linux", null]) {
    const other = installSteps(os);
    assert.equal(other.length, 3, String(os));
    assert.doesNotMatch(other.map((x) => x.d).join(" "), /\.dmg|\.exe/, String(os));
  }
});

t("P 진행 번호 꼴 — 영숫자 · _ · - 16~64자(경계 포함). 계정 서버가 받는 꼴과 같다", () => {
  assert.ok(PID_RE.test("a".repeat(16))); assert.ok(PID_RE.test("a".repeat(64))); assert.ok(PID_RE.test("Ab0_-Ab0_-Ab0_-Ab0"));
  assert.ok(!PID_RE.test("a".repeat(15))); assert.ok(!PID_RE.test("a".repeat(65)));
  for (const bad of ["has space 0123456789", "a".repeat(15) + "/", "a".repeat(15) + "=", "", "가".repeat(20)]) assert.ok(!PID_RE.test(bad), bad);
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
