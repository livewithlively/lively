// #6053 — **구성원별 CODEX_HOME 으로 옮기기 전의 codex 대화 가져오기** 사양 시험 (session-fork-copy.adoptHostCodexRollout).
//
// ── 무엇이 고장나 있었나(2026-12-21 원준님 실측) ─────────────────────────────────────────
// 여럿이 쓰는 컴퓨터가 세션을 구성원별 CODEX_HOME 으로 띄우게 된 뒤(#6355), 그 전에 만든 대화의 기록은 그 컴퓨터의 기본 codex 홈에만
//  남았다. 복원이 `codex resume <id>` 를 구성원 홈에서 띄우자 «No saved session found» 로 끝났다(셸만 남았다).
//
// ── 여기서 지키는 것(사양의 엣지 표 A 행) ───────────────────────────────────────────────
//  구성원 홈에 그 대화가 없고 기본 홈에 있으면 **복사**한다(원본은 그대로 · 날짜 칸과 이름도 그대로). 구성원 홈에 이미 있으면 건드리지 않는다.
//  보고 경로는 «이 대화의 이름이고 기본 홈 안» 일 때만 쓴다 — 밖을 가리키거나 다른 대화의 파일이면 그 파일은 가져오지 않는다.
//  가져올 것이 없으면(기본 홈에도 없음 · 빈 기록 · 두 홈이 같은 폴더 · 대화 id 없음) 아무것도 만들지 않는다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adoptHostCodexRollout } from "./session-fork-copy.js";

const CONV = "01a25f98-7dca-7630-ab59-9f67ae76b35a";
const OTHER = "01a29675-86e6-7c40-a81d-4b55e8ae9f52";
const NAME = `rollout-2026-12-10T19-55-58-${CONV}.jsonl`;
const BODY = '{"type":"session_meta","payload":{"id":"' + CONV + '"}}\n{"type":"event_msg","payload":{"message":"안녕"}}\n';

const roots: string[] = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

function homes() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lively-codex-adopt-"));
  roots.push(root);
  const host = path.join(root, "home", ".codex");
  const member = path.join(root, "home", ".lively", "profiles", "shared-ai", "k", "codex");
  fs.mkdirSync(host, { recursive: true });
  fs.mkdirSync(member, { recursive: true });
  const put = (codexHome: string, day: string, name: string, body: string): string => {
    const dir = path.join(codexHome, "sessions", ...day.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, body);
    return file;
  };
  /** 그 홈의 sessions 아래 모든 파일(상대 경로, 슬래시) — 임시 파일이 남았는지도 여기서 드러난다. */
  const tree = (codexHome: string): string[] => {
    const base = path.join(codexHome, "sessions");
    const out: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else out.push(path.relative(base, p).split(path.sep).join("/"));
      }
    };
    walk(base);
    return out.sort();
  };
  return { root, host, member, put, tree };
}

test("A1 구성원 홈에 없고 기본 홈에 있으면(보고 경로) 복사한다 — 같은 날짜 칸 · 같은 이름 · 같은 내용, 원본은 그대로", async () => {
  const h = homes();
  const src = h.put(h.host, "2026/12/10", NAME, BODY);
  const r = await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: src });
  assert.equal(r, "adopted");
  assert.deepEqual(h.tree(h.member), [`2026/12/10/${NAME}`], "구성원 홈에 그 파일 하나만(임시 파일 없이)");
  assert.equal(fs.readFileSync(path.join(h.member, "sessions", "2026", "12", "10", NAME), "utf8"), BODY);
  assert.equal(fs.readFileSync(src, "utf8"), BODY, "원본이 바뀌었다");
  assert.deepEqual(h.tree(h.host), [`2026/12/10/${NAME}`], "원본이 옮겨졌거나 기본 홈에 다른 파일이 생겼다");
  // 한 번 더 부르면 이미 있다
  assert.equal(await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: src }), "present");
  assert.deepEqual(h.tree(h.member), [`2026/12/10/${NAME}`]);
});

test("A2 구성원 홈에 그 대화가 이미 있으면 건드리지 않는다 — 날짜 칸이 달라도", async () => {
  const h = homes();
  const src = h.put(h.host, "2026/12/10", NAME, BODY);
  const mine = h.put(h.member, "2026/12/21", NAME, BODY + '{"type":"event_msg","payload":{"message":"이어서"}}\n');
  const before = fs.readFileSync(mine, "utf8");
  const r = await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: src });
  assert.equal(r, "present");
  assert.equal(fs.readFileSync(mine, "utf8"), before, "구성원 홈의 기록이 바뀌었다");
  assert.deepEqual(h.tree(h.member), [`2026/12/21/${NAME}`], "같은 대화의 기록이 둘이 됐다");
});

test("A3 보고 경로가 없으면(빈 글 · null · 생략) 기본 홈에서 대화 id 로 찾아 복사한다", async () => {
  for (const reported of ["", null, undefined]) {
    const h = homes();
    h.put(h.host, "2026/12/10", NAME, BODY);
    h.put(h.host, "2026/12/11", `rollout-2026-12-11T09-00-00-${OTHER}.jsonl`, "다른 대화\n");
    const r = await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported });
    assert.equal(r, "adopted", String(reported));
    assert.deepEqual(h.tree(h.member), [`2026/12/10/${NAME}`], `${String(reported)}: 그 대화만 가져온다`);
  }
});

test("A4 보고 경로가 기본 홈 밖이면 그 파일은 가져오지 않는다", async () => {
  const h = homes();
  const outside = path.join(h.root, "elsewhere", "sessions", "2026", "12", "10");
  fs.mkdirSync(outside, { recursive: true });
  const stray = path.join(outside, NAME);
  fs.writeFileSync(stray, "남의 자리의 같은 이름\n");
  const r = await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: stray });
  assert.equal(r, "none");
  assert.deepEqual(h.tree(h.member), [], "기본 홈 밖의 파일이 구성원 홈으로 들어왔다");
  // `..` 로 밖을 가리켜도 같다
  const sneaky = path.join(h.host, "sessions", "..", "..", "..", "elsewhere", "sessions", "2026", "12", "10", NAME);
  assert.equal(await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: sneaky }), "none");
  assert.deepEqual(h.tree(h.member), []);
});

test("A5 보고 경로가 다른 대화의 파일이면 그 파일은 가져오지 않는다", async () => {
  const h = homes();
  const other = h.put(h.host, "2026/12/11", `rollout-2026-12-11T09-00-00-${OTHER}.jsonl`, "다른 대화\n");
  const r = await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: other });
  assert.equal(r, "none");
  assert.deepEqual(h.tree(h.member), [], "다른 대화의 기록이 이 대화의 이름으로 들어왔다");
});

test("A6 기본 홈에도 없으면 아무것도 만들지 않는다 — sessions 폴더가 아예 없어도", async () => {
  const h = homes();
  assert.equal(await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: "" }), "none");
  assert.deepEqual(h.tree(h.member), []);
  h.put(h.host, "2026/12/11", `rollout-2026-12-11T09-00-00-${OTHER}.jsonl`, "다른 대화\n");
  assert.equal(await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: "" }), "none");
  assert.deepEqual(h.tree(h.member), []);
});

test("A7 기본 홈과 구성원 홈이 같은 폴더면 아무것도 하지 않는다", async () => {
  const h = homes();
  const src = h.put(h.host, "2026/12/10", NAME, BODY);
  assert.equal(await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.host, convId: CONV, reported: src }), "none");
  assert.equal(await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: path.join(h.host, "."), convId: CONV, reported: src }), "none");
  assert.deepEqual(h.tree(h.host), [`2026/12/10/${NAME}`]);
});

test("A8 원본이 0바이트면 가져올 대화가 없다", async () => {
  const h = homes();
  const src = h.put(h.host, "2026/12/10", NAME, "");
  assert.equal(await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: src }), "none");
  assert.deepEqual(h.tree(h.member), [], "빈 기록이 구성원 홈에 생겼다");
});

test("A9 보고 경로의 파일이 사라졌어도 기본 홈의 다른 날짜 칸에 있으면 찾아 복사한다", async () => {
  const h = homes();
  h.put(h.host, "2026/12/12", NAME, BODY);
  const gone = path.join(h.host, "sessions", "2026", "12", "10", NAME);
  const r = await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: gone });
  assert.equal(r, "adopted");
  assert.deepEqual(h.tree(h.member), [`2026/12/12/${NAME}`]);
});

test("A10 대화 id 가 비면 아무것도 하지 않는다", async () => {
  const h = homes();
  const src = h.put(h.host, "2026/12/10", NAME, BODY);
  assert.equal(await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: "", reported: src }), "none");
  assert.deepEqual(h.tree(h.member), []);
});

test("A11 쓰는 중이던 반쪽 마지막 줄은 빼고 가져온다 — 온전한 줄까지만", async () => {
  const h = homes();
  const src = h.put(h.host, "2026/12/10", NAME, BODY + '{"type":"event_msg","payl');
  assert.equal(await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: src }), "adopted");
  assert.equal(fs.readFileSync(path.join(h.member, "sessions", "2026", "12", "10", NAME), "utf8"), BODY);
});

test("A12 가져온 기록은 그 사람만 읽는다(0600) — POSIX", { skip: process.platform === "win32" }, async () => {
  const h = homes();
  const src = h.put(h.host, "2026/12/10", NAME, BODY);
  await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported: src });
  const mode = fs.statSync(path.join(h.member, "sessions", "2026", "12", "10", NAME)).mode & 0o777;
  assert.equal(mode, 0o600);
});

test("A13 기본 홈 안의 링크가 밖의 파일을 가리키면 가져오지 않는다 — POSIX", { skip: process.platform === "win32" }, async () => {
  const h = homes();
  const outside = path.join(h.root, "secret.jsonl");
  fs.writeFileSync(outside, "밖의 파일\n");
  const dir = path.join(h.host, "sessions", "2026", "12", "10");
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(outside, path.join(dir, NAME));
  for (const reported of ["", path.join(dir, NAME)]) {
    const r = await adoptHostCodexRollout({ hostCodexHome: h.host, codexHome: h.member, convId: CONV, reported }).catch(() => "threw");
    assert.notEqual(r, "adopted", `보고 경로 ${JSON.stringify(reported)}`);
    assert.deepEqual(h.tree(h.member), [], "링크가 가리킨 밖의 파일이 구성원 홈으로 들어왔다");
  }
});
