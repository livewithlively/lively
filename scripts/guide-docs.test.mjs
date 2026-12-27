// #4179 · #6917 사용 가이드의 원고와 주소 · 찾기 · 화면 이동이 스스로 어긋나지 않는지 본다.
//  원고는 글이라 타입 검사가 잡지 못한다. 문서를 지우거나 절 이름을 바꾸면 링크가 조용히 끊기고, 없는 도식 · 아이콘 이름은 빈자리나 다른 그림으로 나온다.
//  2026-12-28 전면 재제작(#6917)으로 가이드가 네 갈래(시작하기 · 원리 · 앱 · 설명서)가 됐다. 윗층 원고(guide-content.ts)와 설명서(docs-content.ts)를 함께 잰다.
//
//  사양 · 엣지 표(spec-failfirst):
//   N1 절 나누기가 코드 울타리 · ::: 상자 안의 `## ` 을 제목으로 세지 않는다
//   N2 `## 제목 {#id}` 에서 id 를 떼고, 없으면 순번을 쓴다
//   N3 제목이 하나도 없는 원고는 절 0개다(도입부만 있다)
//   S1 묶음(DOC_GROUPS)의 문서는 전부 있다. 문서는 전부 묶음 하나에만 든다
//   S2 문서 주소(slug)가 겹치지 않는다. 옛 주소 표(DOC_LEGACY)의 도착지는 전부 있는 문서이고, 옛 주소가 지금 문서의 주소와 겹치지 않는다
//   S3 문서마다 제목 · 한 줄 설명(lead)이 있고 원고는 `# 제목` 으로 시작한다(제목과 같은 글자)
//   S4 문서마다 절이 하나 이상 있고, 한 문서 안에서 절의 닻(id)이 겹치지 않는다
//   S5 기준 날짜(DOC_AS_OF)가 날짜 모양이다
//   L1 설명서 안 링크(#/learn/docs/<문서>)가 전부 있는 문서를 가리킨다
//   L2 절까지 가리키는 링크(?h=<절>)는 그 문서에 그 절이 있다
//   L3 옛 주소로 적은 링크가 없다(도착지는 같아도 한 번 더 돈다)
//   F1 원고가 부르는 도식({{fig:이름}})이 전부 figures.ts 에 있다. 도식은 한 줄을 통째로 차지한다
//   F2 원고와 묶음이 부르는 아이콘이 전부 그림 표(lib/icon-paths.ts)에 있다
//   F3 도식(figures.ts)이 부르는 아이콘 이름도 전부 표에 있다(변수 · 배열로 넘기는 이름까지)
//   W1 원고 · 제목 · 설명 · 묶음 글에 긴 줄표가 없다
//   W2 원고에 «곁칸» 이 없다(화면 글은 「우측 사이드바」)
//   W3 원고에 옛 앱 이름을 글자로 적지 않는다(CTX_OLD_NAMES 를 읽는다)
//   W4 설명하는 문장이 명사로 끝나지 않는다: lead 와 묶음 설명(hint)은 «다.» 로 끝난다
//   W5 단추 표기 [ ] 안이 비어 있지 않다(공백뿐인 칩이 없다). 기호 단추([＋] · [■])는 실제 단추라 허용한다
//   W6 줄마다 굵은 말로 시작하는 목록은 «**이름**: 설명» 꼴이다(화면이 이름 칸과 설명 칸으로 세우므로, 쌍점 없이 조사로 이으면 설명이 조사로 시작한다)
//   C1 걸음: 묶음(TRACKS)의 걸음이 전부 있고, 걸음은 전부 묶음 하나에만 든다. 주소가 겹치지 않는다
//   C2 윗층 원고의 링크(더 읽기 · 직접 해 보기 · 하고 싶은 일 · 앱 카드)가 전부 있는 문서 · 절 · 걸음 · 원리를 가리킨다
//   C3 윗층 원고가 부르는 아이콘 · 도식이 전부 있다
//   C4 앱 카드의 이름과 여는 주소가 셸의 앱 목록(web/v2/apps.ts)과 같다(앱 이름을 바꾸면 여기서 걸린다)
//   C5 윗층 원고에 긴 줄표 · 화살표 · 겹화살괄호 · 꺾쇠 · «곁칸» 이 없고, 한 문장 설명이 «다.» 로 끝난다
//   C6 걸음 하나는 단계 다섯 개 이하, 1분에서 5분이다
//   C7 걸음의 짧은 영상은 파일(mp4 · jpg)이 있고, 적어 둔 길이가 실제와 3초 안으로 같다
//   P1 주소의 뒤 칸이 없으면 첫 화면이다
//   P2 있는 문서의 주소는 그 문서다
//   P3 없는 문서 · 모르는 뒤 칸은 첫 화면이고, 문서 칸이 빈 주소(#/learn/docs)는 설명서 목차다
//   P4 옛 문서 주소는 지금 문서로 바뀐다
//   P5 「연결된 지식」 도움말의 옛 주소(wiki?focus=required)는 프로젝트 문서의 knowledge 절로 가고, 그 절이 실제로 있다
//   P6 ?h=<절> 이 절로 실린다. h 가 빈 글자면 절이 없다
//   P7 옛 둘러보기 · 설치 주소는 클래식 주소로 넘긴다
//   P8 깨진 % 표기가 와도 던지지 않고 첫 화면이다
//   P9 걸음 · 원리 · 앱 주소: 있는 걸음은 그 걸음, 없는 걸음은 첫 화면, 없는 원리는 원리 모아 보기, 앱은 ?h=<앱> 이 실린다
//   H1 주소 만들기: 빈 문서 = #/learn · 문서 = #/learn/docs/<문서> · 절이 있으면 ?h= 가 붙는다. 걸음 · 원리 · 앱 · 목차도 만든 주소를 풀면 같은 자리다
//   H2 창 이름: 첫 화면은 앱 이름, 걸음 · 원리 · 문서는 그 제목이다
//   R1 찾기: 문서 제목 그대로 찾으면 그 문서가 맨 앞에 온다(절 없이)
//   R2 찾기: 절 제목의 낱말로 찾으면 그 절이 결과에 있고 절이 실린다
//   R3 찾기: 빈 검색어 · 공백뿐인 검색어 · 없는 말은 결과가 없다
//   R4 찾기: 낱말 둘은 둘 다 든 곳만 맞는다
//   R5 찾기: 결과 수 상한을 지킨다(상한 3 · 1 · 0)
//   R8 한 칸 찾기(guideFind): 걸음 제목으로 찾으면 걸음이 설명서보다 앞에 온다. 결과의 주소는 전부 가이드 안 주소다
//  앱 안 이동과 화면 폭(2026-09-28. 첫 판은 문서 목록을 눌러도 주소만 바뀌고 본문이 그대로였다):
//   Q1 '#/learn' · '#/learn?x=1' 은 첫 화면이다
//   Q2 앞머리만 같은 주소('#/learnx' · '#/learning/docs/wiki')와 빈 주소는 가이드 주소가 아니다
//   Q3 '#/learn/docs/wiki?h=list' 는 문서 wiki 의 절 list 다
//   G0 첫 화면: 걸음 · 원리 · 머리 줄이 서고, 영상 셋을 다시 보는 문이 있다(누르면 그 영상을 연다)
//   G1 가이드가 선 칸에서 주소가 다른 문서로 바뀌면 그 문서를 그린다(제목 · 목록 표시 · 갈래 표시)
//   G2 같은 주소를 다시 알리면 그리지 않는다(셸이 이미 그린 주소)
//   G3 가이드 밖 주소면 그리지 않는다
//   G4 칸에 다른 화면이 선 뒤에는 가이드 주소가 와도 그 화면을 덮지 않는다
//   G5 칸이 화면에서 떨어졌으면 그리지 않는다
//   G6 옛 둘러보기 주소는 그리지 않고 클래식 주소로 넘긴다
//   G7 가이드를 한 번도 열지 않았으면(mounted 가 비어 있다) 던지지 않고 아무것도 하지 않는다
//   G8 같은 문서의 다른 절이면 문서를 다시 그리지 않는다
//   G9 hashchange 듣개가 등록돼 있고 location.hash 를 읽어 그린다
//   G10 걸음 화면: 그 걸음을 그리고 걸음 목록에 표시한다. 영상의 「크게 보기」는 그 영상을 영상 창으로 연다. 「마쳤습니다」를 누르면 마친 것으로 남고 다음 걸음으로 간다. 마지막 걸음은 첫 화면으로 간다
//   G11 원리 · 앱 · 설명서 목차를 그린다. 앱 주소의 ?h=<앱> 은 그 카드로 가고, 없는 앱이면 던지지 않고 앱 화면이다
//   G12 클래식 화면(셸 밖)에서는 실제 화면으로 가는 단추를 세우지 않는다. 영상 창이 없으므로 「크게 보기」도 세우지 않는다
//   G13 영상 목록이 없는 환경에서도 던지지 않고 첫 화면을 그린다(영상 칸만 없다)
//   D1 저장소가 없어도 던지지 않고, 화면이 열린 동안은 마친 걸음을 기억한다
//   D2 저장된 값이 깨졌거나 배열이 아니면 빈 것으로 시작하고, 글자가 아닌 값은 버린다
//   D3 마친 표시를 지우면 저장소에서도 빠진다
//   V1 읽는 칸(걸음 · 원리 · 설명서 본문)과 첫 화면에 폭 상한(px)이 없고 가운데에 세우지 않는다
//   V2 목차 없는 문서는 목차 칸을 두지 않는다
//   V3 화면 코드가 쓰는 클래스가 전부 스타일에 있다(이름을 바꾸고 한쪽만 고치면 여기서 걸린다)
//  ⚠ 원고와 모듈을 그 자리에서 transpile 해 값으로 부른다. 화면을 그리는 import 는 요소 흉내로 바꿔 싣는다.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const UI = "apps/builtin/learn/ui/";
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
let pass = 0, fail = 0;
const ok = (cond, name, detail = "") => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${detail ? "\n" + detail : ""}`); } };

const tmp = mkdtempSync(join(tmpdir(), "guide-docs-"));
function emit(rel, patch = (s) => s, sub = "") {
  const js = ts.transpileModule(patch(read(rel)), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const out = join(tmp, sub, rel.replace(/^web\//, "").replace(UI, "").replace(/\.ts$/, ".js"));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, js);
  return out;
}
const load = async (file) => { try { return await import(pathToFileURL(file).href); } catch (e) { return { __error: String(e && e.stack || e) }; } };

// ── 순수 모듈(원고 · 주소 · 찾기). 화면을 그리는 import 는 빈 모듈로 바꾼다 ──
emit("web/lib/ctx-names.ts");
emit("web/lib/icon-paths.ts");
const ctxPatch = (s) => s.replace("'@lively/ui'", "'./lib/ctx-names.js'");
const docs = await load(emit(UI + "docs-content.ts", ctxPatch));
const guide = await load(emit(UI + "guide-content.ts"));
const icons = await load(join(tmp, "lib/icon-paths.js"));
writeFileSync(join(tmp, "stub.js"), "const n = () => null;\nexport const el = n, renderMarkdown = n, replaceKids = n, sv = n, copyButton = n, guideFigure = n, guideIcon = n;\n");
const stubImports = (s) => s.replace(/from '(?:@lively\/ui|\.\/figures\.js|\.\/icon\.js)'/g, "from './stub.js'");
const render = await load(emit(UI + "render.ts", stubImports));
const route = await load(emit(UI + "route.ts"));
const search = await load(emit(UI + "search.ts"));

ok(!!docs && !docs.__error && Array.isArray(docs.DOC_PAGES) && Array.isArray(docs.DOC_GROUPS), "S0 설명서 원고를 읽었다", docs && docs.__error ? docs.__error : "");
ok(!!guide && !guide.__error && Array.isArray(guide.LESSONS) && Array.isArray(guide.CONCEPTS) && Array.isArray(guide.APP_CARDS), "C0 윗층 원고를 읽었다", guide && guide.__error ? guide.__error : "");
ok(!!render && !render.__error && typeof render.splitGuideSections === "function", "N0 절 나누기 잣대를 읽었다", render && render.__error ? render.__error : "");
ok(!!search && !search.__error && typeof search.guideSearch === "function" && typeof search.guideFind === "function", "R0 찾기 잣대를 읽었다", search && search.__error ? search.__error : "");
ok(!!route && !route.__error && typeof route.parseGuideRoute === "function" && typeof route.guideHref === "function", "P0 주소 잣대를 읽었다", route && route.__error ? route.__error : "");
if (fail) { rmSync(tmp, { recursive: true, force: true }); console.log(`\n${pass} passed, ${fail} failed`); process.exit(1); }

const { DOC_PAGES, DOC_GROUPS, DOC_LEGACY, DOC_AS_OF } = docs;
const { TRACKS, LESSONS, CONCEPTS, APP_GROUPS, APP_CARDS, TASK_GROUPS } = guide;
const bySlug = new Map(DOC_PAGES.map((p) => [p.slug, p]));
const bodyOf = (p) => p.md.replace(/^#\s+[^\n]*\n/, "");
const secsOf = (p) => render.splitGuideSections(bodyOf(p)).filter((s) => s.title);
const ICONS = icons.ICONS || {};
const FIG_SRC = read(UI + "figures.ts");
const figTable = FIG_SRC.slice(FIG_SRC.indexOf("const FIGS"), FIG_SRC.indexOf("\n};", FIG_SRC.indexOf("const FIGS")));
const FIG_NAMES = [...figTable.matchAll(/^\s+'?([a-z0-9-]+)'?: fig/gm)].map((m) => m[1]);

// ── N. 절 나누기 ──────────────────────────────────────────────────────────────
{
  const md = "앞글\n## 하나 {#one}\n```\n## 코드 안\n```\n:::callout\n## 상자 안\n:::\n## 둘\n글\n";
  const s = render.splitGuideSections(md);
  ok(s.length === 3 && s[0].title === null && s[1].title === "하나" && s[2].title === "둘", "N1 코드 울타리 · 상자 안의 `## ` 은 제목이 아니다", JSON.stringify(s.map((x) => x.title)));
  ok(s[1].id === "one" && s[2].id === "s2", "N2 `{#id}` 를 떼어 닻으로 쓰고, 없으면 순번을 쓴다", s.map((x) => x.id).join(","));
  ok(s[1].lines.join("\n").includes("## 코드 안") && s[1].lines.join("\n").includes("## 상자 안"), "N1 절이 아닌 줄은 앞 절의 글로 남는다");
  const none = render.splitGuideSections("글만 있다\n둘째 줄");
  ok(none.length === 1 && none[0].title === null && none[0].lines.length === 2 && render.guideSectionsOf("글만 있다").length === 0, "N3 제목 없는 원고는 절 0개다");
}

// ── S. 짜임 ───────────────────────────────────────────────────────────────────
{
  const grouped = DOC_GROUPS.flatMap((g) => g.slugs);
  const missing = grouped.filter((s) => !bySlug.has(s));
  const orphan = DOC_PAGES.map((p) => p.slug).filter((s) => grouped.filter((x) => x === s).length !== 1);
  ok(DOC_PAGES.length >= 20 && missing.length === 0 && orphan.length === 0, `S1 묶음 ${DOC_GROUPS.length}개 · 문서 ${DOC_PAGES.length}장이 서로 맞는다`,
    `  묶음에만 있는 주소: ${missing.join(", ")}\n  묶음에 없거나 두 번 든 문서: ${orphan.join(", ")}`);
  const dup = DOC_PAGES.map((p) => p.slug).filter((s, i, a) => a.indexOf(s) !== i);
  const badLegacy = Object.entries(DOC_LEGACY).filter(([from, to]) => !bySlug.has(to) || bySlug.has(from));
  ok(dup.length === 0 && badLegacy.length === 0 && Object.keys(DOC_LEGACY).length > 0, "S2 문서 주소가 겹치지 않고 옛 주소의 도착지가 전부 있다",
    `  겹침: ${dup.join(", ")}\n  옛 주소: ${badLegacy.map((x) => x.join(" 에서 ")).join(", ")}`);
  const badHead = DOC_PAGES.filter((p) => !p.title.trim() || !p.lead.trim() || !p.md.startsWith("# " + p.title + "\n"));
  ok(badHead.length === 0, "S3 문서마다 제목 · 설명이 있고 원고가 `# 제목` 으로 시작한다", badHead.map((p) => "  " + p.slug).join("\n"));
  const badSecs = DOC_PAGES.map((p) => { const ids = secsOf(p).map((s) => s.id); return [p.slug, ids.length, ids.filter((x, i) => ids.indexOf(x) !== i)]; }).filter(([, n, d]) => n === 0 || d.length);
  ok(badSecs.length === 0, "S4 문서마다 절이 있고 닻이 겹치지 않는다", badSecs.map(([s, n, d]) => `  ${s}: 절 ${n}개, 겹친 닻 ${d.join(",")}`).join("\n"));
  ok(/^\d{4}-\d{2}-\d{2}$/.test(DOC_AS_OF) && !Number.isNaN(Date.parse(DOC_AS_OF)), "S5 기준 날짜(DOC_AS_OF)가 날짜 모양이다", String(DOC_AS_OF));
}

// ── L. 설명서 안 링크 ─────────────────────────────────────────────────────────
{
  const dead = [], deadSec = [], legacy = [];
  let n = 0;
  for (const p of DOC_PAGES) for (const m of p.md.matchAll(/\]\(#\/learn\/docs\/([a-z0-9-]+)(?:\?h=([a-z0-9-]+))?\)/gi)) {
    n++;
    const to = bySlug.get(m[1]);
    if (m[1] in DOC_LEGACY) legacy.push(`  ${p.slug} 에서 ${m[1]}`);
    else if (!to) dead.push(`  ${p.slug} 에서 ${m[1]}`);
    else if (m[2] && !secsOf(to).some((s) => s.id === m[2])) deadSec.push(`  ${p.slug} 에서 ${m[1]}?h=${m[2]}`);
  }
  ok(n >= 30 && dead.length === 0, `L1 설명서 안 링크 ${n}개가 전부 있는 문서를 가리킨다`, dead.join("\n"));
  ok(deadSec.length === 0, "L2 절을 가리키는 링크는 그 문서에 그 절이 있다", deadSec.join("\n"));
  ok(legacy.length === 0, "L3 옛 주소로 적은 링크가 없다", legacy.join("\n"));
  //  가이드 안 링크는 주소 잣대가 아는 모양만 쓴다. 모르는 모양은 첫 화면으로 떨어진다.
  const odd = [];
  for (const p of DOC_PAGES) for (const m of p.md.matchAll(/\]\((#\/learn[^)]*)\)/g)) {
    const w = route.guideWhereOfHash(m[1]);
    if (!w || (w.view === "home" && m[1] !== "#/learn")) odd.push(`  ${p.slug}: ${m[1]}`);
  }
  ok(odd.length === 0, "L1 가이드 안 링크는 주소 잣대가 아는 모양만 쓴다", odd.join("\n"));
}

// ── F. 도식 · 아이콘 ──────────────────────────────────────────────────────────
{
  const used = [], inline = [];
  for (const p of DOC_PAGES) for (const line of p.md.split("\n")) {
    for (const m of line.matchAll(/\{\{fig:([a-z0-9-]+)\}\}/gi)) { used.push([p.slug, m[1]]); if (line.trim() !== m[0]) inline.push(`  ${p.slug}: ${line.trim().slice(0, 60)}`); }
  }
  const badFig = used.filter(([, n]) => !FIG_NAMES.includes(n));
  ok(FIG_NAMES.length >= 5 && used.length >= 5 && badFig.length === 0 && inline.length === 0, `F1 원고가 부르는 도식 ${used.length}곳이 전부 있고 한 줄을 통째로 쓴다`,
    `  없는 도식: ${badFig.map((x) => x.join(":")).join(", ")}\n${inline.join("\n")}`);
  const badIc = [];
  let icN = 0;
  for (const p of DOC_PAGES) for (const m of p.md.matchAll(/\{\{ic:([a-z0-9-]+)\}\}/gi)) { icN++; if (!(m[1] in ICONS)) badIc.push(`  ${p.slug}: ${m[1]}`); }
  for (const g of DOC_GROUPS) if (!(g.icon in ICONS)) badIc.push(`  묶음 ${g.key}: ${g.icon}`);
  ok(Object.keys(ICONS).length > 20 && icN >= 10 && badIc.length === 0, `F2 원고(${icN}곳)와 묶음이 부르는 아이콘이 전부 그림 표에 있다`, badIc.join("\n"));
  const names = new Set();
  for (const m of FIG_SRC.matchAll(/guideIcon\('([a-zA-Z-]+)'/g)) names.add(m[1]);
  for (const m of FIG_SRC.matchAll(/\bicon: '([a-zA-Z-]+)'/g)) names.add(m[1]);
  for (const m of FIG_SRC.matchAll(/\b(?:place|binStep)\('([a-zA-Z-]+)'/g)) names.add(m[1]);
  for (const m of FIG_SRC.matchAll(/\[((?:'[a-zA-Z-]+',?\s*)+)\]\.map\(\(k\) => guideIcon\(k/g)) for (const x of m[1].matchAll(/'([a-zA-Z-]+)'/g)) names.add(x[1]);
  const badFigIc = [...names].filter((x) => !(x in ICONS));
  ok(names.size >= 15 && badFigIc.length === 0, `F3 도식이 부르는 아이콘 ${names.size}개가 전부 그림 표에 있다`, "  " + badFigIc.join(", "));
}

// ── W. 설명서의 문장 ──────────────────────────────────────────────────────────
{
  const texts = [...DOC_PAGES.flatMap((p) => [[p.slug + " 제목", p.title], [p.slug + " 설명", p.lead], [p.slug + " 원고", p.md]]), ...DOC_GROUPS.flatMap((g) => [[g.key + " 묶음", g.title], [g.key + " 묶음 설명", g.hint]])];
  const dash = texts.filter(([, t]) => /[—–]/.test(t)).map(([k, t]) => `  ${k}: ${(t.match(/.{0,20}[—–].{0,20}/) || [""])[0].replace(/\n/g, " ")}`);
  ok(dash.length === 0, "W1 가이드 글에 긴 줄표가 없다", dash.join("\n"));
  const gyeot = texts.filter(([, t]) => t.includes("곁칸")).map(([k]) => "  " + k);
  ok(gyeot.length === 0, "W2 가이드 글에 «곁칸» 이 없다", gyeot.join("\n"));
  const sf = ts.createSourceFile("d.ts", read(UI + "docs-content.ts"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const lits = [];
  const visit = (n) => { if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) lits.push(n.text); ts.forEachChild(n, visit); };
  visit(sf);
  ok(lits.length > 50 && !lits.some((t) => /맥락\s?관리/.test(t)), "W3 원고에 옛 앱 이름을 글자로 적지 않는다");
  const ending = [...DOC_PAGES.map((p) => [p.slug, p.lead]), ...DOC_GROUPS.map((g) => ["묶음 " + g.key, g.hint])].filter(([, t]) => !/다\.$/.test(t.trim()));
  ok(ending.length === 0, "W4 설명 문장이 어미까지 끝맺는다", ending.map(([k, t]) => `  ${k}: …${t.slice(-16)}`).join("\n"));
  const emptyChip = [];
  for (const p of DOC_PAGES) for (const m of p.md.matchAll(/\[([^\]\n]{0,40})\](?!\()/g)) if (!m[1].trim()) emptyChip.push(`  ${p.slug}: [${m[1]}]`);
  ok(emptyChip.length === 0, "W5 빈 단추 표기가 없다", emptyChip.join("\n"));
  //  render.ts 는 «모든 줄이 굵은 말로 시작하는 목록» 을 이름 칸과 설명 칸으로 세운다. 그 목록의 줄은 굵은 말 바로 뒤가 쌍점이어야 한다.
  const badDefs = [];
  for (const p of DOC_PAGES) {
    const lines = p.md.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith("- ") || (i > 0 && lines[i - 1].startsWith("- "))) continue;
      let j = i; while (j < lines.length && lines[j].startsWith("- ")) j++;
      const items = lines.slice(i, j);
      if (!items.every((l) => l.startsWith("- **"))) continue;
      for (const l of items) if (!/^- \*\*[^*]+\*\*: \S/.test(l)) badDefs.push(`  ${p.slug}: ${l.slice(0, 40)}`);
    }
  }
  ok(badDefs.length === 0, "W6 굵은 말로 시작하는 목록은 «**이름**: 설명» 꼴이다", badDefs.join("\n"));
}

// ── C. 윗층 원고(걸음 · 원리 · 앱 · 하고 싶은 일) ─────────────────────────────
{
  const lessonIds = LESSONS.map((l) => l.id), conceptIds = CONCEPTS.map((c) => c.id);
  const inTracks = TRACKS.flatMap((t) => t.lessons);
  const c1bad = [...inTracks.filter((id) => !lessonIds.includes(id)).map((id) => "묶음에만 있는 걸음 " + id),
    ...lessonIds.filter((id) => inTracks.filter((x) => x === id).length !== 1).map((id) => "묶음에 없거나 두 번 든 걸음 " + id),
    ...lessonIds.filter((id, i) => lessonIds.indexOf(id) !== i).map((id) => "겹친 걸음 " + id),
    ...conceptIds.filter((id, i) => conceptIds.indexOf(id) !== i).map((id) => "겹친 원리 " + id)];
  ok(LESSONS.length >= 6 && CONCEPTS.length >= 4 && c1bad.length === 0, `C1 걸음 ${LESSONS.length}개가 묶음 ${TRACKS.length}개와 맞고, 원리 ${CONCEPTS.length}개의 주소가 겹치지 않는다`, "  " + c1bad.join("\n  "));

  //  링크: 가이드 안 주소면 주소 잣대로 풀어 실제로 닿는지 본다. 가이드 밖 주소(#/…)는 «직접 해 보기» 와 앱 카드만 쓴다(C4 가 잰다).
  const links = [];
  for (const l of LESSONS) { for (const m of l.more) links.push(["걸음 " + l.id, m.href]); for (const m of l.md.matchAll(/\]\((#\/learn[^)]*)\)/g)) links.push(["걸음 " + l.id + " 본문", m[1]]); }
  for (const c of CONCEPTS) { for (const m of c.more) links.push(["원리 " + c.id, m.href]); for (const m of c.md.matchAll(/\]\((#\/learn[^)]*)\)/g)) links.push(["원리 " + c.id + " 본문", m[1]]); }
  for (const g of TASK_GROUPS) for (const m of g.links) links.push(["하고 싶은 일 " + g.title, m.href]);
  for (const a of APP_CARDS) if (a.doc) links.push(["앱 " + a.id, route.guideHref(a.doc, a.sec)]);
  const c2bad = [];
  for (const [where, href] of links) {
    const w = route.guideWhereOfHash(href);
    if (!w) { c2bad.push(`${where}: 가이드 밖 주소 ${href}`); continue; }
    if (w.view === "home" && href !== "#/learn") { c2bad.push(`${where}: 닿지 않는 주소 ${href}`); continue; }
    if (w.view === "docs") {
      const m = /^#\/learn\/docs\/([a-z0-9-]+)/.exec(href);
      if (m && m[1] in DOC_LEGACY) c2bad.push(`${where}: 옛 주소 ${href}`);
      const p = bySlug.get(w.slug);
      if (!p) c2bad.push(`${where}: 없는 문서 ${href}`);
      else if (w.anchor && !secsOf(p).some((s) => s.id === w.anchor)) c2bad.push(`${where}: 없는 절 ${href}`);
    }
    if (w.view === "how" && /^#\/learn\/how\/./.test(href) && !w.slug) c2bad.push(`${where}: 없는 원리 ${href}`);
  }
  ok(links.length >= 60 && c2bad.length === 0, `C2 윗층 원고의 링크 ${links.length}개가 전부 닿는다`, "  " + c2bad.join("\n  "));

  const c3bad = [];
  for (const c of CONCEPTS) { if (!(c.icon in ICONS)) c3bad.push(`원리 ${c.id} 아이콘 ${c.icon}`); if (c.fig && !FIG_NAMES.includes(c.fig)) c3bad.push(`원리 ${c.id} 도식 ${c.fig}`); if (c.film && !["intro", "tour", "guide"].includes(c.film)) c3bad.push(`원리 ${c.id} 영상 ${c.film}`); }
  for (const a of APP_CARDS) if (!(a.icon in ICONS)) c3bad.push(`앱 ${a.id} 아이콘 ${a.icon}`);
  for (const g of TASK_GROUPS) if (!(g.icon in ICONS)) c3bad.push(`하고 싶은 일 ${g.title} 아이콘 ${g.icon}`);
  for (const x of [...LESSONS, ...CONCEPTS]) for (const line of x.md.split("\n")) {
    for (const m of line.matchAll(/\{\{ic:([a-z0-9-]+)\}\}/gi)) if (!(m[1] in ICONS)) c3bad.push(`${x.id} 본문 아이콘 ${m[1]}`);
    for (const m of line.matchAll(/\{\{fig:([a-z0-9-]+)\}\}/gi)) if (!FIG_NAMES.includes(m[1]) || line.trim() !== m[0]) c3bad.push(`${x.id} 본문 도식 ${m[1]}`);
  }
  ok(c3bad.length === 0, "C3 윗층 원고가 부르는 아이콘 · 도식 · 영상이 전부 있다", "  " + c3bad.join("\n  "));

  //  앱 카드는 셸의 앱 목록과 같은 이름 · 같은 주소를 쓴다. 앱 이름을 바꾸거나 앱이 native 로 바뀌면 여기서 걸린다.
  const APPS_SRC = read("web/v2/apps.ts");
  const ctxName = (/CTX_APP_NAME\s*=\s*'([^']+)'/.exec(read("web/lib/ctx-names.ts")) || [])[1] || "";
  const shellApps = new Map();
  for (const m of APPS_SRC.matchAll(/^\s*\{ key: '([a-z0-9]+)', title: (?:'([^']+)'|(CTX_APP_NAME)), desc: [^\n]*?route: '([^']+)'[^\n]*$/gm)) {
    shellApps.set(m[1], { title: m[2] || ctxName, href: /kind: 'native'/.test(m[0]) ? "#/" + m[4] : "#/app/" + m[1] });
  }
  const c4bad = [];
  for (const a of APP_CARDS) {
    if (!APP_GROUPS.includes(a.group)) c4bad.push(`${a.id}: 없는 묶음 ${a.group}`);
    if (a.id === "home") { if (a.open !== "#/") c4bad.push("home: 여는 주소가 #/ 가 아니다"); continue; }
    const s = shellApps.get(a.id);
    if (!s) { c4bad.push(`${a.id}: 셸의 앱 목록에 없다`); continue; }
    if (s.title !== a.title) c4bad.push(`${a.id}: 이름이 다르다(가이드 「${a.title}」, 셸 「${s.title}」)`);
    if (a.open && a.open !== s.href) c4bad.push(`${a.id}: 여는 주소가 다르다(가이드 ${a.open}, 셸 ${s.href})`);
    if (!a.open && !a.door) c4bad.push(`${a.id}: 여는 주소도 여는 길도 없다`);
  }
  for (const g of APP_GROUPS) if (!APP_CARDS.some((a) => a.group === g)) c4bad.push(`묶음 ${g}: 카드가 없다`);
  const tryBad = LESSONS.filter((l) => l.tryIt && ![...shellApps.values()].some((s) => s.href === l.tryIt.href) && l.tryIt.href !== "#/").map((l) => `걸음 ${l.id}: 직접 해 보기 주소 ${l.tryIt.href} 가 셸의 앱 주소가 아니다`);
  ok(shellApps.size >= 15 && c4bad.length === 0 && tryBad.length === 0, `C4 앱 카드 ${APP_CARDS.length}장의 이름과 주소가 셸의 앱 목록(${shellApps.size}개)과 같다`, "  " + [...c4bad, ...tryBad].join("\n  "));

  const upper = [...TRACKS.flatMap((t) => [["묶음 " + t.id, t.title], ["묶음 " + t.id, t.lead]]),
    ...LESSONS.flatMap((l) => [["걸음 " + l.id, l.title], ["걸음 " + l.id, l.goal], ["걸음 " + l.id, l.md], ["걸음 " + l.id, l.tryIt ? l.tryIt.label : ""], ...(l.clip ? [["걸음 " + l.id, l.clip.label]] : []), ...l.more.map((m) => ["걸음 " + l.id, m.label])]),
    ...CONCEPTS.flatMap((c) => [["원리 " + c.id, c.title], ["원리 " + c.id, c.one], ["원리 " + c.id, c.md], ...c.more.map((m) => ["원리 " + c.id, m.label])]),
    ...APP_CARDS.flatMap((a) => [["앱 " + a.id, a.what], ["앱 " + a.id, a.when], ["앱 " + a.id, a.door || ""], ["앱 " + a.id, a.note || ""]]),
    ...TASK_GROUPS.flatMap((g) => [["하고 싶은 일", g.title], ...g.links.map((m) => ["하고 싶은 일", m.label])])];
  const banned = upper.filter(([, t]) => /[—–→←«»›‹]|곁칸|맥락\s?관리/.test(t)).map(([k, t]) => `${k}: ${(t.match(/.{0,16}(?:[—–→←«»›‹]|곁칸|맥락\s?관리).{0,16}/) || [""])[0].replace(/\n/g, " ")}`);
  const noEnd = [...TRACKS.map((t) => ["묶음 " + t.id, t.lead]), ...LESSONS.map((l) => ["걸음 " + l.id, l.goal]), ...CONCEPTS.map((c) => ["원리 " + c.id, c.one]),
    ...APP_CARDS.flatMap((a) => [["앱 " + a.id, a.what], ["앱 " + a.id, a.when], ...(a.door ? [["앱 " + a.id, a.door]] : []), ...(a.note ? [["앱 " + a.id, a.note]] : [])])].filter(([, t]) => !/다\.$/.test(t.trim())).map(([k, t]) => `${k}: …${t.slice(-14)}`);
  ok(banned.length === 0 && noEnd.length === 0, "C5 윗층 원고에 금지한 기호와 옛 이름이 없고, 설명 문장이 어미까지 끝맺는다", "  " + [...banned, ...noEnd].join("\n  "));

  const c6bad = LESSONS.filter((l) => { const n = (l.md.match(/^:::step /gm) || []).length; return n < 1 || n > 5 || !(l.minutes >= 1 && l.minutes <= 5); }).map((l) => `${l.id}: 단계 ${(l.md.match(/^:::step /gm) || []).length}개, ${l.minutes}분`);
  ok(c6bad.length === 0, "C6 걸음 하나는 단계 다섯 개 이하, 1분에서 5분이다", "  " + c6bad.join("\n  "));

  //  짧은 영상. 걸음에 적은 이름의 파일이 실제로 있어야 한다(없으면 화면이 그 칸을 숨겨서 조용히 빠진다).
  const clips = LESSONS.filter((l) => l.clip).map((l) => l.clip);
  const c7bad = [];
  const names = clips.map((c) => c.name);
  for (const c of clips) {
    if (!/^[a-z][a-z0-9-]*$/.test(c.name) || names.filter((x) => x === c.name).length !== 1) c7bad.push(`${c.name}: 이름이 겹치거나 모양이 다르다`);
    const mp4 = join(root, "public/media/guide", c.name + ".mp4"), jpg = join(root, "public/media/guide", c.name + ".jpg");
    if (!existsSync(mp4)) { c7bad.push(`${c.name}: mp4 가 없다`); continue; }
    if (!existsSync(jpg)) c7bad.push(`${c.name}: 사진(jpg)이 없다`);
    const size = statSync(mp4).size;
    if (size > 6 * 1024 * 1024) c7bad.push(`${c.name}: ${(size / 1048576).toFixed(1)}MB 로 6MB 를 넘는다`);
    //  mvhd 상자에서 길이를 읽는다(timescale · duration).
    const buf = readFileSync(mp4); const at = buf.indexOf("mvhd");
    if (at > 0) { const v = buf[at + 4]; const tsc = buf.readUInt32BE(at + (v === 1 ? 24 : 16)); const dur = v === 1 ? Number(buf.readBigUInt64BE(at + 28)) : buf.readUInt32BE(at + 20); const sec = tsc ? dur / tsc : 0;
      if (Math.abs(sec - c.seconds) > 3) c7bad.push(`${c.name}: 적어 둔 길이 ${c.seconds}초, 실제 ${sec.toFixed(1)}초`);
      if (buf.indexOf("moov") > buf.indexOf("mdat") && buf.indexOf("mdat") > 0) c7bad.push(`${c.name}: 앞부분에 색인이 없어(faststart 아님) 받는 동안 재생되지 않는다`); }
    else c7bad.push(`${c.name}: mp4 를 읽지 못했다`);
  }
  ok(clips.length >= 6 && c7bad.length === 0, `C7 걸음의 짧은 영상 ${clips.length}편이 파일로 있고 길이가 맞다`, "  " + c7bad.join("\n  "));
}

// ── P · H. 주소 ───────────────────────────────────────────────────────────────
{
  const at = (hash) => { const h = hash.replace(/^#\/?/, ""); const q = h.indexOf("?"); return route.parseGuideRoute((q >= 0 ? h.slice(0, q) : h).split("/").filter(Boolean), new URLSearchParams(q >= 0 ? h.slice(q + 1) : "")); };
  const is = (w, view, slug = "", anchor = "") => !!w && w.view === view && w.slug === slug && w.anchor === anchor && !w.redirect;
  ok(is(at("#/learn"), "home"), "P1 뒤 칸이 없으면 첫 화면이다", JSON.stringify(at("#/learn")));
  ok(is(at("#/learn/docs/sessions"), "docs", "sessions"), "P2 있는 문서의 주소는 그 문서다", JSON.stringify(at("#/learn/docs/sessions")));
  ok(is(at("#/learn/docs/no-such-doc"), "home") && is(at("#/learn/menu"), "home") && is(at("#/learn/docs"), "docs"), "P3 없는 문서 · 모르는 뒤 칸은 첫 화면이고, 문서 칸이 빈 주소는 설명서 목차다",
    JSON.stringify([at("#/learn/docs/no-such-doc"), at("#/learn/menu"), at("#/learn/docs")]));
  const legacyOk = Object.entries(DOC_LEGACY).every(([from, to]) => at("#/learn/docs/" + from).slug === to);
  ok(legacyOk && at("#/learn/docs/terminal").slug === "sessions", "P4 옛 문서 주소는 지금 문서로 바뀐다", JSON.stringify(Object.keys(DOC_LEGACY).map((k) => [k, at("#/learn/docs/" + k).slug])));
  const req = at("#/learn/docs/wiki?focus=required");
  ok(req.slug === "projects" && req.anchor === "knowledge" && secsOf(bySlug.get("projects")).some((s) => s.id === "knowledge"), "P5 「연결된 지식」 도움말의 옛 주소는 프로젝트 문서의 그 절로 간다", JSON.stringify(req));
  ok(is(at("#/learn/docs/wiki"), "docs", "wiki") && is(at("#/learn/docs/wiki?focus=other"), "docs", "wiki"), "P5 focus 가 없거나 다른 값이면 위키 문서 그대로다");
  ok(is(at("#/learn/docs/projects?h=rules"), "docs", "projects", "rules") && is(at("#/learn/docs/projects?h="), "docs", "projects"), "P6 ?h=<절> 이 절로 실리고, 빈 h 는 절이 없다");
  ok(at("#/learn/tour").redirect === "#/start/tour" && at("#/learn/install").redirect === "#/start" && !at("#/learn/docs/tour").redirect, "P7 옛 둘러보기 · 설치 주소는 클래식 주소로 넘긴다");
  let threw = false, broken = null;
  try { broken = route.parseGuideRoute(["learn", "docs", "%E0%A4%A"], new URLSearchParams("")); } catch { threw = true; }
  ok(!threw && is(broken, "home"), "P8 깨진 % 표기가 와도 던지지 않고 첫 화면이다");
  const first = LESSONS[0].id, c0 = CONCEPTS[0].id;
  ok(is(at("#/learn/start/" + first), "start", first) && is(at("#/learn/start/no-such"), "home") && is(at("#/learn/start"), "home"), "P9 있는 걸음은 그 걸음이고, 없는 걸음과 걸음 칸이 빈 주소는 첫 화면이다",
    JSON.stringify([at("#/learn/start/" + first), at("#/learn/start/no-such"), at("#/learn/start")]));
  ok(is(at("#/learn/how"), "how") && is(at("#/learn/how/" + c0), "how", c0) && is(at("#/learn/how/no-such"), "how"), "P9 원리 주소: 모아 보기 · 원리 하나 · 없는 원리는 모아 보기다");
  ok(is(at("#/learn/apps"), "apps") && is(at("#/learn/apps?h=knowledge"), "apps", "", "knowledge"), "P9 앱 주소의 ?h=<앱> 이 실린다", JSON.stringify(at("#/learn/apps?h=knowledge")));

  ok(route.guideHref("") === "#/learn" && route.guideHref("wiki") === "#/learn/docs/wiki" && route.guideHref("wiki", "pin") === "#/learn/docs/wiki?h=pin" && route.guideHref("wiki", "") === "#/learn/docs/wiki",
    "H1 문서 주소를 만든다(첫 화면 · 문서 · 절)", [route.guideHref(""), route.guideHref("wiki"), route.guideHref("wiki", "pin")].join(" "));
  const round = DOC_PAGES.every((p) => secsOf(p).every((s) => { const w = at(route.guideHref(p.slug, s.id)); return w.slug === p.slug && w.anchor === s.id; }));
  ok(round, "H1 만든 주소를 다시 풀면 같은 문서 · 같은 절이다");
  const of = (w) => at(route.guideHrefOf(w));
  ok(LESSONS.every((l) => is(of({ view: "start", slug: l.id }), "start", l.id)) && CONCEPTS.every((c) => is(of({ view: "how", slug: c.id }), "how", c.id))
    && is(of({ view: "how", slug: "" }), "how") && is(of({ view: "apps", slug: "", anchor: "trash" }), "apps", "", "trash") && is(of({ view: "docs", slug: "" }), "docs") && is(of({ view: "home", slug: "" }), "home"),
    "H1 걸음 · 원리 · 앱 · 목차 주소도 만든 주소를 풀면 같은 자리다");
}

// ── R. 찾기 ───────────────────────────────────────────────────────────────────
{
  const q = (s, n) => search.guideSearch(s, n);
  const t1 = q("분류체계");
  ok(t1.length > 0 && t1[0].slug === "taxonomy" && !t1[0].secId, "R1 문서 제목으로 찾으면 그 문서가 맨 앞에 온다", JSON.stringify(t1.slice(0, 2).map((h) => [h.slug, h.secId, h.score])));
  const t2 = q("프로젝트 규칙", 50);
  ok(t2.some((h) => h.slug === "projects" && h.secId === "rules"), "R2 절 제목으로 찾으면 그 절이 결과에 있다", JSON.stringify(t2.slice(0, 4).map((h) => [h.slug, h.secId])));
  ok(q("").length === 0 && q("   ").length === 0 && q("없는말없는말없는말").length === 0, "R3 빈 검색어와 없는 말은 결과가 없다");
  const both = q("휴지통 되돌리기", 500), one = q("휴지통", 500);
  ok(both.length > 0 && both.length < one.length && both.every((h) => one.some((o) => o.slug === h.slug && o.secId === h.secId)), "R4 낱말 둘은 둘 다 든 곳만 맞는다", `${both.length} / ${one.length}`);
  ok(q("세션", 3).length === 3 && q("세션", 1).length === 1 && q("세션", 0).length === 0, "R5 결과 수 상한을 지킨다(3 · 1 · 0)", [q("세션", 3).length, q("세션", 1).length, q("세션", 0).length].join(","));
  ok(q("WIKI").length > 0 && q("wiki").length === q("WIKI").length, "R6 대소문자를 가리지 않는다");
  const plain = search.plainOf("앞 {{ic:home}} 글 [단추] 「이름」\n{{fig:loop}}\n| 가 | 나 |\n|---|---|\n[문서](#/learn/docs/wiki) 끝");
  ok(!/[{}[\]「」|#]/.test(plain) && plain.includes("단추") && plain.includes("문서") && !plain.includes("learn") && !plain.includes("loop"), "R7 찾기용 글에서 표기를 걷는다", plain);

  const f = (s, n) => search.guideFind(s, n);
  const l0 = LESSONS[1];
  const f1 = f(l0.title);
  ok(f1.length > 0 && f1[0].kind === "단계" && f1[0].href === "#/learn/start/" + l0.id, "R8 걸음 제목으로 찾으면 그 걸음이 맨 앞에 온다", JSON.stringify(f1.slice(0, 3).map((h) => [h.kind, h.title])));
  const f2 = f("휴지통", 30);
  ok(f2.some((h) => h.kind === "앱") && f2.some((h) => h.kind === "설명서") && f2.findIndex((h) => h.kind === "앱") < f2.findIndex((h) => h.kind === "설명서"), "R8 짧은 글(앱 카드)이 설명서보다 앞에 온다", JSON.stringify(f2.slice(0, 5).map((h) => [h.kind, h.title])));
  const all = ["세션", "프로젝트", "가져오기", "맥락", "컴퓨터", "AI"].flatMap((w) => f(w, 30));
  ok(all.length > 20 && all.every((h) => route.guideWhereOfHash(h.href) && h.title), "R8 찾은 결과의 주소는 전부 가이드 안 주소다", JSON.stringify(all.filter((h) => !route.guideWhereOfHash(h.href)).slice(0, 3)));
  ok(f("").length === 0 && f("없는말없는말없는말").length === 0 && f("세션", 2).length === 2, "R8 빈 검색어 · 없는 말은 결과가 없고 상한을 지킨다");
}

// ── Q · G. 앱 안 이동 ─────────────────────────────────────────────────────────
//  화면을 그리는 함수를 실제로 부른다. 브라우저가 없으므로 요소 흉내(FakeEl)를 세우고, 그려진 나무에서 제목과 표시를 읽는다.
//  글자(로그)가 아니라 그려진 결과로 단언한다: 제목 요소의 글 · 켜진 목록 줄 · location 이 받은 주소 · 덮이지 않은 남의 화면.
{
  const w = (h) => route.guideWhereOfHash(h);
  ok(w("#/learn") && w("#/learn").view === "home" && w("#/learn?x=1") && w("#/learn?x=1").view === "home", "Q1 '#/learn' · '#/learn?x=1' 은 첫 화면이다");
  ok(w("#/learnx") === null && w("#/learning/docs/wiki") === null && w("") === null && w("#/") === null && w("#/taxonomy") === null, "Q2 앞머리만 같은 주소와 빈 주소는 가이드 주소가 아니다");
  const q3 = w("#/learn/docs/wiki?h=list");
  ok(q3 && q3.view === "docs" && q3.slug === "wiki" && q3.anchor === "list", "Q3 문서와 절을 주소에서 푼다", JSON.stringify(q3));

  // 요소 흉내. 가이드가 쓰는 것만 있다.
  class FakeEl {
    constructor(tag) { this.tagName = String(tag).toUpperCase(); this.attrs = {}; this.kids = []; this.parent = null; this.cls = new Set(); this.text = ""; this.listeners = {}; this.scrollTop = 0; this.hidden = false; this.value = ""; this.root = false; this.style = {};
      const self = this;
      this.classList = { add: (...c) => c.forEach((x) => self.cls.add(x)), remove: (...c) => c.forEach((x) => self.cls.delete(x)), contains: (c) => self.cls.has(c),
        toggle: (c, on) => { const want = on === undefined ? !self.cls.has(c) : !!on; if (want) self.cls.add(c); else self.cls.delete(c); return want; } };
      this.dataset = new Proxy({}, { get: (_, k) => self.attrs["data-" + String(k)], set: (_, k, v) => { self.attrs["data-" + String(k)] = String(v); return true; } });
    }
    get isConnected() { let e = this; while (e.parent) e = e.parent; return e.root === true; }
    get textContent() { return this.text + this.kids.map((k) => k.textContent).join(""); }
    set textContent(v) { this.kids = []; this.text = String(v); }
    get firstElementChild() { return this.kids[0] || null; }
    get children() { return this.kids; }
    get id() { return this.attrs.id || ""; }
    addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
    removeEventListener() {}
    fire(t, ev = {}) { for (const f of this.listeners[t] || []) f({ preventDefault() {}, stopPropagation() {}, target: this, ...ev }); }
    click() { this.fire("click"); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    append(...ks) { for (const k of ks.flat(9)) { if (k == null || k === false) continue; const n = k instanceof FakeEl ? k : Object.assign(new FakeEl("#text"), { text: String(k) }); if (n.parent) n.parent.kids = n.parent.kids.filter((x) => x !== n); n.parent = this; this.kids.push(n); } }
    replaceChildren(...ks) { for (const k of this.kids) k.parent = null; this.kids = []; this.append(...ks); }
    remove() { if (this.parent) { this.parent.kids = this.parent.kids.filter((x) => x !== this); this.parent = null; } }
    replaceWith(n) { const p = this.parent; if (!p) return; const i = p.kids.indexOf(this); p.kids[i] = n; n.parent = p; this.parent = null; }
    contains(n) { for (let e = n; e; e = e.parent) if (e === this) return true; return false; }
    closest() { return null; }
    getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; }
    scrollIntoView() { this.scrolledTo = (this.scrolledTo || 0) + 1; }
    blur() {} focus() {} pause() {} play() { return Promise.resolve(); }
    matches(sel) { const m = /^([a-z0-9]*)((?:[.#][\w-]+|\[[\w-]+\])*)$/i.exec(sel); if (!m) return false;
      if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
      for (const t of m[2].match(/[.#][\w-]+|\[[\w-]+\]/g) || []) {
        if (t[0] === "." && !this.cls.has(t.slice(1))) return false;
        if (t[0] === "#" && this.attrs.id !== t.slice(1)) return false;
        if (t[0] === "[" && !(t.slice(1, -1) in this.attrs)) return false;
      }
      return true; }
    querySelectorAll(sel) { const out = []; const walk = (e) => { for (const k of e.kids) { if (k.tagName !== "#TEXT" && k.matches(sel)) out.push(k); walk(k); } }; walk(this); return out; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const fel = (tag, attrs, ...kids) => { const e = new FakeEl(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue;
      if (k === "class") String(v).split(/\s+/).filter(Boolean).forEach((c) => e.cls.add(c));
      else if (k === "text") e.text = String(v);
      else if (k === "hidden") e.hidden = !!v;
      else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v);
      else e.attrs[k] = String(v); }
    e.append(...kids); return e; };
  globalThis.__guideFake = {
    el: fel,
    replaceKids: (host, ...kids) => host.replaceChildren(...kids),
    guideIcon: (_name, cls) => fel("svg", { class: cls || "ic" }),
    guideFigure: () => fel("figure", { class: "gd-fig" }),
    //  본문 그리기는 흉내다. 절 둘을 돌려준다(목차 · 절로 가기가 읽는다).
    renderGuideDoc: () => ({ body: fel("div", { class: "gd-doc" }, fel("h2", { id: "gd-a", class: "gd-h2", text: "가" }), fel("h2", { id: "gd-b", class: "gd-h2", text: "나" })), secs: [{ id: "a", title: "가" }, { id: "b", title: "나" }] }),
  };
  const LIVE = "live";
  mkdirSync(join(tmp, LIVE, "lib"), { recursive: true });
  writeFileSync(join(tmp, LIVE, "fakedom.js"), "const f = globalThis.__guideFake;\nexport const el = f.el, replaceKids = f.replaceKids, guideIcon = f.guideIcon, guideFigure = f.guideFigure, renderGuideDoc = f.renderGuideDoc;\nexport { CTX_OLD_NAMES } from './lib/ctx-names.js';\n");
  emit("web/lib/ctx-names.ts", (s) => s, LIVE);
  const winListeners = {};
  const replaced = [];
  const store = new Map();
  globalThis.window = { addEventListener: (t, f) => { (winListeners[t] ||= []).push(f); }, removeEventListener() {} };
  globalThis.location = { hash: "#/", pathname: "/ui/", search: "", replace: (u) => { replaced.push(u); } };
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); } };
  globalThis.requestAnimationFrame = (f) => { f(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...a) => { const t = realTimeout(f, ms, ...a); if (t && typeof t.unref === "function") t.unref(); return t; };
  const fakeImports = (src) => src
    .replace(/from '(?:@lively\/ui|\.\/icon\.js|\.\/figures\.js)'/g, "from './fakedom.js'")
    .replace(/import \{ renderGuideDoc(, type GuideSec)? \} from '\.\/render\.js';/, "import { renderGuideDoc } from './fakedom.js';");
  //  화면 파일 전부를 요소 흉내 위에 싣는다. 찾기가 쓰는 절 나누기(render.js)만 진짜 것을 둔다.
  const uiFiles = readdirSync(join(root, UI)).filter((f) => f.endsWith(".ts") && !["main.ts", "figures.ts", "icon.ts"].includes(f));
  for (const f of uiFiles) emit(UI + f, f === "render.ts" ? stubImports : fakeImports, LIVE);
  writeFileSync(join(tmp, LIVE, "stub.js"), readFileSync(join(tmp, "stub.js"), "utf8"));
  const live = await load(join(tmp, LIVE, "app.js"));
  const progress = await load(join(tmp, LIVE, "progress.js"));
  ok(!!live && !live.__error && typeof live.renderGuideApp === "function" && typeof live.guideOnHash === "function", "G0 화면 그리기를 요소 흉내 위에서 읽었다", live && live.__error ? live.__error : "");
  if (live && !live.__error) {
    const h1 = (host) => (host.querySelector(".gd-h1") || { textContent: "" }).textContent;
    const navOn = (host) => host.querySelectorAll(".gd-nav-a").filter((a) => a.cls.has("on")).map((a) => a.textContent).join("|");
    const tabOn = (host) => host.querySelectorAll(".gd-tab").filter((a) => a.cls.has("on")).map((a) => a.textContent).join("|");
    const go = (hash) => { globalThis.location.hash = hash; return live.guideOnHash(hash); };
    const title = (slug) => bySlug.get(slug).title;
    const opened = [];
    const film = (file, label) => ({ src: `media/${file}.mp4`, poster: `media/${file}.jpg`, label, blurb: "", sound: false });
    const films = { list: [film("welcome-intro", "라이블리 둘러보기"), film("welcome-film", "온보딩 영상(기초)"), film("welcome-guide", "사용 가이드(라이블리 동작원리)")], open: (f) => { opened.push(f.src); } };

    // G7: 아직 한 번도 열지 않았다
    let threw = false, r7 = null;
    try { r7 = go("#/learn/docs/wiki"); } catch { threw = true; }
    ok(!threw && r7 === false, "G7 가이드를 한 번도 열지 않았으면 던지지 않고 아무것도 하지 않는다");

    const page = Object.assign(new FakeEl("body"), { root: true });
    const host = fel("div", { class: "v2-tabpane" });
    page.append(host);
    globalThis.location.hash = "#/learn";
    live.renderGuideApp(host, live.GUIDE_HOME, { shell: true, films });
    ok(h1(host) === "사용 가이드" && tabOn(host) === "시작하기" && host.querySelectorAll(".gh-step").length === LESSONS.length && host.querySelectorAll(".gh-concept").length === CONCEPTS.length && host.querySelectorAll(".gd-film").length >= 1,
      "G0 첫 화면을 그렸다(걸음 · 원리 · 영상이 서 있다)", `${h1(host)} / ${tabOn(host)} / 걸음 ${host.querySelectorAll(".gh-step").length} / 원리 ${host.querySelectorAll(".gh-concept").length}`);
    ok(host.querySelector(".gd-crumb-ic") && host.querySelector(".gd-find-in") && host.querySelectorAll(".gd-tab").length === 4, "G0 머리 줄에 이름 · 갈래 넷 · 찾기가 있다");
    //  영상 셋을 다시 보는 문(#4179 · welcome-film S2). 누르면 그 영상이 셸의 영상 창으로 간다.
    const doors = (host.querySelector(".gh-films") || { querySelectorAll: () => [] }).querySelectorAll(".gd-film");
    doors.forEach((d) => d.click());
    ok(doors.length === 3 && opened.join(",") === films.list.map((f) => f.src).join(","), "G0 첫 화면에 영상 셋을 다시 보는 문이 있고, 누르면 그 영상을 연다", `${doors.length} / ${opened.join(",")}`);

    const r1 = go("#/learn/docs/wiki");
    ok(r1 === true && h1(host) === title("wiki") && navOn(host) === title("wiki") && tabOn(host) === "설명서", "G1 주소가 다른 문서로 바뀌면 그 문서를 그린다(제목 · 목록 표시 · 갈래 표시)", `${r1} / ${h1(host)} / ${navOn(host)} / ${tabOn(host)}`);

    const r2 = go("#/learn/docs/wiki");
    ok(r2 === false && h1(host) === title("wiki"), "G2 같은 주소를 다시 알리면 그리지 않는다");

    const r3 = go("#/taxonomy");
    ok(r3 === false && h1(host) === title("wiki"), "G3 가이드 밖 주소면 그리지 않는다");

    const h1El = host.querySelector(".gd-h1");
    const r8 = go("#/learn/docs/wiki?h=b");
    const target = host.querySelector("#gd-b");
    ok(r8 === true && host.querySelector(".gd-h1") === h1El && target && target.scrolledTo >= 1, "G8 같은 문서의 다른 절이면 문서를 다시 그리지 않고 그 절로 간다");

    const before = replaced.length;
    const r6 = go("#/learn/tour");
    ok(r6 === false && replaced.length === before + 1 && /#\/start\/tour$/.test(replaced[replaced.length - 1]) && h1(host) === title("wiki"), "G6 옛 둘러보기 주소는 그리지 않고 클래식 주소로 넘긴다", JSON.stringify(replaced));

    // G9: 듣개가 실제로 달려 있고 location.hash 를 읽는다
    const hs = winListeners.hashchange || [];
    globalThis.location.hash = "#/learn/docs/sources";
    for (const f of hs) f();
    ok(hs.length === 1 && h1(host) === title("sources"), "G9 hashchange 듣개가 등록돼 있고 location.hash 를 읽어 그린다", `${hs.length} / ${h1(host)}`);

    // G10: 걸음
    const order = TRACKS.flatMap((t) => t.lessons);
    const l0 = LESSONS.find((l) => l.id === order[0]), lLast = LESSONS.find((l) => l.id === order[order.length - 1]);
    const r10 = go("#/learn/start/" + l0.id);
    const stepOn = host.querySelectorAll(".gl-step").filter((a) => a.cls.has("on")).map((a) => a.textContent).join("|");
    ok(r10 === true && h1(host) === l0.title && stepOn.includes(l0.title) && tabOn(host) === "시작하기" && host.querySelectorAll(".gl-step").length === LESSONS.length && !!host.querySelector(".gl-try"),
      "G10 걸음 화면을 그리고 걸음 목록에 표시한다", `${r10} / ${h1(host)} / ${stepOn} / ${tabOn(host)}`);
    //  글 옆의 영상은 작다. 새 셸에서는 영상 창으로 크게 여는 단추가 선다.
    const bigBtn = host.querySelector(".gd-clip-big");
    const before10 = opened.length;
    bigBtn && bigBtn.click();
    ok(!!l0.clip && !!bigBtn && opened.length === before10 + 1 && opened[opened.length - 1] === `media/guide/${l0.clip.name}.mp4`, "G10 걸음의 영상에 「크게 보기」가 있고, 누르면 그 영상을 영상 창으로 연다", `${!!bigBtn} / ${opened.slice(before10).join(",")}`);
    const doneBtn = host.querySelector(".gl-done");
    doneBtn && doneBtn.click();
    ok(!!doneBtn && progress.isDone(l0.id) === true && globalThis.location.hash === "#/learn/start/" + order[1] && JSON.parse(store.get("lively_guide_done_v1") || "[]").includes(l0.id),
      "G10 「마쳤습니다」를 누르면 마친 것으로 남고 다음 걸음으로 간다", `${globalThis.location.hash} / ${store.get("lively_guide_done_v1")}`);
    go("#/learn/start/" + lLast.id);
    host.querySelector(".gl-done").click();
    ok(globalThis.location.hash === "#/learn", "G10 마지막 걸음을 마치면 첫 화면으로 간다", globalThis.location.hash);
    go("#/learn");
    ok(host.querySelectorAll(".gh-step").filter((a) => a.cls.has("is-done")).length === 2, "G10 첫 화면이 마친 걸음을 표시한다", String(host.querySelectorAll(".gh-step").filter((a) => a.cls.has("is-done")).length));

    // G11: 원리 · 앱 · 목차
    const c0 = CONCEPTS[0];
    ok(go("#/learn/how") === true && host.querySelectorAll(".gc-row").length === CONCEPTS.length && tabOn(host) === "원리", "G11 원리 모아 보기를 그린다", `${host.querySelectorAll(".gc-row").length} / ${tabOn(host)}`);
    ok(go("#/learn/how/" + c0.id) === true && h1(host) === c0.title, "G11 원리 하나를 그린다", h1(host));
    const rApps = go("#/learn/apps?h=trash");
    const card = host.querySelector("#gd-trash");
    ok(rApps === true && host.querySelectorAll(".ga-card").length === APP_CARDS.length && tabOn(host) === "앱" && card && card.scrolledTo >= 1, "G11 앱 한눈에 보기를 그리고 ?h=<앱> 의 카드로 간다", `${host.querySelectorAll(".ga-card").length} / ${tabOn(host)} / ${card && card.scrolledTo}`);
    let threwApp = false, rNo = null;
    try { rNo = go("#/learn/apps?h=no-such-app"); } catch { threwApp = true; }
    ok(!threwApp && rNo === true && host.querySelectorAll(".ga-card").length === APP_CARDS.length && tabOn(host) === "앱", "G11 없는 앱을 가리키는 주소는 던지지 않고 앱 화면이다", `${threwApp} / ${rNo}`);
    ok(go("#/learn/docs") === true && h1(host) === "설명서" && host.querySelectorAll(".gm-card").length === DOC_PAGES.length && tabOn(host) === "설명서", "G11 설명서 목차를 그린다(문서 전부)", `${h1(host)} / ${host.querySelectorAll(".gm-card").length}`);
    go("#/learn/docs/sources");

    // G4: 같은 칸에 다른 화면이 섰다
    const other = fel("div", { class: "v2-tx", text: "남의 화면" });
    host.replaceChildren(other);
    const r4 = go("#/learn/docs/apps");
    ok(r4 === false && host.kids.length === 1 && host.kids[0] === other, "G4 칸에 다른 화면이 선 뒤에는 가이드 주소가 와도 그 화면을 덮지 않는다");

    // 셸이 그 칸에 가이드를 다시 그리면 다시 듣는다
    globalThis.location.hash = "#/learn/docs/apps";
    live.renderGuideApp(host, w("#/learn/docs/apps"), { shell: true, films });
    ok(go("#/learn/docs/liv") === true && h1(host) === title("liv"), "G4 셸이 그 칸에 가이드를 다시 그린 뒤에는 다시 듣는다");

    // G5: 칸이 화면에서 떨어졌다
    page.replaceChildren();
    const r5 = go("#/learn/docs/wiki");
    page.append(host);
    const r5b = go("#/learn/docs/tasks");
    ok(r5 === false && r5b === false && h1(host) === title("liv"), "G5 칸이 화면에서 떨어졌으면 그리지 않고, 셸이 다시 그리기 전까지 듣지 않는다", `${r5} ${r5b} ${h1(host)}`);

    // G12: 클래식 화면
    const host2 = fel("div", { class: "classic" });
    page.append(host2);
    globalThis.location.hash = "#/learn/start/" + l0.id;
    live.renderGuideApp(host2, w("#/learn/start/" + l0.id), { shell: false });
    ok(h1(host2) === l0.title && !host2.querySelector(".gl-try") && host2.querySelector(".gd").cls.has("gd-flowmode"), "G12 클래식 화면에서는 실제 화면으로 가는 단추를 세우지 않는다");
    ok(!!host2.querySelector(".gd-clip") && !host2.querySelector(".gd-clip-big"), "G12 영상 창이 없는 클래식 화면에서는 「크게 보기」를 세우지 않는다(영상은 그 자리에서 돈다)");
    live.renderGuideApp(host2, w("#/learn/apps"), { shell: false });
    ok(host2.querySelectorAll(".ga-card").length === APP_CARDS.length && host2.querySelectorAll(".ga-acts").every((x) => !x.querySelectorAll("a").some((a) => !String(a.attrs.href || "").startsWith("#/learn"))), "G12 클래식 화면의 앱 카드에는 가이드 밖으로 가는 단추가 없다");
  }
  if (live && !live.__error) {
    // G13: 영상 목록을 주지 않는 환경(클래식 화면이 그렇다)
    const page3 = Object.assign(new FakeEl("body"), { root: true });
    const host3 = fel("div", {});
    page3.append(host3);
    let threw13 = false;
    globalThis.location.hash = "#/learn";
    try { live.renderGuideApp(host3, live.GUIDE_HOME, { shell: true }); } catch (e) { threw13 = String(e); }
    ok(threw13 === false && (host3.querySelector(".gd-h1") || { textContent: "" }).textContent === "사용 가이드" && host3.querySelectorAll(".gd-film").length === 0 && host3.querySelectorAll(".gh-step").length === LESSONS.length,
      "G13 영상 목록이 없는 환경에서도 첫 화면을 그리고 영상 칸만 없다", String(threw13));
  }
  // D. 마친 걸음 저장. 모듈이 읽은 값을 쥐고 있으므로 경우마다 새로 읽는다.
  {
    const fresh = async (tag) => { try { return await import(pathToFileURL(join(tmp, LIVE, "progress.js")).href + "?" + tag); } catch (e) { return { __error: String(e && e.stack || e) }; } };
    const KEY = "lively_guide_done_v1";
    const saved = globalThis.localStorage;
    // D1: 저장소가 없다
    delete globalThis.localStorage;
    const p1 = await fresh("d1");
    let threwD1 = false;
    try { p1.setDone("look", true); } catch { threwD1 = true; }
    ok(!p1.__error && !threwD1 && p1.isDone("look") === true && p1.isDone("ask") === false && p1.doneCount(["look", "ask"]) === 1 && p1.firstUndone(["look", "ask"]) === "ask" && p1.firstUndone(["look"]) === null,
      "D1 저장소가 없어도 던지지 않고, 화면이 열린 동안은 기억한다", p1.__error || "");
    // D2: 깨진 값 · 배열이 아닌 값 · 글자가 아닌 값
    const mk = (init) => { const m = new Map(init === undefined ? [] : [[KEY, init]]); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } }; };
    globalThis.localStorage = mk("{깨진 글자");
    const p2 = await fresh("d2a");
    let threwD2 = false, got2 = null;
    try { got2 = p2.isDone("look"); } catch { threwD2 = true; }
    globalThis.localStorage = mk('{"look":true}');
    const p2b = await fresh("d2b");
    const got2b = p2b.isDone("look");   // 저장소는 처음 물을 때 읽는다. 저장소를 바꾸기 전에 물어 둔다.
    globalThis.localStorage = mk('["look", 7, null, {"a":1}, "wiki"]');
    const p2c = await fresh("d2c");
    const st2 = globalThis.localStorage;
    const had = p2c.isDone("look") === true && p2c.isDone("wiki") === true;
    p2c.setDone("find", true);   // 다시 적을 때 글자가 아닌 값이 따라가면 안 된다
    const kept = JSON.parse(st2.m.get(KEY) || "null");
    ok(!threwD2 && got2 === false && got2b === false && had && JSON.stringify(kept) === JSON.stringify(["look", "wiki", "find"]),
      "D2 깨진 값 · 배열이 아닌 값은 빈 것으로 시작하고, 글자가 아닌 값은 버린다", `${threwD2} ${got2} ${got2b} ${had} ${JSON.stringify(kept)}`);
    // D3: 지우면 저장소에서도 빠진다
    const st = mk('["look","ask"]');
    globalThis.localStorage = st;
    const p3 = await fresh("d3");
    p3.setDone("look", false);
    p3.setDone("find", true);
    const after = JSON.parse(st.m.get(KEY) || "null");
    ok(Array.isArray(after) && !after.includes("look") && after.includes("ask") && after.includes("find") && p3.isDone("look") === false, "D3 마친 표시를 지우면 저장소에서도 빠지고, 다른 걸음은 그대로다", JSON.stringify(after));
    globalThis.localStorage = saved;
  }
  globalThis.setTimeout = realTimeout;
  delete globalThis.window; delete globalThis.location; delete globalThis.document; delete globalThis.localStorage; delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame; delete globalThis.__guideFake;
}

// ── V. 화면 폭과 스타일 ───────────────────────────────────────────────────────
{
  const css = read(UI + "guide.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const flat = css.replace(/@(?:container|media)[^{]*\{/g, "");   // 조건 안의 규칙도 같은 줄로 본다
  const rules = [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const valueOf = (body, prop) => { const m = new RegExp("(?:^|;|\\s)" + prop + "\\s*:\\s*([^;]+)").exec(body); return m ? m[1].trim() : ""; };
  const wide = [".gh", ".gl", ".gc", ".ga", ".gm", ".gl-main", ".gc-main", ".gm-main", ".gd-view", ".gd-doc"];
  const hit = rules.filter((r) => r.sel.split(",").some((x) => wide.includes(x.trim().replace(/:not\([^)]*\)/g, ""))));
  const capped = hit.filter((r) => { const mw = valueOf(r.body, "max-width"); return (mw && mw !== "none") || /^0\s+auto$/.test(valueOf(r.body, "margin")) || /auto/.test(valueOf(r.body, "margin-inline")); });
  ok(hit.length >= 5 && capped.length === 0, "V1 화면과 읽는 칸에 폭 상한이 없고 가운데에 세우지 않는다", capped.map((r) => r.sel + " {" + r.body + "}").join("\n"));
  const noToc = /\.gm\.no-toc[^{]*\{[^}]*grid-template-columns:\s*\d+px minmax\(0, 1fr\)\s*;?\s*\}/.test(css);
  ok(noToc && /'gm' \+ \(toc \? '' : ' no-toc'\)/.test(read(UI + "manual.ts")), "V2 목차 없는 문서는 목차 칸을 두지 않는다");
  //  화면 코드가 쓰는 클래스가 스타일에 있나. 이름을 바꾸고 한쪽만 고치면 그 자리가 맨몸으로 나온다.
  const used = new Set();
  for (const f of readdirSync(join(root, UI)).filter((x) => x.endsWith(".ts") && !/content\.ts$/.test(x))) {
    const src = read(UI + f).replace(/\/\/[^\n]*/g, "");
    for (const lit of src.matchAll(/'([^'\n]*)'/g)) for (const m of lit[1].matchAll(/(?:^|[\s.])(g[dhlcam]-[a-z0-9-]*[a-z0-9])(?=$|[\s.,:>)\]])/g)) used.add(m[1]);
  }
  //  스타일 없이 자리 표시로만 쓰는 이름.
  const HOOKS = new Set(["gd-lay-head", "gd-dots", "gh-steps", "gh-sec", "gl-head", "gc-head", "gc-index-film", "gd-intro"]);
  const unstyled = [...used].filter((c) => !HOOKS.has(c) && !new RegExp("\\." + c + "(?![a-z0-9-])").test(css));
  ok(used.size > 120 && unstyled.length === 0, `V3 화면 코드가 쓰는 클래스 ${used.size}개가 전부 스타일에 있다`, "  " + unstyled.join(", "));
  ok(/@container gd \(max-width: \d+px\)/.test(css) && /prefers-reduced-motion/.test(css) && /\.gd\.gd-flowmode/.test(css), "V4 좁은 칸 · 움직임 줄이기 · 클래식 화면 규칙이 있다");
}

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
