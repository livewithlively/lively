// scripts/default-apps.test.mjs — 물려받기 없앰 · 곁칸에 더해 둔 앱은 한 번 기본 앱으로(#6256 후속, 상민님 2026-12-15) 의 순수 규칙(web/lib/default-apps.ts).
//
//  사양: 새 프로젝트는 «마지막 배치(last)» 를 물려받지 않고 기본 배치로 선다. 물려받기가 실어 나르던 것 중 «사람이 곁칸에 더해 둔 앱» 만
//   기기마다 한 번 기본 앱(늘 열려 있는 앱)으로 옮긴다. 웹 · 뷰어 · 지식 문서 · 붙은 앱 · 둘째 탭 · 늘 있는 넷 · 아래 칸은 옮기지 않는다.
//   A1 마지막 배치 없음 · 꼴이 아님 → 할 것 없음(null)        A2 ★실측 배치(#6252 → #6256: 늘 있는 넷 + 웹 탭 셋) → 할 것 없음(null)
//   A3 더해 둔 앱(타임라인 · 미리보기)은 저장된 목록 뒤에 붙는다  A4 거르는 것(웹 · 뷰어 · 지식 문서 · 붙은 앱 · 둘째 탭 · 늘 있는 앱 · 없앤 앱)
//   A5 아래 칸은 보지 않는다                                     A6 이미 있는 앱은 다시 안 붙인다 — 붙일 것이 없으면 null
//   A7 저장값이 배열이 아니면 빈 목록으로 보고 붙인다
//  fail-first(2026-12-15): DEFAULT_APPS_SRC 로 돌연변이 판을 물려 빨강을 확인했다.
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const SRC = process.env.DEFAULT_APPS_SRC || path.join(root, "web/lib/default-apps.ts");
const out = mkdtempSync(path.join(tmpdir(), "default-apps-"));
execFileSync(path.join(root, "node_modules/typescript/bin/tsc"),
  [SRC, "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--rootDir", path.dirname(SRC)],
  { stdio: "inherit" });
const L = await import(path.join(out, path.basename(SRC).replace(/\.ts$/, ".js")));

let pass = 0, fail = 0;
const check = (cond, n, why = "기대와 다르다") => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n} — ${why}`); } };
const J = (v) => JSON.stringify(v);
const eq = (got, want, n) => check(J(got) === J(want), n, `기대 ${J(want)} · 실제 ${J(got)}`);

//  이관 자(panes.ts MIGRATE_OK 흉내) — 종류 이름 그대로인 첫 탭 · 고를 수 있는 앱 · 웹 · 붙은 앱이 아닌 것.
const PICKABLE = new Set(["console", "files", "tasks", "knowledge", "timeline", "preview", "sessfiles", "archive", "web"]);
const mig = (k) => PICKABLE.has(k) && !k.includes("#") && k !== "web";

eq(L.addedAppsFromLast(null, [], mig), null, "A1 마지막 배치 없음 → 할 것 없음");
eq(L.addedAppsFromLast("x", [], mig), null, "A1b 배치 꼴이 아님 → 할 것 없음");
eq(L.addedAppsFromLast({ side: ["console", "tasks", "knowledge", "files", "web", "web#2", "web#3"] }, null, mig), null,
  "A2 ★실측 배치(#6252 → #6256) — 늘 있는 넷과 웹 탭뿐이라 옮길 것이 없다(빈 웹 탭이 기본 앱이 되지 않는다)");
eq(L.addedAppsFromLast({ side: ["console", "files", "timeline", "tasks", "preview"] }, ["archive"], mig), ["archive", "timeline", "preview"],
  "A3 곁칸에 더해 둔 앱(타임라인 · 미리보기)은 저장된 목록 뒤에 곁칸 순서대로 붙는다");
eq(L.addedAppsFromLast({ side: ["web", "web#2", "editor#2", "kdoc#1", "sessapp", "files#2", "tasks", "liv", "sessfiles"] }, [], mig), ["sessfiles"],
  "A4 웹 · 뷰어 · 지식 문서 · 붙은 앱 · 둘째 탭 · 늘 있는 앱 · 없앤 앱(프로젝트 대화 liv)은 거르고 세션 파일만");
eq(L.addedAppsFromLast({ side: ["files"], bottom: ["timeline", "archive"] }, [], mig), null, "A5 아래 칸(쓰지 않기로 한 칸 #4443)은 보지 않는다");
eq(L.addedAppsFromLast({ side: ["timeline", "timeline"] }, ["timeline"], mig), null, "A6 이미 있는 앱은 다시 안 붙인다 — 붙일 것이 없으면 null(쓰지 않는다)");
eq(L.addedAppsFromLast({ side: ["timeline"] }, "broken", mig), ["timeline"], "A7 저장값이 배열이 아니면 빈 목록으로 보고 붙인다");

console.log(`\n${pass}건 통과 · ${fail}건 실패`);
if (fail) process.exit(1);
