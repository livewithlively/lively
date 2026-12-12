// #6066 처음 설정의 소개 카드 + 앱이 뒤에서 하는 «이 컴퓨터 준비» 줄 — 판정(web/lib/intro-tour-rules.ts)과 배선.
//  실행: npx tsx --test src/v6/intro-tour.test.ts
//
// ── 엣지 표 ────────────────────────────────────────────────────────────────
//  D. 띄울까(introDue)
//   D1 프로필에 intro_seen_at 이 없다 · null · 빈 글            → 띄운다
//   D2 intro_seen_at 이 있다                                     → 안 띄운다
//   D3 프로필을 못 읽었다(null · 배열 · 글)                       → 안 띄운다(본 사람에게 또 뜨는 쪽이 더 나쁘다)
//  P. 진행 한 줄 읽기(readPrepProgress)
//   P1 «이름 — 진행 중 | 완료 | 실패: 사유 | 건너뜀» → run | done | fail | done    P2 준비 걸음이 아닌 step(log · bootstrap · error) · 모양이 아님 → null
//  V. 무엇을 말할까(prepView · prepText · finishNote)
//   V1 브라우저(다리 없음) → none(무엇이 와도)
//   V2 앱 · 한가함 · 걸음 없음(준비할 것 없음 · 확인 창에서 [취소]) → none
//   V3 앱 · busy=tool-install · 걸음 없음(묻는 중 · 받기 시작 전)  → run 1번째 걸음 명령어
//   V4 앱 · 명령어 완료 · 작업 폴더 진행                         → run 2번째 걸음 작업 폴더(busy 를 못 받아도)
//   V5 앱 · 셋 다 완료 · busy 남음                               → run 3번째 걸음(놓기 전) · busy 걷힘 → done
//   V6 어느 걸음이든 실패                                        → fail(그 걸음 이름) — busy 가 남아도
//   V7 다른 작업(ai-login)만 돈다 · 걸음 없음                    → none(이 준비가 아니다)
//   V8 글 — 겹화살괄호 없음 · ★ run 의 번호는 이 컴퓨터 준비의 걸음만 센다(#6173): 1/3 명령어 · 2/3 작업 폴더 · 3/3 웹에서 이 컴퓨터 쓰기
//      (종전 #6152 의 2/4~4/4 아님) · 실패 글에 어느 걸음인지 · 덧말(prepAside) — 실패면 다시 할 곳 · 준비 중이면 마지막 장 전까지만
//  G. [연결 시작하기] 막기(introStartGate · #6173 «컴퓨터 세팅 끝나기 전까지는 모달에서 다음 AI 세팅으로 못 넘어가게»)
//   G1 ★ run(1/3 · 2/3 · 3/3)        → 막는다 · «컴퓨터 준비가 끝나면 시작할 수 있어요 · n/3 … 중»
//   G2 done(건너뛴 걸음 = 끝난 것 포함) → 연다 · «준비 완료»
//   G3 ★ fail                         → 연다(가두지 않는다) · 연결은 시작할 수 있다는 말
//   G4 none(앱 밖 · 진행을 못 읽는 옛 앱 · 준비할 것 없음 · [취소]) → 연다 · 말 없음
//   G5 run 인데 카드가 열린 지 한도(PREP_GATE_MAX_MS) 이상 → 연다(late) · 한도 바로 전까지는 막는다 · 이상한 시간값은 막는 쪽
//  S. 보던 장(introStepOf · #6152) — 정수 0 이상이면 그 값 / 없음 · null · 음수 · 소수 · 글 · 프로필 아님 → 0
//  W. 배선
//   W1 서버 표식 intro_seen — 그 표식만 와도 400 이 아니다 · 저장으로 넘긴다 · 처음 시각을 지킨다 · GET 이 돌려준다
//   W2 처음 설정(가져오기 페이지)이 선 뒤에 띄운다 — 종전 처음 설정(셀프호스트)에는 띄우지 않는다 · 앱 안에서만
//   W3 끝까지 넘기면 intro_seen 을 남긴다 · 마지막 단추는 연결 시작하기 · 닫기 단추가 없다 · 못 읽으면 안 띄운다
//      · ★ 카드를 다 넘긴 뒤 구석 줄은 «너무 오래 걸려 열어 준» 판(late)에만 남긴다(#6173 — 진행은 카드 안에서 보였다)
//   W5 ★ 보던 장 잇기(#6152) — 서버가 intro_step(정수 0~50)을 받아 저장하고(그 표식만 와도 400 아님 · 마지막 값으로 덮음) GET 이 돌려준다 /
//      카드는 넘길 때마다 intro_step 을 남기고, startAt(없으면 읽어 둔 장)부터 연다 / closeIntroTour 는 표식(intro_seen) 없이 걷고 지금 장을 곧바로 남긴다 /
//      셸은 웹의 앱 받기에 close 를 넘기고, 앱의 처음 설정은 보던 장부터 연다
//   W4 카드는 시안의 생성물(마크업 · CSS)을 쓴다 — 아이콘은 it- 로 바뀌었고, CSS 는 전부 .it-tour 아래다 · index.html 이 싣는다
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let rules: any = null;
async function load() {
  if (rules) return rules;
  const js = ts.transpileModule(readFileSync("web/lib/intro-tour-rules.ts", "utf8"),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  rules = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
  return rules;
}
const view = async (inDesktop: boolean, busy: string | null, rows: Record<string, string>) => (await load()).prepView({ inDesktop, busy, rows });

test("D1 · D2 · D3 띄울까", async () => {
  const { introDue } = await load();
  for (const p of [{}, { intro_seen_at: null }, { intro_seen_at: "" }, { share_guide_seen_at: "2026-12-01T00:00:00Z" }]) assert.equal(introDue(p), true, JSON.stringify(p));
  assert.equal(introDue({ intro_seen_at: "2026-12-11T00:00:00Z" }), false);
  for (const p of [null, undefined, [], "x", 1]) assert.equal(introDue(p), false, `못 읽었는데 띄운다: ${JSON.stringify(p)}`);
});

test("P1 · P2 진행 한 줄 읽기", async () => {
  const { readPrepProgress } = await load();
  assert.deepEqual(readPrepProgress({ step: "cli", text: "라이블리 명령어 설치 · 로그인 저장 — 진행 중" }), { id: "cli", status: "run" });
  assert.deepEqual(readPrepProgress({ step: "workroot", text: "작업 폴더 등록 · ~/lively — 완료" }), { id: "workroot", status: "done" });
  assert.deepEqual(readPrepProgress({ step: "node", text: "웹에서 이 컴퓨터 쓰기 켜기 — 실패: 노드를 켜지 못했습니다" }), { id: "node", status: "fail" });
  assert.deepEqual(readPrepProgress({ step: "workroot", text: "작업 폴더 등록 — 건너뜀" }), { id: "workroot", status: "done" }, "건너뛴 걸음이 진행 중에 머문다");
  for (const p of [{ step: "log", text: "x — 완료" }, { step: "bootstrap", text: "받는 중…" }, { step: "error", text: "실패" },
    { step: "cli", text: "라이블리 명령어 설치" }, { step: "cli" }, null, "cli", { step: 1, text: "— 완료" }]) {
    assert.equal(readPrepProgress(p), null, JSON.stringify(p));
  }
});

test("P3 앱이 실제로 보내는 줄 모양과 맞물린다(computer-bridge progressOfRow)", async () => {
  const { readPrepProgress } = await load();
  //  .mjs 는 타입 선언이 없다 — 경로를 값으로 넘겨 tsc 가 모듈을 찾지 않게 한다(시험에서 쓰는 두 함수만 부른다).
  const load2 = (p: string) => import(p) as Promise<Record<string, (...a: unknown[]) => unknown>>;
  const bridge = await load2(new URL("../../desktop/main/computer-bridge.mjs", import.meta.url).href);
  const autoTool = await load2(new URL("../../desktop/main/auto-tool.mjs", import.meta.url).href);
  for (const row of autoTool.firstRunRows({ workRoot: "~/lively" }) as Array<Record<string, unknown>>) {
    for (const [status, want] of [["run", "run"], ["done", "done"], ["fail", "fail"], ["skip", "done"]] as const) {
      const p = bridge.progressOfRow({ ...row, status, reason: status === "fail" ? "이유" : undefined });
      assert.deepEqual(readPrepProgress(p), { id: row.id, status: want }, `${row.id} ${status} 를 못 읽는다: ${JSON.stringify(p)}`);
    }
  }
});

test("V1 · V2 · V7 말하지 않는 판", async () => {
  assert.deepEqual(await view(false, "tool-install", { cli: "run" }), { kind: "none" }, "브라우저에 준비 줄이 뜬다");
  assert.deepEqual(await view(true, null, {}), { kind: "none" });
  assert.deepEqual(await view(true, "ai-login", {}), { kind: "none" }, "다른 작업을 이 준비로 말한다");
});

test("V3 · V4 · V5 · V6 진행 · 끝 · 실패", async () => {
  assert.deepEqual(await view(true, "tool-install", {}), { kind: "run", n: 1, total: 3, label: "라이블리 명령어 설치" });
  assert.deepEqual(await view(true, "tool-install", { cli: "done", workroot: "run" }), { kind: "run", n: 2, total: 3, label: "작업 폴더 등록" });
  assert.deepEqual(await view(true, null, { cli: "done", workroot: "run" }), { kind: "run", n: 2, total: 3, label: "작업 폴더 등록" }, "busy 를 못 받아도 도는 걸음이 있으면 진행이다");
  assert.deepEqual(await view(true, "tool-install", { cli: "done", workroot: "done", node: "done" }), { kind: "run", n: 3, total: 3, label: "웹에서 이 컴퓨터 쓰기 켜기" });
  assert.deepEqual(await view(true, null, { cli: "done", workroot: "done", node: "done" }), { kind: "done" });
  assert.deepEqual(await view(true, "tool-install", { cli: "done", workroot: "fail" }), { kind: "fail", label: "작업 폴더 등록" });
  assert.deepEqual(await view(true, null, { cli: "fail" }), { kind: "fail", label: "라이블리 명령어 설치" });
});

test("V8 글", async () => {
  const { prepText, prepAside, PREP_RETRY_WHERE } = await load();
  const run = await view(true, "tool-install", { cli: "done" });
  const fail = { kind: "fail", label: "작업 폴더 등록" };
  const texts = [prepText(run), prepText({ kind: "done" }), prepText(fail)];
  assert.match(texts[0], /2\/3 작업 폴더 등록/, "★ 번호가 이 컴퓨터 준비의 걸음(1/3~3/3)이 아니다");
  assert.match(prepText(await view(true, "tool-install", {})), /1\/3 라이블리 명령어 설치/);
  assert.match(prepText(await view(true, "tool-install", { cli: "done", workroot: "done" })), /3\/3 웹에서 이 컴퓨터 쓰기 켜기/);
  for (const t of texts) assert.ok(!/\/4/.test(t), `옛 번호(n/4): ${t}`);
  assert.match(texts[2], /마치지 못했어요 · 작업 폴더 등록/);
  for (const t of texts) { assert.ok(t.length > 0); assert.ok(!/[«»]/.test(t), `겹화살괄호: ${t}`); }
  assert.equal(prepText({ kind: "none" }), "");
  //  덧말 — 실패면 다시 할 곳(실제 자리: 왼쪽 아래 내 프로필 › 내 컴퓨터) · 준비 중이면 마지막 장 전까지만
  assert.equal(prepAside(fail, false), PREP_RETRY_WHERE); assert.equal(prepAside(fail, true), PREP_RETRY_WHERE);
  assert.match(PREP_RETRY_WHERE, /내 프로필 › 내 컴퓨터/);
  assert.match(prepAside(run, false), /넘겨/); assert.equal(prepAside(run, true), "", "마지막 장에서 단추 아래 말과 겹친다");
  assert.equal(prepAside({ kind: "done" }, false), ""); assert.equal(prepAside({ kind: "none" }, false), "");
  assert.ok(!/소개와 별개로 뒤에서 진행돼요/.test(prepAside(run, false)), "옛 덧말(카드와 따로 돈다)이 남았다 — 이제 준비가 끝나야 시작한다");
});

test("G1~G5 [연결 시작하기] 막기", async () => {
  const { introStartGate, PREP_GATE_MAX_MS } = await load();
  const runs = [await view(true, "tool-install", {}), await view(true, "tool-install", { cli: "done", workroot: "run" }), await view(true, "tool-install", { cli: "done", workroot: "done", node: "run" })];
  const want = ["1/3 라이블리 명령어 설치 중", "2/3 작업 폴더 등록 중", "3/3 웹에서 이 컴퓨터 쓰기를 켜는 중"];
  runs.forEach((v, i) => {
    const g = introStartGate(v);
    assert.equal(g.enabled, false, `★ 준비 중(${want[i]})인데 [연결 시작하기] 가 열려 있다`);
    assert.equal(g.kind, "wait");
    assert.equal(g.note, `컴퓨터 준비가 끝나면 시작할 수 있어요 · ${want[i]}`);
  });
  //  G2 — 끝남 · 건너뛴 걸음(진행 줄의 «건너뜀» 은 done 으로 읽힌다)
  const done = await view(true, null, { cli: "done", workroot: "done", node: "done" });
  assert.deepEqual(introStartGate(done), { enabled: true, kind: "ready", note: "준비 완료" });
  assert.equal(introStartGate(done, 0).enabled, true);
  //  G3 — 실패는 가두지 않는다
  const failed = await view(true, "tool-install", { cli: "done", workroot: "fail" });
  const gf = introStartGate(failed);
  assert.equal(gf.enabled, true, "★ 준비가 실패했는데 [연결 시작하기] 를 막는다 — 사람이 갇힌다");
  assert.equal(gf.kind, "failed"); assert.match(gf.note, /연결은 시작할 수 있어요/);
  //  G4 — 말할 것 없음은 연다
  for (const v of [await view(false, "tool-install", { cli: "run" }), await view(true, null, {}), await view(true, "ai-login", {})]) {
    assert.deepEqual(introStartGate(v), { enabled: true, kind: "open", note: "" }, JSON.stringify(v));
  }
  //  G5 — 너무 오래
  assert.equal(introStartGate(runs[1], PREP_GATE_MAX_MS - 1).enabled, false, "한도 전에 열린다");
  const late = introStartGate(runs[1], PREP_GATE_MAX_MS);
  assert.equal(late.enabled, true, "★ 멈춘 준비에 사람이 갇힌다(한도가 지나도 막는다)"); assert.equal(late.kind, "late"); assert.ok(late.note.length > 0);
  for (const w of [NaN, -1, undefined]) assert.equal(introStartGate(runs[0], w).enabled, false, `이상한 시간값(${w})에 열린다`);
  assert.ok(PREP_GATE_MAX_MS >= 5 * 60_000, "한도가 너무 짧다 — 수백 MB 를 받는 몇 분짜리 준비다");
  for (const g of [...runs.map((v) => introStartGate(v)), gf, late]) assert.ok(!/[«»]/.test(g.note), `겹화살괄호: ${g.note}`);
});

test("W1 서버 표식 intro_seen", () => {
  const liv = readFileSync("src/capabilities/delivery/liv.ts", "utf8");
  assert.match(liv, /const introSeen = input\.intro_seen === true/);
  assert.match(liv, /&& !introSeen &&/, "이 표식만 와도 400 이다");
  assert.match(liv, /\n\s*introSeen,\n\s*introStep,\n\s*\}\);/, "저장으로 넘기지 않는다");
  assert.match(liv, /intro_seen: z\.boolean\(\)\.optional\(\)/);
  assert.match(liv, /intro_seen_at: p\.intro_seen_at \?\? null/, "GET 이 돌려주지 않는다");
  const mem = readFileSync("src/org/store/members.ts", "utf8");
  assert.match(mem, /introSeen\?: boolean; introStep\?: number \}/);
  assert.match(mem, /if \(patch\.introSeen && !cur\.intro_seen_at\) next\.intro_seen_at =/, "처음 시각을 지키지 않는다");
});

test("W2 · W3 화면 배선", () => {
  const main = readFileSync("web/v2/main.ts", "utf8");
  const at = main.indexOf("} else if (page === 'welcome') {");
  const blk = main.slice(at, main.indexOf("} else if (page === 'p'", at));
  const hub = blk.indexOf("renderConnectHub(hubHost"), intro = blk.indexOf("void maybeOpenIntroTour();"), legacy = blk.indexOf("renderOnboarding(host");
  assert.ok(hub > 0 && intro > hub && legacy > intro, "가져오기 페이지를 세운 뒤에 띄우지 않는다 · 또는 종전 처음 설정에도 띄운다");
  const tour = readFileSync("web/v2/intro-tour.ts", "utf8");
  assert.match(tour, /JSON\.stringify\(\{ intro_seen: true \}\)/, "끝까지 넘겨도 표식을 남기지 않는다");
  assert.match(tour, /const finishLabel = o\.finishLabel \|\| '연결 시작하기';/);
  assert.match(tour, /next\.textContent = last\(\) \? finishLabel : '다음';/);
  assert.ok(!/sg-close|'Escape'/.test(tour), "닫기(✕ · Esc)가 있다 — 처음 설정의 소개는 넘겨서 끝낸다");
  assert.match(tour, /if \(!introDue\(p\)\) \{ keepPrepChip\(watchPrep\(\), \{ waitRun: true \}\); return; \}/);
  //  앱 안에서만 띄운다(브라우저엔 이 카드가 채울 준비가 없다) — 프로필을 묻기 전에 본다.
  const mo = tour.slice(tour.indexOf("export async function maybeOpenIntroTour"));
  const app = mo.indexOf("livelyDesktop) return;");
  assert.ok(app > 0 && app < mo.indexOf("/api/ui/me/liv-profile"), "브라우저에서도 띄운다");
  assert.match(tour, /try \{ p = await api\('\/api\/ui\/me\/liv-profile'\); \} catch \(_\) \{ return; \}/, "프로필을 못 읽었는데 띄운다");
  //  카드를 다 넘긴 뒤 — 진행은 카드 안에서 보였다. 너무 오래 걸려 열어 준 판(late)에만 구석 줄을 남기고, 아니면 듣기를 놓는다(#6173).
  assert.match(tour, /if \(gateNow\(\)\.kind === 'late'\) keepPrepChip\(prep\); else prep\.stop\(\);/);
  assert.ok(!/finishNote/.test(tour), "옛 덧말(연결을 눌러 두면 끝나는 대로 이어서 해요)이 남았다 — 이제 준비가 끝나야 시작한다");
});

test("S 보던 장", async () => {
  const { introStepOf } = await load();
  assert.equal(introStepOf({ intro_step: 3 }), 3);
  assert.equal(introStepOf({ intro_step: 0 }), 0);
  for (const p of [{}, { intro_step: null }, { intro_step: -1 }, { intro_step: 1.5 }, { intro_step: "3" }, null, [], "x"]) assert.equal(introStepOf(p), 0, JSON.stringify(p));
});

test("W5 보던 장 잇기 — 서버 · 카드 · 셸", () => {
  const liv = readFileSync("src/capabilities/delivery/liv.ts", "utf8");
  assert.match(liv, /const introStep = typeof input\.intro_step === "number" && Number\.isInteger\(input\.intro_step\) && input\.intro_step >= 0 && input\.intro_step <= 50 \? input\.intro_step : undefined;/);
  assert.match(liv, /&& !introSeen && introStep === undefined\) throw/, "장 번호만 와도 400 이다");
  assert.match(liv, /\n\s*introStep,\n\s*\}\);/, "저장으로 넘기지 않는다");
  assert.match(liv, /intro_step: z\.number\(\)\.int\(\)\.min\(0\)\.max\(50\)\.optional\(\)/);
  assert.match(liv, /intro_step: typeof p\.intro_step === "number" \? p\.intro_step : null/, "GET 이 돌려주지 않는다");
  const mem = readFileSync("src/org/store/members.ts", "utf8");
  assert.match(mem, /introStep\?: number \}/);
  assert.match(mem, /if \(typeof patch\.introStep === "number" && Number\.isInteger\(patch\.introStep\) && patch\.introStep >= 0\) next\.intro_step = patch\.introStep;/);
  const tour = readFileSync("web/v2/intro-tour.ts", "utf8");
  assert.match(tour, /JSON\.stringify\(\{ intro_step: n \}\)/, "장을 남기지 않는다");
  assert.match(tour, /step = i; savedStep = i; saveStep\(i\); render\(\);/, "넘길 때 장을 남기지 않는다");
  assert.match(tour, /const want = typeof o\.startAt === 'number' \? o\.startAt : savedStep;/);
  //  걷기(close)는 표식을 남기지 않는다 — intro_seen 은 finish 에만
  const close = tour.slice(tour.indexOf("closeNow = (): void =>"), tour.indexOf("const finish = (): void =>"));
  assert.ok(close.length > 0 && !/intro_seen/.test(close), "앱이 열려 걷을 때 다 본 것으로 적는다");
  assert.match(close, /saveStep\(step, true\)/, "걷을 때 지금 장을 곧바로 남기지 않는다");
  assert.match(tour, /openIntroTour\(\{ startAt: introStepOf\(p\) \}\)/, "앱의 처음 설정이 보던 장부터 열지 않는다");
  const main = readFileSync("web/v2/main.ts", "utf8");
  assert.match(main, /intro: \{ due: introDueNow, open: \(x\) => openIntroTour\(x\), close: closeIntroTour \}/);
});

test("W4 시안의 생성물", () => {
  const mk = readFileSync("web/v2/intro-tour-markup.ts", "utf8");
  assert.ok(!/(?:id="|href="#)(?:sg-i-|sg-lg-|ai-)/.test(mk), "아이콘 아이디가 안내 카드(share-guide)와 겹친다");
  const used = new Set([...mk.matchAll(/href="#([a-z0-9-]+)"/g)].map((m) => m[1]));
  assert.ok(used.size > 10);
  for (const id of used) assert.equal(mk.split(`<symbol id="${id}"`).length - 1, 1, `그림이 없거나 겹친다: ${id}`);
  for (const k of ["card", "stage", "title", "lead", "prev", "next", "dots"]) assert.ok(mk.includes(`data-sg="${k}"`), `뼈대 없음: ${k}`);
  const css = readFileSync("public/styles/58-intro-tour.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  //  규칙 머리마다 .it-tour 아래다(@keyframes 안은 머리가 아니다 · @media 는 안쪽 규칙을 본다)
  const noKf = css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "").replace(/@media[^{]+\{/g, "");
  const heads = [...noKf.matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1].trim()).filter(Boolean);
  assert.ok(heads.length > 50, `규칙이 너무 적다: ${heads.length}`);
  for (const h of heads) for (const sel of h.split(/,(?![^(]*\))/)) assert.match(sel.trim(), /^\.it-tour |^\.sg-back > \.sg-root\.it-tour/, `가두지 않은 규칙: ${sel}`);
  const idx = readFileSync("public/index.html", "utf8");
  assert.match(idx, /styles\/58-intro-tour\.css/); assert.match(idx, /styles\/59-intro-prep\.css/);
});
