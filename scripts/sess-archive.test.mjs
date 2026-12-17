#!/usr/bin/env node
// 세션 보관 = 멈추고 홈 목록에서 뺀다 (#6549, 원준 2026-12-18) — 잣대(값)와 배선(소스)을 함께 지킨다.
//
//  약속:
//   ① 터미널을 내리는 동작의 이름은 «보관» 하나다. 보관하면 세션이 멈추고(reclaim=1) 홈 사이드바에서 빠진다.
//      빠지는 길은 × 와 같은 치움 정본(셸 main.ts dismissSessionRow)이다 — 다시 열거나 보관 해제하면 돌아온다.
//   ② 사이드바 ✓ 완료 = 태스크 완료 + 세션 보관. 묻는 창은 없다(✓ 의 실제 요청은 side-row-done-trash-runtime D1 · D4 가 잰다).
//   ③ 프로젝트를 보관할 때 확인창이 말하는 «도는 내 세션 N개» 와 실제로 멈추는 세션이 같은 목록이다.
//      종전 프로젝트 정보 창은 liveN: 0 을 박아 넣어 그 문장이 늘 빠졌고, 세션을 멈추지도 않았다.
//
// 사양(엣지 표 — 행마다 단언 하나 이상)
//  A1 보관 주소 — reclaim=1 · 노드 세션은 &node= 를 싣는다 · id 와 node 는 인코딩한다 · 노드가 없거나 null 이면 안 싣는다
//  A2 멈출 것이 있나 — 도는 세션(live && alive)만
//  L1 프로젝트의 도는 내 세션 — 그 프로젝트 · 도는 것 · 내 것만 센다(projectId 가 문자열이어도 같은 프로젝트)
//  L2 남의 세션 · 멈춘 세션 · 박스가 꺼진 것 · 다른 프로젝트 · 프로젝트 없는 세션은 안 센다
//  L3 프로젝트 id 가 0 이거나 목록이 없으면 빈 목록
//  W1 세션 «…» 모달의 보관(main.ts archiveSession) — 보관 주소로 멈춘 뒤 dismissSessionRow 로 홈 목록에서 뺀다
//  W2 멈추기가 실패하면 목록에서 빼지 않는다(실패 갈래가 dismissSessionRow 보다 먼저 돌아간다)
//  W3 보관 알림 · 확인창은 실제 자리 이름(지난 세션)을 말한다 — «[보관한 세션]» 이 아니다
//  W4 프로젝트 정보 창 — liveN 을 0 으로 박지 않는다 · myLiveSessionsIn 으로 센 수를 넘기고 그 세션을 보관 주소로 멈춘다
//  W5 panes.ts 가 정보 창에 셸의 세션 목록을 넘긴다(안 넘기면 W4 가 늘 0 이다)
//  W6 사이드바 프로젝트 보관(side.ts setArchived)도 같은 함수로 센다
//  W7 ✓ 완료(side.ts doDone) — 확인창을 띄우지 않는다 · 도는 세션이면 보관 주소로 멈춘다
//
// fail-first(2026-12-18): 고치기 전 트리(main.ts · session-actions.ts · proj-settings.ts · panes.ts · side.ts 를 HEAD 판으로)에서
//  A·L 은 잣대 모듈이 없어 A0 에서, W1 · W2 · W3 · W3b · W4a · W4b · W5 · W6 · W7 은 소스 단언에서 빨강이었다.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = (p) => (process.env.SRC_ROOT ? join(process.env.SRC_ROOT, p) : join(root, p));
const read = (p) => readFileSync(SRC(p), "utf8");
//  주석만 걷는다 — 문자열 안의 «//»(주소)는 남긴다.
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/^\s*\/\/.*$/, "").replace(/\s\/\/\s.*$/, "")).join("\n");
let pass = 0, fail = 0;
const ok = (cond, what, why = "") => { if (cond) { pass++; console.log(`ok  ${what}`); } else { fail++; console.error(`FAIL  ${what}${why ? " — " + why : ""}`); } };
/** 맨 왼쪽에서 시작하는 함수 하나의 본문(다음 «\n}\n» 까지). */
const fnBody = (src, head) => { const a = src.indexOf(head); if (a < 0) return ""; const b = src.indexOf("\n}\n", a); return b > a ? src.slice(a, b) : src.slice(a); };

let mod = null;
try { mod = await import(process.env.ARCHIVE_MOD || join(root, "public/app/lib/sess-archive.js")); }
catch (e) { ok(false, "A0 잣대 모듈(web/lib/sess-archive.ts 의 빌드 산출)을 읽는다", String((e && e.message) || e).slice(0, 160)); }

if (mod) {
  const { archiveSessionUrl, archiveNeedsStop, myLiveSessionsIn } = mod;
  // ── A. 보관 주소 · 멈출 것
  ok(archiveSessionUrl({ id: "box-a" }) === "/api/ui/terminal/sessions/box-a?reclaim=1", "A1a 노드가 없으면 reclaim=1 만");
  ok(archiveSessionUrl({ id: "box a/b", node: "pc 1&x" }) === "/api/ui/terminal/sessions/box%20a%2Fb?reclaim=1&node=pc%201%26x",
    "A1b 노드 세션은 &node= 를 싣고, id 와 node 는 인코딩한다");
  ok(archiveSessionUrl({ id: "box-a", node: null }) === "/api/ui/terminal/sessions/box-a?reclaim=1"
    && archiveSessionUrl({ id: "box-a", node: "" }) === "/api/ui/terminal/sessions/box-a?reclaim=1", "A1c node 가 null · 빈 값이면 안 싣는다");
  ok(archiveNeedsStop({ live: true, alive: true }) === true, "A2a 도는 세션은 멈춘다");
  ok([{ live: true, alive: false }, { live: false, alive: true }, {}].every((s) => archiveNeedsStop(s) === false),
    "A2b 꺼진 세션 · 박스만 있는 기록 · 빈 값은 멈출 것이 없다");

  // ── L. 프로젝트의 도는 내 세션
  const mine = (s) => s.owner === "me";
  const S = (id, o) => ({ id, projectId: 7, live: true, alive: true, owner: "me", ...o });
  const list = [
    S("a"), S("b", { projectId: "7" }),
    S("other", { owner: "you" }), S("stopped", { alive: false }), S("dead", { live: false, alive: false }),
    S("elsewhere", { projectId: 8 }), S("loose", { projectId: null }),
  ];
  const got = myLiveSessionsIn(list, 7, mine).map((s) => s.id);
  ok(JSON.stringify(got) === JSON.stringify(["a", "b"]), "L1 그 프로젝트의 도는 내 세션만 센다(projectId 가 문자열이어도 같다)", JSON.stringify(got));
  ok(!got.some((id) => ["other", "stopped", "dead", "elsewhere", "loose"].includes(id)),
    "L2 남의 세션 · 멈춘 세션 · 다른 프로젝트 · 프로젝트 없는 세션은 안 센다");
  ok(myLiveSessionsIn(list, 0, mine).length === 0 && myLiveSessionsIn(null, 7, mine).length === 0 && myLiveSessionsIn(undefined, 7, mine).length === 0,
    "L3 프로젝트 id 가 0 이거나 목록이 없으면 빈 목록");
}

// ── W. 배선(소스) — 화면이 위 잣대를 실제로 쓴다
{
  const MAIN = code(read("web/v2/main.ts"));
  const arch = fnBody(MAIN, "async function archiveSession(");
  const del = arch.search(/archiveSessionUrl\(/), dis = arch.indexOf("dismissSessionRow('sess:' + sessionId)");
  ok(arch.length > 0 && del > 0 && dis > del, "W1 모달의 보관 — 보관 주소로 멈춘 뒤 dismissSessionRow 로 홈 목록에서 뺀다", arch.slice(0, 160));
  const failRet = arch.search(/catch \(e: any\) \{[^}]*return;/);
  ok(failRet > 0 && dis > failRet, "W2 멈추기가 실패하면 목록에서 빼지 않는다(실패 갈래가 먼저 돌아간다)");
  ok(/지난 세션에서 다시 열 수 있습니다/.test(arch) && !/보관한 세션/.test(arch), "W3 보관 알림은 실제 자리 이름(지난 세션)을 말한다");
  const conf = fnBody(code(read("web/session-actions.ts")), "export async function confirmSessionArchive(");
  ok(conf.length > 0 && !/보관한 세션/.test(conf) && /지난 세션/.test(conf), "W3b 보관 확인창도 지난 세션을 말한다");
}
{
  const PS = code(read("web/v2/proj-settings.ts"));
  ok(!/liveN:\s*0\b/.test(PS), "W4a 프로젝트 정보 창은 liveN 을 0 으로 박지 않는다");
  ok(/myLiveSessionsIn\(/.test(PS) && /confirmProjectArchive\(\{[^}]*liveN: live\.length/.test(PS) && /archiveSessionUrl\(/.test(PS),
    "W4b 셸 목록에서 myLiveSessionsIn 으로 센 수를 넘기고, 그 세션을 보관 주소로 멈춘다");
  const PANES = code(read("web/v2/panes.ts"));
  ok(/openProjSettings\(\{[^}]*sessions: \(\) => opts\.data\(\)\.sessions/.test(PANES), "W5 panes.ts 가 정보 창에 셸의 세션 목록을 넘긴다");
}
{
  const SIDE = code(read("web/v2/side.ts"));
  ok(/myLiveSessionsIn\(/.test(fnBody(SIDE, "async function setArchived(")), "W6 사이드바 프로젝트 보관도 같은 함수로 센다");
  const done = fnBody(SIDE, "function doDone(");
  ok(done.length > 0 && /archiveSessionUrl\(/.test(done) && /archiveNeedsStop\(/.test(done) && !/confirm[A-Za-z]*\(/.test(done),
    "W7 ✓ 완료 — 묻지 않고, 도는 세션이면 보관 주소로 멈춘다", done.slice(0, 200));
}

console.log(`\n${pass} passed, ${fail} failed`);
assert.equal(fail, 0, `${fail} failed`);
