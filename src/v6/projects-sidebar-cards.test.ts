// [프로젝트] 사이드바 안 1(#4233, 원준 2026-09-25 «4. 안 1. 좋아.») — 엣지 표 P1~P15 · W1.
//  구조(즐겨찾기 · 폴더 › 하위 폴더 › 리스트)는 그대로, 묶음을 보여 주는 방식만 위키 사이드바와 같게 한다.
//  규칙은 순수 모듈(web/v2/proj-cards.ts) 한 벌이고, 화면(web/v2/side.ts renderProjects)은 DOM 바운드라 배선만 소스에서 못박는다.
//  ⚠ web 은 dist 로 굽히지 않는다 — 순수 모듈의 소스를 읽어 TypeScript 로 옮긴 뒤 불러온다(category-groups-sidebar.test.ts 와 같은 방식).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const SIDE = readFileSync("web/v2/side.ts", "utf8");
type L = { id: number; name: string; folder_id?: number | null };
type F = { id: number; name: string; parent_id?: number | null; settings?: { kind?: string | null } | null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let mod: any = null;
async function load() {
  if (mod) return mod;
  const js = ts.transpileModule(readFileSync("web/v2/proj-cards.ts", "utf8"),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  mod = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
  return mod;
}

//  기준 나무: 최상위 「제품군」(10) › 하위 「사업」(11) · 「제품」(12 › 「설계」 13) · 보관(14 › 15). 바로 든 리스트 1개. 폴더 밖 리스트 1개.
const FOLDERS: F[] = [
  { id: 10, name: "제품군", parent_id: null },
  { id: 11, name: "사업", parent_id: 10 },
  { id: 12, name: "제품", parent_id: 10 },
  { id: 13, name: "설계", parent_id: 12 },
  { id: 14, name: "보관함", parent_id: 10, settings: { kind: "archive" } },
  { id: 15, name: "보관 아래", parent_id: 14 },
];
const LISTS: L[] = [
  { id: 101, name: "GTM", folder_id: 11 },
  { id: 102, name: "브랜드", folder_id: 11 },
  { id: 201, name: "런칭", folder_id: 12 },
  { id: 202, name: "빈 리스트", folder_id: 12 },
  { id: 203, name: "UI", folder_id: 12 },
  { id: 301, name: "설계 리스트", folder_id: 13 },
  { id: 401, name: "바로 든 것", folder_id: 10 },
  { id: 501, name: "보관 리스트", folder_id: 14 },
  { id: 502, name: "보관 아래 리스트", folder_id: 15 },
  { id: 601, name: "밖", folder_id: null },
];
const OPEN = new Map<number, number>([[101, 3], [102, 0], [201, 5], [202, 0], [203, 2], [301, 1], [401, 4], [501, 9], [502, 9], [601, 1]]);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function plan(over: Record<string, unknown> = {}): Promise<any> {
  const m = await load();
  return m.planProjCards({ lists: LISTS, folders: FOLDERS, openByList: OPEN, noneN: 3, favIds: new Set<number>(), sel: "", closed: new Set<string>(), more: new Set<string>(), ...over });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cardOf = (p: any, key: string) => p.groups.flatMap((g: any) => g.cards).find((c: any) => c.key === key);
const ids = (xs: L[]) => xs.map((x) => x.id);

test("P1 즐겨찾기는 리스트 순서로 고정 줄, 기타 수가 함께 온다", async () => {
  const p = await plan({ favIds: new Set([203, 101]) });
  assert.deepEqual(ids(p.favs), [101, 203]);
  assert.equal(p.noneN, 3);
});

test("P2 새 값 비었음: 미분류 0 이면 기타 줄 없음(0) · 즐겨찾기 없음이면 빈 배열", async () => {
  const p = await plan({ noneN: 0, favIds: null });
  assert.equal(p.noneN, 0);
  assert.deepEqual(p.favs, []);
});

test("P3 ★최상위 폴더 = 이름표, 하위 폴더마다 카드, 바로 든 리스트는 「그 밖의 리스트」 카드", async () => {
  const m = await load();
  const p = await plan();
  const top = p.groups.find((g: { folderId: number | null }) => g.folderId === 10);
  assert.equal(top.name, "제품군");
  assert.deepEqual(top.cards.map((c: { key: string; name: string }) => [c.key, c.name]), [["11", "사업"], ["12", "제품"], ["rest:10", m.PROJ_REST_NAME]]);
});

test("P4 하위 폴더가 없는 최상위 폴더는 카드 하나, 이름 「리스트」", async () => {
  const m = await load();
  const p = await plan({ folders: [{ id: 20, name: "혼자", parent_id: null }], lists: [{ id: 1, name: "a", folder_id: 20 }], openByList: new Map([[1, 1]]) });
  assert.deepEqual(p.groups.map((g: { name: string }) => g.name), ["혼자"]);
  assert.deepEqual(p.groups[0].cards.map((c: { key: string; name: string }) => [c.key, c.name]), [["rest:20", m.PROJ_LISTS_NAME]]);
});

test("P5 하위 폴더 안의 하위 폴더 리스트는 그 카드에 트리 순서로 든다(폴더 자신의 리스트 먼저)", async () => {
  const p = await plan();
  const c = cardOf(p, "12");
  assert.deepEqual([...ids(c.rows), ...ids(c.empties)], [201, 203, 301, 202]);
  assert.equal(c.count, 5 + 0 + 2 + 1);
});

test("P6 보관 폴더와 그 아래는 없다", async () => {
  const p = await plan();
  const all = p.groups.flatMap((g: { cards: { rows: L[]; empties: L[]; key: string }[] }) => g.cards);
  assert.ok(!all.some((c: { key: string }) => c.key === "14" || c.key === "15"));
  assert.ok(!all.some((c: { rows: L[]; empties: L[] }) => [...c.rows, ...c.empties].some((l) => l.id === 501 || l.id === 502)));
});

test("P7 열린 프로젝트 0 인 리스트는 줄이 아니라 empties", async () => {
  const c = cardOf(await plan(), "11");
  assert.deepEqual(ids(c.rows), [101]);
  assert.deepEqual(ids(c.empties), [102]);
});

test("P8 고른 리스트(즐겨찾기 아님) — 그 줄이 켜지고 그 줄까지 보이며, 접은 카드여도 편다", async () => {
  const p = await plan({ sel: "L301", closed: new Set(["12"]) });
  const c = cardOf(p, "12");
  assert.equal(p.onKey, "card:301");
  assert.equal(c.forced, 3);
  assert.equal(c.open, true);
  assert.equal(c.full, false);
});

test("P9 고른 리스트가 빈 리스트 — 그 카드를 끝까지 편다", async () => {
  const p = await plan({ sel: "L202" });
  assert.equal(cardOf(p, "12").full, true);
  assert.equal(cardOf(p, "12").forced, 0);
  assert.equal(p.onKey, "card:202");
});

test("P10 ★고른 리스트가 즐겨찾기 — 고정 줄만 켜진다(카드 줄은 안 켜지고 끌어당기지도 않는다)", async () => {
  const p = await plan({ sel: "L203", favIds: new Set([203]), closed: new Set(["12"]) });
  assert.equal(p.onKey, "fav:203");
  const c = cardOf(p, "12");
  assert.equal(c.forced, 0);
  assert.equal(c.open, false);
});

test("P11 폴더 밖 리스트 — 맨 끝 이름표 「폴더 밖」 + 카드 「리스트」", async () => {
  const m = await load();
  const p = await plan();
  const last = p.groups[p.groups.length - 1];
  assert.equal(last.folderId, null);
  assert.equal(last.name, m.PROJ_LOOSE_GROUP);
  assert.deepEqual(last.cards.map((c: { key: string; name: string }) => [c.key, c.name]), [[m.PROJ_ROOT_KEY, m.PROJ_LISTS_NAME]]);
  assert.deepEqual(ids(last.cards[0].rows), [601]);
});

test("P12 새 값 비었음: 폴더 0 · 리스트 0 → 이름표도 카드도 없다 · null 도 같다", async () => {
  assert.deepEqual((await plan({ lists: [], folders: [] })).groups, []);
  assert.deepEqual((await plan({ lists: null, folders: null })).groups, []);
});

test("P13 경계: 리스트가 하나도 없는 하위 폴더도 카드로 선다(rows 0 · empties 0)", async () => {
  const p = await plan({ folders: [...FOLDERS, { id: 16, name: "빈 폴더", parent_id: 10 }] });
  const c = cardOf(p, "16");
  assert.ok(c);
  assert.equal(c.rows.length, 0);
  assert.equal(c.empties.length, 0);
});

test("P14 접은 카드(고른 것 없음)는 닫힌다", async () => {
  const p = await plan({ closed: new Set(["11"]) });
  assert.equal(cardOf(p, "11").open, false);
  assert.equal(cardOf(p, "12").open, true);
});

test("P15 「N개 더」로 편 카드는 full", async () => {
  const p = await plan({ more: new Set(["rest:10"]) });
  assert.equal(cardOf(p, "rest:10").full, true);
  assert.equal(cardOf(p, "11").full, false);
});

test("W1 배선: renderProjects 가 카드 계획 · 줄 나누기 · 고정 줄 · 이름표를 쓰고, 접힘은 계정 저장소에 남는다 · 옛 들여쓰기 트리는 없다", () => {
  const a = SIDE.indexOf("function renderProjects(): void {");
  const b = SIDE.indexOf("\n}\n", a);
  const body = a >= 0 && b > a ? SIDE.slice(a, b) : "";
  assert.ok(body.length > 0, "renderProjects 가 있다");
  assert.match(body, /planProjCards\(\{ lists, folders, openByList, noneN, draftN, favIds: favLists, sel: projScopeKey\(\), closed: foldClosed, more: projMore \}\)/);
  assert.match(body, /fitWikiList\(listEl, order, sizes, forced, build\)/);
  assert.match(body, /el\('nav', \{ class: 'v2-kviews', 'aria-label': '전체 · 즐겨찾기 · 기타 · 초안' \}, \.\.\.fixed\)/);
  assert.match(body, /class: 'v2-app-group v2-kgroup v2-pgroup'/);
  assert.match(body, /class: 'v2-ksp v2-pcard'/);
  assert.match(body, /saveSet\(FOLD_CLOSED_STORE, foldClosed\)/);
  assert.doesNotMatch(body, /v2-ptf|padding-left:' \+/, "들여쓰기 트리(폴더 줄 · 깊이 들여쓰기)는 걷었다");
  assert.match(SIDE, /import \{ newItemPlan, newRowSlot, planProjCards, type ProjCard \} from '\.\/proj-cards\.js';/);
});

// ── 배포 뒤 격리 리뷰 지적(#4233): 폴더 안에 만들기 · 하위 폴더 링크 닿기 · 깊은 폴더 켜기 ──
test("P16 셋째 층 이하 폴더를 고르면 그 폴더를 담은 카드 머리가 켜진다 · 둘째 층은 자기 카드 · 최상위는 이름표", async () => {
  assert.equal((await plan({ sel: "F13" })).onKey, "folder:12");
  assert.equal((await plan({ sel: "F12" })).onKey, "folder:12");
  assert.equal((await plan({ sel: "F10" })).onKey, "folder:10");
  assert.equal((await plan({ sel: "F999" })).onKey, "folder:999", "모르는 폴더는 그대로(켤 줄이 없을 뿐)");
});

test("N1 ★폴더 안에 새 폴더 — parent_id 를 보낸다 · 폴더가 없으면 종전 그대로 이름만", async () => {
  const m = await load();
  assert.deepEqual(m.newItemPlan("folder", "새것", 10), { path: "/api/ui/v6/project-folders", body: { name: "새것", parent_id: 10 }, moveTo: null });
  assert.deepEqual(m.newItemPlan("folder", "새것", null), { path: "/api/ui/v6/project-folders", body: { name: "새것" }, moveTo: null });
});

test("N2 ★폴더 안에 새 리스트 — 만든 뒤 그 폴더로 옮긴다(moveTo) · 폴더가 없거나 0 이면 옮기지 않는다", async () => {
  const m = await load();
  assert.deepEqual(m.newItemPlan("list", "새 리스트", 12), { path: "/api/ui/v6/project-lists", body: { name: "새 리스트" }, moveTo: 12 });
  assert.equal(m.newItemPlan("list", "x", null).moveTo, null);
  assert.equal(m.newItemPlan("list", "x", 0).moveTo, null);
  assert.equal(m.newItemPlan("list", "x", undefined).moveTo, null);
  assert.deepEqual(m.newItemPlan("proj", "p", 12), { path: "/api/ui/v6/projects", body: { name: "p" }, moveTo: null });
});

test("N3 이름칸 자리 — 최상위 폴더면 이름표 아래, 하위 폴더면 그 카드 안, 모르거나 없으면 구역 맨 위", async () => {
  const m = await load();
  const p = await plan();
  assert.deepEqual(m.newRowSlot(p.groups, 10), { at: "label", folderId: 10 });
  assert.deepEqual(m.newRowSlot(p.groups, 12), { at: "card", key: "12" });
  assert.deepEqual(m.newRowSlot(p.groups, 999), { at: "top" });
  assert.deepEqual(m.newRowSlot(p.groups, null), { at: "top" });
  assert.deepEqual(m.newRowSlot([], 10), { at: "top" });
});

test("W2 배선: [정리]의 새 리스트 · 새 폴더가 그 폴더 id 를 넘기고, 만들기가 newItemPlan 과 폴더 옮기기를 쓰며, 이름칸은 그 자리에 선다", () => {
  assert.match(SIDE, /folderCtxRows\(Number\(g\.folderId\)\)/);   // [정리]와 우클릭이 같은 폴더 메뉴를 쓴다(#6565)
  assert.match(SIDE, /export function folderCtxRows\(id: number\): CtxRow\[\] \{[\s\S]{0,700}?run: \(\) => openNew\('list', id\) \},\s*\{ label: '새 폴더', icon: 'folder', run: \(\) => openNew\('folder', id\)/);
  assert.match(SIDE, /function openNew\(kind: NewKind = 'proj', folderId: number \| null = null\): void \{ newKind = kind; newIn = folderId;/);
  assert.match(SIDE, /const plan = newItemPlan\(newKind, name, newIn\);\s*const made = await api\(plan\.path, \{ method: 'POST', body: JSON\.stringify\(plan\.body\) \}\)/);
  assert.match(SIDE, /if \(isList && plan\.moveTo != null\) \{\s*try \{\s*await api\('\/api\/ui\/v6\/project-lists\/' \+ made\.id \+ '\/folder', \{ method: 'POST', body: JSON\.stringify\(\{ folder_id: plan\.moveTo \}\) \}\);/);
  assert.match(SIDE, /\.\.\.\(newOpen && slot\.at === 'top' \? \[newProjRow\(\)\] : \[\]\),/);
  assert.match(SIDE, /newOpen && slot\.at === 'label' && slot\.folderId === g\.folderId \? \[newProjRow\(\)\]/);
  assert.match(SIDE, /newOpen && slot\.at === 'card' && slot\.key === c\.key \? \[newProjRow\(\)\]/);
});

test("W3 하위 폴더 카드의 [폴더 보기] 링크는 키보드(포커스)와 터치로 닿는다", () => {
  const CSS = readFileSync("public/styles/47-v2-rail.css", "utf8");
  assert.match(CSS, /\.v2-pcard > \.v2-ksp-h:focus-within \.v2-ksp-edit \{ display: inline-grid; \}/);
  assert.match(CSS, /@media \(hover: none\) \{\s*\.v2-pcard > \.v2-ksp-h \.v2-ksp-edit \{ display: inline-grid;/);
  assert.doesNotMatch(CSS, /\.v2-ptf/, "쓰지 않는 옛 폴더 줄 규칙은 걷었다");
});

// ── PR #1093 격리 리뷰 후속(가벼운 지적) ──
test("W4 폴더 옮기기가 실패하면 오류 표시를 단 토스트가 뜬다(삼키지 않는다)", () => {
  const at = SIDE.indexOf("await api('/api/ui/v6/project-lists/' + made.id + '/folder'");
  assert.ok(at > 0, "옮기기 요청이 있다");
  const tail = SIDE.slice(at, at + 600);
  assert.match(tail, /\} catch \(_\) \{ toast\('리스트는 만들었지만 폴더로 옮기지 못했습니다\.[^']*', true\); \}/);
});

test("W5 만들기 실패 때 이름칸이 이미 다시 그려졌으면(떨어진 노드) 고치지 않고 새로 그린다", () => {
  const at = SIDE.indexOf("function newProjRow(): HTMLElement {");
  const body = at >= 0 ? SIDE.slice(at, SIDE.indexOf("\n}\n", at)) : "";
  const c = body.indexOf("} catch (err: any) {");
  assert.ok(c > 0, "만들기 catch 가 있다");
  const catchBody = body.slice(c, c + 700);
  assert.match(catchBody, /newErr = '만들지 못했어요\. ' \+ \(err\?\.message \|\| err\);\s*(?:\/\/[^\n]*\n\s*)?if \(!inp\.isConnected\) \{ redraw\(\); return; \}/);
  assert.ok(catchBody.indexOf("if (!inp.isConnected)") < catchBody.indexOf("line.classList.remove('sending')"), "떨어진 노드를 만지기 전에 가른다");
});

// ── #3870 「전체」 고정 줄(원준 2026-09-30 «라이블리 앱 런칭 전 할일 23 · 기타 (미분류) 304 위에 전체 보는 게 있으면 좋겠음») ──
//  위키의 「전체 문서」 · AI 세션의 「전체」와 같은 자리. 누르면 보드의 전체 보기(#/projects2/all)가 열린다.
//  엣지 표 A1~A9: 수 · 켜짐 · 빈 값 · 주소 판정 · 셸 배선 · 보드(클래식) 배선.

test("A1 ★전체 수 = 보관 폴더 밖 리스트의 열린 프로젝트 + 기타 (보관 폴더와 그 아래 리스트는 안 센다)", async () => {
  //  기준 나무: 3+0+5+0+2+1+4+1 = 16 (보관 501 · 502 의 9+9 는 뺀다) + 기타 3.
  assert.equal((await plan()).allN, 19);
});

test("A2 전체 수는 즐겨찾기 · 접은 카드 · 고른 스코프와 무관하다", async () => {
  const p = await plan({ favIds: new Set([101, 203]), closed: new Set(["11", "12"]), sel: "L201" });
  assert.equal(p.allN, 19);
});

test("A3 새 값 비었음: 리스트 0 · 기타 0 → 0 · null 도 같다 · 기타만 있으면 기타 수", async () => {
  assert.equal((await plan({ lists: [], folders: [], noneN: 0 })).allN, 0);
  assert.equal((await plan({ lists: null, folders: null, noneN: 0 })).allN, 0);
  assert.equal((await plan({ lists: null, folders: null, noneN: 7 })).allN, 7);
});

test("A4 ★sel 'all' 이면 「전체」 줄만 켜진다 — 카드 줄 · 즐겨찾기 줄 · 폴더 머리는 안 켜지고 카드를 끌어당기지도 않는다", async () => {
  const p = await plan({ sel: "all", favIds: new Set([203]), closed: new Set(["12"]) });
  assert.equal(p.onKey, "all");
  const c = cardOf(p, "12");
  assert.equal(c.open, false);
  assert.equal(c.forced, 0);
  assert.equal(c.full, false);
});

test("A5 경계: 전체가 아닌 스코프는 종전 그대로 — '' 는 아무것도 안 켜고 'none' 은 기타", async () => {
  assert.equal((await plan({ sel: "" })).onKey, "");
  assert.equal((await plan({ sel: "none" })).onKey, "none");
});

//  projScopeKey 는 DOM(location) 에 붙어 있어 소스에서 함수만 떼어 가짜 location 으로 돌린다.
function scopeKeyOf(hash: string): string {
  const a = SIDE.indexOf("function projScopeKey(): string {");
  const b = SIDE.indexOf("\n}\n", a);
  assert.ok(a >= 0 && b > a, "projScopeKey 가 있다");
  const js = ts.transpileModule(SIDE.slice(a, b + 2), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function("location", js + "\nreturn projScopeKey();")({ hash });
}

test("A6 ★주소 판정: #/projects2/all → 'all' · 다른 스코프 주소는 종전 그대로 · 비슷한 이름(allx)은 전체가 아니다", () => {
  assert.equal(scopeKeyOf("#/projects2/all"), "all");
  assert.equal(scopeKeyOf("#/projects2/all?x=1"), "all");
  assert.equal(scopeKeyOf("#/projects2/allx"), "");
  assert.equal(scopeKeyOf("#/projects2/l/12"), "L12");
  assert.equal(scopeKeyOf("#/projects2/f/3"), "F3");
  assert.equal(scopeKeyOf("#/projects2/none"), "none");
  assert.equal(scopeKeyOf("#/app/projects2"), "");
});

test("A7 배선(셸): 「전체」 줄이 고정 줄 맨 앞에 서고, #/projects2/all 로 가며, 켜짐 · 수는 계획을 따른다 · 빈 안내는 전체 줄로 가려지지 않는다", () => {
  const a = SIDE.indexOf("function renderProjects(): void {");
  const body = SIDE.slice(a, SIDE.indexOf("\n}\n", a));
  assert.match(body, /const allOn = plan\.onKey === 'all';/);
  assert.match(body, /href: '#\/projects2\/all'/);
  //  #3870 — 수와 즐겨찾기 줄은 목록의 정본을 받은 뒤(ready)에만 선다(lib/side-boot). 「전체」 줄 자신은 받기 전에도 맨 앞에 선다.
  assert.match(body, /icon\('proj', 'v2-ptl-ic'\), el\('span', \{ class: 'n', text: '전체' \}\), ready \? cnt\(plan\.allN\) : null\)/);
  //  #5630 — 「전체」 바로 아래 «초대받은 · 내가 만든» 두 줄(relRows)이 서고 즐겨찾기가 그 뒤다.
  assert.match(body, /const fixed: HTMLElement\[\] = \[allRow, \.\.\.relRows, \.\.\.\(ready \? plan\.favs\.map\(favRow\) : \[\]\)\];/);
  assert.match(body, /if \(!plan\.groups\.length\) return \(plan\.favs\.length \|\| plan\.noneN \|\| plan\.draftN\) \? \[\] : \[el\('p', \{ class: 'v2-empty'/);
});

// 셸은 원래 주소를 그대로 보내고 프로젝트 앱이 범위를 정한다. 실제 mount의 전달값은 product-entry-runtime에서도 확인한다.
function projectBoardEntry(): string {
  const shell = readFileSync("web/main.ts", "utf8");
  assert.match(shell, /page === 'projects2'\) \{\s*setActiveTab\('projects2'\);\s*await openProduct\('projects'\);/);
  assert.match(shell, /const target = location\.hash \|\| '#\/dashboard';\s*return view && openAppScreen\(view, id, \{ route: \(\) => target, classic: true \}/);
  const entry = readFileSync("apps/builtin/projects/ui/main.ts", "utf8");
  assert.match(entry, /const route = shell\?\.route\(\) \|\| '#\/projects2';/);
  assert.match(entry, /return scopes\.get\(kind\) \?\? null;/);
  assert.match(entry, /await renderProjectsV2\(root, 'dashboard', params, boardScope\(kind, id\)\)/);
  return entry;
}

test("A8 배선(보드 주소): 클래식 라우터가 /all 을 전체 스코프(__all__)로 넘긴다", () => {
  assert.match(projectBoardEntry(), /\['all', '__all__'\]/);
});

test("A9 배선(보드): 전체로 들어오면 스코프를 풀고(explicit 아님) 전체 보드 자신의 뷰를 쓰며 사이드바를 억지로 열지 않는다 · 전체 뷰도 기억한다", () => {
  const BOARD = readFileSync("web/projects/board.ts", "utf8");
  const a = BOARD.indexOf("async function renderProjectV2Board(view, scopeKey?");
  const head = BOARD.slice(a, a + 2400);
  assert.match(head, /if \(allScope\) \{ pjvSidebarSel\.key = '__all__'; pjvSidebarSel\.explicit = false; pjvApplyView\(pjvLoadScopeView\('__all__'\) \|\| pjvDefaultView\('__all__'\)\); \}\s*else if \(scopeKey\) \{ pjvSidebarSel\.key = scopeKey; pjvSidebarSel\.explicit = true; \}/);
  assert.match(head, /const picksScope = !!scopeKey && !allScope;/);
  assert.match(head, /else if \(s === '1' \|\| picksScope\) pjvBoardView\.byArea = true; \} catch \(_\) \{ if \(picksScope\) pjvBoardView\.byArea = true; \}/);
  assert.match(BOARD, /const rerenderScoped = \(\) => \{ syncToggles\(\); pjvSaveScopeView\(pjvSidebarSel\.key \|\| '__all__', pjvSnapshotView\(\)\); render\(\); \};/);
});

//  착지(projLandingRoute)는 모듈 상태(favLists · last · localStorage)에 붙어 있어 소스에서 두 함수를 떼어 가짜 상태로 돌린다.
function landingOf(st: { favLists: Set<number> | null; lists: { id: number }[] | null; cache?: string | null }): string {
  const cut = (sig: string): string => {
    const a = SIDE.indexOf(sig);
    const b = SIDE.indexOf("\n}\n", a);
    assert.ok(a >= 0 && b > a, sig + " 가 있다");
    return SIDE.slice(a, b + 2).replace(/^export /, "");
  };
  const src = cut("function favTopListId(): number {") + cut("export function projLandingRoute(): string {");
  const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const store = new Map<string, string>(st.cache != null ? [["FAV", st.cache]] : []);
  const localStorage = { getItem: (k: string) => store.get(k) ?? null };
  const last = st.lists ? { data: { lists: st.lists } } : null;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function("loadFavLists", "favLists", "last", "localStorage", "FAV_TOP_STORE", js + "\nreturn projLandingRoute();")(() => {}, st.favLists, last, localStorage, "FAV");
}

test("A10 ★착지: 즐겨찾기가 없다고 알면 「전체」 · 있으면 맨 위 리스트 · 모르면 종전 주소(늦은 답으로 화면을 갈아엎지 않는다)", () => {
  const L = [{ id: 5 }, { id: 9 }];
  assert.equal(landingOf({ favLists: new Set([9, 5]), lists: L }), "#/projects2/l/5", "리스트 순서로 맨 위");
  assert.equal(landingOf({ favLists: new Set(), lists: L }), "#/projects2/all", "즐겨찾기 0 → 전체");
  assert.equal(landingOf({ favLists: new Set(), lists: null }), "#/projects2/all", "즐겨찾기가 비었다는 답만으로도 없다고 안다");
  assert.equal(landingOf({ favLists: new Set([77]), lists: L }), "#/projects2/all", "즐겨찾기한 리스트가 목록에 없다 → 전체");
  assert.equal(landingOf({ favLists: null, lists: L }), "#/app/projects2", "즐겨찾기를 모른다");
  assert.equal(landingOf({ favLists: new Set([5]), lists: null }), "#/app/projects2", "리스트를 모른다 — 한쪽만 온 순간");
  assert.equal(landingOf({ favLists: null, lists: null, cache: "7" }), "#/projects2/l/7", "모를 때는 지난번 착지(캐시)");
});

// ── #5522 「초안」 고정 줄(상민 2026-11-16 «화면단 수정도 함? 프로젝트 목록 뷰라던지 등등. 초안 구분되게») ──
//  초안 = 세션 첫 지시로 생겨 아직 아무것도 남기지 않은 프로젝트(만든 사람과 팀원만 본다). 「전체」 · 「기타」 · 리스트 수에 세지 않고
//  「기타 (미분류)」 아래 「초안 N」 줄이 따로 센다. 누르면 보드의 초안 스코프(#/projects2/drafts → __drafts__).
//  엣지 표:
//   D1  isDraftProj: draft=true · 완료 아님 → 초안 / 완료 → 아님 / draft false · null · 없음 · 문자열 'true' → 아님 / null · undefined → 아님
//   D2  draftN 은 그대로 오고(음수 · 없음 → 0) 전체 수(allN)에 더해지지 않는다
//   D3  sel 'drafts' → 「초안」 줄만 켜진다(카드를 끌어당기지 않는다) · 다른 스코프는 종전 그대로
//   D4  주소 판정: #/projects2/drafts(?…) → 'drafts' · 비슷한 이름(draftsx)은 아니다
//   D5  배선(셸): 「전체」 · 「기타」 · 리스트 수는 「초안 보기」 토글을 따른다(켜짐 = 초안도 센다) · draftN 은 늘 초안 전부 · 줄은 받은 뒤(ready) · 초안이 있거나 보고 있을 때 · #/projects2/drafts
//   D6  배선(라우터 · 주소): /drafts → __drafts__ · __drafts__ → #/projects2/drafts
//   D7  배선(보드): 묶음 · 스코프 재료가 토글을 따른다(「초안」 스코프만 예외) · 「초안」은 모든 묶음의 초안 · 비어도 다른 스코프로 안 옮기고 · 새 프로젝트 줄 없음
//   D8  배선(목록 · 상민 2026-11-16 «초안만 묶어놓는게 말도 안 된다»): 맨 아래 「초안」 묶음이 없다 · 표 줄 · 칸반 카드 · 「리스트」 줄에 «초안» 뱃지 · 같은 잣대(lib/proj-draft)
//   D9  「리스트」 뷰 개수 글: 거르지 않았으면 «프로젝트 N개» · 걸렀으면 «K개 표시 · 전체 N» · 토글로 숨긴 초안이 있으면 « · 초안 M개 숨김» · 초안 스코프는 «초안 N개»
//   D10 배선(격리 리뷰 반영): 클래식 보드 첫 착지 후보 맨 끝에 「초안」 · 클래식 사이드바 검색에서 초안은 「초안」 줄 밑 · 걸러서 빈 초안 스코프는 «조건에 맞는 초안이 없다»
//   D11 「초안 보기」 토글 값: 기본 보임 · 끄면 '0' 하나만 남고 켜면 지운다 · 저장소가 없거나 던져도 기본값 · withDraftToggle 은 끄면 초안만 뺀다(완료한 초안은 남는다)
//   D12 배선(토글 · 홈 카드): 툴바 맨 앞 «초안» 스위치(role=switch · aria-checked · 「초안」 스코프에선 숨김) · 셸 사이드바가 storage 이벤트로 다시 센다 ·
//       홈 사이드바 카드 머리엔 그림 · 세션 수 칩 · «초안» 표시가 없다(상민 2026-11-16)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let draftMod: any = null;
async function loadDraft() {
  if (draftMod) return draftMod;
  const js = ts.transpileModule(readFileSync("web/lib/proj-draft.ts", "utf8"),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  draftMod = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
  return draftMod;
}

test("D1 isDraftProj: 초안이고 완료가 아니면 초안 — 완료 · false · null · 없음 · 문자열은 아니다 · 빈 값에 던지지 않는다", async () => {
  const { isDraftProj } = await loadDraft();
  assert.equal(isDraftProj({ draft: true, status: "todo" }), true);
  assert.equal(isDraftProj({ draft: true, status: "in_progress" }), true);
  assert.equal(isDraftProj({ draft: true }), true);
  assert.equal(isDraftProj({ draft: true, status: "done" }), false);
  assert.equal(isDraftProj({ draft: false, status: "todo" }), false);
  assert.equal(isDraftProj({ draft: null, status: "todo" }), false);
  assert.equal(isDraftProj({ status: "todo" }), false);
  assert.equal(isDraftProj({ draft: "true" as unknown as boolean }), false);
  assert.equal(isDraftProj(null), false);
  assert.equal(isDraftProj(undefined), false);
});

test("D2 draftN 은 그대로 오고(음수 · 없음 → 0) 전체 수에 더해지지 않는다", async () => {
  const p = await plan({ draftN: 5 });
  assert.equal(p.draftN, 5);
  assert.equal(p.allN, 19);   // A1 과 같은 수 — 초안 5 는 「초안」 줄만 센다
  assert.equal(p.noneN, 3);
  assert.equal((await plan()).draftN, 0);
  assert.equal((await plan({ draftN: -2 })).draftN, 0);
});

test("D3 ★sel 'drafts' 이면 「초안」 줄만 켜진다 — 카드를 끌어당기지 않는다 · 다른 스코프는 종전 그대로", async () => {
  const p = await plan({ sel: "drafts", draftN: 2, closed: new Set(["12"]) });
  assert.equal(p.onKey, "drafts");
  const c = cardOf(p, "12");
  assert.equal(c.open, false);
  assert.equal(c.forced, 0);
  assert.equal((await plan({ sel: "none", draftN: 2 })).onKey, "none");
  assert.equal((await plan({ sel: "all", draftN: 2 })).onKey, "all");
});

test("D4 ★주소 판정: #/projects2/drafts → 'drafts' · 비슷한 이름은 아니다 · 다른 주소는 종전 그대로", () => {
  assert.equal(scopeKeyOf("#/projects2/drafts"), "drafts");
  assert.equal(scopeKeyOf("#/projects2/drafts?x=1"), "drafts");
  assert.equal(scopeKeyOf("#/projects2/draftsx"), "");
  assert.equal(scopeKeyOf("#/projects2/none"), "none");
  assert.equal(scopeKeyOf("#/projects2/all"), "all");
});

test("D5 배선(셸): 수는 「초안 보기」 토글을 따르고 draftN 은 늘 초안 전부 · 「초안」 줄은 받은 뒤 · 초안이 있거나 보고 있을 때 #/projects2/drafts 로", () => {
  const a = SIDE.indexOf("function renderProjects(): void {");
  const body = SIDE.slice(a, SIDE.indexOf("\n}\n", a));
  assert.match(body, /const showDrafts = draftsShown\(\);/);
  //  초안은 draftN 에 늘 들고, 토글이 꺼졌을 때만 리스트 · 기타 세기에서 빠진다
  const skip = body.indexOf("if (isDraftProj(p)) { draftN++; if (!showDrafts) continue; }");
  const count = body.indexOf("if (p.list_id) openByList.set(");
  assert.ok(skip > 0 && count > skip, "초안 세기가 리스트 · 기타 세기보다 앞이고 토글이 꺼졌을 때만 건너뛴다");
  assert.match(body, /planProjCards\(\{ lists, folders, openByList, noneN, draftN, /);
  assert.match(body, /if \(ready && \(plan\.draftN \|\| plan\.onKey === 'drafts'\)\) \{/);
  assert.match(body, /href: '#\/projects2\/drafts'/);
  assert.match(body, /icon\('pencil', 'v2-ptl-ic'\), el\('span', \{ class: 'n', text: DRAFT_LABEL \}\), cnt\(plan\.draftN\)/);
  assert.ok(body.indexOf("href: '#/projects2/drafts'") > body.indexOf("href: '#/projects2/none'"));
  assert.match(SIDE, /import \{ DRAFT_HINT, DRAFT_LABEL, DRAFTS_SHOWN_KEY, draftsShown, isDraftProj \} from '\.\.\/lib\/proj-draft\.js';/);
  //  ★셸이 받은 프로젝트를 옮겨 담는 화이트리스트에 draft 가 있어야 한다 — 없으면 서버가 실어도 화면엔 없는 값이다(화면 확인에서 잡힌 것).
  const V2MAIN = readFileSync("web/v2/main.ts", "utf8");
  assert.match(V2MAIN, /draft: p\.draft === true,/);
});

test("D6 배선(라우터 · 주소): 클래식 라우터가 /drafts 를 __drafts__ 로 넘기고, 보드는 __drafts__ 를 #/projects2/drafts 로 적는다", () => {
  assert.match(projectBoardEntry(), /\['drafts', '__drafts__'\]/);
  const STATE = readFileSync("web/projects/state.ts", "utf8");
  assert.match(STATE, /if \(key === '__drafts__'\) return '#\/projects2\/drafts';/);
});

test("D7 배선(보드): 묶음 · 스코프 재료가 토글을 따르고(「초안」 스코프만 예외) · 「초안」은 모든 묶음의 초안 · 비어도 머물고 · 새 프로젝트 줄이 없다", () => {
  const BOARD = readFileSync("web/projects/board.ts", "utf8");
  assert.match(BOARD, /const showDrafts = draftsShown\(\);\n\s+const groups = pjvBuildListGroups\(withDraftToggle<any>\(projects, showDrafts\), lists, mineIds, meId\);/);
  assert.match(BOARD, /const draftsAll: any\[\] = showDrafts \? groups\.flatMap\(\(g\) => g\.projects\)\.filter\(isDraftProj\)\n\s+: pjvBuildListGroups\(projects\.filter\(isDraftProj\), lists, mineIds, meId\)\.flatMap\(\(g\) => g\.projects\);/);
  assert.match(BOARD, /const showUn = !!unGroup && visCount\(unGroup\.projects\) > 0;/);
  assert.match(BOARD, /const scopeRaw = draftScope \? scopeAll : withDraftToggle<any>\(scopeAll, showDrafts\);/);
  assert.match(BOARD, /else if \(sel === '__none__'\) shownProjects = unGroup \? unGroup\.projects : \[\];\n\s+else if \(sel === '__drafts__'\) shownProjects = draftsAll;/);
  //  셸 「전체」(평면 길) · 리스트로 나누기도 같은 토글
  assert.match(BOARD, /const base = withDraftToggle<any>\(baseAll, draftsShown\(\)\);/);
  assert.match(BOARD, /pjvBuildListGroups\(withDraftToggle<any>\(boardProjects\(\), draftsShown\(\)\), boardLists\(\), mineIds, meId\)/);
  //  「리스트」 뷰에 숨긴 수를 넘긴다
  assert.match(BOARD, /pjvSessionListView\(\{ lead: groupBtn, projects: scopeRaw, scopeKey: sel, query: pjvBoardSearch\.q, lists, hiddenDrafts, projMenu:/);
  assert.match(BOARD, /hiddenDrafts: baseAll\.length - base\.length/);
  //  비어도 다른 스코프로 옮기지 않는다 — 해소 규칙에 __drafts__ 가 없다
  const res = BOARD.slice(BOARD.indexOf("if (sel === '__all__') sel = defaultSel();"), BOARD.indexOf("pjvSidebarSel.key = sel;"));
  assert.ok(res.length > 0 && !res.includes("__drafts__"), "초안 스코프는 해소 대상이 아니다");
  assert.match(BOARD, /const draftScope = sel === '__drafts__';/);
  assert.match(BOARD, /if \(!mineOnly && !draftScope\) flatBody\.append\(pjvProjAddRow\(/);
  assert.match(BOARD, /\.\.\.\(draftScope \? \{ noAdd: true \} : \{\}\)/);
  assert.match(BOARD, /if \(key === '__drafts__'\) return DRAFT_LABEL;/);
});

test("D8 배선(목록): 맨 아래 「초안」 묶음이 없다 · 표 줄 · 칸반 카드 · 「리스트」 줄에 «초안» 뱃지 · 잣대는 lib/proj-draft 한 벌", () => {
  const ROWS = readFileSync("web/projects/rows.ts", "utf8");
  //  #4170 의 접힌 「초안」 묶음 길을 걷었다 — 상태 묶음은 받은 그대로 나눈다
  assert.ok(!/pjvRenderStatusGroupsInner|hasDrafts|pjv-tgroup-draft|pjv-draft-pill|'__draft__'/.test(ROWS), "초안만 모으는 묶음 길이 없다");
  assert.match(ROWS, /const pjvIsDraft = isDraftProj;/);
  assert.match(ROWS, /const draftTag = pjvIsDraft\(p\) \? el\('span', \{ class: 'pj-draft-tag'/);
  //  #5630 — 이름 뒤 «누가 보나» 알약은 걷었다(project-access-ui.test.ts W1). 이름 뒤에는 초안 뱃지만 선다.
  assert.match(ROWS, /caret, lead, title, draftTag,/);
  const BOARD = readFileSync("web/projects/board.ts", "utf8");
  assert.match(BOARD, /const kbDraft = isDraftProj\(p\) \? el\('span', \{ class: 'pj-draft-tag'/);
  assert.match(BOARD, /card\.append\(el\('div', \{ class: 'pjv-kb-draft pjv-kb-marks' \}, kbDraft\)\)/, "칸반 카드 — 이름 위 한 줄에 초안");
  const LIST = readFileSync("web/projects/session-list.ts", "utf8");
  assert.ok(!/tail:/.test(LIST) && !/draftOpen/.test(LIST), "「리스트」 뷰에도 맨 아래 묶음이 없다");
  assert.match(LIST, /rowTag: \(it\) => \(!draftScope && isDraftProj\(it\.proj\) \? el\('span', \{ class: 'pj-draft-tag'/);
  const TABLE = readFileSync("web/v2/sess-table.ts", "utf8");
  assert.ok(!/tail\?:/.test(TABLE), "표 부품에 따로 세우는 묶음(tail) 자리가 없다");
  //  잣대가 화면마다 따로 있지 않다
  for (const [name, src] of [["rows", ROWS], ["board", BOARD], ["side", SIDE], ["session-list", LIST]] as const) {
    assert.ok(!/p\.draft === true && p\.status !== 'done'/.test(src), name + " 에 따로 쓴 초안 잣대가 없다");
  }
});

test("D9 ★「리스트」 뷰 개수 글 — «프로젝트 N개» · 걸렀으면 «K개 표시 · 전체 N» · 숨긴 초안은 « · 초안 M개 숨김» · 초안 스코프는 «초안 N개»", async () => {
  const { draftCountText } = await loadDraft();
  assert.equal(draftCountText(6, 6, 0, "프로젝트"), "프로젝트 6개");
  assert.equal(draftCountText(0, 0, 0, "프로젝트"), "프로젝트 0개");
  assert.equal(draftCountText(2, 6, 0, "프로젝트"), "2개 표시 · 전체 6");
  assert.equal(draftCountText(3, 3, 190, "프로젝트"), "프로젝트 3개 · 초안 190개 숨김");
  assert.equal(draftCountText(1, 3, 2, "프로젝트"), "1개 표시 · 전체 3 · 초안 2개 숨김");
  assert.equal(draftCountText(3, 3, 0, "초안"), "초안 3개");
  //  배선: 「리스트」 뷰가 이 함수를 쓰고, 초안 스코프에서는 이름이 «초안» 이며 숨긴 수를 말하지 않는다
  const LIST = readFileSync("web/projects/session-list.ts", "utf8");
  assert.match(LIST, /draftCountText\(vis\.length, inScope\.length, draftScope \? 0 : Number\(ctx\.hiddenDrafts\) \|\| 0, draftScope \? DRAFT_LABEL : '프로젝트'\)/);
  assert.ok(!/function countText\(/.test(LIST), "개수 글은 lib/proj-draft 한 벌");
});

test("D10 배선(격리 리뷰 반영): 첫 착지 후보 끝에 「초안」 · 클래식 사이드바 검색의 초안은 「초안」 줄 밑 · 걸러서 빈 초안 스코프 문구", () => {
  const BOARD = readFileSync("web/projects/board.ts", "utf8");
  const cands = BOARD.slice(BOARD.indexOf("const selCandidates = ["), BOARD.indexOf("];", BOARD.indexOf("const selCandidates = [")));
  assert.ok(cands.indexOf("'__drafts__'") > cands.indexOf("'__none__'"), "「초안」 은 「기타」 뒤 맨 끝 후보");
  assert.match(cands, /\.\.\.\(draftsAll\.length \? \[\{ key: '__drafts__', has: true \}\] : \[\]\),/);
  assert.match(BOARD, /const searchUnReal = searchProjsUn\.filter\(\(p\) => !isDraftProj\(p\)\);/);
  assert.match(BOARD, /appendProjMatches\(searchUnReal, 1, '__none__'\);/);
  assert.match(BOARD, /appendProjMatches\(searchDrafts, 1, dKey\);/);
  assert.match(BOARD, /text: scopeRaw\.length \? PJV_NO_DRAFTS_FILTERED : PJV_NO_DRAFTS/);
  assert.match(BOARD, /text: draftScope \? \(scopeRaw\.length \? PJV_NO_DRAFTS_FILTERED : PJV_NO_DRAFTS\) : mineOnly \?/);
});

test("D11 ★「초안 보기」 토글 값 — 기본 숨김(#5794) · 켜면 '1' 하나만 · 끄면 지운다 · 옛 '0' 도 숨김 · 저장소가 없거나 던져도 기본값 · 끄면 초안만 뺀다", async () => {
  const m = await loadDraft();
  const g = globalThis as unknown as { localStorage?: unknown };
  const saved = g.localStorage;
  try {
    const store = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => (store.has(k) ? store.get(k)! : null), setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); } };
    assert.equal(m.DRAFTS_SHOWN_KEY, "pjv:showDrafts");
    assert.equal(m.draftsShown(), false, "기본은 숨김");
    m.setDraftsShown(true);
    assert.equal(store.get("pjv:showDrafts"), "1");
    assert.equal(m.draftsShown(), true);
    m.setDraftsShown(false);
    assert.equal(store.has("pjv:showDrafts"), false, "끄면 키를 지운다 — 남는 것은 «보임» 하나뿐");
    assert.equal(m.draftsShown(), false);
    store.set("pjv:showDrafts", "0");
    assert.equal(m.draftsShown(), false, "옛 값 '0'(기본이 보임이던 때 끈 사람)도 숨김");
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    assert.equal(m.draftsShown(), false, "읽다 던지면 기본값");
    assert.doesNotThrow(() => m.setDraftsShown(true), "쓰다 던져도 조용히 넘어간다");
    g.localStorage = undefined;
    assert.equal(m.draftsShown(), false, "저장소가 없으면 기본값");
  } finally { g.localStorage = saved; }
  const rows = [{ id: 1, draft: true, status: "todo" }, { id: 2, draft: false, status: "todo" }, { id: 3, draft: true, status: "done" }, { id: 4 }];
  assert.deepEqual(m.withDraftToggle(rows, true).map((r: { id: number }) => r.id), [1, 2, 3, 4]);
  assert.deepEqual(m.withDraftToggle(rows, false).map((r: { id: number }) => r.id), [2, 3, 4], "끄면 초안만 뺀다 — 완료한 초안(초안 아님)은 남는다");
  assert.notEqual(m.withDraftToggle(rows, true), rows, "새 배열을 준다(받은 배열을 건드리지 않는다)");
});

test("D12 배선(토글 · 홈 카드): 툴바 맨 앞 «초안» 스위치 · 「초안」 스코프에선 숨김 · 셸 사이드바가 storage 로 다시 센다 · 홈 카드 머리엔 그림 · 수 칩 · «초안» 표시가 없다", () => {
  const BOARD = readFileSync("web/projects/board.ts", "utf8");
  assert.match(BOARD, /const draftBtn = el\('button', \{ class: 'pjv-tb-btn pjv-tb-pill pjv-draft-toggle', type: 'button', role: 'switch', 'aria-label': '초안 보기' \},/);
  assert.match(BOARD, /draftBtn\.onclick = \(e\) => \{ e\.stopPropagation\(\); setDraftsShown\(!draftsShown\(\)\); syncToggles\(\); render\(\); \};/);
  assert.match(BOARD, /draftBtn\.setAttribute\('aria-checked', String\(draftOn\)\);/);
  assert.match(BOARD, /draftBtn\.style\.display = pjvSidebarSel\.key === '__drafts__' \? 'none' : '';/);
  //  ★토글 숨김은 스코프가 바뀌는 모든 길에서 맞춘다 — render() 첫머리 · 스코프 해소 뒤 · syncToggles(격리 리뷰: 클래식 selectArea 는 render 만 부른다)
  const renderFn = BOARD.slice(BOARD.indexOf("  const render = () => {"), BOARD.indexOf("  const render = () => {") + 1500);
  assert.match(renderFn, /syncScopeChip\(\);\n\s+syncDraftBtn\(\);/);
  assert.match(BOARD, /syncCrumbs\(\); \/\/ 브레드크럼 재동기\(#1067\)[^\n]*\n\s+syncDraftBtn\(\);/);
  assert.ok((BOARD.match(/syncDraftBtn\(\);/g) || []).length >= 3, "syncToggles · render · 스코프 해소 뒤 세 자리");
  assert.match(BOARD, /el\('div', \{ class: 'card-head-actions' \}, draftBtn, filterBtn, closedBtn,/);
  //  셸 사이드바 — 보드 액자에서 바뀐 토글을 storage 이벤트로 알고 다시 센다
  assert.match(SIDE, /if \(e\.key === DRAFTS_SHOWN_KEY && last && \(hooks\.section\?\.\(\) \|\| 'home'\) === 'proj'\) redraw\(\);/);
  assert.match(SIDE, /bindDraftToggle\(\);/);
  //  홈 사이드바 카드 머리(상민 2026-11-16 «초안 태그 빼 · 프로젝트 아이콘 빼 · 오른쪽 세션 숫자 표시도 빼»)
  const head = SIDE.slice(SIDE.indexOf("function projGrpHead("), SIDE.indexOf("\n}\n", SIDE.indexOf("function projGrpHead(")));
  assert.ok(head.length > 0, "projGrpHead 가 있다");
  assert.ok(!/v2-pg-ic|glyph\(|icon\('/.test(head), "카드 머리에 그림이 없다");
  assert.ok(!/class: 'v2-cnt'/.test(head), "카드 머리에 세션 수 칩이 없다");
  assert.ok(!/pj-draft-tag|DRAFT_LABEL|g\.draft/.test(head), "카드 머리에 «초안» 표시가 없다");
  assert.match(head, /세션 \$\{headN\}/, "수는 머리 툴팁에 남는다");
  //  상태 점 옆 숫자도 없다 — 점 하나 + 툴팁
  const sums = SIDE.slice(SIDE.indexOf("function grpSums("), SIDE.indexOf("\n}\n", SIDE.indexOf("function grpSums(")));
  assert.ok(sums.length > 0 && !/String\(counts\[k\]\)/.test(sums) && /title: `\$\{SESS_STATES\[k\] \? SESS_STATES\[k\]\.label : k\} \$\{counts\[k\]\}`/.test(sums), "상태 점 옆에 숫자가 없고 수는 점의 툴팁에");
  assert.ok(!/draft\?: boolean/.test(SIDE.slice(SIDE.indexOf("interface ProjGrp"), SIDE.indexOf("interface ProjGrp") + 800)), "카드 재료에 초안 표식이 없다");
});
