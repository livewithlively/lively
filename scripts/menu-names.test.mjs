#!/usr/bin/env node
// 메뉴 이름은 하나다(#6933) — 지식 · 자료 · 분류 · 계획 · 암호 관리. 화면 글에 옛 이름(위키 · WIKI · 분류체계 · 분류 편집 · 애자일)이 다시 들어오면 멈춘다.
//  소스의 글자(문자열 · 템플릿)만 본다. 주석은 보지 않는다. 옛 이름으로도 찾게 두는 검색어(aka · terms)는 허용한다.
//  사용 가이드(apps/builtin/learn)도 본다. 단계 영상의 자막(clip-slides.ts)은 영상을 다시 구울 때만 바뀌는 자동 생성 파일이라 뺀다.
// fail-first: `SRC_ROOT=<다른 트리>` 로 그 트리를 읽는다.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = process.env.SRC_ROOT || join(dirname(fileURLToPath(import.meta.url)), "..");
const OLD = /위키(?!링크|백과| 링크)|\bWIKI\b|분류 ?체계|분류 편집|애자일/;
// 이름이 아닌 것: 외부 서비스의 위키, AI에게 보내는 지시, 슬랙 채널 이름, 개발자가 읽는 화면 대장
const ALLOW = {
  "web/me-logins.ts": /이슈·MR·파이프라인·위키|위키 문서를 다룹니다|GitLab/, "web/categories.ts": /lively-taxonomy|분류체계\(카테고리\)를 처음부터/, "web/v2/shell-surfaces.ts": /./,
  "apps/builtin/passwords/ui/site-names.ts": /./, "apps/builtin/sources/ui/plan.ts": /^도메인 위키$/, "apps/builtin/agile/ui/slack-publish.ts": /^애자일$/,
  "apps/builtin/learn/ui/clip-slides.ts": /./,
};
// 가이드 글은 한 문서가 한 문자열이라 줄로 나눠 본다. GitLab의 위키는 그 서비스의 기능 이름이다.
const GUIDE = "apps/builtin/learn/ui/";
const guideLines = (text) => text.split("\n").filter((l) => OLD.test(l) && !/^\| GitLab \|/.test(l));
const files = [];
const walk = (dir) => { for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
  const p = join(dir, e.name);
  if (e.isDirectory()) { if (!/node_modules|dist|vendor/.test(e.name)) walk(p); }
  else if (/\.ts$/.test(e.name) && !/\.(test|d)\.ts$/.test(e.name)) files.push(p);
} };
walk("web");
for (const app of readdirSync(join(root, "apps/builtin"))) try { walk(join("apps/builtin", app, "ui")); } catch { /* 화면 없는 앱 */ }

/** 검색어 목록 안의 글자인가 — aka · terms 의 값과 …NAMES 로 끝나는 이름 표. */
const searchTerm = (n) => {
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isPropertyAssignment(p)) return /^(aka|terms|keys)$/.test(p.name.getText());
    if (ts.isVariableDeclaration(p)) return /NAMES$/.test(p.name.getText());
    if (ts.isFunctionLike(p)) return false;
  }
  return false;
};
const bad = [];
for (const f of files) {
  const src = readFileSync(join(root, f), "utf8");
  if (!OLD.test(src)) continue;
  const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const visit = (n) => {
    if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && OLD.test(n.text) && !searchTerm(n) && !ALLOW[relative(".", f)]?.test(n.text) && (!f.startsWith(GUIDE) || guideLines(n.text).length))
      bad.push(`  ${f}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}  ${JSON.stringify((f.startsWith(GUIDE) ? guideLines(n.text).join(" / ") : n.text).slice(0, 90))}`);
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
for (const app of ["taxonomy", "agile", "company-brain", "sources", "passwords"]) {
  const title = JSON.parse(readFileSync(join(root, "apps/builtin", app, "lively-app.json"), "utf8")).title;
  if (OLD.test(title)) bad.push(`  apps/builtin/${app}/lively-app.json  ${title}`);
}
const tab = readFileSync(join(root, "public/index.html"), "utf8").match(/data-tab="knowledge">([^<]*)</)?.[1];
if (tab !== "지식") bad.push(`  public/index.html  ${tab}`);
if (files.length < 300) { console.error("화면 소스를 찾지 못했다 " + files.length); process.exit(1); }
if (bad.length) { console.error(`옛 이름이 남은 화면 글 ${bad.length}곳\n` + bad.join("\n")); process.exit(1); }
console.log(`메뉴 이름: 화면 소스 ${files.length}개에 옛 이름 없음`);
