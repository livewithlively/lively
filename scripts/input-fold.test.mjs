// #5820 — 폰 세션 화면: Claude Code 의 빈 입력칸(가로줄 · ❯ · 가로줄)만 접고 상태 줄은 남긴다 — 판정(web/standalone/input-fold.ts).
//  원준 2026-11-29 «그 아래 상태줄은 자르지 말고 그 윗부분만 딱 자르면 되잖아».
//
//  엣지 표(행마다 시험 하나) — 줄 배열은 화면 맨 위부터 맨 아래까지:
//  | #   | 화면 아래쪽                                              | 결과                                   |
//  |-----|----------------------------------------------------------|----------------------------------------|
//  | E1  | 대화 · 빈 줄 · ─── · ❯ · ─── · 상태 1줄                    | 빈 줄부터 아래 가로줄까지 · 아래 1줄    |
//  | E2  | E1 에서 칸 위 빈 줄이 없다                                 | 위 가로줄부터                          |
//  | E3  | 상태 줄 2줄(모드 · 안내)                                   | 아래 2줄                               |
//  | E4  | 상태 줄 0줄(가로줄이 화면 맨 끝)                           | 아래 0줄                               |
//  | E5  | ❯ 뒤에 글이 있다(사람이 터미널에 직접 친 글)                | null — 접지 않는다                     |
//  | E6  | 빈 칸이 두 줄(❯ 줄 + 빈 이어진 줄)                          | 두 줄 다 접는다                        |
//  | E7  | 두 줄 칸의 둘째 줄에 글이 있다                              | null                                   |
//  | E8  | 프롬프트가 «>»(옛 판)                                      | 접는다                                 |
//  | E9  | 가로줄 사이에 ❯ 가 없다(본문 속 표 · 구분선)                | null                                   |
//  | E10 | 아래 가로줄이 화면 끝에서 7줄 넘게 위(본문 속 구분선)         | null                                   |
//  | E11 | 위 가로줄이 없다(❯ 위가 대화)                               | null                                   |
//  | E12 | 선택지 화면(❯ 1. Yes · 2. No — 가로줄 없음)                 | null                                   |
//  | E13 | Codex 꼴(› 프롬프트 · 가로줄 없음)                          | null                                   |
//  | E14 | 가로줄이 7칸(짧은 구분선)                                    | null                                   |
//  | E15 | 화면이 3줄                                                 | null                                   |
//  색: | P1 팔레트 0~15 = 테마 ANSI · 없으면 null | P2 16~231 = 6단 큐브 | P3 232~255 = 회색 |
//
//  fail-first: 이 파일은 새로 생겼다 — INPUT_FOLD_SRC=<다른 판정 파일> 로 돌리면 그 판정으로 표를 지난다.
//   (실측 2026-11-29: «빈 칸인가» 검사를 지운 돌연변이에서 E5 · E7 이, 빈 줄 접기를 지운 돌연변이에서 E1 · E3 · E4 · E6 · E8 이 빨갛다.)
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");
const src = process.env.INPUT_FOLD_SRC || path.join(root, "web/standalone/input-fold.ts");
const js = ts.transpileModule(readFileSync(src, "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const tmp = mkdtempSync(path.join(tmpdir(), "input-fold-"));
writeFileSync(path.join(tmp, "m.mjs"), js);
const { findInputBox, paletteColor } = await import(pathToFileURL(path.join(tmp, "m.mjs")).href);

let pass = 0, fail = 0;
const same = (a, b, name) => { const ok = JSON.stringify(a) === JSON.stringify(b); if (ok) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}\n  기대 ${JSON.stringify(b)}\n  실제 ${JSON.stringify(a)}`); } };
const R = "─".repeat(40);
const talk = ["⏺ 대화 첫 줄", "  이어지는 대화", "✢ Levitating… (running PreToolUse hook · 10s)"];
const ST = "  ⏵⏵ bypass permissions on · esc to interrupt";

same(findInputBox([...talk, "", R, "❯ ", R, ST]), { top: 3, bottom: 6, below: 1 }, "E1 빈 줄부터 아래 가로줄까지 · 상태 1줄은 남는다");
same(findInputBox([...talk, R, "❯ ", R, ST]), { top: 3, bottom: 5, below: 1 }, "E2 칸 위 빈 줄이 없으면 위 가로줄부터");
same(findInputBox([...talk, "", R, "❯ ", R, ST, "  ? for shortcuts"]), { top: 3, bottom: 6, below: 2 }, "E3 상태 2줄");
same(findInputBox([...talk, "", R, "❯ ", R]), { top: 3, bottom: 6, below: 0 }, "E4 상태 0줄");
same(findInputBox([...talk, "", R, "❯ 안녕하세요", R, ST]), null, "E5 칸에 글이 있으면 접지 않는다");
same(findInputBox([...talk, "", R, "❯ ", "  ", R, ST]), { top: 3, bottom: 7, below: 1 }, "E6 빈 두 줄 칸은 두 줄 다 접는다");
same(findInputBox([...talk, "", R, "❯ ", "  둘째 줄 글", R, ST]), null, "E7 둘째 줄에 글이 있으면 접지 않는다");
same(findInputBox([...talk, "", R, "> ", R, ST]), { top: 3, bottom: 6, below: 1 }, "E8 «>» 프롬프트도 접는다");
same(findInputBox([...talk, "", R, "  표 내용", R, ST]), null, "E9 가로줄 사이에 ❯ 가 없으면 아니다");
same(findInputBox([...talk, "", R, "❯ ", R, "a", "b", "c", "d", "e", "f", "g"]), null, "E10 아래 가로줄이 화면 끝에서 너무 위");
same(findInputBox([...talk, "❯ ", R, ST]), null, "E11 위 가로줄이 없으면 아니다");
same(findInputBox(["Do you want to proceed?", "❯ 1. Yes", "  2. No", "", "Esc to cancel"]), null, "E12 선택지 화면은 아니다");
same(findInputBox([...talk, "", "› Ask Codex to do anything", "", "  100% context left"]), null, "E13 Codex 꼴은 아니다");
same(findInputBox([...talk, "", "───────", "❯ ", "───────", ST]), null, "E14 7칸 구분선은 가로줄이 아니다");
same(findInputBox([R, "❯ ", R]), null, "E15 화면이 3줄이면 아니다");

const theme = { red: "#f38ba8", brightMagenta: "#f5c2e7" };
same([paletteColor(1, theme), paletteColor(13, theme), paletteColor(2, theme)], ["#f38ba8", "#f5c2e7", null], "P1 0~15 = 테마 ANSI(없으면 null)");
same([paletteColor(16, theme), paletteColor(211, theme), paletteColor(231, theme)], ["#000000", "#ff87af", "#ffffff"], "P2 16~231 = 6단 큐브");
same([paletteColor(232, theme), paletteColor(255, theme)], ["#080808", "#eeeeee"], "P3 232~255 = 회색");

console.log(`\n#5820 입력칸 접기 판정: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
