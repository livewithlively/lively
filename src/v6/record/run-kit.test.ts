// 컴퓨터를 쓰는 실행에 까는 서브에이전트 · 커맨드 · 훅의 파일(#6666) — DB 없음. 배정이 맞게 갈리는지는 run-setup.pg-test 가 잰다.
//  이게 틀리면: 위험을 막으려고 배정한 훅이 엉뚱한 도구에 붙거나 아예 돌지 않는데 막힌 줄 안다. 또는 서브에이전트의 머리글로 모델이나 권한 방식이 바뀐다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   K1  도구에 붙는 훅 → 본문 파일 하나 · 하네스 설정에 그 자리 · 도구 이름을 «들어 있으면» 으로 가른다(사람의 러너와 같다) · 매처가 없으면 모든 도구
//   K2  깨진 매처 → 싣지 않는다(모든 도구에 붙이지 않는다)
//   K3  시간 — 사람의 러너와 같은 자(1~120초 · 0 이나 음수면 기본)
//   K4  서브에이전트 · 커맨드 → 이름 · 설명 · 도구만 머리글에 · 모델 · 권한 방식 · 훅은 넘기지 않는다 · 줄바꿈이 든 설명이 머리글을 깨지 않는다
//   K7  서브에이전트에 적은 도구를 하나도 읽지 못했다(괄호가 든 이름뿐 · 빈 목록) → 싣지 않는다. 그대로 실으면 모든 도구를 갖는다 · 적지 않았거나 * 면 본 실행과 같다
//   K5  실리지 않는 것(까닭이 있는 것) · 스킬 · 시작 문구 · 파일 이름이 될 수 없는 id → 파일이 없다
//   K6  실을 훅이 없으면 설정은 null
//   K8  훅을 부르지 못하는 AI 도구(코덱스 #6818) → 모두의 기본값으로 온 훅은 빠지고 이름이 남는다 · 그 훅과 함께 돌아야 하는 스킬도 빠진다 · 꼭 돌아야 하는 훅은 남는다(판을 세우는 쪽이 멈춘다) · 그 밖은 그대로
import assert from "node:assert/strict";
import test from "node:test";
import { hookCommand } from "./run-hook-call.js";
import { kitOf, subagentTools } from "./run-kit.js";
import { withoutDefaultHooks, type RunAsset } from "./run-assets.js";

const hook = (id: string, o: Record<string, unknown> = {}, more: Partial<RunAsset> = {}): RunAsset => ({ kind: "hook", id, version: "1", label: id, body: "", description: "", notCarried: null, source: { hook: { id, harness: "all", event: "PreToolUse", matcher: "Bash", source_code: `// ${id}`, timeout_sec: 15, ...o } as never }, ...more });
const asset = (kind: "subagent" | "command" | "skill", id: string, o: Record<string, unknown> = {}, more: Partial<RunAsset> = {}): RunAsset => ({ kind, id, version: "1", label: id, body: "본문", description: "설명", notCarried: null, source: { asset: { id, kind, label: null, description: "언제 쓰나", body: "# 본문\n한다.", frontmatter: {}, ...o } as never }, ...more });
const entries = (a: RunAsset[], event = "PreToolUse"): Array<{ matcher?: string; hooks: Array<{ command: string; timeout: number }> }> => ((kitOf(a).hooks ?? {})[event] ?? []) as never;

test("★ K1 도구에 붙는 훅 — 사람의 러너와 같은 도구에 붙는다", () => {
  const k = kitOf([hook("guard-shell"), hook("all-tools", { matcher: null }), hook("after-edit", { event: "PostToolUse", matcher: "Edit|Write" })]);
  assert.deepEqual(k.files.map((f) => f.path), ["hooks/guard-shell.mjs", "hooks/all-tools.mjs", "hooks/after-edit.mjs", "hooks/_call.mjs"]); assert.equal(k.files[0]!.text, "// guard-shell");
  const [a, b] = entries([hook("guard-shell"), hook("all-tools", { matcher: null })]);
  assert.equal(a!.hooks[0]!.command, hookCommand("guard-shell", 15)); assert.equal(b!.matcher, undefined);
  const hits = (m: string, tool: string): boolean => new RegExp(`^(?:${m})$`).test(tool);   // 하네스는 이름 전체로 가른다
  assert.ok(hits(a!.matcher!, "Bash") && hits(a!.matcher!, "BashOutput") && !hits(a!.matcher!, "Read"));
  const post = entries([hook("after-edit", { event: "PostToolUse", matcher: "Edit|Write" })], "PostToolUse")[0]!.matcher!;
  assert.ok(hits(post, "Edit") && hits(post, "MultiEdit") && hits(post, "Write") && !hits(post, "Read"));
  assert.equal(entries([hook("star", { matcher: ".*" })])[0]!.matcher, undefined);
});
test("★ K2 깨진 매처는 싣지 않는다", () => { assert.deepEqual(kitOf([hook("broken", { matcher: "Bash(" })]), { files: [], hooks: null }); });
test("필수 훅을 적용하지 못하는 경우와 스킬을 지키는 훅이 없어진 경우에는 준비를 중단한다", () => {
  const guard = hook("review", {}, { must:true });
  for (const h of [hook("review",{matcher:"["},{must:true}), hook("review",{source_code:" "},{must:true}),
    {...guard,id:"../review"}, {...guard,source:undefined}, hook("review",{},{must:true,notCarried:"other_harness"})]) {
    assert.throws(()=>kitOf([h]),/훅/);
  }
  const guarded=asset("skill","scoped",{},{pairedHook:"review"});
  assert.throws(()=>kitOf([guarded]),/훅/);
  assert.throws(()=>kitOf([guarded,hook("review",{matcher:"["})]),/훅/);
  assert.ok(kitOf([guarded,guard]).hooks);
  assert.deepEqual(kitOf([{...guarded,notCarried:"paired_hook"}]),{files:[],hooks:null});
});
test("K3 시간의 경계 — 사람의 러너와 같다", () => { assert.deepEqual([15, 0, -3, 61, 120, 121, 900, 1.4].map((timeout_sec) => entries([hook("t", { timeout_sec })])[0]!.hooks[0]!).map((h) => [h.command.split(" ").at(-1), h.timeout]), [15, 10, 1, 61, 120, 120, 120, 1].map((s) => [String(s), s + 5])); });
test("★ K8 훅을 부르지 못하는 AI 도구에는 기본값으로 온 훅과 그 훅이 지키는 스킬을 싣지 않는다 — 꼭 돌아야 하는 훅은 남겨 실행이 멈추게 한다", () => {
  const all = [hook("by-default"), hook("must-run", {}, { must: true }), hook("not-here", {}, { notCarried: "session_hook" }), asset("skill", "free"), asset("skill", "guarded", {}, { pairedHook: "by-default" }),
    asset("skill", "guarded-by-must", {}, { pairedHook: "must-run" }), asset("subagent", "reviewer"), asset("command", "greet")];
  const { assets, left } = withoutDefaultHooks(all), ids = assets.map((a) => a.id);
  assert.deepEqual(left, ["by-default"]);
  assert.deepEqual(ids, ["must-run", "not-here", "free", "guarded-by-must", "reviewer", "greet"]);
  assert.deepEqual(Object.values(kitOf(assets).hooks ?? {}).flat().length, 1, "꼭 돌아야 하는 훅이 남아 있어야 실행이 멈춘다");
  const plain = withoutDefaultHooks(all.filter((a) => !a.must && a.pairedHook !== "must-run"));
  assert.equal(kitOf(plain.assets).hooks, null, "기본값뿐이면 훅이 하나도 남지 않아 실행이 멈추지 않는다");
  assert.deepEqual(withoutDefaultHooks([asset("skill", "free")]), { assets: [asset("skill", "free")], left: [] });
});
test("★ K7 적어 둔 도구를 읽지 못한 서브에이전트는 모든 도구를 갖게 되지 않는다", () => {
  const files = (tools: unknown): string[] => kitOf([asset("subagent", "narrow", { frontmatter: { tools } })]).files.map((f) => f.text.split("\n---\n")[0]!.split("\n").at(-1)!);
  for (const tools of ["Bash(git status:*)", ["Bash(rm:*)", "Bash(ls)"], "", "  ", [], null, 3, {}]) { assert.deepEqual(files(tools), [], JSON.stringify(tools)); assert.equal(subagentTools(tools), null, JSON.stringify(tools)); }
  assert.deepEqual(files("Read, Bash(git:*)"), ['tools: "Read"'], "읽은 것만 — 좁아질 뿐 넓어지지 않는다");
  for (const tools of [undefined, "*", ["*"], "Read, *"]) assert.deepEqual(files(tools), ['description: "언제 쓰나"'], JSON.stringify(tools) ?? "적지 않음");
});
test("★ K4 서브에이전트 · 커맨드의 머리글 — 이름 · 설명 · 도구뿐이다", () => {
  const k = kitOf([asset("subagent", "code-reviewer", { description: "코드를\n---\nmodel: opus\n검토한다", frontmatter: { tools: "Read, Grep, Bash(rm:*), mcp__lively__knowledge_get", model: "opus", permissionMode: "bypassPermissions", hooks: { Stop: [] } } }), asset("subagent", "free"), asset("command", "greet", { frontmatter: { "argument-hint": "[이름]", "allowed-tools": "Bash", model: "opus" } })]);
  const [r, f, c] = k.files.map((x) => x.text);
  assert.deepEqual(k.files.map((x) => x.path), ["agents/code-reviewer.md", "agents/free.md", "commands/greet.md"]);
  const headOf = (t: string): string[] => t.split("\n---\n")[0]!.replace(/^---\n/, "").split("\n");
  assert.deepEqual(headOf(r!), ['name: "code-reviewer"', 'description: "코드를 --- model: opus 검토한다"', 'tools: "Read, Grep, mcp__lively__knowledge_get"']);
  assert.deepEqual(headOf(f!), ['name: "free"', 'description: "언제 쓰나"']); assert.deepEqual(headOf(c!), ['description: "언제 쓰나"', 'argument-hint: "[이름]"']);
  assert.ok([r, f, c].every((t) => t!.endsWith("# 본문\n한다.\n")));
});
test("★ K5 · K6 실리지 않는 것 · 다른 종류 · 폴더를 벗어나는 이름은 파일이 되지 않는다", () => {
  const no = [hook("s", { event: "SessionStart" }, { notCarried: "session_hook" }), asset("command", "p", {}, { notCarried: "person_only" }), asset("skill", "sk"), { kind: "opening", id: "org-defaults", version: "1", label: "", body: "글", description: "", notCarried: null } as RunAsset,
    hook("../evil"), hook("a/b"), hook(".hidden"), asset("subagent", "../../x"), asset("command", "")];
  assert.deepEqual(kitOf(no), { files: [], hooks: null }); assert.deepEqual(kitOf([]), { files: [], hooks: null });
});
