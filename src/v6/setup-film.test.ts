// 처음 설정의 설치 영상 + 앱이 뒤에서 하는 «이 컴퓨터 준비» 줄 — 판정(web/lib/setup-film-rules.ts)과 배선.
//  실행: npx tsx --test src/v6/setup-film.test.ts
//
//  원준 2026-12-14 — 노드 연결 중의 모달(#6066 소개 카드)을 걷고 거기에 온보딩 영상 · 설치가 끝나야 닫힌다 · 진행(n/3)을 실시간으로 ·
//   설치 중 ✕ 를 누르면 «조금만 기다려 주세요» · 처음 설정을 마친 뒤에는 영상 없이 곧바로 홈.
//
// ── 엣지 표 ────────────────────────────────────────────────────────────────
//  D. 띄울까(filmDue)
//   D1 프로필에 welcome_film_seen_at 이 없다 · null · 빈 글      → 띄운다(옛 소개 카드 표식 intro_seen_at 은 보지 않는다)
//   D2 welcome_film_seen_at 이 있다                              → 안 띄운다
//   D3 프로필을 못 읽었다(null · 배열 · 글)                       → 안 띄운다
//  P. 진행 한 줄 읽기(readPrepProgress) — P1 상태 넷 · P2 모양 아님 · P3 앱이 실제로 보내는 줄과 맞물린다
//  V. 무엇을 말할까(prepView · prepText)
//   V1 브라우저(다리 없음) → none    V2 앱 · 한가함 · 걸음 없음 → none    V3 busy=tool-install · 걸음 없음 → run 1/3
//   V4 도는 걸음이 있으면 그 번호(busy 를 못 받아도)    V5 ★ 늦게 듣기 시작해 앞 걸음을 놓쳤다 — 마지막으로 끝난 걸음의 다음 / 도는 걸음 그대로
//   V6 실패 → fail    V7 다른 작업(ai-login) → none    V8 끝남 → done(명령어 또는 마지막 걸음 완료) · 글에 겹화살괄호 없음
//  G. 닫기 막기(filmCloseGate)
//   G1 ★ run → 막는다(wait) · «몇 분 걸려요» · «끝나면 영상을 닫을 수 있어요»
//   G2 실제 완료만 ready   G3 실패 시 재확인 또는 닫기
//   G5 ★ (원준 2026-12-20 «강제 시간이 너무 짧아 … n분 단위로») 30초 · 4분 59초에도 막는다 — 한 걸음에 5분 머물면(stalledMs) 연다 ·
//      걸음이 넘어가면(stalledMs 작음) 연 뒤 10분까지 막는다 · 10분이면 연다 · stalledMs 를 모르면 waitedMs 로 잰다
//   G6 상태를 모르면 완료 처리 없이 닫기
//   G7 설치 중 안내 글 — 겹화살괄호 없고 «설치 중» 과 «기다려»/«몇 분» 을 말한다 · 풀릴 때의 글은 고장이라고 하지 않는다
//   R. 상태 조회 실패를 실패로 말할까(readFailShown) — 다리 없음 → 곧바로 · 설치 중 → 59초까지 아니다 · 60초면 그렇다 · 설치 중이 아님 → 곧바로
//  W. 배선
//   W1 · W5 서버의 옛 소개 카드 칸(intro_seen · intro_step)은 그대로 받는다
//   W2 앱의 기존 영상으로 준비를 확인한다 · 닫으면 welcome_film_seen 을 남긴다
//   W3 ★ 처음 설정을 마칠 때 영상을 띄우지 않는다 · 웹의 앱 받기 화면에도 소개 카드가 없다 · 옛 파일이 남지 않았다
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let rules: any = null;
async function load() {
  if (rules) return rules;
  const js = buildSync({ entryPoints: ["web/lib/setup-film-rules.ts"], bundle: true, write: false, format: "esm" }).outputFiles[0].text;
  rules = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
  return rules;
}

test("D1 · D2 · D3 띄울까", async () => {
  const { filmDue } = await load();
  for (const p of [{}, { welcome_film_seen_at: null }, { welcome_film_seen_at: "" }, { intro_seen_at: "2026-12-12T00:00:00Z" }]) assert.equal(filmDue(p), true, JSON.stringify(p));
  assert.equal(filmDue({ welcome_film_seen_at: "2026-12-14T00:00:00Z" }), false);
  for (const p of [null, undefined, [], "x", 3]) assert.equal(filmDue(p), false, String(p));
});

test("P1 · P2 진행 한 줄 읽기", async () => {
  const { readPrepProgress } = await load();
  assert.deepEqual(readPrepProgress({ step: "cli", text: "라이블리 명령어 — 진행 중" }), { id: "cli", status: "run" });
  assert.deepEqual(readPrepProgress({ step: "cli", text: "라이블리 명령어 — 완료" }), { id: "cli", status: "done" });
  assert.deepEqual(readPrepProgress({ step: "node", text: "노드 — 실패: 권한" }), { id: "node", status: "fail" });
  assert.deepEqual(readPrepProgress({ step: "workroot", text: "작업 폴더 — 건너뜀" }), { id: "workroot", status: "done" });
  for (const p of [{ step: "log", text: "x — 완료" }, { step: "cli", text: "모름" }, { step: "cli" }, null, "x"]) assert.equal(readPrepProgress(p), null, JSON.stringify(p));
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

const V = (rows: Record<string, string> = {}, busy: string | null = null, inDesktop = true) => ({ inDesktop, busy, rows });

test("V1 · V2 · V7 말하지 않는 판", async () => {
  const { prepView } = await load();
  assert.deepEqual(prepView(V({ cli: "run" }, "tool-install", false)), { kind: "none" });
  assert.deepEqual(prepView(V()), { kind: "none" });
  assert.deepEqual(prepView(V({}, "ai-login")), { kind: "none" });
});

test("V3 · V4 · V5 · V6 · V8 진행 · 끝 · 실패", async () => {
  const { prepView, prepText } = await load();
  const at = (v: ReturnType<typeof V>) => { const r = prepView(v); return r.kind === "run" ? `${r.n}/${r.total}` : r.kind; };
  assert.equal(at(V({}, "tool-install")), "1/3");
  assert.equal(at(V({ cli: "done", workroot: "run" })), "2/3");
  assert.equal(at(V({ cli: "done" }, "tool-install")), "2/3");
  assert.equal(at(V({ node: "run" }, "tool-install")), "3/3", "앞 걸음의 알림을 놓쳤다 — 도는 걸음의 번호");
  assert.equal(at(V({ workroot: "done" }, "tool-install")), "3/3", "★ 1번 알림을 놓쳤다고 1/3 에 머물렀다");
  assert.equal(at(V({ cli: "done", workroot: "done", node: "done" }, "tool-install")), "3/3");
  assert.equal(at(V({ cli: "done", workroot: "done", node: "done" })), "3/3", "알림만으로 완료하지 않는다");
  assert.equal(at(V({ node: "done" })), "3/3", "마지막 알림 뒤에도 실제 연결 확인을 기다린다");
  assert.deepEqual(prepView({ ...V({ node: 'done' }), ready: true }), { kind: 'done' });
  assert.equal(at(V({ cli: "done", workroot: "fail" }, "tool-install")), "fail");
  const texts = [prepText(prepView(V({}, "tool-install"))), prepText({ kind: "done" }), prepText({ kind: "fail", label: "작업 폴더 등록" })];
  assert.match(texts[0], /1\/3 라이블리 도구 설치$/);
  for (const t of texts) { assert.ok(t.length > 0); assert.ok(!/[«»]/.test(t), `겹화살괄호: ${t}`); }
});

test("G1 ~ G6 닫기 막기", async () => {
  const { filmCloseGate, prepView, PREP_GATE_MAX_MS, PREP_CHECK_MAX_MS, PREP_STALL_MS } = await load();
  const run = prepView(V({}, "tool-install"));
  const g = filmCloseGate(run);
  assert.deepEqual([g.enabled, g.kind], [false, "wait"]); assert.match(g.aside, /몇 분 걸려요/); assert.match(g.aside, /끝나면 영상을 닫을 수 있어요/);
  assert.equal(PREP_STALL_MS, 5 * 60_000, "한 걸음에 5분");
  assert.equal(PREP_GATE_MAX_MS, 10 * 60_000, "전체 10분");
  assert.equal(filmCloseGate(run, { waitedMs: 30_000 }).enabled, false, "★ 30초에 풀면 멀쩡한 설치가 고장처럼 보인다");
  assert.equal(filmCloseGate(run, { waitedMs: PREP_STALL_MS - 1 }).enabled, false);
  assert.equal(filmCloseGate(run, { waitedMs: PREP_STALL_MS }).kind, "late", "stalledMs 를 모르면 연 뒤로 잰다");
  assert.equal(filmCloseGate(run, { waitedMs: PREP_STALL_MS + 60_000, stalledMs: 60_000 }).enabled, false, "걸음이 넘어가는 동안은 5분이 지나도 막는다");
  assert.equal(filmCloseGate(run, { waitedMs: PREP_GATE_MAX_MS - 1, stalledMs: 1 }).enabled, false);
  assert.equal(filmCloseGate(run, { waitedMs: PREP_GATE_MAX_MS, stalledMs: 1 }).kind, "late", "전체 상한 — 무기한 잠그지 않는다(#6450)");
  assert.equal(filmCloseGate(run, { waitedMs: 60_000, stalledMs: PREP_STALL_MS }).kind, "late", "한 걸음에 5분");
  const late = filmCloseGate(run, { waitedMs: PREP_GATE_MAX_MS });
  assert.match(late.aside, /닫아도 설치는 멈추지 않아요/); assert.ok(!/실패|오류|못 했|마치지 못/.test(late.aside), `풀릴 때 글이 고장이라고 한다: ${late.aside}`);
  assert.equal(filmCloseGate(run, { waitedMs: NaN }).enabled, false);
  assert.deepEqual([filmCloseGate({ kind: "done" }).enabled, filmCloseGate({ kind: "done" }).kind], [true, "ready"]);
  const f = filmCloseGate({ kind: "fail", label: "작업 폴더 등록" });
  assert.equal(f.enabled, true); assert.equal(f.kind, "failed"); assert.match(f.aside, /다시 시도/);
  const none = { kind: "none" } as const;
  assert.deepEqual([filmCloseGate(none).enabled, filmCloseGate(none).kind], [true, "check"]);
  assert.equal(filmCloseGate(none, { waitedMs: PREP_CHECK_MAX_MS }).enabled, true);
  assert.equal(filmCloseGate(run, { waitedMs: PREP_GATE_MAX_MS }).enabled, true);
});

test("R 상태 조회 실패를 실패로 말할까", async () => {
  const { readFailShown, PREP_READ_FAIL_MS } = await load();
  assert.equal(PREP_READ_FAIL_MS, 60_000);
  assert.equal(readFailShown({ bridge: false, installing: true, failingMs: 0 }), true, "다리가 없으면 곧바로");
  assert.equal(readFailShown({ bridge: true, installing: true, failingMs: 0 }), false, "★ 설치 중 한 번 늦은 답은 고장이 아니다");
  assert.equal(readFailShown({ bridge: true, installing: true, failingMs: PREP_READ_FAIL_MS - 1 }), false);
  assert.equal(readFailShown({ bridge: true, installing: true, failingMs: PREP_READ_FAIL_MS }), true);
  assert.equal(readFailShown({ bridge: true, installing: true, failingMs: NaN }), false);
  assert.equal(readFailShown({ bridge: true, installing: false, failingMs: 0 }), true, "설치가 끝난 뒤의 확인은 지금 상태를 본다");
});

test("G7 설치 중 안내 글", async () => {
  const { FILM_WAIT } = await load();
  for (const t of [FILM_WAIT.title, FILM_WAIT.body, FILM_WAIT.ok]) { assert.ok(t.length > 0); assert.ok(!/[«»]/.test(t)); }
  assert.match(FILM_WAIT.title, /설치 중/); assert.match(FILM_WAIT.body, /몇 분/);
});

test('실제 연결만 완료로 인정하며 AI 설치는 완료 조건이 아니다', async () => {
  const { prepReady } = await load();
  const origin = 'https://workspace.example';
  const good = { cli: { found: true }, setup: { done: true }, node: { id: 'my-mac', running: true, connected: true }, gatewayUrl: origin, busy: null, tools: [] };
  assert.equal(prepReady(good, origin), true, 'AI 도구가 없어도 영상 단계는 완료된다');
  for (const state of [null, {}, { ...good, cli: { found: false } }, { ...good, cli: { found: true, broken: true } }, { ...good, cli: { found: true, outdated: true } }, { ...good, setup: { done: false } }, { ...good, busy: 'tool-install' }, { ...good, gatewayUrl: 'https://other.example' }, { ...good, gatewayUrl: null }, { ...good, node: { id: 'my-mac', running: true, connected: false } }, { ...good, node: { id: 'my-mac', running: true, connected: null } }, { ...good, node: { running: true, connected: true } }]) {
    assert.equal(prepReady(state, origin), false, JSON.stringify(state));
  }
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

test("W5 옛 소개 카드의 보던 장 칸 — 서버는 그대로 받는다(옛 화면이 보낸다)", () => {
  const liv = readFileSync("src/capabilities/delivery/liv.ts", "utf8");
  assert.match(liv, /const introStep = typeof input\.intro_step === "number" && Number\.isInteger\(input\.intro_step\) && input\.intro_step >= 0 && input\.intro_step <= 50 \? input\.intro_step : undefined;/);
  assert.match(liv, /&& !introSeen && introStep === undefined\) throw/, "장 번호만 와도 400 이다");
  assert.match(liv, /\n\s*introStep,\n\s*\}\);/, "저장으로 넘기지 않는다");
  assert.match(liv, /intro_step: z\.number\(\)\.int\(\)\.min\(0\)\.max\(50\)\.optional\(\)/);
  assert.match(liv, /intro_step: typeof p\.intro_step === "number" \? p\.intro_step : null/, "GET 이 돌려주지 않는다");
  const mem = readFileSync("src/org/store/members.ts", "utf8");
  assert.match(mem, /introStep\?: number \}/);
  assert.match(mem, /if \(typeof patch\.introStep === "number" && Number\.isInteger\(patch\.introStep\) && patch\.introStep >= 0\) next\.intro_step = patch\.introStep;/);
});

test("W2 · W3 화면 배선", () => {
  const main = readFileSync("web/v2/main.ts", "utf8");
  const switched = main.indexOf('const wsSwitched =');
  const filmStart = main.indexOf('await maybeOpenSetupFilm(wsSwitched);');
  assert.ok(switched >= 0 && switched < filmStart && filmStart < main.indexOf('root.hidden = false;'), '워크스페이스 전환 여부를 먼저 판정한다');
  assert.equal((main.match(/await maybeOpenSetupFilm\(/g) || []).length, 1);
  assert.ok(!main.includes('device-setup'), '별도 설정 화면을 만들지 않는다');
  assert.ok(!/intro-tour|intro:\s*\{/.test(main), "옛 소개 카드 배선이 남았다");
  const film = readFileSync("web/v2/setup-film.ts", "utf8");
  assert.ok(/livelyDesktop\) return;/.test(film), "브라우저에서도 띄운다");
  assert.ok(/welcome_film_seen: true/.test(film), "닫아도 표식을 남기지 않는다 — 다음에 또 뜬다");
  const hub = readFileSync("apps/builtin/connect/ui/app.ts", "utf8");
  assert.ok(!/openWelcomeFilm|WELCOME_FILM|welcome-film\.js/.test(hub), "★ 처음 설정을 마칠 때 영상을 띄운다");
  assert.ok(!/introFinish|introPhase/.test(readFileSync("web/v2/app-gate.ts", "utf8")), "웹의 앱 받기 화면에 소개 카드 배선이 남았다");
  for (const f of ["web/v2/intro-tour.ts", "web/v2/intro-tour-markup.ts", "web/lib/intro-tour-rules.ts", "public/styles/58-intro-tour.css", "public/styles/59-intro-prep.css"]) assert.ok(!existsSync(f), `남은 파일: ${f}`);
  const idx = readFileSync("public/index.html", "utf8");
  assert.ok(/59-setup-film\.css/.test(idx) && !/58-intro-tour|59-intro-prep/.test(idx));
});
