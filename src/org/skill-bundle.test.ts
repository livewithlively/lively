// 직접 받은 스킬의 검사와 나누기(#7117). 실행: node scripts/run-tests.mjs skill-bundle
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseSkillFiles, skillDescription, skillHash, skillText, splitSkill } from "./skill-bundle.js";

const b64 = (t: string | Buffer) => Buffer.from(t as string).toString("base64");
const md = (head: string, body = "본문") => ({ path: "SKILL.md", data: b64(`---\n${head}\n---\n\n${body}\n`) });
const code = (fn: () => unknown): unknown => { try { fn(); return "ok"; } catch (e) { const x = e as { status?: number; body?: { code?: string } }; return x.body?.code ?? x.status; } };
const withFile = (p: unknown, t: string | Buffer = "x") => code(() => parseSkillFiles([md("name: a"), { path: p, data: b64(t) }]));

// 경로 — 폴더 밖 · 운영체제가 받지 않는 이름은 거절, 보통 이름은 통과
for (const p of ["../a", "a/../../b", "/etc/passwd", "a//b", "a\\b", "C:/x", "a/./b", "", "con.md", "a/nul", "x.", "y ", "a\u0000b", 3]) assert.equal(withFile(p), "skill_path", JSON.stringify(p));
for (const p of ["a.md", "agents/openai.yaml", "한글 이름.md", ".hidden", "console.md", "a/b/c/d.txt", ".env.example"]) assert.equal(withFile(p), "ok", p);
assert.equal(withFile("skill.MD"), "skill_path");   // 대소문자만 다른 두 파일
for (const p of [".env", ".env.local", "k/id_rsa", "cert.PEM"]) assert.equal(withFile(p), "secret_in_content", p);
assert.equal(withFile("a.sh", "T=gh" + "p_" + "a".repeat(30)), "secret_in_content");
// 한도 — 정확히 한도까지는 저장
const room = 2_000_000 - Buffer.from(md("name: a").data, "base64").length;
assert.equal(withFile("b.bin", Buffer.alloc(room)), "ok");
assert.equal(withFile("b.bin", Buffer.alloc(room + 1)), "skill_large");
const many = (n: number) => code(() => parseSkillFiles([md("name: a"), ...Array.from({ length: n - 1 }, (_, i) => ({ path: `f${i}`, data: "" }))]));
assert.deepEqual([many(200), many(201)], ["ok", "skill_large"]);
assert.equal(code(() => parseSkillFiles([{ path: "a.md", data: "" }])), 400);
assert.equal(code(() => parseSkillFiles([])), 400);
assert.equal(code(() => parseSkillFiles([md("name: a"), { path: "a", data: "한글" }])), 400);

// 설명
const d = (head: string) => skillDescription([md(head)]);
assert.equal(d("name: a\ndescription: 짧은 설명: 둘"), "짧은 설명: 둘");
assert.equal(d('description: "따옴표 \\"안\\" 글"'), '따옴표 "안" 글');
assert.equal(d("description: 'it''s'"), "it's");
assert.equal(d("description: >-\n  첫 줄\n  둘째 줄\nlicense: MIT"), "첫 줄 둘째 줄");
assert.equal(d("description: 첫 줄\n  이어짐\nname: a"), "첫 줄 이어짐");
assert.equal(d("name: a"), "");
assert.equal(skillDescription([{ path: "SKILL.md", data: b64("# 머리 없음") }]), "");

// 팀 스킬로 나누기 — 이름과 설명은 칸이 갖고, 안쪽 줄은 옮기지 않는다
const s = splitSkill(parseSkillFiles([md("name: a\ndescription: 설명\nlicense: MIT\nallowed-tools: [Read, \"Grep\"]\nuser-invocable: false\nmetadata:\n  version: 2"), { path: "b.md", data: b64("B") }]));
assert.deepEqual({ ...s, files: s.files.map((f) => f.path) }, { description: "설명", frontmatter: { license: "MIT", "allowed-tools": ["Read", "Grep"], "user-invocable": false }, body: "본문\n", files: ["b.md"] });
const heads = (h: string) => splitSkill(parseSkillFiles([md(h)])).frontmatter;
assert.deepEqual(heads("name: a\ndescription: d\nallowed-tools:\n  - Read\n  - \"Bash(git:*)\"\nwhen_to_use: |\n  첫 줄\n  둘째 줄\nmodel: opus"), { "allowed-tools": ["Read", "Bash(git:*)"], when_to_use: "첫 줄 둘째 줄", model: "opus" });
assert.throws(() => heads("name: a\ndescription: d\nhooks:\n  PreToolUse:\n    - matcher: Bash"), /hooks/);
assert.equal(skillText({ path: "a", data: b64(Buffer.from([0, 1])) }), null);

// 지문은 구성원 컴퓨터가 계산한 것과 같아야 한다 — 다르면 고치지 않은 스킬도 달라 보인다
const dir = mkdtempSync(path.join(tmpdir(), "skill-hash-"));
try {
  mkdirSync(path.join(dir, "agents"));
  const files: Array<[string, string]> = [["SKILL.md", "---\nname: a\n---\n본문"], ["agents/z.yaml", "a: 1"], ["Z.md", "z"], ["가나.md", "한글"]];
  for (const [p, t] of files) writeFileSync(path.join(dir, p), t);
  writeFileSync(path.join(dir, ".DS_Store"), "x");
  const kit = await import(new URL("../../kit/hooks/my-skills.mjs", import.meta.url).href) as { readSkill(d: string): { hash: string; files: Array<{ path: string }> } };
  const local = kit.readSkill(dir), server = parseSkillFiles(files.map(([p, t]) => ({ path: p, data: b64(t) })));
  assert.equal(local.hash, skillHash(server));
  assert.deepEqual(local.files.map((f) => f.path), server.map((f) => f.path));
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log("ok  skill-bundle");
