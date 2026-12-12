// 좌측 목록 «한 세션 한 줄» (#6123, 상민님 2026-12-12 신고) — 세션 주소의 id 를 그 세션 줄의 정본 id 로 접는다.
//
//  신고: 대화 uuid 주소(#/s/c2063b7d…)로 연 창이 «오늘» 묶음에 한 줄을 따로 세우고, 같은 세션의 실행 줄은 «지금 볼 것» 에
//   박스 id 로 서서 같은 세션이 두 줄이었다. 새로 고쳐도 남았다. 그 줄의 ✓ 는 실행 중인 세션을 내리고 태스크를 끝냈다.
//  사양 · 엣지 표(W1~W7 — 스크래치패드 spec.md D 절):
//   W1 ★대화 uuid → 그 uuid 를 logId 로 가진 박스 줄의 id      W2 옛 박스 id(altIds) → 이긴 줄의 id
//   W3 박스 id → 그대로                                          W4 기록만 남은 대화 uuid(줄 id 가 곧 uuid) → 그대로
//   W5 모르는 id · 빈 목록 → 주소의 id 그대로(종전)              W6 빈 id → 'sess:' · 찾지 않는다
//   W7 ★같은 세션의 두 이름(박스 id · 대화 uuid)이 같은 키        S1 세션 찾기는 정본 id 가 먼저다(남의 logId 보다)
//  배선(B1~B3): main.ts sideRowKey 와 세션 인스턴스 붙이기가 이 키를 쓴다 · views.ts 에 세션 찾기 사본이 없다.
//  빨강 입증: SRC_ROOT 로 옛 트리(또는 키를 접지 않게 바꾼 사본)를 가리키면 W1·W2·W7·B1·B2 가 빨개진다.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = process.env.SRC_ROOT || root;   // 빨강 입증용 — 옛 소스 트리를 가리킬 수 있다
const read = (p) => readFileSync(join(SRC_ROOT, p), "utf8");
let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok  ${name}`); return; }
  fail++; console.error(`FAIL  ${name}${detail !== undefined ? " — 실제 " + JSON.stringify(detail) : ""}`);
};

let mod = {};
try {
  const js = ts.transpileModule(read("web/lib/sess-find.ts"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  mod = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
} catch (e) { ok(false, "web/lib/sess-find.ts 를 읽어 싣는다", String(e && e.message || e)); }
const { findSessIn, sessRowKey } = mod;
const fns = typeof findSessIn === "function" && typeof sessRowKey === "function";
ok(fns, "배선: findSessIn · sessRowKey 가 있다");

const BOX = "box-sangmin-yoon-370e8bc3";
const CONV = "c2063b7d-4432-41d0-b4bc-ec7df7801c32";
const CODEX_REC = "01a264ba-63a2-7ff2-b313-fc4382f80365";
const rows = [
  { id: BOX, logId: CONV },                                                   // 실행 중인 박스 — 그 대화의 기록이 접혀 있다
  { id: "box-sangmin-yoon-a1b2c3d4", altIds: ["box-sangmin-yoon-0f0f0f0f"] },  // 되살린 박스 — 옛 박스 id 가 접혀 있다
  { id: CODEX_REC },                                                          // 기록만 남은 대화(줄 id 가 곧 대화 uuid)
];
let calls = 0;
const find = (id) => { calls++; return findSessIn(rows, id); };

if (fns) {
  ok(sessRowKey(CONV, find) === "sess:" + BOX, "W1 ★대화 uuid 주소 → 실행 중인 박스 줄의 키", sessRowKey(CONV, find));
  ok(sessRowKey("box-sangmin-yoon-0f0f0f0f", find) === "sess:box-sangmin-yoon-a1b2c3d4", "W2 옛 박스 id 주소 → 이긴 줄의 키", sessRowKey("box-sangmin-yoon-0f0f0f0f", find));
  ok(sessRowKey(BOX, find) === "sess:" + BOX, "W3 박스 id 주소 → 그대로", sessRowKey(BOX, find));
  ok(sessRowKey(CODEX_REC, find) === "sess:" + CODEX_REC, "W4 기록만 남은 대화 uuid → 그대로", sessRowKey(CODEX_REC, find));
  ok(sessRowKey("box-nobody-deadbeef", find) === "sess:box-nobody-deadbeef", "W5 모르는 id → 주소의 id 그대로(종전)");
  ok(sessRowKey(CONV, (id) => findSessIn([], id)) === "sess:" + CONV, "W5 목록이 아직 비었으면 주소의 id 그대로(종전)");
  calls = 0;
  ok(sessRowKey("", find) === "sess:" && calls === 0, "W6 빈 id → 'sess:' · 찾지 않는다", { key: sessRowKey("", find), calls });
  ok(sessRowKey(BOX, find) === sessRowKey(CONV, find), "W7 ★같은 세션의 두 이름(박스 id · 대화 uuid)이 같은 키 — 줄이 하나");
  const twin = [{ id: "box-a-11111111", logId: "x-uuid" }, { id: "x-uuid" }];
  ok(findSessIn(twin, "x-uuid") === twin[1], "S1 세션 찾기는 정본 id 가 먼저다(다른 줄의 logId 보다)");
}

//  배선 — main.ts 의 줄 키가 이 함수를 지나고, 세션 인스턴스도 같은 자로 붙는다. 세션 찾기 사본은 views.ts 에 없다.
const main = read("web/v2/main.ts");
const fnBody = (src, name) => { const i = src.indexOf(`function ${name}(`); return i < 0 ? "" : src.slice(i, src.indexOf("\n}\n", i) + 2); };
const srk = fnBody(main, "sideRowKey");
ok(/segs\[0\] === 's'\) return sessRowKey\(decodeURIComponent\(segs\[1\] \|\| ''\), findSess\)/.test(srk), "B1 sideRowKey 의 세션 주소가 sessRowKey(…, findSess) 를 지난다", srk.slice(0, 400));
ok(/subject_kind !== 'session'[\s\S]{0,200}const key = sessRowKey\(inst\.subject_ref, findSess\)/.test(main), "B2 세션 인스턴스를 그 세션 줄에 붙일 때도 같은 키");
const views = read("web/v2/views.ts");
ok(!/function findSessIn\(/.test(views) && /import \{ findSessIn \} from '\.\.\/lib\/sess-find\.js'/.test(views), "B3 views.ts 엔 세션 찾기 사본이 없다(lib 에서 가져와 다시 내보낸다)");

console.log(`\nsess-row-key: ${pass} ok · ${fail} fail`);
if (fail) process.exit(1);
