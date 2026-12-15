// 하루 한 번 도는 데스크톱 앱 e2e 의 결과 알림(report.mjs · .github/workflows/desktop-e2e-report.yml) — 사양 시험 (#6252).
//
// 사양(상민 2026-12-15 «매일 도는 시험 실패하면 어떻게 알 수 있음»): 그날 시험이 실패했거나 끝까지 돌지 못했으면 받는 사람이
//  알게 된다(배정된 이슈 — 깃허브가 메일 · 앱으로 알린다). 기계를 못 받아 취소된 판은 세 번째 시도까지 다시 돌린 뒤에야 알린다.
//  통과하면 열린 이슈를 닫는다. 어떤 결과도 조용히 지나가지 않는다.
//
// 엣지 표 — 행마다 아래 시나리오 하나 이상:
//  | 결과        | 시도 | 열린 이슈          | 기대
//  | success     | 1    | 없음               | 아무것도 쓰지 않는다
//  | success     | 1    | #41                | #41 에 «다시 통과» 댓글 → 닫기
//  | failure     | 1    | 없음               | 이슈를 만들며 받는 사람에게 배정
//  | failure     | 1    | #41                | #41 에 댓글 + 다시 배정(새 이슈 없음)
//  | cancelled   | 1    | -                  | 취소된 잡 다시 돌리기(이슈 없음)
//  | cancelled   | 2    | -                  | 다시 돌리기(경계: MAX-1)
//  | cancelled   | 3    | 없음               | «끝까지 돌지 못했다» 로 알림(경계: MAX)
//  | timed_out · startup_failure · 빈 값 | 1 | 없음 | 실패로 알림(조용히 지나가지 않는다)
//  | failure     | 1    | 제목이 비슷한 다른 이슈만 | 없음으로 본다 → 새로 만든다
//  | failure     | 1    | 목록 출력이 깨짐    | 없음으로 본다 → 새로 만든다(죽지 않는다)
//  | 실행 이름 «[알림 시험] …» | - | - | 알림 글이 시험이라고 밝힌다
//  | (새로 둔 값) ASSIGNEE 가 비었다 | - | - | 아무것도 부르지 않고 exit 2
//  배선: 두 워크플로의 이름 · 받는 사람 · 환경 변수 이름이 스크립트와 맞는다(실행 단위 시험이 그 이름 그대로 돌린다).
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { report, TITLE, MAX_ATTEMPTS, ALERT_TEST_MARK } from "./report.mjs";
import { closedPath, writeStubBin } from "../../kit/testlib/os-sandbox.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
let n = 0;
const ok = (name) => { n++; console.log(`ok  ${name}`); };

const fakeGh = (list = []) => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === "issue" && args[1] === "list") return typeof list === "string" ? list : JSON.stringify(list);
    return "";
  };
  return { gh, calls, writes: () => calls.filter((a) => !(a[0] === "issue" && a[1] === "list")) };
};
const RUN = { attempt: 1, runId: "777", runUrl: "https://github.com/o/r/actions/runs/777", assignee: "who-gets-it", displayTitle: "desktop-e2e" };
const OPEN = [{ number: 41, title: TITLE }];
const argOf = (call, flag) => call[call.indexOf(flag) + 1];

// ── 통과 ──
{
  const f = fakeGh([]);
  assert.equal(report({ ...RUN, conclusion: "success" }, f.gh), "ok");
  assert.deepEqual(f.writes(), [], "열린 이슈가 없으면 아무것도 쓰지 않는다");
  ok("S1 통과 · 열린 이슈 없음 → 아무것도 쓰지 않는다");
}
{
  const f = fakeGh(OPEN);
  assert.equal(report({ ...RUN, conclusion: "success" }, f.gh), "close:41");
  const w = f.writes();
  assert.equal(w.length, 2, JSON.stringify(w));
  assert.deepEqual(w[0].slice(0, 3), ["issue", "comment", "41"]);
  assert.match(argOf(w[0], "--body"), /다시 통과/);
  assert.ok(argOf(w[0], "--body").includes(RUN.runUrl), "댓글에 그 실행 주소");
  assert.deepEqual(w[1], ["issue", "close", "41"]);
  ok("S2 통과 · 열린 이슈 #41 → «다시 통과» 댓글 뒤 닫는다");
}

// ── 실패 ──
{
  const f = fakeGh([]);
  assert.equal(report({ ...RUN, conclusion: "failure" }, f.gh), "create");
  const w = f.writes();
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.deepEqual(w[0].slice(0, 2), ["issue", "create"]);
  assert.equal(argOf(w[0], "--title"), TITLE);
  assert.equal(argOf(w[0], "--assignee"), "who-gets-it", "받는 사람에게 배정해야 깃허브가 그 사람에게 알린다");
  assert.ok(argOf(w[0], "--body").includes(RUN.runUrl));
  assert.match(argOf(w[0], "--body"), /실패했습니다\(failure\)/);
  ok("F1 실패 · 열린 이슈 없음 → 이슈를 만들어 받는 사람에게 배정한다");
}
{
  const f = fakeGh(OPEN);
  assert.equal(report({ ...RUN, conclusion: "failure" }, f.gh), "comment:41");
  const w = f.writes();
  assert.equal(w.length, 2, JSON.stringify(w));
  assert.deepEqual(w[0].slice(0, 3), ["issue", "comment", "41"]);
  assert.ok(argOf(w[0], "--body").includes(RUN.runUrl));
  assert.deepEqual(w[1], ["issue", "edit", "41", "--add-assignee", "who-gets-it"]);
  assert.ok(!w.some((c) => c[1] === "create"), "새 이슈를 만들지 않는다");
  ok("F2 실패 · 열린 이슈 #41 → 댓글 + 다시 배정(새 이슈 없음)");
}

// ── 취소(기계를 못 받음) — 다시 돌리기 · 경계 ──
for (const attempt of [1, MAX_ATTEMPTS - 1]) {
  const f = fakeGh(OPEN);
  assert.equal(report({ ...RUN, conclusion: "cancelled", attempt }, f.gh), "rerun");
  assert.deepEqual(f.writes(), [["run", "rerun", "777", "--failed"]], `시도 ${attempt}`);
  ok(`C${attempt} 취소 · 시도 ${attempt} → 취소된 잡만 다시 돌린다(이슈는 건드리지 않는다)`);
}
{
  const f = fakeGh([]);
  assert.equal(report({ ...RUN, conclusion: "cancelled", attempt: MAX_ATTEMPTS }, f.gh), "create");
  const w = f.writes();
  assert.ok(!w.some((c) => c[0] === "run"), "더 다시 돌리지 않는다");
  assert.equal(argOf(w[0], "--assignee"), "who-gets-it");
  assert.match(argOf(w[0], "--body"), new RegExp(`${MAX_ATTEMPTS}번 돌려도 끝까지 돌지 못했습니다`));
  ok(`C${MAX_ATTEMPTS} 취소 · 시도 ${MAX_ATTEMPTS}(경계) → «끝까지 돌지 못했다» 로 알린다`);
}

// ── 그 밖의 결과는 실패로(조용히 지나가지 않는다) ──
for (const conclusion of ["timed_out", "startup_failure", ""]) {
  const f = fakeGh([]);
  assert.equal(report({ ...RUN, conclusion }, f.gh), "create", conclusion || "(빈 값)");
  assert.match(argOf(f.writes()[0], "--body"), new RegExp(`실패했습니다\\(${conclusion || "결과 없음"}\\)`));
  ok(`X «${conclusion || "빈 값"}» → 실패로 알린다`);
}

// ── 열린 이슈 찾기의 가장자리 ──
{
  const f = fakeGh([{ number: 9, title: `${TITLE} — 옛 논의` }, { number: 10, title: "데스크톱 앱 e2e" }]);
  assert.equal(report({ ...RUN, conclusion: "failure" }, f.gh), "create");
  ok("E1 제목이 비슷한 다른 이슈만 있으면 없음으로 본다 → 새로 만든다");
}
for (const garbage of ["", "not json", "{}"]) {
  const f = fakeGh(garbage);
  assert.equal(report({ ...RUN, conclusion: "failure" }, f.gh), "create", JSON.stringify(garbage));
  ok(`E2 목록 출력이 ${JSON.stringify(garbage)} → 없음으로 본다(죽지 않는다)`);
}

// ── 알림 길 시험(수동 실행 · 실행 이름 «[알림 시험] …») ──
{
  const f = fakeGh([]);
  report({ ...RUN, conclusion: "failure", displayTitle: `${ALERT_TEST_MARK} desktop-e2e` }, f.gh);
  assert.ok(argOf(f.writes()[0], "--body").startsWith(ALERT_TEST_MARK), "알림 글이 시험이라고 밝힌다");
  const g = fakeGh(OPEN);
  report({ ...RUN, conclusion: "success", displayTitle: `${ALERT_TEST_MARK} desktop-e2e` }, g.gh);
  assert.ok(argOf(g.writes()[0], "--body").startsWith(ALERT_TEST_MARK));
  const h = fakeGh([]);
  report({ ...RUN, conclusion: "failure" }, h.gh);
  assert.ok(!argOf(h.writes()[0], "--body").includes(ALERT_TEST_MARK), "하루 한 번 판의 글엔 시험 표시가 없다");
  ok("T1 «[알림 시험]» 실행의 알림 글은 시험이라고 밝힌다(하루 한 번 판엔 없다)");
}

// ── 배선 — 두 워크플로 ↔ 스크립트 ──
const e2eYml = readFileSync(join(ROOT, ".github", "workflows", "desktop-e2e.yml"), "utf8");
const repYml = readFileSync(join(ROOT, ".github", "workflows", "desktop-e2e-report.yml"), "utf8");
{
  const name = /^name:\s*(\S+)\s*$/m.exec(e2eYml)?.[1];
  const watched = /workflow_run:\s*\n\s*workflows:\s*\[([^\]]+)\]/.exec(repYml)?.[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, ""));
  assert.ok(name && watched && watched.includes(name), `알림 워크플로가 지켜보는 이름 ${JSON.stringify(watched)} ↔ e2e 워크플로 이름 ${name}`);
  assert.match(repYml, /types:\s*\[completed\]/);
  ok("W1 알림 워크플로가 e2e 워크플로의 그 이름을 지켜본다(이름이 갈리면 알림이 조용히 끊긴다)");
}
{
  assert.match(repYml, /^\s*actions:\s*write\b/m, "다시 돌리기 권한");
  assert.match(repYml, /^\s*issues:\s*write\b/m, "이슈 권한");
  assert.ok(!/^\s{2}report:/m.test(e2eYml) && !/issues:\s*write/.test(e2eYml), "e2e 워크플로 안에 알리는 잡이 또 있으면 이슈가 두 번 갱신된다");
  ok("W2 알림 권한(다시 돌리기 · 이슈)은 알림 워크플로에만 — e2e 실행 안의 옛 report 잡은 없다");
}
{
  const runName = /^run-name:\s*(.+)$/m.exec(e2eYml)?.[1] || "";
  assert.ok(runName.includes(`'${ALERT_TEST_MARK} `), `run-name 이 «${ALERT_TEST_MARK}» 를 붙인다: ${runName}`);
  assert.ok(repYml.includes(`startsWith(github.event.workflow_run.display_title, '${ALERT_TEST_MARK}')`), "알림 워크플로가 같은 표시로 시험 실행을 고른다");
  assert.ok(repYml.includes("github.event.workflow_run.event == 'schedule'"), "하루 한 번 판을 고른다");
  ok("W3 알림 길 시험의 표시가 e2e run-name · 알림 워크플로 조건 · 스크립트에서 같다");
}

// ── 실행 단위 — 알림 워크플로가 주는 환경 변수 그대로 스크립트를 돌린다(가짜 gh) ──
//  ⚠ 진짜 gh 가 불리면 실제 저장소에 이슈가 생긴다 — 가짜를 PATH 맨 앞에 두고(닫힌 PATH), 토큰 · 저장소도 무효 값으로 둔다.
const box = mkdtempSync(join(tmpdir(), "e2e-report-"));
try {
  const bin = join(box, "bin"), log = join(box, "gh-argv.jsonl");
  writeStubBin(bin, "gh", [
    'import { appendFileSync } from "node:fs";',
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");`,
    'if (process.argv[2] === "issue" && process.argv[3] === "list") process.stdout.write("[]");',
  ].join("\n"));
  const step = repYml.slice(repYml.indexOf("- name: 알리기"));
  const envBlock = /\n(\s+)env:\n((?:\1\s+[A-Z_]+:.*\n?)+)/.exec(step)?.[2] || "";
  const yamlEnv = Object.fromEntries([...envBlock.matchAll(/^\s+([A-Z_]+):\s*(.*?)\s*(?:#.*)?$/gm)].map((m) => [m[1], m[2]]));
  const fill = { CONCLUSION: "failure", ATTEMPT: "1", RUN_ID: "4242", RUN_URL: "https://example.invalid/runs/4242", DISPLAY_TITLE: "desktop-e2e",
    GH_TOKEN: "invalid-token-for-test", GH_REPO: "example-invalid/no-such-repo" };
  const env = { PATH: closedPath(bin), SystemRoot: process.env.SystemRoot || "" };
  for (const [k, v] of Object.entries(yamlEnv)) env[k] = /^\$\{\{/.test(v) ? (fill[k] ?? "") : v;
  for (const k of ["CONCLUSION", "ATTEMPT", "RUN_ID", "RUN_URL", "DISPLAY_TITLE", "ASSIGNEE", "GH_TOKEN", "GH_REPO"]) {
    assert.ok(k in yamlEnv, `알림 워크플로가 ${k} 를 준다 — 실제 키: ${Object.keys(yamlEnv).join(",")}`);
  }
  assert.equal(env.GH_TOKEN, fill.GH_TOKEN, "시험에서 토큰은 무효 값이어야 한다");
  const script = join(HERE, "report.mjs");
  const r = spawnSync(process.execPath, [script], { env, encoding: "utf8", timeout: 30_000 });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  assert.equal(r.status, 0, `exit ${r.status} ${r.stderr}`);
  const create = calls.find((c) => c[0] === "issue" && c[1] === "create");
  assert.ok(create, `gh 호출: ${JSON.stringify(calls)}`);
  assert.equal(argOf(create, "--assignee"), yamlEnv.ASSIGNEE, "워크플로에 적힌 받는 사람에게 배정한다");
  assert.ok(argOf(create, "--body").includes(fill.RUN_URL));
  assert.match(r.stdout, /→ create/);
  ok(`P1 알림 워크플로의 환경 변수 그대로 → 가짜 gh 로 이슈를 만들어 «${yamlEnv.ASSIGNEE}» 에게 배정`);

  rmSync(log, { force: true });
  const r2 = spawnSync(process.execPath, [script], { env: { ...env, ASSIGNEE: "" }, encoding: "utf8", timeout: 30_000 });
  assert.equal(r2.status, 2, `exit ${r2.status}`);
  assert.ok(!existsSync(log), "받는 사람이 없으면 gh 를 하나도 부르지 않는다");
  ok("P2 받는 사람(ASSIGNEE)이 비면 아무것도 부르지 않고 exit 2");
} finally {
  rmSync(box, { recursive: true, force: true });
}

console.log(`ok  데스크톱 e2e 결과 알림 — ${n}건`);
