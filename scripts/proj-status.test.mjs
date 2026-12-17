// #6549 · #499 — 프로젝트·태스크 상태 값의 화면 쪽 규칙(web/lib/proj-status.ts). 순수 함수 + 배선 확인.
//  #499: 커스텀 상태 리스트에서 «할 일» 단계(Active 버킷의 첫 상태, 점선 빈 링으로 그린다)를 고르면 네이티브 status 가
//   in_progress 로 저장됐다. 원인은 커스텀 상태 → 네이티브 투영(projects/status.ts pjvNativeStatusOf)이 카테고리만 보고
//   Active 를 모두 in_progress 로 보낸 것이다. 고친 규칙: Done·Closed 는 done, Active 의 첫 상태는 todo, 그 뒤는 in_progress.
//
// 사양 · 엣지 표(입력 → 기대). 행마다 시험 하나.
//  | 행  | 입력                                                          | 기대                                             |
//  | P1  | 기본 3단계(todo·active·done) 의 각 상태                        | todo · in_progress · done                        |
//  | P2  | 커스텀 5단계(할 일·개발 중·검수·출시·닫힘)                      | 첫 Active 만 todo, 나머지 Active in_progress, Done·Closed done |
//  | P3  | Done 이 Active 보다 앞에 놓인 목록                              | 첫 «Active» 가 todo(목록 맨 앞이 아니라)          |
//  | P4  | frac 없이 넘어온 def + defs 목록                               | defs 안 자리로 판정                               |
//  | P5  | defs 없이 frac 만(pjvAssignFracs 를 거친 def)                  | frac 0 이 todo                                    |
//  | P6  | 옛 카테고리 todo(Active 로 흡수되는 값) · 카테고리 없음          | Active 로 본다                                    |
//  | P7  | statusBucket: active · in_progress · todo · done · 빈 값       | in_progress · in_progress · todo · done · todo    |
//  | P8  | frac 이 붙은 defs 를 거꾸로 넘김(보드 그룹 방향 뒤집기)          | frac 0 인 상태가 todo(목록 자리가 아니라)          |
//  | W1  | projects/status.ts 의 pjvNativeStatusOf                         | nativeStatusOfDef 에 맡긴다                       |
//  | W2  | pjvNativeStatusOf 를 부르는 자리                                 | 카테고리(.category)가 아니라 def 를 넘긴다        |
//  | W3  | 대시보드 상태 메뉴(dash/status.ts)의 커스텀 상태 저장             | 같은 규칙(nativeStatusOfDef)을 쓴다               |
//  | W4  | 태스크 상태 메타(pjvStatusMeta)                                  | 옛 active 를 진행 중으로 읽는다(statusBucket)      |
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "..");

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL  ${n} — ${why}`); };
const eq = (got, want, n) => { const a = JSON.stringify(got), b = JSON.stringify(want); a === b ? ok(n) : bad(n, `기대 ${b} · 실제 ${a}`); };
const read = (p) => { try { return readFileSync(path.join(root, p), "utf8"); } catch { return ""; } };
//  주석은 빼고 본다 — 머리말에 적힌 낱말이 배선 단언을 통과시키면 그 시험은 아무것도 안 잡는다.
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

let M = null;
try {
  const out = mkdtempSync(path.join(tmpdir(), "proj-status-"));
  execFileSync(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"),
    path.join(root, "web/lib/proj-status.ts"), "--rootDir", path.join(root, "web/lib"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck"], { stdio: "inherit" });
  M = await import(path.join(out, "proj-status.js"));
} catch (e) { bad("W0 web/lib/proj-status.ts 가 있고 컴파일된다", String(e && e.message).split("\n")[0]); }

if (M) {
  const { nativeStatusOfDef, statusBucket } = M;
  // pjvListStatusDefs 와 같은 모양(frac 포함) — 기본 3단계.
  const DEF = [
    { key: "todo", label: "할 일", category: "active", frac: 0 },
    { key: "active", label: "진행 중", category: "active", frac: 0.5 },
    { key: "done", label: "완료", category: "done" },
  ];
  eq(DEF.map((d) => nativeStatusOfDef(d, DEF)), ["todo", "in_progress", "done"], "P1 기본 3단계 → todo · in_progress · done");

  const CUSTOM = [
    { key: "plan", label: "할 일", category: "active", frac: 0 },
    { key: "dev", label: "개발 중", category: "active", frac: 1 / 3 },
    { key: "qa", label: "검수", category: "active", frac: 2 / 3 },
    { key: "ship", label: "출시", category: "done" },
    { key: "closed", label: "닫힘", category: "closed" },
  ];
  eq(CUSTOM.map((d) => nativeStatusOfDef(d, CUSTOM)), ["todo", "in_progress", "in_progress", "done", "done"], "P2 커스텀 5단계 — 첫 Active 만 todo");

  const DONE_FIRST = [
    { key: "fin", label: "끝", category: "done" },
    { key: "open", label: "열림", category: "active" },
    { key: "work", label: "작업", category: "active" },
  ];
  eq(DONE_FIRST.map((d) => nativeStatusOfDef(d, DONE_FIRST)), ["done", "todo", "in_progress"], "P3 Done 이 앞에 있어도 첫 Active 가 todo");

  const NOFRAC = CUSTOM.map(({ frac, ...d }) => d);
  eq(NOFRAC.map((d) => nativeStatusOfDef(d, NOFRAC)), ["todo", "in_progress", "in_progress", "done", "done"], "P4 frac 없는 def 는 defs 안 자리로 판정");

  eq(CUSTOM.map((d) => nativeStatusOfDef(d)), ["todo", "in_progress", "in_progress", "done", "done"], "P5 defs 없이도 frac 0 이 todo");

  const LEGACY = [{ key: "a", category: "todo" }, { key: "b" }, { key: "c", category: "done" }];
  eq(LEGACY.map((d) => nativeStatusOfDef(d, LEGACY)), ["todo", "in_progress", "done"], "P6 옛 카테고리 todo · 카테고리 없음은 Active 로 본다");

  eq(["active", "in_progress", "todo", "done", ""].map((x) => statusBucket(x)), ["in_progress", "in_progress", "todo", "done", "todo"], "P7 statusBucket — 옛 active 는 진행 중");

  const REVERSED = CUSTOM.slice().reverse();   // 보드가 그룹 방향을 뒤집어 칸 순서를 거꾸로 넘기는 경우(board.ts groupDir -1)
  eq(REVERSED.map((d) => nativeStatusOfDef(d, REVERSED)), ["done", "done", "in_progress", "in_progress", "todo"], "P8 칸 순서를 뒤집어 넘겨도 frac 0 인 «할 일» 단계가 todo");
}

// ── 배선 ──
const STATUS = code(read("web/projects/status.ts"));
const fnBody = (src, name) => { const m = src.match(new RegExp(`function ${name}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`)); return m ? m[1] : ""; };
/nativeStatusOfDef\(/.test(fnBody(STATUS, "pjvNativeStatusOf")) && /from '\.\.\/lib\/proj-status\.js'/.test(STATUS)
  ? ok("W1 pjvNativeStatusOf 가 nativeStatusOfDef 에 맡긴다")
  : bad("W1 pjvNativeStatusOf 가 nativeStatusOfDef 에 맡긴다", fnBody(STATUS, "pjvNativeStatusOf").trim() || "함수 없음");

const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = path.join(dir, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : []; });
const byCategory = walk(path.join(root, "web")).flatMap((f) => [...code(readFileSync(f, "utf8")).matchAll(/pjvNativeStatusOf\(([^()]*)\)/g)]
  .filter((m) => /\.category\s*$/.test(m[1])).map((m) => `${path.relative(root, f)}: ${m[0]}`));
byCategory.length === 0 ? ok("W2 pjvNativeStatusOf 를 부르는 자리가 카테고리가 아니라 def 를 넘긴다") : bad("W2 pjvNativeStatusOf 에 카테고리를 넘기는 자리", byCategory.join(" | "));

const DASH = code(read("web/dash/status.ts"));
/nativeStatusOfDef\(/.test(DASH) && !/category === 'closed'\) \? 'done' : 'in_progress'/.test(DASH)
  ? ok("W3 대시보드 상태 메뉴도 같은 규칙(nativeStatusOfDef)")
  : bad("W3 대시보드 상태 메뉴도 같은 규칙(nativeStatusOfDef)", "dash/status.ts 가 Active 를 모두 in_progress 로 보낸다");

/statusBucket\(/.test(fnBody(STATUS, "pjvStatusMeta"))
  ? ok("W4 태스크 상태 메타가 옛 active 를 진행 중으로 읽는다")
  : bad("W4 태스크 상태 메타가 옛 active 를 진행 중으로 읽는다", fnBody(STATUS, "pjvStatusMeta").trim());

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
