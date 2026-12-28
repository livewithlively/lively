// 외부 앱 [허용] 뒤 돌아온 탭 — 라이블리 로그인이 없으면 로그인 대신 결과 한 장(#5965).
//
// 증상(원준 2026-12-09): 데스크톱 앱의 AI 브라우저에서 슬랙 [허용] → CP 중계가 `<테넌트>/ui/?slack=ok#/connect/slack` 로
//  돌려보냄 → 그 브라우저엔 라이블리 세션이 없어 게이트가 CP 로그인(`app…/login?to=…`)으로 튕겼다. 연결은 끝났는데
//  화면엔 «로그인하라» 가 남았다.
//
// 사양·엣지 표(spec-failfirst):
//  R1 로그인 없음 + `?slack=ok` → 결과 한 장(«슬랙 연결이 끝났어요» · «라이블리 앱으로 돌아가세요»), 게이트 · CP 이동 없음
//  R8 팀 온보딩 표지(`relay_team=1`)가 함께 있을 때만 팀용 한 장(리브 얼굴 · [앱으로 돌아가기]) — 없으면 · 다른 값이면 일반 한 장. 표지만으로는 결과가 아니다
//  R2 로그인 없음 + 표지 없음 → 종전 게이트(showGate — CP 로그인으로 가는 길) 그대로, 같은 문구로
//  R3 여섯 앱(slack · notion · outlook · google · github · linear) 의 `=ok` 와 `_error=` 를 읽는다
//  R4 좁은 예외 — `slack=okay` · `slack=` · 모르는 앱 · `embed=1` · 원형 이름(`__proto__=ok`) 은 표지가 아니다
//  R5 실패 사유는 글자로만(textContent) · 120자에서 자른다 — 주소의 값이 HTML 이 되지 않는다
//  R7 휴대폰 공유 창(#6565, `?share=1`) + 로그인 없음 → 앱에서 로그인하라는 한 장. 게이트도 중계 결과도 아니다(표지가 함께 있어도)
//  R9 팀 온보딩에서 온 로그인 없는 탭에는 문서 한 장(public/relay.html)만 준다 — 앱 파일이 끊겨 로그인 칸이 비치거나 1분씩 걸리지 않는다(원준 QA 2026-12-28)
//  R6 배선 — 401 처리기와 boot 의 «로그인 없음» 두 자리가 모두 이 갈림을 지난다 · core.ts 게이트의 CP 이동은 그대로
//
// 웹 모듈은 src 테스트가 import 할 수 없어(별도 tsconfig·번들) 소스를 그 자리에서 transpile 해 data: URL 로 import 한다.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { RELAY_CODE_MARK, RELAY_PAGE, relayAlone } from "../web-assets.js";

const webPath = (rel: string): string => new URL(`../../web/${rel}`, import.meta.url).pathname.replace("/dist/", "/src/").replace("/src/web/", "/web/");
const readWeb = (rel: string): string => readFileSync(webPath(rel), "utf8");
const transpile = (src: string): string => ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;

interface RelayReturn { app: string; label: string; ok: boolean; err: string; team?: true }
interface RelayMod {
  relayReturnOf: (search: string) => RelayReturn | null;
  relayLandingCopy: (r: RelayReturn) => { title: string; sub: string; err: string };
  renderPublicRelayLanding: (doc: unknown, r: RelayReturn) => void;
  relayAppScheme: (hostname: string) => string;
}
const loadRelay = async (): Promise<RelayMod> =>
  (await import(`data:text/javascript;base64,${Buffer.from(transpile(readWeb("lib/relay-return.ts"))).toString("base64")}`)) as RelayMod;

// ── 아주 작은 가짜 문서 — 이 화면이 쓰는 것만(getElementById · createElement · body.dataset) ──
interface FakeEl { tag: string; id?: string; className: string; hidden: boolean; textContent: string | null; innerHTML: string; attrs: Record<string, string>; children: FakeEl[];
  setAttribute(k: string, v: string): void; append(...c: FakeEl[]): void; replaceChildren(...c: FakeEl[]): void }
function fakeEl(tag: string, id?: string, hidden = true): FakeEl {
  const e: FakeEl = { tag, id, className: "", hidden, textContent: null, innerHTML: "", attrs: {}, children: [],
    setAttribute(k, v) { e.attrs[k] = v; }, append(...c) { e.children.push(...c); }, replaceChildren(...c) { e.children = [...c]; } };
  return e;
}
function fakeDoc() {
  const byId: Record<string, FakeEl> = { gate: fakeEl("section", "gate", false), app: fakeEl("div", "app"), "v2-root": fakeEl("div", "v2-root") };
  return { byId, title: "Lively", body: { dataset: {} as Record<string, string> },
    getElementById: (id: string) => byId[id] ?? null, createElement: (tag: string) => fakeEl(tag) };
}
const texts = (e: FakeEl): string[] => [...(e.textContent ? [e.textContent] : []), ...e.children.flatMap(texts)];
const all = (e: FakeEl): FakeEl[] => [e, ...e.children.flatMap(all)];

// main.ts 의 갈림 함수를 그대로 떼어 와 가짜 이웃과 함께 돌린다(main.ts 는 import 가 많아 통째로 실을 수 없다).
function mainBranch(): string {
  const main = readWeb("main.ts");
  const at = main.indexOf("function gateOrRelayLanding(");
  assert.ok(at >= 0, "🔴 main.ts 에 «로그인 없음 → 결과 한 장 또는 게이트» 갈림이 없다");
  const end = main.indexOf("\n}\n", at);
  return transpile(main.slice(at, end + 2));
}
async function runBranch(search: string, message?: string, shareSheet = false) {
  const relay = await loadRelay();
  const calls = { gate: [] as Array<string | undefined>, landing: [] as RelayReturn[], share: 0 };
  const fn = new Function("relayReturnOf", "renderPublicRelayLanding", "showGate", "location", "document", "SHARE_SHEET", "renderShareSignedOut",
    `${mainBranch()}\nreturn gateOrRelayLanding;`)(
    relay.relayReturnOf,
    (_d: unknown, r: RelayReturn) => { calls.landing.push(r); },
    (m?: string) => { calls.gate.push(m); },
    { search },
    {},
    shareSheet,
    () => { calls.share += 1; },
  ) as (m?: string) => void;
  fn(message);
  return calls;
}

test("R1 로그인 없음 + ?slack=ok → 결과 한 장(게이트 · CP 이동 없음)", async () => {
  const calls = await runBranch("?slack=ok", "세션이 만료되었습니다. 다시 로그인하세요.");
  assert.deepEqual(calls.gate, [], "🔴 표지가 있는데 게이트를 띄웠다 — 매니지드면 CP 로그인으로 튕긴다");
  assert.equal(calls.landing.length, 1);
  assert.equal(calls.landing[0]!.app, "slack");
  assert.equal(calls.share, 0, "공유 창이 아니면 앱 안내를 띄우지 않는다");

  const { relayReturnOf, renderPublicRelayLanding } = await loadRelay();
  const doc = fakeDoc();
  renderPublicRelayLanding(doc, relayReturnOf("?slack=ok")!);
  assert.equal(doc.byId.gate!.hidden, true, "게이트는 숨는다");
  assert.equal(doc.byId.app!.hidden, false);
  assert.equal(doc.byId["v2-root"]!.hidden, false);
  assert.equal(doc.byId["v2-root"]!.className, "v2-relay-landing");
  assert.equal(doc.body.dataset.ui, "v2", "클래식 상단바를 걷는 스위치");
  assert.deepEqual(texts(doc.byId["v2-root"]!), ["슬랙 연결이 끝났어요", "라이블리 앱으로 돌아가세요"]);
  assert.deepEqual(all(doc.byId["v2-root"]!).filter((e) => e.tag === "a" || e.tag === "img").length, 0, "🔴 팀 온보딩의 단추 · 리브 얼굴이 일반 워크스페이스에 섰다");
  assert.ok(all(doc.byId["v2-root"]!).some((e) => e.className === "v2-relay-card") && all(doc.byId["v2-root"]!).some((e) => e.className === "v2-relay-mark"), "일반 카드와 표식");
  assert.equal(doc.title, "슬랙 연결이 끝났어요");
});

test("R8b [앱으로 돌아가기] 는 온보딩을 하던 앱을 연다 — QA 는 QA 앱, 그 밖은 운영 앱 (#6911)", async () => {
  const { relayReturnOf, renderPublicRelayLanding, relayAppScheme } = await loadRelay();
  const cases: [string, string][] = [
    ["acme-1.qa.lvly.io", "lively-qa"], ["QA.lvly.io", "lively-qa"],
    ["acme-1.app.lvly.io", "lively"], ["lvly.io", "lively"], ["qa.lvly.io.evil.com", "lively"], ["notqa.lvly.io", "lively"], ["localhost", "lively"], ["", "lively"],
  ];
  for (const [host, scheme] of cases) {
    assert.equal(relayAppScheme(host), scheme, `🔴 ${host}`);
    const doc = { ...fakeDoc(), location: { hostname: host } };
    renderPublicRelayLanding(doc, relayReturnOf("?slack=ok&relay_team=1")!);
    assert.equal(all(doc.byId["v2-root"]!).find((e) => e.tag === "a")?.attrs.href, `${scheme}://open`, `🔴 ${host} 의 단추`);
  }
});

test("R8 팀 온보딩 표지가 있을 때만 팀용 한 장", async () => {
  const { relayReturnOf, renderPublicRelayLanding, relayLandingCopy } = await loadRelay();
  const team = relayReturnOf("?slack=ok&relay_team=1")!;
  assert.deepEqual(team, { app: "slack", label: "슬랙", ok: true, err: "", team: true });
  const doc = fakeDoc();
  renderPublicRelayLanding(doc, team);
  const root = doc.byId["v2-root"]!;
  assert.deepEqual(texts(root), ["슬랙 연결을 마쳤어요", "앱으로 돌아가면 다음 단계로 이어져요.", "앱으로 돌아가기"]);
  assert.equal(all(root).find((e) => e.tag === "a")?.attrs.href, "lively://open", "앱으로 돌아가는 단추(#6748)");
  assert.ok(all(root).some((e) => e.className === "v2-relay-card v2-relay-liv") && all(root).some((e) => e.className === "v2-relay-face"));
  assert.deepEqual(relayLandingCopy(relayReturnOf("?slack_error=access_denied&relay_team=1")!), { title: "슬랙 연결을 마치지 못했어요", sub: "앱으로 돌아가 다시 시도해 주세요.", err: "access_denied" });
  //  되지 않았으면 웃는 리브가 서지 않는다(원준 2026-12-25 «실패했는데 왜 좋아하면서 웃고 있어»). 표정이 말하므로 표식을 덧붙이지 않는다.
  const liv = (search: string): { src?: string; mark: boolean } => {
    const d = fakeDoc(); renderPublicRelayLanding(d, relayReturnOf(search)!); const els = all(d.byId["v2-root"]!), at = els.findIndex((e) => e.className.startsWith("v2-relay-face"));
    return { src: els.find((e) => e.tag === "img")?.attrs.src, mark: all(els[at]!).some((e) => e.tag === "span") };
  };
  assert.deepEqual(liv("?slack=ok&relay_team=1"), { src: "media/liv-mascot.webp", mark: true });
  assert.deepEqual(liv("?slack_error=access_denied&relay_team=1"), { src: "media/liv-sad.webp", mark: false }, "🔴 실패했는데 웃는 리브가 섰다");
  for (const v of ["", "0", "true", "11"]) assert.deepEqual(relayReturnOf(`?slack=ok&relay_team=${v}`), { app: "slack", label: "슬랙", ok: true, err: "" }, `🔴 relay_team=${v} 를 팀 표지로 읽었다`);
  assert.equal(relayReturnOf("?relay_team=1"), null, "🔴 결과 표지 없이 결과 화면을 띄운다");
  //  로그인된 탭의 결과 화면(v2/main.ts)도 같은 표지로 가르고, 읽은 뒤 주소에서 지운다.
  const v2 = readWeb("v2/main.ts"), at = v2.indexOf("function renderRelayLanding("), fn = v2.slice(at, v2.indexOf("\n}\n", at));
  assert.ok(fn.includes("team ? 'v2-relay-card v2-relay-liv' : 'v2-relay-card'") && fn.includes("team && !liv ? appOpenLink(document) : null") && fn.includes("라이블리를 보던 원래 탭이 자동으로 \\'연결됨\\'으로 바뀌었어요"), "🔴 로그인된 탭이 일반과 팀을 가르지 않는다");
  assert.ok(/const team = relayTeamOf\(q\);/.test(v2) && v2.includes("q.delete(RELAY_TEAM_PARAM)") && v2.includes("renderRelayLanding(root, landing, team)"));
});

test("R2 로그인 없음 + 표지 없음 → 종전 게이트(같은 문구)", async () => {
  for (const search of ["", "?embed=1", "?solo=1&x=2"]) {
    const calls = await runBranch(search, "세션이 만료되었습니다. 다시 로그인하세요.");
    assert.deepEqual(calls.landing, [], `🔴 ${search || "(없음)"} 에서 결과 화면을 띄웠다 — 예외가 넓다`);
    assert.deepEqual(calls.gate, ["세션이 만료되었습니다. 다시 로그인하세요."]);
  }
  const bare = await runBranch("");
  assert.deepEqual(bare.gate, [undefined], "boot 의 «로그인 없음» 자리는 문구 없이 게이트");
});

test("R7 공유 창 + 로그인 없음 → 앱에서 로그인하라는 한 장(게이트 · 중계 결과 없음)", async () => {
  for (const search of ["?share=1", "?share=1&slack=ok"]) {
    const calls = await runBranch(search, "세션이 만료되었습니다. 다시 로그인하세요.", true);
    assert.equal(calls.share, 1, "앱에서 로그인하라는 한 장");
    assert.deepEqual(calls.gate, [], "🔴 공유 창에서 게이트를 띄웠다 — 창 안에서는 로그인을 마칠 수 없다");
    assert.deepEqual(calls.landing, [], "중계 결과 화면도 아니다");
  }
});

test("R3 여섯 앱의 성공 · 실패 표지", async () => {
  const { relayReturnOf, relayLandingCopy } = await loadRelay();
  const want: Record<string, string> = { slack: "슬랙", notion: "노션", outlook: "아웃룩", google: "구글", github: "깃허브", linear: "리니어" };
  for (const [app, label] of Object.entries(want)) {
    assert.deepEqual(relayReturnOf(`?${app}=ok`), { app, label, ok: true, err: "" }, `${app}=ok`);
    const bad = relayReturnOf(`?${app}_error=access_denied`);
    assert.deepEqual(bad, { app, label, ok: false, err: "access_denied" }, `${app}_error`);
    assert.deepEqual(relayLandingCopy(bad!), { title: `${label} 연결을 마치지 못했어요`, sub: "라이블리 앱으로 돌아가세요", err: "access_denied" });
  }
  const out = relayReturnOf("?outlook_error=AADSTS65001&outlook_admin=1");
  assert.equal(out?.ok, false, "아웃룩 관리자 허용 실패도 결과 화면");
});

test("R4 좁은 예외 — 표지가 아닌 것", async () => {
  const { relayReturnOf } = await loadRelay();
  for (const s of ["", "?slack=okay", "?slack=", "?slack=1", "?zoom=ok", "?embed=1", "?__proto__=ok", "?toString_error=x", "?constructor=ok", "#/connect/slack?slack=ok"]) {
    assert.equal(relayReturnOf(s), null, `🔴 ${s} 를 중계 결과로 읽었다`);
  }
});

test("R5 실패 사유는 글자로만 · 120자", async () => {
  const { relayReturnOf, renderPublicRelayLanding } = await loadRelay();
  const evil = `<img src=x onerror=alert(1)>${"가".repeat(200)}`;
  const r = relayReturnOf(`?notion_error=${encodeURIComponent(evil)}`)!;
  assert.equal(r.err.length, 120, "120자에서 자른다");
  const doc = fakeDoc();
  renderPublicRelayLanding(doc, r);
  const nodes = all(doc.byId["v2-root"]!);
  const errNode = nodes.find((n) => n.className === "v2-relay-err");
  assert.ok(errNode && errNode.textContent === r.err, "사유는 textContent 로");
  for (const n of nodes) assert.ok(!n.innerHTML.includes("onerror"), "🔴 주소의 값이 HTML 로 들어갔다");
  assert.equal(texts(doc.byId["v2-root"]!)[0], "노션 연결을 마치지 못했어요");
});

test("R9 ★ 결과 한 장만 주는 자리 — 팀 온보딩 · 로그인 없음 · 결과 표지, 셋이 다 있을 때만", () => {
  for (const q of [{ slack: "ok" }, { slack_error: "access_denied" }, { slack_agent: "ok" }, { notion_error: "" }]) assert.equal(relayAlone({ ...q, relay_team: "1" }, undefined), true, JSON.stringify(q));
  assert.equal(relayAlone({ slack: "ok", relay_team: "1" }, "a=1; theme=dark"), true, "다른 쿠키는 로그인이 아니다");
  for (const c of ["lively_sess=x", "a=1; lively_sess=x"]) assert.equal(relayAlone({ slack: "ok", relay_team: "1" }, c), false, "로그인된 탭은 종전 화면이다");
  for (const q of [{}, { slack: "ok" }, { relay_team: "1" }, { relay_team: "1", slack: "okay" }, { relay_team: "0", slack: "ok" }, { relay_team: ["1"], slack: "ok" }, { relay_team: "1", slack: ["ok"] }]) assert.equal(relayAlone(q, undefined), false, JSON.stringify(q));
  const page = readFileSync(webPath("../public/" + RELAY_PAGE), "utf8"), code = transpile(readWeb("lib/relay-return.ts"));
  assert.equal(page.split(RELAY_CODE_MARK).length, 2, "🔴 코드가 들어갈 자리가 하나가 아니다");
  assert.ok(!/<\/script/i.test(code) && !/^\s*import\b/m.test(code), "🔴 문서에 넣을 수 없는 코드다 — 서버가 전체 화면으로 물러난다");
  assert.ok(!/<link|<script[^>]+src=/.test(page), "🔴 받을 파일이 늘었다 — 하나라도 멈추면 결과가 늦는다");
  for (const cls of ["v2-relay-page", "v2-relay-card", "v2-relay-face", "v2-relay-title", "v2-relay-sub", "v2-relay-err", "v2-relay-close"]) assert.ok(page.includes("." + cls + " {"), `${cls} 의 모양이 없다`);
});

test("R10 ★ 스타일 파일을 못 받아도 숨긴 로그인 칸이 드러나지 않는다 · 서버에 못 물어도 결과를 보인다", () => {
  const html = readFileSync(webPath("../public/index.html"), "utf8");
  assert.match(html.slice(0, html.indexOf("</style>")), /\[hidden\] \{ display: none !important; \}/, "🔴 문서에 숨김 규칙이 없다 — 01-base.css 가 끊기면 #gate 가 보인다");
  const boot = readWeb("main.ts"); assert.match(boot.slice(boot.indexOf("async function boot()")).slice(0, 500), /gateOrRelayLanding\('서버에 연결하지 못했습니다/);
});

test("R6 배선 — 두 자리 모두 갈림을 지나고, 게이트의 CP 이동은 그대로", () => {
  const main = readWeb("main.ts");
  const handler = main.slice(main.indexOf("setUnauthorizedHandler(() => {"), main.indexOf("});", main.indexOf("setUnauthorizedHandler(() => {")));
  assert.ok(handler.includes("gateOrRelayLanding("), "🔴 401 처리기가 곧장 게이트를 띄운다 — 표지가 있어도 CP 로그인으로 튕긴다");
  const boot = main.slice(main.indexOf("async function boot()"));
  const noMe = boot.slice(boot.indexOf("if (!state.me || !state.me.userId)"), boot.indexOf("if (!state.me || !state.me.userId)") + 120);
  assert.ok(noMe.includes("gateOrRelayLanding()"), "🔴 boot 의 «로그인 없음» 자리가 곧장 게이트를 띄운다");
  assert.ok(main.indexOf("setUnauthorizedHandler(") < main.indexOf("applyTheme();"), "401 처리기는 여전히 첫 실행문 자리");
  const core = readWeb("core.ts");
  const gate = core.slice(core.indexOf("function showGate("), core.indexOf("function hideGate("));
  assert.ok(gate.includes("searchParams.set('to', location.href)") && gate.includes("location.replace("), "게이트의 CP 로그인 이동(돌아올 자리 포함)은 그대로다");
  assert.ok(!gate.includes("relay"), "예외는 main.ts 의 갈림 한 곳에만 — 게이트 자체는 모른다");
});
