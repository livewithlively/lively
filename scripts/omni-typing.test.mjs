// 통합검색(⌘K)이 치는 동안 언제 무엇으로 묻는가(web/lib/omni-typing.ts).
//  한글 입력기는 낱자마다 input 을 내고, 조합 중인 글자는 완성 음절이어도 아직 친 글이 아니다.
//
//  | #  | 입력                                               | 기대                                  |
//  |----|----------------------------------------------------|---------------------------------------|
//  | T1 | 조합 중 «주택ㄷ» · «주택ㅏ» · «ㄷ» · «주택 ㄷ» · «ㅈㅌ» | 주택 · 주택 · (빈 글) · 주택 · ㅈ        |
//  | T2 | 조합 끝 «ㅋㅋ» · 조합 중 «주택다» · 앞뒤 공백 · NFD 글  | ㅋㅋ · 주택다 · 다듬음 · 그대로           |
//  | T3 | 기다림: 보통 여러 글자 · 조합 중 · 한 글자(보통·조합)  | 160 · 350 · 700 · 700                  |
//  | T4 | 뜻 검색: 한 글자 · 두 글자 · 빈 글 · 이모지 한 개       | false · true · false · false          |
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const SRC = process.env.OMNI_TYPING_SRC || path.join(root, "web/lib/omni-typing.ts");
const out = mkdtempSync(path.join(tmpdir(), "omni-typing-"));
execFileSync(
  path.join(root, "node_modules/typescript/bin/tsc"),
  [SRC, "--rootDir", path.dirname(SRC), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck"],
  { stdio: "inherit" },
);
const M = await import(path.join(out, path.basename(SRC).replace(/\.ts$/, ".js")));

let pass = 0, fail = 0;
const eq = (got, want, n) => {
  if (Object.is(got, want)) { pass++; console.log(`ok  ${n}`); }
  else { fail++; console.error(`FAIL  ${n} — 기대 ${JSON.stringify(want)} · 실제 ${JSON.stringify(got)}`); }
};

eq(M.typedQuery("주택ㄷ", true), "주택", "T1 조합 중 끝 자음은 뺀다");
eq(M.typedQuery("주택ㅏ", true), "주택", "T1 조합 중 끝 모음은 뺀다");
eq(M.typedQuery("ㄷ", true), "", "T1 조합 중 낱자뿐이면 빈 글");
eq(M.typedQuery("주택 ㄷ", true), "주택", "T1 낱자를 뺀 뒤 공백도 다듬는다");
eq(M.typedQuery("ㅈㅌ", true), "ㅈ", "T1 조합 중인 마지막 낱자 하나만 뺀다(초성 검색의 앞 낱자는 확정된 글)");
eq(M.typedQuery("주택".normalize("NFD"), true), "주택".normalize("NFD"), "T2 NFD 로 붙여 넣은 완성 글자는 낱자로 보지 않는다");
eq(M.typedQuery("ㅋㅋ", false), "ㅋㅋ", "T2 조합이 끝난 낱자는 검색어다");
eq(M.typedQuery("주택다", true), "주택다", "T2 완성 음절은 빼지 않는다(기다림으로 거른다)");
eq(M.typedQuery("  주택  ", false), "주택", "T2 앞뒤 공백을 다듬는다");

eq(M.searchDelay("주택", false), 160, "T3 보통 입력");
eq(M.searchDelay("주택", true), 350, "T3 조합 중이면 낱자 사이보다 길게");
eq(M.searchDelay("a", false), 700, "T3 한 글자는 오래 멈췄을 때만");
eq(M.searchDelay("주", true), 700, "T3 조합 중 한 글자도 700");
eq(M.searchDelay("😀", false), 700, "T3 이모지 한 개는 한 글자(서로게이트 쌍을 둘로 세지 않는다)");

eq(M.wantsSimilar("주"), false, "T4 한 글자는 뜻 검색 안 함");
eq(M.wantsSimilar("주택"), true, "T4 두 글자부터 뜻 검색");
eq(M.wantsSimilar(""), false, "T4 빈 글");
eq(M.wantsSimilar("😀"), false, "T4 이모지 한 개");

console.log(`\n${pass} pass · ${fail} fail`);
if (fail) process.exit(1);
