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
//   R13 ★ 브라우저 · 대기 · 처음이 아님(처음 설정을 끝냄) · 저장 없음 → 잠금 · 앱 받기(초대 가능이어도). 저장된 자리가 있으면 그 자리 그대로
//   U1 ★ 풀림(브라우저에서 사용) · 처음 오는 사람 · 주소에 갈 화면 없음 · 전환 아님 → 처음 설정   U2 앱을 거친 뒤 풂 · 처음 아님 · 이미 끝냄 → 그 자리
//   U3 ★ 주소에 갈 화면이 있었다(딥링크 · 이어 가던 대화) → 그 자리   U4 ★ 워크스페이스를 막 바꿔 왔다 → 그 자리   U5 사실이 비었다 → 그 자리
//   R12 ★ 브라우저 · 대기 · 이 탭에서 «브라우저에서 사용» 을 골랐다 → 없음. 저장된 자리가 무엇이든(앱에서 이어 하기 포함) 고른 것이 이긴다
//       고르지 않았으면(false · 안 줌) 종전대로 잠근다 / 상태 없음 · 앱은 고르든 말든 없음
//  W. «브라우저에서 사용» 표식 — 그 탭 세션의 저장소에
//   W1  남기고 읽는다 → true / 남긴 적 없음 → false
//   W2  '1' 이 아닌 값 → false
//   W3  저장소가 없다(null) · 읽기 · 쓰기가 던진다(프라이빗 창) → 던지지 않는다 · 읽기 false · 쓰기 false
//  H. 얼굴의 머리 — 타일 한 글자와 제목
//   H1  이름이 있다 → «<이름> 시작» · 첫 글자(영문은 대문자)
//   H2  이름이 없다(null · undefined · 빈 글 · 공백) → «라이블리 시작» · L
//   H3  첫 글자가 서로게이트 쌍(이모지) → 가르지 않는다 / 앞뒤 공백은 뗀다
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
//  D. 받는 길의 얼굴(#6152 — 운영체제마다 한 파일 · 맥은 계정 서버 중계로 받아 끝을 안다)
//   D1 ★ 윈도우(설치 도우미 90KB) — 누른 뒤 한도 전에는 waiting, 한도부터 done(경계: 정확히 한도 = done)
//   D2 ★ 맥 — 기다린 시간과 무관하게 blind(브라우저가 받는 .dmg 의 끝을 이 화면이 모른다 · 지어내지 않는다)
//   D3 그 밖(리눅스 · 모름) — blind
//   D4 ★ 받는 길 — 윈도우는 중계가 있어도 도우미 / 맥은 중계가 있으면 relay, 없으면 direct / 그 밖은 direct
//   D5 ★ 중계 길의 얼굴 — 다 받음=done · 끊김=stopped · 원본으로 돌림=blind · 받는 중=퍼센트(내림 · 99 상한) · 전체 모름=counting ·
//       아직 모름=waiting, 한도 넘으면 blind(경계: 정확히 한도 = waiting) / 받은 양이 전체를 넘거나 음수 · 글자여도 깨지지 않는다
//   D6 묻기를 멈출 때 — 계정 서버가 끝을 말했을 때만(done · aborted · direct). 모름 · 받는 중은 계속 묻는다
//   DA 다 받은 뒤 설치 안내로 넘어가기까지의 시간
//   ID  설치 안내의 «다운로드 완료» 머리 — 맥 · 윈도우만(그 밖은 받는 곳 페이지를 열었을 뿐)
//   IL ★ 받는 동안 소개 카드 아래 한 줄 — 늘 «앱 설치 · » 로 시작하고 걸음 번호(1/4 등)를 붙이지 않는다(#6173 — 앱의 준비는 1/3~3/3 로 따로 센다) / 누른 직후=run / 윈도우 다 받음=info(Lively-Setup 파일을 열어) /
//       맥=info(다운로드가 끝나면 Lively 파일을 열어 설치) / 그 밖=info. 글은 비지 않고 겹화살괄호 없고 짧다
//  I. 설치 안내 — 맥 · 윈도우가 다르고(파일 이름) 마지막 걸음은 둘 다 «라이블리 열기» / 그 밖은 받는 곳 안내 / 걸음은 셋
//  E. 초대 주소 — E1 쉼표 E2 공백·줄바꿈·세미콜론 E3 대문자·중복 E4 모양 아님 E5 내 주소 E6 빈 글 E7 내 주소 모름
//  ── #6173(2026-12-13 공동창업자 윈도우 실측) ──
//   GS ★ [앱 받기] 뒤 장면 — 윈도우(도우미)는 곧장 설치 안내(«다운로드 완료» 그림이 먼저), 맥(중계 · 원본) · 그 밖은 받는 중
//   IW ★ 윈도우 설치 안내는 세 걸음 — 1 다운로드 목록에서 Lively-Setup 열기(그림 dl) · 2 설치 도우미가 약 100MB 를 더 받는다(그림 helper) · 3 끝나면 열린다
//       머리 그림은 맥만(윈도우는 걸음 안) · 해요체 · 200MB 라고 하지 않는다(맥 .dmg 크기다)
//   CD 초대 칸 나누기 — 적는 중에는 마지막 조각을 칸에 남긴다(쉼표 · 띄어쓰기 · 줄바꿈 · 세미콜론 뒤는 칩) / final 이면 전부 칩 / 빈 글 · 구분자뿐
//   CA ★ 칩 더하기 — 소문자 · 중복(대소문자 무관 · 이미 있는 칩 포함)은 한 번 · 모양 아님=bad · 내 주소=self · 내 주소 모름=판정 안 함 ·
//       ok 칩만 모아 parseInviteEmails 에 넘기면 같은 ok 가 나온다(보내는 판정과 어긋나지 않는다) · 원래 배열을 바꾸지 않는다
//   CV ★ 부팅 덮개 — 매니지드 · 브라우저 · 고르지 않음 · 표식 없음일 때만 덮는다. 하나라도 아니면 덮지 않는다
//   GC ★ «잠그지 않음» 표식 — pending 은 지우고 done · null 은 남긴다(사람 id) / 다른 사람 id · id 모름 · 저장소 막힘 → false · 던지지 않는다
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const out = mkdtempSync(path.join(tmpdir(), "app-gate-rules-"));
execFileSync(path.join(path.resolve(import.meta.dirname, ".."), "node_modules/typescript/bin/tsc"),
  [path.join(root, "web/lib/app-gate-rules.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const M = await import(path.join(out, "app-gate-rules.js"));
const { gatePlan, gateProgress, nextGateStep, parseInviteEmails, readGateSaved, readPrior, GATE_STEPS } = M;
//  새 함수는 이름으로 꺼낸다 — 고치기 전 코드에는 없어서, 없으면 그 행이 «함수가 아니다» 로 빨갛게 떨어진다.
const { readGateUpload, installSteps } = M;
const { installArt, wsInitial, gateTitle, readWebChosen, markWebChosen, WEB_CHOSEN_KEY, unlockDest } = M;
//  2026-12-10 — 파일 올리기가 앱의 처음 설정으로 갔다. 그 화면이 진행에 올린 수를 얹는 규칙.
const { uploadProgress, laterUpload } = M;
//  2026-12-12 — 설치 안내의 «다운로드 완료» 머리 · 다 받은 뒤 넘어가기까지.
const { installDone, DL_DONE_ADVANCE_MS } = M;
//  2026-12-12(#6152) — 운영체제마다 한 길: 받는 길의 얼굴 · 줄 번호.
const { dlFaceFor, HELPER_READY_MS } = M;
//  2026-12-12 — 받는 동안 띄우는 소개 카드 아래의 한 줄.
const { introLine } = M;
//  2026-12-13(#6173) — 윈도우는 곧장 설치 안내 · 걸음 그림 · 초대 칩 · 부팅 덮개.
const { dlWay: dlWayOf, afterGetStep, installStepArt, splitInviteDraft, addInviteChips, coverAtBoot, COVER_MAX_MS, GATE_CLEAR_KEY, readGateClear, noteGateClear } = M;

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
t("R12 ★ 브라우저 · 대기인데 이 탭에서 «브라우저에서 사용» 을 골랐다 — 잠그지 않는다(저장된 자리가 무엇이든)", () => {
  assert.deepEqual(gatePlan(web({ webChosen: true })), NONE, "★ 골랐는데 잠근다");
  for (const step of GATE_STEPS) assert.deepEqual(gatePlan(web({ webChosen: true, saved: { step, slide: 0 } })), NONE, step);
  assert.deepEqual(gatePlan(web({ webChosen: true, canInvite: false })), NONE);
  //  고르지 않았으면 종전대로 — false 와 «안 줌» 이 같다
  assert.deepEqual(gatePlan(web({ webChosen: false })), lock("invite"), "★ 고르지 않았는데 풀렸다");
  assert.deepEqual(gatePlan(web({ webChosen: undefined, saved: { step: "handoff", slide: 0 } })), lock("handoff"));
  //  상태 없음 · 앱 — 고르든 말든 없음
  assert.deepEqual(gatePlan(web({ state: null, webChosen: true })), NONE);
  assert.deepEqual(gatePlan(app({ webChosen: true })), NONE);
});

t("R13 ★ 처음 설정을 끝낸 사람(처음 아님)이 브라우저로 다시 왔다 — 초대할 수 있어도 앱 받기부터 · 남은 자리가 있으면 그 자리", () => {
  assert.deepEqual(gatePlan(web({ firstRun: false })), lock("get"), "★ 올 때마다 동료 초대부터 다시 선다");
  assert.deepEqual(gatePlan(web({ firstRun: false, canInvite: false })), lock("get"));
  assert.deepEqual(gatePlan(web({ firstRun: false, saved: { step: "invite", slide: 0 } })), lock("invite"), "남겨 둔 자리(초대)는 지킨다");
  assert.deepEqual(gatePlan(web({ firstRun: false, saved: { step: "install", slide: 0 } })), lock("install"));
  assert.deepEqual(gatePlan(web({ firstRun: true })), lock("invite"), "처음 오는 관리자는 종전대로 초대부터");
});

t("U ★ 풀린 뒤 갈 곳 — «브라우저에서 사용» 을 고른 처음 오는 사람만 처음 설정으로. 주소에 갈 화면이 있었거나 워크스페이스를 바꿔 왔으면 그 자리", () => {
  const f = (o = {}) => ({ why: "web", firstRun: true, onboardingDone: false, hadBoot: false, wsSwitched: false, ...o });
  assert.equal(unlockDest(f()), "welcome", "U1 ★ 처음 오는 사람이 브라우저를 골랐는데 처음 설정으로 보내지 않는다");
  assert.equal(unlockDest(f({ why: "opened" })), "stay", "U2 앱을 거친 뒤 푼 사람을 처음 설정으로 보낸다");
  assert.equal(unlockDest(f({ firstRun: false })), "stay", "U2 처음이 아닌 사람");
  assert.equal(unlockDest(f({ onboardingDone: true })), "stay", "U2 이미 끝낸 사람");
  assert.equal(unlockDest(f({ hadBoot: true })), "stay", "★ U3 딥링크로 온 사람을 처음 설정으로 끌고 간다");
  assert.equal(unlockDest(f({ wsSwitched: true })), "stay", "★ U4 워크스페이스를 바꿔 온 사람은 홈이어야 한다");
  assert.equal(unlockDest({ why: "web" }), "stay", "U5 사실이 비었는데 옮긴다");
});

t("W ★ «브라우저에서 사용» 표식 — 남기면 읽히고, 저장소가 없거나 막혀 있어도 던지지 않는다", () => {
  const mk = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, m }; };
  const s = mk();
  assert.equal(readWebChosen(s), false, "남긴 적이 없는데 골랐다고 읽는다");
  assert.equal(markWebChosen(s), true); assert.equal(readWebChosen(s), true);
  assert.equal(s.m.get(WEB_CHOSEN_KEY), "1");
  for (const v of ["0", "true", "", " 1"]) { const x = mk(); x.setItem(WEB_CHOSEN_KEY, v); assert.equal(readWebChosen(x), false, JSON.stringify(v)); }
  //  저장소가 없다 · 던진다(프라이빗 창)
  for (const none of [null, undefined]) { assert.equal(readWebChosen(none), false); assert.equal(markWebChosen(none), false); }
  const boom = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.doesNotThrow(() => readWebChosen(boom)); assert.equal(readWebChosen(boom), false);
  assert.doesNotThrow(() => markWebChosen(boom)); assert.equal(markWebChosen(boom), false);
});

t("H ★ 얼굴의 머리 — «<워크스페이스 이름> 시작» 과 타일 한 글자. 이름이 없으면 라이블리 · L", () => {
  assert.equal(gateTitle("디자인팀"), "디자인팀 시작"); assert.equal(wsInitial("디자인팀"), "디");
  assert.equal(gateTitle("  acme 의 워크스페이스 "), "acme 의 워크스페이스 시작"); assert.equal(wsInitial("  acme"), "A", "영문 첫 글자는 대문자");
  for (const none of [null, undefined, "", "   "]) { assert.equal(gateTitle(none), "라이블리 시작", JSON.stringify(none)); assert.equal(wsInitial(none), "L", JSON.stringify(none)); }
  assert.equal(wsInitial("🚀 로켓팀"), "🚀", "서로게이트 쌍을 갈랐다");
  assert.equal(Array.from(wsInitial("🚀 로켓팀")).length, 1);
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

// ── 2026-12-10 원준 «파일 올리는 것도 앱에 들어가서» — 앱의 파일 올리기 단계가 진행에 남기는 것 ──
t("FP1 ★ 앞선 진행이 없다 — 받기를 누른 뒤의 장면(name)으로 적고 올린 수를 얹는다", () => {
  assert.deepEqual(uploadProgress(null, { uploaded: 2, uploadDone: false }), { scene: "name", state: { scene: "name", uploaded: 2, uploadDone: false } });
  assert.deepEqual(uploadProgress(undefined, { uploaded: 2, uploadDone: true }), { scene: "name", state: { scene: "name", uploaded: 2, uploadDone: true } });
});
t("FP2 ★ 앞선 진행의 다른 칸(웹 모달의 자리 · 이름)은 그대로 둔다 — 올린 파일 칸만 얹는다", () => {
  const prior = { scene: "name", state: { scene: "name", name: "김하나", nameSet: true, gate: { step: "handoff", slide: 0 } } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 2, uploadDone: false }),
    { scene: "name", state: { scene: "name", name: "김하나", nameSet: true, gate: { step: "handoff", slide: 0 }, uploaded: 2, uploadDone: false } });
  assert.deepEqual(prior.state, { scene: "name", name: "김하나", nameSet: true, gate: { step: "handoff", slide: 0 } }, "받은 진행을 고쳐 썼다");
});
t("FP3 ★ 올린 파일 수는 줄이지 않는다 — 앞선 진행의 수가 크면 그 수와 그 «끝» 을 지킨다", () => {
  const prior = { scene: "name", state: { scene: "name", uploaded: 5, uploadDone: true } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 2, uploadDone: false }).state, { scene: "name", uploaded: 5, uploadDone: true });
  assert.deepEqual(uploadProgress(prior, { uploaded: 6, uploadDone: false }).state, { scene: "name", uploaded: 6, uploadDone: false }, "더 올렸는데 앞선 «끝» 이 남았다");
});
t("FP4 경계 — 앞선 수와 정확히 같으면 이 화면의 «끝» 이 이긴다(하나 적으면 앞선 것이 이긴다)", () => {
  const prior = { scene: "name", state: { scene: "name", uploaded: 3, uploadDone: false } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 3, uploadDone: true }).state, { scene: "name", uploaded: 3, uploadDone: true });
  assert.deepEqual(uploadProgress(prior, { uploaded: 2, uploadDone: true }).state, { scene: "name", uploaded: 3, uploadDone: false });
});
t("FP5 ★ 더 나아간 사람의 장면을 되돌리지 않는다", () => {
  const prior = { scene: "ai", state: { scene: "ai", name: "김하나" } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 1, uploadDone: false }), { scene: "ai", state: { scene: "ai", name: "김하나", uploaded: 1, uploadDone: false } });
});
t("FP6 ★ 올린 것이 없으면 올린 파일 칸을 만들지 않는다(앞선 것도 없을 때)", () => {
  assert.deepEqual(uploadProgress(null, { uploaded: 0, uploadDone: false }), { scene: "name", state: { scene: "name" } });
  const prior = { scene: "name", state: { scene: "name", gate: { step: "install", slide: 0 } } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 0, uploadDone: true }).state, { scene: "name", gate: { step: "install", slide: 0 } });
});
t("FM1 더 나아간 쪽 — 수가 큰 쪽, 같으면 끝난 쪽. 둘 다 0 이면 «올린 것 없음»", () => {
  const z = { uploaded: 0, uploadDone: false };
  assert.deepEqual(laterUpload(z, z), z);
  assert.deepEqual(laterUpload(z, { uploaded: 2, uploadDone: true }), { uploaded: 2, uploadDone: true });
  assert.deepEqual(laterUpload({ uploaded: 3, uploadDone: false }, { uploaded: 2, uploadDone: true }), { uploaded: 3, uploadDone: false }, "더 고른 쪽이 아직 올라가는 중이면 끝이 아니다");
  //  경계 — 같은 수
  assert.deepEqual(laterUpload({ uploaded: 2, uploadDone: false }, { uploaded: 2, uploadDone: true }), { uploaded: 2, uploadDone: true });
  assert.deepEqual(laterUpload({ uploaded: 2, uploadDone: true }, { uploaded: 2, uploadDone: false }), { uploaded: 2, uploadDone: true });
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

t("D1 ★ 윈도우 — 설치 도우미(90KB)라 곧 다 받는다: 한도 전에는 waiting, 한도부터 done(경계: 정확히 한도 = done)", () => {
  assert.equal(HELPER_READY_MS, 1500);
  assert.deepEqual(dlFaceFor("win", 0), { kind: "waiting" });
  assert.deepEqual(dlFaceFor("win", HELPER_READY_MS - 1), { kind: "waiting" });
  assert.deepEqual(dlFaceFor("win", HELPER_READY_MS), { kind: "done" });
  assert.deepEqual(dlFaceFor("win", 10 * 60_000), { kind: "done" });
  //  한도를 넘겨받으면 그 한도로 잰다(화면이 시험에서 줄인다)
  assert.deepEqual(dlFaceFor("win", 300, 300), { kind: "done" }); assert.deepEqual(dlFaceFor("win", 299, 300), { kind: "waiting" });
});
t("D2 ★ 맥 — 기다린 시간과 무관하게 «끝을 모른다»(받은 양을 지어내지 않는다)", () => {
  for (const w of [0, HELPER_READY_MS, 10 * 60_000]) assert.deepEqual(dlFaceFor("mac", w), { kind: "blind" }, String(w));
});
t("D3 그 밖(리눅스 · 모름) — 끝을 모른다", () => {
  for (const os of ["linux", null]) for (const w of [0, 99999]) assert.deepEqual(dlFaceFor(os, w), { kind: "blind" }, `${os}/${w}`);
});
t("D4 ★ 받는 길 — 윈도우는 늘 도우미, 맥은 중계가 있으면 중계(끝을 안다)", () => {
  const { dlWay } = M;
  assert.equal(dlWay("win", true), "helper"); assert.equal(dlWay("win", false), "helper");
  assert.equal(dlWay("mac", true), "relay"); assert.equal(dlWay("mac", false), "direct");
  for (const os of ["linux", null]) for (const r of [true, false]) assert.equal(dlWay(os, r), "direct", `${os}/${r}`);
});
t("D5 ★ 중계 길의 얼굴 — 계정 서버가 말한 양 그대로(지어내지 않는다)", () => {
  const { dlFace, DL_WAIT_MS } = M;
  assert.equal(DL_WAIT_MS, 8000);
  assert.deepEqual(dlFace({ state: "done", sent: 5, total: 5 }, 0), { kind: "done" });
  assert.deepEqual(dlFace({ state: "aborted", sent: 5, total: 9 }, 0), { kind: "stopped" });
  assert.deepEqual(dlFace({ state: "direct", sent: 0, total: null }, 0), { kind: "blind" });
  assert.deepEqual(dlFace({ state: "sending", sent: 50, total: 100 }, 0), { kind: "progress", pct: 50, sent: 50, total: 100 });
  assert.equal(dlFace({ state: "sending", sent: 996, total: 1000 }, 0).pct, 99, "99.6% 를 100 으로 올리면 다 받은 것으로 읽힌다");
  assert.deepEqual(dlFace({ state: "sending", sent: 2000, total: 1000 }, 0), { kind: "progress", pct: 99, sent: 1000, total: 1000 });
  assert.deepEqual(dlFace({ state: "starting", sent: 0, total: 100 }, 0), { kind: "progress", pct: 0, sent: 0, total: 100 });
  assert.deepEqual(dlFace({ state: "sending", sent: 7, total: null }, 0), { kind: "counting", sent: 7 });
  assert.deepEqual(dlFace({ state: "sending", sent: -3, total: null }, 0), { kind: "counting", sent: 0 });
  assert.deepEqual(dlFace({ state: "sending", sent: NaN, total: 0 }, 0), { kind: "counting", sent: 0 });
  for (const p of [null, { state: "unknown", sent: 0, total: null }]) {
    assert.deepEqual(dlFace(p, 0), { kind: "waiting" });
    assert.deepEqual(dlFace(p, DL_WAIT_MS), { kind: "waiting" }, "경계: 정확히 한도");
    assert.deepEqual(dlFace(p, DL_WAIT_MS + 1), { kind: "blind" });
  }
});
t("D6 묻기를 멈출 때 — 계정 서버가 끝을 말했을 때만", () => {
  const { dlFinal } = M;
  for (const st of ["done", "aborted", "direct"]) assert.equal(dlFinal({ state: st, sent: 0, total: null }), true, st);
  for (const p of [null, { state: "unknown", sent: 0, total: null }, { state: "starting", sent: 0, total: 1 }, { state: "sending", sent: 1, total: 2 }]) assert.equal(dlFinal(p), false, JSON.stringify(p));
});

t("I ★ 설치 안내 — 맥은 두 줄(세 번째 걸음은 화면의 단추다) · 윈도우는 세 줄(IW). 맥은 «설치 창» 그림이 머리에 붙는다", () => {
  const mac = installSteps("mac"), win = installSteps("win");
  assert.equal(mac.length, 2); assert.equal(win.length, 3);
  assert.match(mac[0].t, /\.dmg/); assert.match(mac[1].t, /Applications/, "맥의 둘째 줄이 설치 창의 폴더 이름을 말하지 않는다");
  //  2026-12-10 원준 «다운 받은 앱을 내가 따로 … 찾아서» — 첫 줄이 받은 파일이 어디 있는지 말한다
  for (const x of [mac[0].t, win[0].t]) assert.match(x, /브라우저의 다운로드 목록/, x);
  assert.doesNotMatch(mac.map((x) => x.t).join(" "), /Setup|\.exe/);
  assert.match(win[0].t, /Lively-Setup/); assert.doesNotMatch(win.map((x) => x.t).join(" "), /\.dmg|Applications|응용 프로그램/);
  //  2026-12-12 원준 «받은 파일을 열고 설치해야겠다는 느낌이 안 든다» — 윈도우도 받은 파일이 어디에 있는지 그림으로 보인다
  assert.equal(installArt("mac"), "dmg"); assert.equal(installArt("win"), null, "윈도우 그림은 걸음 안에 선다(IW) — 머리에 또 서면 두 번 보인다");
  //  그 밖(리눅스 · 모름) — 받는 곳에서 고르라고 한다. 맥 · 윈도우의 파일 이름을 말하지 않고 그림도 없다.
  for (const os of ["linux", null]) {
    const other = installSteps(os);
    assert.equal(other.length, 2, String(os));
    assert.doesNotMatch(other.map((x) => x.t).join(" "), /\.dmg|\.exe|Setup/, String(os));
    assert.equal(installArt(os), null, String(os));
  }
  //  한 줄은 한 문장 — 비지 않고, 겹화살괄호를 쓰지 않고, 길지 않다(40자 이하)
  for (const os of ["mac", "win", "linux", null]) for (const x of installSteps(os)) {
    assert.ok(x.t.trim(), String(os)); assert.doesNotMatch(x.t, /[«»]/, x.t); assert.ok(x.t.length <= 40, `${x.t.length}자: ${x.t}`);
    assert.equal(Object.keys(x).join(), "t", "설명 줄(d)이 다시 생겼다");
  }
});

t("IW ★ 윈도우 설치 안내 — 1 다운로드 목록에서 Lively-Setup 열기 · 2 설치 도우미가 약 100MB 를 더 받는다 · 3 끝나면 열린다(그림은 1 · 2 에)", () => {
  const win = installSteps("win").map((x) => x.t);
  assert.equal(win.length, 3, win.join(" | "));
  assert.match(win[0], /다운로드 목록에서 Lively-Setup 파일을 열어요/);
  assert.match(win[1], /설치 도우미/); assert.match(win[1], /약 100MB/, "★ 도우미가 더 받는 양을 말하지 않는다");
  assert.doesNotMatch(win.join(" "), /200\s*MB/, "200MB 는 맥 .dmg 의 크기다 — 윈도우 도우미가 받는 설치 파일은 약 100MB");
  assert.match(win[2], /열려요/); assert.match(win[2], /버튼/);
  for (const x of win) assert.match(x, /요\.$/, `해요체가 아니다: ${x}`);
  assert.equal(installStepArt("win", 0), "dl"); assert.equal(installStepArt("win", 1), "helper"); assert.equal(installStepArt("win", 2), null);
  for (const os of ["mac", "linux", null]) for (const i of [0, 1, 2]) assert.equal(installStepArt(os, i), null, `${os}/${i}`);
});

t("GS ★ [앱 받기] 뒤 장면 — 윈도우(도우미)는 곧장 설치 안내, 맥 · 그 밖은 받는 중", () => {
  assert.equal(afterGetStep("helper"), "install", "★ 윈도우가 받는 중 고리를 거쳐 그림이 늦게 선다");
  assert.equal(afterGetStep("relay"), "recv"); assert.equal(afterGetStep("direct"), "recv");
  assert.equal(afterGetStep(dlWayOf("win", true)), "install"); assert.equal(afterGetStep(dlWayOf("win", false)), "install");
  assert.equal(afterGetStep(dlWayOf("mac", true)), "recv"); assert.equal(afterGetStep(dlWayOf("mac", false)), "recv"); assert.equal(afterGetStep(dlWayOf("linux", false)), "recv");
});

t("ID ★ 설치 안내의 머리 «다운로드 완료» — 이 화면이 설치 파일을 받은 맥 · 윈도우만. 그 밖(받는 곳 페이지를 열었을 뿐)은 아니다", () => {
  assert.equal(installDone("mac"), true); assert.equal(installDone("win"), true);
  for (const os of ["linux", null, undefined, "MAC", ""]) assert.equal(installDone(os), false, String(os));
});

t("DA 다 받은 뒤 설치 안내로 넘어가기까지 «다운로드 완료» 를 보이는 시간", () => {
  assert.equal(DL_DONE_ADVANCE_MS, 1200);
});

t("IL ★ 받는 동안 소개 카드 아래 한 줄 — «앱 설치 · » 로 시작하고(걸음 번호 없음 · 앱의 준비 1/3~3/3 과 겹치지 않게) 할 일을 말한다", () => {
  assert.equal(M.PREP_TOTAL_STEPS, undefined, "웹 줄의 걸음 수(4)가 남아 있다 — 앱의 준비 번호(1/3~3/3)와 어긋난다");
  const w0 = introLine({ kind: "waiting" }, "win");
  assert.equal(w0.kind, "run"); assert.match(w0.text, /^앱 설치 · /);
  const dw = introLine({ kind: "done" }, "win");
  assert.equal(dw.kind, "info", "다 받아도 사람이 할 일(설치)이 남았다 — 체크로 끝난 것처럼 보이지 않는다");
  assert.match(dw.text, /Lively-Setup 파일을 열어/);
  const bm = introLine({ kind: "blind" }, "mac");
  assert.equal(bm.kind, "info"); assert.match(bm.text, /다운로드가 끝나면 Lively 파일을 열어 설치/); assert.doesNotMatch(bm.text, /Setup/);
  assert.match(introLine({ kind: "blind" }, "linux").text, /받은 파일을 열어 설치/);
  //  맥 중계 — 받는 중에는 퍼센트, 다 받으면 «다 받았어요» 로 열라고 한다, 끊기면 다시 받으라고 한다
  const pm = introLine({ kind: "progress", pct: 42, sent: 42, total: 100 }, "mac");
  assert.equal(pm.kind, "run"); assert.match(pm.text, /42%$/);
  assert.equal(introLine({ kind: "counting", sent: 3 * 1024 * 1024 }, "mac").kind, "run");
  const dm = introLine({ kind: "done" }, "mac");
  assert.equal(dm.kind, "info"); assert.match(dm.text, /다 받았어요\. Lively 파일을 열어 설치/);
  const sm = introLine({ kind: "stopped" }, "mac");
  assert.equal(sm.kind, "fail"); assert.match(sm.text, /다시 받아/);
  for (const f of [{ kind: "waiting" }, { kind: "done" }, { kind: "blind" }, { kind: "progress", pct: 1, sent: 1, total: 100 }, { kind: "counting", sent: 1 }, { kind: "stopped" }]) for (const os of ["mac", "win", "linux", null]) {
    const l = introLine(f, os);
    assert.match(l.text, /^앱 설치 · /, `${f.kind}/${os}`); assert.doesNotMatch(l.text, /\d\/\d/, `걸음 번호가 붙었다: ${l.text}`);
    assert.ok(l.text.trim(), `${f.kind}/${os} 빈 글`); assert.doesNotMatch(l.text, /[«»]/, l.text); assert.ok(l.text.length <= 48, `${l.text.length}자: ${l.text}`);
  }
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

t("CD 초대 칸 나누기 — 적는 중에는 마지막 조각을 칸에 남기고, final 이면 전부 칩이 된다", () => {
  assert.deepEqual(splitInviteDraft("a@x.com", false), { done: [], rest: "a@x.com" });
  assert.deepEqual(splitInviteDraft("a@x.com,", false), { done: ["a@x.com"], rest: "" });
  assert.deepEqual(splitInviteDraft("a@x.com, b@", false), { done: ["a@x.com"], rest: "b@" });
  assert.deepEqual(splitInviteDraft("a@x.com b@x.com", false), { done: ["a@x.com"], rest: "b@x.com" });
  assert.deepEqual(splitInviteDraft("a@x.com\nb@x.com;c@x.com ", false), { done: ["a@x.com", "b@x.com", "c@x.com"], rest: "" });
  assert.deepEqual(splitInviteDraft("a@x.com b@x.com", true), { done: ["a@x.com", "b@x.com"], rest: "" });
  assert.deepEqual(splitInviteDraft("  a@x.com  ", true), { done: ["a@x.com"], rest: "" });
  for (const v of ["", " ", ",;\n", null, undefined]) assert.deepEqual(splitInviteDraft(v, true), { done: [], rest: "" }, JSON.stringify(v));
  assert.deepEqual(splitInviteDraft(", ,", false), { done: [], rest: "" });
});
t("CA ★ 칩 더하기 — 소문자 · 중복 한 번 · 모양 아님=bad · 내 주소=self, ok 칩은 보내는 판정과 같다", () => {
  const a = addInviteChips([], ["A@x.com", "a@X.com", "김하나", "b@x", "Me@x.com", "c@x.com"], "me@x.com");
  assert.deepEqual(a, [{ email: "a@x.com", kind: "ok" }, { email: "김하나", kind: "bad" }, { email: "b@x", kind: "bad" }, { email: "me@x.com", kind: "self" }, { email: "c@x.com", kind: "ok" }]);
  const before = a.slice();
  const b = addInviteChips(a, ["C@X.COM", "d@x.com", ""], "me@x.com");
  assert.deepEqual(b.map((x) => x.email), ["a@x.com", "김하나", "b@x", "me@x.com", "c@x.com", "d@x.com"], "이미 있는 칩을 또 더했다");
  assert.deepEqual(a, before, "원래 배열을 바꿨다");
  assert.deepEqual(addInviteChips([], ["me@x.com"], null), [{ email: "me@x.com", kind: "ok" }], "내 주소를 모르는데 self 로 판정했다");
  //  ok 칩만 모아 보내는 판정(parseInviteEmails)에 넘기면 같은 주소가 나온다 — 칩은 초록인데 보낼 때 빠지는 일이 없다
  const p = parseInviteEmails(b.map((x) => x.email).join(" "), "me@x.com");
  assert.deepEqual(p.ok, b.filter((x) => x.kind === "ok").map((x) => x.email));
  assert.deepEqual(p.bad, b.filter((x) => x.kind === "bad").map((x) => x.email));
  assert.equal(p.self, b.some((x) => x.kind === "self"));
});
t("CV ★ 부팅 덮개 — 매니지드 · 브라우저 · 고르지 않음 · 표식 없음일 때만 덮는다", () => {
  const f = (o = {}) => ({ managed: true, inDesktop: false, webChosen: false, knownClear: false, ...o });
  assert.equal(coverAtBoot(f()), true, "★ 문이 설 수 있는 부팅인데 덮지 않는다 — 워크스페이스가 반짝 보인다");
  assert.equal(coverAtBoot(f({ managed: false })), false, "계정 체계가 없는 워크스페이스(묻지 않는다)를 덮었다");
  assert.equal(coverAtBoot(f({ inDesktop: true })), false, "앱에는 모달이 없는데 덮었다");
  assert.equal(coverAtBoot(f({ webChosen: true })), false, "«브라우저에서 사용» 을 고른 탭을 덮었다");
  assert.equal(coverAtBoot(f({ knownClear: true })), false, "★ 앱을 거친 사람을 매번 덮는다");
  assert.equal(coverAtBoot({}), false, "사실이 비었는데 덮었다");
  assert.ok(COVER_MAX_MS >= 3500 && COVER_MAX_MS <= 8000, `덮개 한도 ${COVER_MAX_MS}ms — 부팅이 기다리는 한도(3.5초)보다 짧거나 너무 길다`);
});
t("GC ★ «잠그지 않음» 표식 — pending 은 지우고 done · 대상 아님은 사람 id 로 남긴다 · 막혀도 던지지 않는다", () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
  const s = mem();
  assert.equal(readGateClear(s, "u1"), false);
  noteGateClear(s, "u1", "done"); assert.equal(readGateClear(s, "u1"), true); assert.equal(s.m.get(GATE_CLEAR_KEY), "u1");
  assert.equal(readGateClear(s, "u2"), false, "다른 사람의 표식을 내 것으로 읽었다");
  noteGateClear(s, "u1", "pending"); assert.equal(readGateClear(s, "u1"), false, "★ 다시 대기가 된 사람을 덮지 않는다");
  noteGateClear(s, 7, null); assert.equal(readGateClear(s, 7), true); assert.equal(readGateClear(s, "7"), true);
  assert.equal(readGateClear(s, null), false); assert.equal(readGateClear(s, ""), false);
  noteGateClear(s, null, "done"); assert.equal(s.m.get(GATE_CLEAR_KEY), "7", "id 를 모르는데 표식을 바꿨다");
  const bad = { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); }, removeItem() { throw new Error("x"); } };
  assert.equal(readGateClear(bad, "u1"), false); assert.doesNotThrow(() => noteGateClear(bad, "u1", "done")); assert.doesNotThrow(() => noteGateClear(null, "u1", "done"));
  assert.equal(readGateClear(null, "u1"), false);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
