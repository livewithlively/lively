// #6114 증류 판이 부를 수 있는 도구(distill-tools.ts). 행 번호(T)는 사양 엣지 표의 행이다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  DISTILL_MCP_TOOLS, DISTILL_CLAUDE_DENY, distillHarnessArgs, mergeCeilings, cronJobOfMarker, isDistillMarker, distillToolCeiling,
  resetDistillToolCache, distillAlwaysLoad, type DistillLookups,
} from "./distill-tools.js";
import { buildDistillerPrompt, type DistillerRow } from "./distiller.js";
import { BINARY_TRIAGE_RULE } from "./binary-triage.js";
import { LOCAL_CRITERIA_MD, LOCAL_FORMAT_MD } from "./local-preset.js";
import { FIGMA_CRITERIA_MD, FIGMA_FORMAT_MD } from "./figma-preset.js";
import { GITHUB_CRITERIA_MD, GITHUB_FORMAT_MD } from "./github-preset.js";

//  프롬프트 · 레인 기준문 · 저장 응답 안내에 적힌 라이블리 도구 이름(knowledge_* · source_* · category_*).
const TOOL_RE = /\b(?:knowledge|source|category)_[a-z_]+\b/g;
//  인자 · 칸 이름(source_id · category_key …)은 도구가 아니다 — 그 꼴은 뺀다.
const ARG_LIKE = /_(id|ids|key|keys|md|ts|name|names|type)$/;
const namesIn = (s: string): string[] => [...new Set((s.match(TOOL_RE) ?? []).filter((n) => !ARG_LIKE.test(n)))];
const here = path.dirname(fileURLToPath(import.meta.url));
const srcOf = (rel: string): string => {
  //  tsx(src) 로도 node(dist) 로도 돈다 — 원본 .ts 를 읽는다.
  const p = path.join(here, rel);
  return fs.readFileSync(fs.existsSync(p) ? p : p.replace(/[/\\]dist[/\\]/, `${path.sep}src${path.sep}`).replace(/\.js$/, ".ts"), "utf8");
};

const lane = (o: Partial<DistillerRow> = {}): DistillerRow => ({
  id: 1, key: "lane", label: "레인", enabled: true, priority: 0, scope: {}, criteria_md: "", format_md: "", target_category: null,
  default_type: null, name_prefix: null, thread_aware: true, prompt_sections: null, requester: null, harness: null, model: null, effort: null,
  ...o,
} as unknown as DistillerRow);
const ROWS = [{ id: 11, title: "자료", body_md: "[BINARY] image.png", fields: { container_name: "ch", thread_ts: "1" } }];

test("T1 — 증류 프롬프트 · 레인 기준문 · 바이너리 규칙에 적힌 라이블리 도구는 전부 열려 있다(닫힌 도구를 부르라고 시키지 않는다)", () => {
  const texts = [
    buildDistillerPrompt({ distiller: lane(), rows: ROWS, policySummary: "정책", threadKnowledge: [{ name: "k", title: "t", lifecycle: "active" }] }),
    buildDistillerPrompt({ distiller: lane({ target_category: "gtm", thread_aware: false }), rows: ROWS, policySummary: "정책" }),
    BINARY_TRIAGE_RULE,
    LOCAL_CRITERIA_MD, LOCAL_FORMAT_MD, FIGMA_CRITERIA_MD, FIGMA_FORMAT_MD, GITHUB_CRITERIA_MD, GITHUB_FORMAT_MD,
    //  전역 · 방치 배치 프롬프트(scheduler/actions/distill.ts buildDistillPrompt — 내보내지 않는 함수라 원본에서 그 함수 몸만 읽는다).
    srcOf("../../scheduler/actions/distill.ts").split("function buildDistillPrompt(")[1] ?? "",
  ];
  const named = new Set(texts.flatMap(namesIn));
  assert.ok(named.size >= 6, `프롬프트에서 도구 이름을 거의 못 찾았다(${[...named].join(",")}) — 정규식이 죽어 있다`);
  const open = new Set(DISTILL_MCP_TOOLS);
  const closed = [...named].filter((n) => !open.has(n));
  assert.deepEqual(closed, [], "프롬프트가 부르라고 하는데 닫힌 도구");
});

test("T1b — 저장 응답이 안내하는 후속(대체 · 제목 고치기 · 분류 옮기기 · 링크)도 열려 있다", () => {
  for (const t of ["knowledge_set_lifecycle", "knowledge_set_title", "knowledge_link_category", "knowledge_link", "knowledge_get", "knowledge_search"]) {
    assert.ok(DISTILL_MCP_TOOLS.includes(t), t);
  }
});

test("T2 — 증류와 무관한 도구는 닫혀 있다(실측에서 증류 판이 부른 것 포함)", () => {
  for (const t of ["repo_list", "whoami", "project_get_v6", "slack_read_file", "session_rename", "activity_log", "category_update", "knowledge_delete", "db_query"]) {
    assert.ok(!DISTILL_MCP_TOOLS.includes(t), t);
  }
});

test("T3 · T4 — claude 판만 기본 도구를 닫는다 · Bash · Read · ToolSearch 는 남긴다 · 셸에 그대로 펼쳐도 되는 한 인자", () => {
  const a = distillHarnessArgs("claude");
  assert.equal(a.length, 2);
  assert.equal(a[0], "--disallowedTools");
  assert.match(a[1]!, /^[A-Za-z]+(,[A-Za-z]+)*$/, "공백 · 따옴표 · 셸 문자가 없어야 한다");
  const denied = a[1]!.split(",");
  for (const keep of ["Bash", "Read", "ToolSearch", "Glob", "Grep", "LS"]) assert.ok(!denied.includes(keep), `${keep} 를 닫으면 바이너리 자료를 못 본다`);
  for (const shut of ["Task", "Write", "Edit", "WebSearch", "WebFetch", "Skill", "EnterWorktree"]) assert.ok(denied.includes(shut), shut);
  assert.deepEqual(denied, [...DISTILL_CLAUDE_DENY]);
  for (const h of ["codex", "cursor", "grok", "antigravity", "", undefined, null]) assert.deepEqual(distillHarnessArgs(h), [], String(h));
});

test("T5 — 상한 합치기: 없음 · 하나 · 둘(겹치는 것만, 앞 상한의 순서)", () => {
  assert.equal(mergeCeilings(null, null), null);
  assert.equal(mergeCeilings(undefined, undefined), null);
  assert.deepEqual(mergeCeilings(["a", "b"], null), ["a", "b"]);
  assert.deepEqual(mergeCeilings(null, ["c"]), ["c"]);
  assert.deepEqual(mergeCeilings(["b", "a", "z"], ["a", "b", "c"]), ["b", "a"]);
  assert.deepEqual(mergeCeilings(["a"], []), [], "빈 상한은 아무것도 열지 않는다");
});

test("T6 — 위탁 표식에서 크론 잡", () => {
  assert.equal(cronJobOfMarker("cron:distill-sources-headless#local-files"), "distill-sources-headless");
  assert.equal(cronJobOfMarker("cron:distill-sources-headless"), "distill-sources-headless");
  for (const bad of ["cron:", "cron:#x", "box-a-1", "", null, undefined, 7]) assert.equal(cronJobOfMarker(bad), null, String(bad));
});

const fake = (o: { actions?: Record<string, string | null>; tasks?: Record<string, { marker: string | null; requester: string | null } | null>; throwJob?: boolean; throwTask?: boolean; tenant?: () => string; now?: () => number } = {}) => {
  const calls = { job: 0, task: 0 };
  const d: DistillLookups = {
    jobAction: async (job) => { calls.job++; if (o.throwJob) throw new Error("db"); return o.actions?.[job] ?? null; },
    task: async (id) => { calls.task++; if (o.throwTask) throw new Error("db"); return o.tasks?.[id] ?? null; },
    now: o.now ?? (() => 1_000_000),
    tenant: o.tenant ?? (() => "t1"),
  };
  return { d, calls };
};

test("T7 — 증류 배치 표식인가: 증류 잡이면 참 · 카테고리 붙이기 잡 · 크론 아님 · 조회 실패면 거짓", async () => {
  resetDistillToolCache();
  const { d, calls } = fake({ actions: { dj: "distill_sources_headless", cj: "classify_knowledge_headless" } });
  assert.equal(await isDistillMarker("cron:dj#lane", d), true);
  assert.equal(await isDistillMarker("cron:cj#default", d), false);
  assert.equal(await isDistillMarker("box-x-1", d), false);
  assert.equal(calls.job, 2, "크론 표식이 아니면 조회하지 않는다");
  resetDistillToolCache();
  assert.equal(await isDistillMarker("cron:dj", fake({ throwJob: true }).d), false, "판정 실패는 «닫지 않음»");
});

test("T8 — MCP 상한: 머리글이 증류 위탁 · 토큰 주인이 그 실행 계정일 때만", async () => {
  resetDistillToolCache();
  const { d } = fake({
    actions: { dj: "distill_sources_headless", cj: "classify_knowledge_headless" },
    tasks: { "42": { marker: "cron:dj#lane", requester: "wonjoon" }, "43": { marker: "cron:cj#d", requester: "wonjoon" }, "44": { marker: "delegate", requester: "wonjoon" } },
  });
  assert.deepEqual(await distillToolCeiling("42", "wonjoon", d), DISTILL_MCP_TOOLS);
  assert.deepEqual(await distillToolCeiling(["42"], "wonjoon", d), DISTILL_MCP_TOOLS, "머리글이 배열로 와도 첫 값");
  assert.deepEqual(await distillToolCeiling(" 42 ", "wonjoon", d), DISTILL_MCP_TOOLS);
  assert.equal(await distillToolCeiling("42", "sangmin", d), null, "다른 사람의 위탁");
  assert.equal(await distillToolCeiling("43", "wonjoon", d), null, "다른 자동화의 위탁");
  assert.equal(await distillToolCeiling("44", "wonjoon", d), null, "크론 위탁 아님");
  assert.equal(await distillToolCeiling("99", "wonjoon", d), null, "없는 위탁");
  for (const bad of [undefined, "", "0", "-1", "4a", "1".repeat(19), "4 2", 42]) {
    assert.equal(await distillToolCeiling(bad, "wonjoon", d), null, `머리글 ${JSON.stringify(bad)}`);
  }
  assert.equal(await distillToolCeiling("42", undefined, d), null, "토큰 주인을 모르면 걸지 않는다");
  resetDistillToolCache();
  assert.equal(await distillToolCeiling("42", "wonjoon", fake({ throwTask: true }).d), null, "조회 실패는 «닫지 않음»");
});

test("T9 — 판정은 잠깐 담아 둔다(같은 워크스페이스 · 5분) · 워크스페이스가 다르면 따로 본다", async () => {
  resetDistillToolCache();
  let now = 1_000_000;
  let tenant = "t1";
  const { d, calls } = fake({
    actions: { dj: "distill_sources_headless" }, tasks: { "42": { marker: "cron:dj#lane", requester: "w" } },
    now: () => now, tenant: () => tenant,
  });
  await distillToolCeiling("42", "w", d);
  await distillToolCeiling("42", "w", d);
  assert.deepEqual(calls, { job: 1, task: 1 }, "같은 판의 MCP 요청마다 DB 를 치지 않는다");
  tenant = "t2";
  await distillToolCeiling("42", "w", d);
  assert.deepEqual(calls, { job: 2, task: 2 }, "워크스페이스가 다르면 같은 id 라도 다시 본다");
  tenant = "t1"; now += 5 * 60_000 + 1;
  await distillToolCeiling("42", "w", d);
  assert.deepEqual(calls, { job: 3, task: 3 }, "5분이 지나면 다시 본다");
});

// ── #6110 후속 — 앞뒤 비교에서 나온 우회 둘. 행 번호(A · B)는 사양 «#6110 후속» 표의 행이다. ──
//  한 문장(마침표로 끊은 조각) 안에 낱말이 모두 있어야 한다 — 따로 흩어져 있으면 그 길을 말한 게 아니다.
const oneSentence = (text: string, words: string[]): boolean => text.split(/(?<=[.。])\s+|\n/).some((x) => words.every((w) => x.includes(w)));
const LINK_ONLY = ["mode='append'", "출처 한 줄", "derived_from", "본문을 다시 보내지"];
const TITLE_SAME_SAVE = ["같은 저장", "title", "knowledge_set_title"];
const batchPrompt = (): string => srcOf("../../scheduler/actions/distill.ts").split("function buildDistillPrompt(")[1] ?? "";

test("A1 · A2 · A3 — 배치 프롬프트와 레인 기본 절차가 «근거만 잇기 = append 출처 한 줄 + derived_from» 과 «제목은 같은 저장에» 를 말한다", () => {
  const texts = { 배치: batchPrompt(), 레인: buildDistillerPrompt({ distiller: lane(), rows: ROWS, policySummary: "정책" }) };
  for (const [k, t] of Object.entries(texts)) {
    assert.ok(t.length > 500, `${k} 프롬프트를 못 읽었다`);
    assert.ok(oneSentence(t, LINK_ONLY), `${k}: 근거만 잇는 길`);
    assert.ok(oneSentence(t, TITLE_SAME_SAVE), `${k}: 제목은 같은 저장에`);
  }
});

test("A5 — 레인이 절차를 덮어쓰면 덮어쓴 글이 이긴다(기본 문구가 끼어들지 않는다)", () => {
  const t = buildDistillerPrompt({ distiller: lane({ prompt_sections: { procedure: "[내 절차]\n하나만 해라" } } as Partial<DistillerRow>), rows: ROWS, policySummary: "정책" });
  assert.ok(t.includes("하나만 해라"));
  assert.equal(oneSentence(t, LINK_ONLY), false);
});

test("B1 · B2 · B3 — 상시 로드 표: 증류 도구는 켠다(조직이 끈 것도) · 다른 설정은 둔다 · 원본은 안 바꾼다 · 설정을 못 읽었으면 증류 도구만 · 빈 상한이면 그대로", () => {
  const base = new Map([["x", true], ["source_get", false]]);
  const m = distillAlwaysLoad(base, ["source_get", "knowledge_save"]);
  assert.deepEqual([...m].sort(), [["knowledge_save", true], ["source_get", true], ["x", true]], "B1");
  assert.deepEqual([...base], [["x", true], ["source_get", false]], "B1 원본이 바뀌었다");
  assert.deepEqual([...distillAlwaysLoad(undefined, ["a", "b"])], [["a", true], ["b", true]], "B2");
  const same = distillAlwaysLoad(base, []);
  assert.deepEqual([...same], [...base], "B3");
  assert.notEqual(same, base, "B3 새 Map");
  assert.deepEqual([...distillAlwaysLoad(undefined, DISTILL_MCP_TOOLS)].map(([k]) => k), [...DISTILL_MCP_TOOLS], "증류 도구 전부");
});
