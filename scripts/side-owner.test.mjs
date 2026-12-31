// 사이드바는 지금 화면의 앱 것이다(web/lib/side-owner.ts, #4632 원준 2026-10-17) — 어느 화면에서 누가 사이드바를 갖나 · 구역 목록이면 어느 구역인가.
//  «사이드바 내용까지가 하나의 앱이야. 한 앱을 실행했는데 다른 앱의 사이드바가 계속 떠있거나, 홈의 사이드바가 떠있는 경우는 없어야한다 …
//   없을 때에는 사이드바 영역만큼도 다 그 앱이 쓰는게 디폴트야.»
//  이게 틀리면: 앱빌더 · 설정 · 리브에서 홈 목록이 그대로 남거나(설정은 사이드바가 둘), 세션 화면에서 사이드바가 사라진다.
//  #6933 — 통합한 세 앱(컴퍼니 브레인 · 에이전트 · 프로젝트)은 메뉴를 옮겨도 그 앱의 목록이 남는다. 이게 틀리면 메뉴마다 사이드바가 접혔다 펴진다(D).
//  컴파일된 모듈(public/app/lib/side-owner.js)을 돌린다 — 빌드가 없으면 건너뛴다(CI 의 run-tests --build 가 돈다). 엣지 표: 스크래치패드 spec-side-owner.md A · B.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
//  SIDE_OWNER_JS — 다른 빌드(뮤테이션 · fail-first)를 물릴 때. 없으면 이 트리의 빌드.
const mod = process.env.SIDE_OWNER_JS || join(root, "public/app/lib/side-owner.js");
if (!existsSync(mod)) { console.log("side-owner: 빌드 없음(public/app/lib/side-owner.js) — 건너뜀"); process.exit(0); }
const O = await import(mod);

let pass = 0, fail = 0;
const check = (ok, name, got) => { if (ok) { pass++; console.log("ok  " + name); } else { fail++; console.error("FAIL  " + name + (got === undefined ? "" : " — " + JSON.stringify(got))); } };
const all = (pairs, want) => pairs.map(([ak, page]) => [ak, page, O.sideOwnerOf(ak, page)]).filter((x) => x[2] !== want);

// ── A. 사이드바 주인 ──
let bad = all([["home"], ["s:box-1"], ["p:3"]], "section");
check(bad.length === 0, "A1 홈 · 세션 · 프로젝트는 구역 목록(구역은 세션을 여는 자리)", bad);
//  #5568(상민님 2026-11-16 «지난세션, 휴지통, 외부 앱 연결은 모두 앱 안에 넣고 사이드바에선 지워») — 셋 다 앱이 됐다. 앱의 기본은 «사이드바 없음» 이다.
//   종전엔 지난 세션 · 휴지통이 구역 발치 도크가 여는 화면이라 구역 목록(대개 홈)이 그대로 섰다.
bad = all([["archive"], ["trash"], ["connect"], ["passwords"]], "none");
check(bad.length === 0, "A2 지난 세션 · 휴지통 · 외부 앱 연결 화면에는 제 목록이 없다(지난 세션이 두는 에이전트 앱의 목록은 D 가 잰다)", bad);
bad = all([["app:terminal"], ["app:projects2"], ["app:knowledge"], ["taxonomy"]], "section");
check(bad.length === 0, "A3 구역과 같은 문(세션 목록 · 프로젝트 · 위키 화면 · 위키의 분류 편집 #6689)은 구역 목록", bad);
check(O.sideOwnerOf("sources") === "sources" && O.sideOwnerOf("app:sessions") === "sessions" && O.sideOwnerOf("builder") === "builder",
  "A4 자료 · 세션 이력 · 앱빌더는 제 사이드바", ["sources", "app:sessions", "builder"].map((k) => O.sideOwnerOf(k)));
bad = all([["liv"], ["inbox"], ["connect"], ["learn"], ["app:context"], ["app:system"], ["app:dashboard"], ["app:learn"], ["app:zzz"]], "none");
check(bad.length === 0, "A5 리브 · 확인할 것 · 외부 앱 연결 · 사용 가이드 · 맥락 관리 · 설정 · 대시보드 · 모르는 앱은 사이드바 없음(그 자리까지 앱)", bad);
bad = all([["app:", "i"], ["app:", "full"]], "none");
check(bad.length === 0, "A6 앱 인스턴스(#/i) · 크게 보기(#/full)는 사이드바 없음", bad);
bad = all([["app:", "welcome"], ["app:", ""], ["app:", "foo"], ["app:"]], "section");
check(bad.length === 0, "A7 처음 설정 · 첫 칸 없음 · 모르는 주소(셸이 홈을 그린다)는 구역 목록", bad);
bad = all([["s:"], ["p:"]], "section");
check(bad.length === 0, "A8 경계 — 빈 id 의 세션 · 프로젝트 키도 구역 목록", bad);
check(O.sideOwnerOf("") === "section" && O.sideOwnerOf("", "i") === "none", "A9 활성 키가 비었으면 첫 칸으로 — 없으면 구역, 앱 인스턴스면 없음", [O.sideOwnerOf(""), O.sideOwnerOf("", "i")]);

// ── B. 서는 구역 ──
const sh = (ak, mem) => O.sectionShown(ak, mem);
check(sh("app:knowledge", "home") === "wiki" && sh("app:projects2", "wiki") === "proj" && sh("app:terminal", "proj") === "sess",
  "B1 구역과 같은 문은 그 구역 — 다른 구역을 기억하고 있어도", [sh("app:knowledge", "home"), sh("app:projects2", "wiki"), sh("app:terminal", "proj")]);
check(["home", "sess", "proj", "wiki"].every((m) => sh("taxonomy", m) === "wiki"), "B1b 분류 편집에선 무엇을 기억하고 있어도 위키 목록(#6689)", sh("taxonomy", "home"));
check(sh("s:x", "wiki") === "home" && sh("home", "wiki") === "home" && sh("p:3", "wiki") === "home",
  "B2 세션이 사는 화면에 위키를 기억하고 있으면 홈", [sh("s:x", "wiki"), sh("home", "wiki"), sh("p:3", "wiki")]);
check(sh("s:x", "proj") === "proj" && sh("s:x", "sess") === "sess" && sh("home", "home") === "home",
  "B3 그 밖엔 기억한 구역 그대로(홈 목록에서 세션을 열어도 목록이 남는다 · #2016)", [sh("s:x", "proj"), sh("s:x", "sess"), sh("home", "home")]);
check(sh("archive", "wiki") === "wiki" && sh("trash", "proj") === "proj", "B4 지난 세션 · 휴지통의 활성 키로는 구역 기억을 바꾸지 않는다(B5 와 같다)", [sh("archive", "wiki"), sh("trash", "proj")]);
check(sh("builder", "wiki") === "wiki" && sh("", "sess") === "sess", "B5 앱 화면 · 빈 키는 기억 그대로(구역 목록은 폰 서랍에만 쓰인다)", [sh("builder", "wiki"), sh("", "sess")]);

// ── C. 실제 주소 → 활성 키 → 주인 (activeKeyOfRoute · sideOwnerOfRoute — 셸이 이 함수를 쓴다) ──
//  격리 리뷰: 손으로 친 활성 키만 재면 셸의 키 판정 · 클래식 표와 이 표가 어긋나도 안 보인다. 그래서 셸의 최상위 화면 대장(SHELL_SURFACES)과
//   클래식 표(CLASSIC_PAGES)의 모든 첫 칸을 실제 주소로 넣는다 — 새 화면을 만들면 여기서 주인을 고르기 전엔 빨갛다(말없이 «없음» 으로 떨어지지 않게).
{
  const surf = join(root, process.env.SHELL_SURFACES_JS || "public/app/v2/shell-surfaces.js");
  const classic = join(root, "public/app/lib/classic-pages.js");
  if (existsSync(surf) && existsSync(classic) && typeof O.sideOwnerOfRoute === "function") {
    const { SHELL_SURFACES } = await import(surf);
    const { CLASSIC_PAGES } = await import(classic);
    //  화면 대장의 첫 칸마다 — 그 화면의 사이드바 주인(이유는 lib/side-owner 머리말).
    const EXPECT = {
      "": "section", dashboard: "section", welcome: "section", "app-open": "section", "app-grant": "section", p: "section", s: "section", open: "section",   // #4769 설치한 앱의 문(경유지) — 구역 사이드바 그대로
      "messenger-link": "section",   // #6668 메신저 본인 확인(한 번 쓰는 주소) — 구역 사이드바 그대로
      ask: "section",   // #5713 요청 주소(그 세션 화면으로 넘기는 경유지 · 못 찾으면 요청 카드) — 구역 사이드바 그대로
      i: "none", full: "none", app: "none", learn: "none", inbox: "none", liv: "none", connect: "none", trash: "none",   // #5568 통합 휴지통은 앱 하나의 화면이 아니다(앱별 휴지통은 D)
      agents: "section", archive: "section", automation: "section",   // #6933 에이전트 앱의 화면 — 세션 목록이 남는다(종전 «없음» — #5827 · #5568 · #6702)
      agile: "section",   // #6933 프로젝트 앱의 화면 — 프로젝트 목록이 남는다(종전 «없음» — #5975)
      previews: "none",   // #6702 미리보기 — 화면 가득(관리 화면의 패널 하나)
      passwords: "none",   // #5918 암호 관리 — 화면 가득(칸 · 기록 · 기기를 제 화면 안의 보기로 오간다)
      taxonomy: "section", sources: "sources", f: "sources", builder: "builder",
    };
    const unknown = Object.keys(SHELL_SURFACES).filter((k) => !(k in EXPECT));
    check(unknown.length === 0, "C1 화면 대장의 모든 첫 칸에 사이드바 주인이 정해져 있다(새 화면은 여기서 고른다)", unknown);
    const wrong = Object.keys(SHELL_SURFACES).filter((k) => k in EXPECT).map((k) => ["#/" + k + (k ? "/x1" : ""), EXPECT[k]]).map(([h, w]) => [h, w, O.sideOwnerOfRoute(h)]).filter((x) => x[1] !== x[2]);
    check(wrong.length === 0, "C2 화면 대장 — 실제 주소의 주인이 표와 같다", wrong);
    const CEXP = { dashboard: "section", terminal: "section", projects2: "section", projects: "section", knowledge: "section", k: "section", "k-edit": "section", trash: "none",   // #5568 — #/trash 는 셸의 휴지통 앱이다(클래식 표의 trash 는 WIKI 옛 휴지통 주소였다 · 라우터에서 셸 갈래가 먼저 선다)
      context: "section",   // #6933 컴퍼니 브레인의 화면 — 지식 목록이 남는다(종전 «없음» — #3830)
      system: "none", start: "none", onboarding: "none", install: "none", sessions: "sessions", activate: "none" };
    const cun = Object.keys(CLASSIC_PAGES).filter((k) => !(k in CEXP));
    check(cun.length === 0, "C3 클래식 표의 모든 첫 칸에 사이드바 주인이 정해져 있다", cun);
    const cw = Object.keys(CLASSIC_PAGES).filter((k) => k in CEXP).map((k) => ["#/" + k + "/x1", CEXP[k], O.sideOwnerOfRoute("#/" + k + "/x1")]).filter((x) => x[1] !== x[2]);
    check(cw.length === 0, "C4 클래식 옛 주소 — 실제 주소의 주인(구역과 같은 문과 통합한 앱의 화면은 구역 · 세션 이력은 제 것 · 그 밖은 없음)", cw);
    const A = (h) => O.activeKeyOfRoute(h);
    check(A("#/app/knowledge") === "app:knowledge" && A("#/k/doc-1") === "app:knowledge" && A("#/projects/l/3") === "app:projects2" && A("#/app/terminal?x=1") === "app:terminal"
      && A("#/s/box%201") === "s:box 1" && A("#/") === "home" && A("") === "home" && A("#/f?root=a&path=b") === "sources" && A("#/i/inst-1") === "app:",
      "C5 활성 키 — 구역과 같은 문 · 옛 첫 칸 · 쿼리 · 세션 id 풀기 · 홈 · 자료 보기 · 앱 인스턴스", [A("#/k/doc-1"), A("#/s/box%201"), A("#/i/inst-1")]);
    let threw = null; try { A("#/s/%"); A("#/s/%E0%A4%A"); } catch (e) { threw = String(e); }
    check(threw === null && A("#/s/%") === "s:%", "C6 틀린 %-꼴의 세션 주소에도 던지지 않는다(그리기마다 묻는 값)", threw);
    check(O.sideOwnerOfRoute("#/app/sessions") === "sessions" && O.sideOwnerOfRoute("#/app/context") === "section" && O.sideOwnerOfRoute("#/app/system") === "none"
      && O.sideOwnerOfRoute("#/builder/s/box-1") === "builder" && O.sideOwnerOfRoute("#/builder?sel=memo") === "builder", "C7 #/app/<키> · 앱빌더 안의 주소");
    //  #4632 원준 2026-10-19 «3단계에서 앱 전체화면 보면서 만들 때 … 앱 빌더의 사이드바가 등장하네. 안그렇게 해줘» — ③ 실제 화면을 보는 중(see)엔 앱빌더 사이드바가 없다.
    const W = (h) => O.sideOwnerOfRoute(h);
    check(W("#/builder/s/box-1?see=widget") === "none" && W("#/builder/s/box-1?see=app") === "none", "C8 앱빌더 ③ 실제 화면을 보는 중(see=widget · app)엔 사이드바 없음", [W("#/builder/s/box-1?see=widget"), W("#/builder/s/box-1?see=app")]);
    check(W("#/builder/s/box-1") === "builder" && W("#/builder/s/box-1?see=zzz") === "builder" && W("#/builder?see=widget") === "builder" && W("#/builder/new?see=app") === "builder",
      "C9 경계 — 표시 없음 · 모르는 값 · 목록 · 새 앱은 앱빌더 사이드바 그대로", [W("#/builder/s/box-1?see=zzz"), W("#/builder?see=widget")]);
  } else console.log("C  건너뜀 — 빌드 없음(shell-surfaces.js · classic-pages.js)");
}

// ── D. 통합한 앱은 메뉴를 옮겨도 목록이 남는다(#6933, sideKeyOfRoute · noteSideList) ──
{
  const { productViews, scopedTrash } = await import(join(dirname(mod), "product-routes.js"));
  const key = O.sideKeyOfRoute || (() => "(sideKeyOfRoute 없음)");
  const note = O.noteSideList || (() => {});
  const at = (h, seen, usable) => { const k = key(h, seen, usable); return [k, O.sideOwnerOfRoute(h, k)]; };
  const eq = (got, ...want) => JSON.stringify(got) === JSON.stringify(want);

  //  메뉴의 모든 칸(앱별 휴지통까지)에 목록이 서고, 그 목록은 같은 앱의 것이다.
  const own = (h) => O.sideOwnerOf(O.activeKeyOfRoute(h)) !== "none";
  const wrong = productViews.flatMap((v) => {
    const lists = v.sections.map((s) => s.href).filter(own).map((h) => O.activeKeyOfRoute(h));
    return [...v.sections, scopedTrash(v.key)].map((s) => [v.id, s.href, ...at(s.href)]).filter((x) => !lists.includes(x[2]) || x[3] === "none");
  });
  check(wrong.length === 0, "D1 세 앱의 모든 메뉴와 앱별 휴지통에 그 앱의 목록이 선다", wrong);
  const moved = productViews.flatMap((v) => v.sections.map((s) => s.href).filter(own)).map((h) => [h, key(h), O.activeKeyOfRoute(h)]).filter((x) => x[1] !== x[2]);
  check(moved.length === 0, "D2 제 목록이 있는 메뉴(지식 · 자료 · 분류 · 세션 목록 · 세션 이력 · 프로젝트)는 제 목록 그대로", moved);
  check(eq(at("#/context"), "app:knowledge", "section") && eq(at("#/agents/liv"), "app:terminal", "section") && eq(at("#/agile/backlog"), "app:projects2", "section"),
    "D3 처음 들어온 화면은 그 앱의 첫 목록(지식 · 세션 목록 · 프로젝트)", [at("#/context"), at("#/agents/liv"), at("#/agile/backlog")]);

  //  보던 목록이 남는다 — 앱마다 따로 기억하고, 제 목록이 없는 화면은 기억을 바꾸지 않는다.
  const seen = new Map();
  for (const h of ["#/sources/3", "#/context", "#/app/sessions", "#/archive", "#/", "#/s/box-1", "#/trash", "#/connect"]) note(seen, h);
  check(eq(at("#/context/recall", seen), "sources", "sources") && eq(at("#/trash?tab=know&app=company-brain", seen), "sources", "sources") && eq(at("#/archive", seen), "app:sessions", "sessions")
    && eq(at("#/automation", seen), "app:sessions", "sessions") && eq(at("#/agile", seen), "app:projects2", "section"),
    "D4 자료를 보다 옮기면 자료 목록이, 세션 이력을 보다 옮기면 이력 목록이 남는다. 다른 앱의 기억은 섞이지 않는다", [at("#/context/recall", seen), at("#/archive", seen), at("#/agile", seen)]);
  check(eq(at("#/app/knowledge", seen), "app:knowledge", "section") && eq(at("#/taxonomy", seen), "taxonomy", "section"), "D5 제 목록이 있는 화면은 기억보다 제 목록", at("#/app/knowledge", seen));

  //  꺼진 메뉴의 목록은 두지 않는다 — 다음 목록으로, 하나도 없으면 종전대로 «없음».
  const off = (...screens) => (s) => !screens.includes(s.screen);
  check(eq(at("#/context", new Map(), off("knowledge")), "sources", "sources") && eq(at("#/archive", seen, off("sessions")), "app:terminal", "section")
    && eq(at("#/agile", new Map(), off("projects2")), "agile", "none"), "D6 쓸 수 없는 메뉴의 목록은 고르지 않는다", [at("#/context", new Map(), off("knowledge")), at("#/archive", seen, off("sessions")), at("#/agile", new Map(), off("projects2"))]);

  //  통합한 앱이 아닌 화면은 기억이 있어도 그대로다.
  const same = [["#/", "section"], ["#/s/box-1", "section"], ["#/p/3", "section"], ["#/trash", "none"], ["#/trash?tab=know", "none"], ["#/connect", "none"], ["#/passwords", "none"], ["#/builder", "builder"], ["#/builder/s/b?see=app", "none"], ["#/i/x", "none"], ["#/previews", "none"]]
    .map(([h, w]) => [h, w, ...at(h, seen)]).filter((x) => x[2] !== O.activeKeyOfRoute(x[0]) || x[3] !== x[1]);
  check(same.length === 0, "D7 홈 · 세션 · 프로젝트 · 통합 휴지통 · 가져오기 · 앱빌더 · 설치 앱은 종전 그대로", same);
}

console.log(`\n#4632 사이드바 주인: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
