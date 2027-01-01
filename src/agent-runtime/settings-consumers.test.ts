// 실행 설정 120개를 실제로 읽는 함수와 잇는다. 그 함수를 지우거나, 값을 읽는 줄을 지우거나, 부르는 곳을 없애면 실패한다.
// 설명 글만 남고 쓰는 코드가 없는 항목을 막는 시험이다. 주석과 형식 선언에 이름이 남아 있는 것은 읽는 것으로 치지 않는다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { SETTING_FIELDS, SETTING_LAYERS, type SettingKey } from "./setting-fields.js";
import { settingsControls } from "./settings-controls.js";
import { elsewhereOf } from "./settings-elsewhere.js";

const ROOT = fileURLToPath(new URL("../../src/", import.meta.url));
/** "파일#함수:읽는 이름". 아직 지원하지 않는 항목은 빈 목록이다. */
const consumers: Record<SettingKey, string[]> = {
  timezone: ["scheduler/engine.ts#tick:orgTimezone", "agent-runtime/event-queue.ts#timingIssue:orgTimezone"],
  schedule: ["scheduler/engine.ts#isDue:cron_expr", "v6/record/agent-run.ts#syncRoutineCrons:cron"],
  dutyEnabled: ["v6/record/agent-run.ts#syncRoutineCrons:enabled"],
  triggerEnabled: ["agent-runtime/work-trigger.ts#matchTrigger:enabled"],
  activeWindow: ["agent-runtime/event-queue.ts#timingIssue:active_window", "agent-runtime/call-timing.ts#triggerTimeIssue:active_window"],
  exceptions: ["agent-runtime/event-queue.ts#timingIssue:exceptions", "agent-runtime/call-timing.ts#triggerTimeIssue:exceptions"],
  delaySeconds: ["agent-runtime/work-trigger.ts#normalizedTiming:delay_seconds"],
  startAt: ["scheduler/engine.ts#isDue:run_once"],
  debounce: ["agent-runtime/work-trigger.ts#normalizedTiming:debounce_seconds", "agent-runtime/event-queue.ts#queueSignal:debounceDeadline"],
  catchUp: ["scheduler/cron-due.ts#cronDue:lastRunAt"],
  queueTimeoutSec: ["agent-runtime/work-trigger.ts#normalizedTiming:queue_timeout_sec", "agent-jobs/plan.ts#sweepDecision:queue_wait_min"],
  timeoutSec: ["agent-jobs/plan.ts#timeoutSecOf:default_timeout_min", "agent-runtime/work-settings.ts#applyWorkSettings:timeoutSec"],
  concurrency: ["agent-jobs/plan.ts#planClaims:max_running"],
  overlap: ["scheduler/actions/agent-routine.ts#runAgentRoutine:busy", "scheduler/actions/_headless.ts#headlessTask:busy"],
  retries: ["agent-runtime/event-queue.ts#deliver:retries"],
  backoff: ["agent-runtime/event-queue.ts#deliver:backoff"],
  triggerState: ["v6/record/self-trigger.ts#changeTrigger:remove"],
  harness: ["node/headless-harness.ts#resolveHeadlessHarness:explicit", "agent-runtime/job-executor.ts#jobExecutor:providerOf"],
  model: ["agent-runtime/work-settings.ts#applyWorkSettings:model", "agent-jobs/work-runner.ts#runWork:settleModel"],
  effort: ["agent-runtime/work-settings.ts#applyWorkSettings:effort", "agent-jobs/service.ts#submitAgentJob:jobEffort"],
  placement: ["agent-runtime/work-settings.ts#applyWorkSettings:node"],
  node: ["agent-runtime/work-settings.ts#applyWorkSettings:node", "v6/record/work-limits.ts#checkWorkNode:nodeUsable"],
  nodes: ["v6/record/run-setup.ts#nodeUsable:shared"],
  isolation: ["agent-runtime/job-executor.ts#jobExecutor:node"],
  workspaceMode: ["v6/record/run-setup.ts#setupOf:home"],
  checkout: ["terminal/sessions.ts#createSession:subpath"],
  autoScale: [],
  cpu: ["node/task-store.ts#matchNode:need_cpu"],
  memoryMb: ["node/task-store.ts#matchNode:need_ram_mb"],
  storage: ["node/task-store.ts#matchNode:need_disk_mb"],
  resources: ["agent-runtime/work-settings.ts#applyWorkSettings:resources", "agent-jobs/launch-docker.ts#launchDockerJobIn:memoryMaxMb"],
  fallback: [],
  defaultAgent: ["v6/record/session-agent.ts#resolveSessionAgent:readDefaultAgent", "agent-runtime/store.ts#pastRuns:asked_agent"],
  profile: ["v6/record/run-instructions.ts#composeInstructions:name"],
  lifecycle: ["v6/record/policy.ts#resolve:stage"],
  reviewers: ["v6/record/policy.ts#resolve:sponsor_member", "v6/record/service.ts#judgeOf:sponsor_member"],
  owner: ["v6/record/handover.ts#handover:target"],
  target: ["agent-runtime/work-trigger.ts#selectTargets:duty"],
  sessionAgent: ["agent-runtime/session-assets.ts#allowedAssets:agent_key"],
  accounts: ["ai-accounts/delegate-live.ts#ladder:delegateCandidates"],
  account: ["ai-accounts/pick.ts#createPicker:candidates"],
  failover: ["ai-accounts/delegate-live.ts#nextAccount:ladder"],
  identity: ["v6/record/policy.ts#resolve:identity"],
  consent: ["v6/record/access.ts#decide:choice"],
  messenger: ["messenger/slack/installation.ts#openSlackInstallation:bot_token_ref"],
  requesters: ["v6/record/agent-spec.ts#effectiveRequesters:requesters", "agent-runtime/event-queue.ts#permitted:effectiveRequesters"],
  external: ["org/bridge/agent.ts#forwardToAgent:external"],
  billing: ["agent-runtime/account-preview.ts#previewAccount:possibleBilling"],
  delegation: ["v6/record/access.ts#decide:choice"],
  productGuide: ["v6/record/run-instructions.ts#composeInstructions:SCHEDULE_LINE"],
  workspaceGuide: ["agent-runtime/admission.ts#guideLayers:common", "agent-runtime/guidance.ts#explainGuide:common"],
  guidance: ["org/delivery/publish.ts#runOpenings:likePeople"],
  purposeGuides: ["agent-runtime/guidance.ts#explainGuide:purposes"],
  purpose: ["agent-runtime/admission.ts#admittedWork:choosePurpose"],
  role: ["v6/record/policy.ts#resolve:charter_md"],
  workingStyle: ["v6/record/run-instructions.ts#guidance:instructions_md"],
  goals: ["v6/record/policy.ts#resolve:goals"],
  task: ["v6/record/work-brief.ts#workBrief:task_md"],
  inputSchema: [],
  completion: ["v6/record/policy.ts#resolve:completion"],
  response: ["agent-runtime/entry-settings.ts#requestMessage:response", "agent-runtime/conversation-settings.ts#conversationGuide:response"],
  prompt: ["terminal/session-launch.ts#launchSession:initialPrompt"],
  attachments: ["agent-runtime/runtime.ts#withFiles:attachments"],
  project: ["v6/record/work-brief.ts#workBrief:task_id"],
  rules: ["org/delivery/publish.ts#buildSectionBlocks:rules"],
  recall: ["v6/recall-v2.ts#startRecallV2On:mode"],
  pins: ["v6/record/guidance-memory.ts#agentGuidance:pinned"],
  feedback: ["v6/record/work-brief.ts#workBrief:feedback"],
  contextBudget: ["agent-runtime/task-opening.ts#taskMessage:slice"],
  notes: ["agent-runtime/conversation-settings.ts#conversationGuide:notes"],
  dutyState: ["v6/record/self-duty.ts#dutyChange:remove"],
  continuation: ["agent-runtime/work-delivery.ts#workDelivery:groupBy"],
  groupBy: ["agent-runtime/work-delivery.ts#workDelivery:groupBy", "v6/record/policy.ts#resolve:groupBy"],
  sessionRef: ["capabilities/runs.ts#runsCapabilities:parseRefOf"],
  thread: ["messenger/store.ts#factsOf:thread"],
  keepThread: ["messenger/store.ts#ensureRun:thread"],
  history: [],
  idleTimeout: ["sessions/session-reaper.ts#policyOf:session_reclaim_policy"],
  audience: ["terminal/sessions.ts#applyValidatedInvites:invites"],
  restore: ["agent-runtime/session-ledger.ts#observeRestore:continueEntry"],
  retention: ["agent-jobs/service.ts#pruneAgentJobRecords:transcript_keep_days"],
  assetPolicy: ["agent-runtime/session-asset-plan.ts#chooseSessionAssets:required"],
  memberDefaults: ["v6/record/policy.ts#resolve:likesMember"],
  tools: ["agent-runtime/work-settings.ts#selectedTools:tools"],
  apps: ["agent-runtime/work-settings.ts#fields:apps", "agent-runtime/work-settings.ts#carryChosen:fields"],
  skills: ["agent-runtime/work-settings.ts#fields:skills", "agent-runtime/work-settings.ts#carryChosen:fields"],
  subagents: ["agent-runtime/work-settings.ts#fields:subagents", "agent-runtime/work-settings.ts#carryChosen:fields"],
  commands: ["agent-runtime/work-settings.ts#fields:commands", "agent-runtime/work-settings.ts#carryChosen:fields"],
  hooks: ["agent-runtime/work-settings.ts#fields:hooks", "agent-runtime/work-settings.ts#carryChosen:hooks"],
  guards: ["agent-runtime/session-asset-plan.ts#protectPairedAssets:required", "agent-runtime/work-settings.ts#carryChosen:must"],
  catalog: ["agent-runtime/session-assets.ts#sessionAssetCatalog:allowedAssets"],
  shell: ["v6/record/run-setup.ts#setupOf:builtin"],
  access: ["capabilities/cap-permission.ts#capAllowed:permits"],
  recipients: ["agent-runtime/work-delivery.ts#workDelivery:placeKey"],
  credentials: ["org/credentials/git-credential-store.ts#getGitCredentialPublic:owner"],
  readOnly: ["agent-runtime/work-settings.ts#applyWorkSettings:readOnly"],
  selfManagement: ["v6/record/self-duty.ts#dutyChange:managedAgent"],
  approval: ["v6/record/self-trigger.ts#changeTrigger:decision"],
  budget: ["agent-jobs/plan.ts#timeoutSecOf:max_timeout_min", "agent-jobs/plan.ts#sweepDecision:silent_sec"],
  calls: [],
  children: [],
  visibility: ["terminal/sessions.ts#createSession:restrictRead"],
  notify: ["agent-runtime/work-delivery.ts#notifyWorkResult:notify"],
  versionPolicy: [],
  eventTypes: ["agent-runtime/work-trigger.ts#providesSignal:signalCatalog"],
  trigger: ["agent-runtime/work-trigger.ts#matchTrigger:kind"],
  source: ["agent-runtime/work-trigger.ts#selectTargets:app"],
  event: ["agent-runtime/work-trigger.ts#matchTrigger:name"],
  filter: ["agent-runtime/work-trigger.ts#matchTrigger:match"],
  dependsOn: ["agent-runtime/event-queue.ts#deliver:depends_on"],
  mapping: ["agent-runtime/work-trigger.ts#mappedFields:mapping"],
  dedupeBy: ["agent-runtime/event-queue.ts#repeatKey:dedupe_fields"],
  dedupeSeconds: ["agent-runtime/event-queue.ts#queueSignal:dedupe_seconds"],
  priority: ["agent-runtime/work-trigger.ts#selectTargets:priority"],
  resultTarget: ["agent-runtime/work-delivery.ts#workDelivery:resultTarget"],
  description: ["v6/record/agent-spec.ts#callChange:description"],
  changeReason: ["v6/record/self-duty.ts#dutyChange:reason", "v6/record/self-trigger.ts#changeTrigger:reason"],
  revision: ["agent-runtime/guide-store.ts#updateGuide:revision"],
  provenance: ["agent-runtime/event-queue.ts#currentSource:sourceFor"],
  maxDepth: ["agent-runtime/work-trigger.ts#chainDecision:max_depth"],
};

const parsed = new Map<string, ts.SourceFile>();
function tree(file: string): ts.SourceFile {
  const old = parsed.get(file);
  if (old) return old;
  const sf = ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);
  parsed.set(file, sf);
  return sf;
}
/** 이름과 글(SQL 포함). 주석과 형식 선언은 보지 않는다. */
function words(node: ts.Node, skip?: ts.Node): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (n === skip || ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isImportDeclaration(n)) return;
    if (ts.isIdentifier(n)) out.add(n.text);
    else if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) for (const w of n.text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) out.add(w);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}
function declared(file: string, name: string): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.body && n.name?.getText() === name) found = n;
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer) found = n;
    else ts.forEachChild(n, visit);
  };
  visit(tree(file));
  return found;
}
const sources: Array<{ file: string; text: string }> = [];
const walk = (dir: string): void => {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const file = dir ? dir + "/" + e.name : e.name;
    if (e.isDirectory()) { if (!e.name.startsWith("__")) walk(file); }
    else if (/\.ts$/.test(file) && !/\.(test|d)\.ts$/.test(file)) sources.push({ file, text: readFileSync(join(ROOT, file), "utf8") });
  }
};
walk("");
/** 선언한 자리 밖에서 부르는 곳이 있나. */
const called = (file: string, name: string, own: ts.Node): boolean => sources.some(s => new RegExp("\\b" + name + "\\b").test(s.text)
  && words(tree(s.file), s.file === file ? own : undefined).has(name));

test("120개 항목마다 값을 읽는 코드가 있고, 아직 지원하지 않는 항목만 비어 있다", () => {
  const wrong: string[] = [];
  for (const { key } of SETTING_FIELDS) {
    const links = consumers[key], unsupported = elsewhereOf(key)?.state === "unsupported";
    if (unsupported !== !links.length) wrong.push(`${key}: ${unsupported ? "지원하지 않는다고 적었는데 읽는 코드가 있다" : "읽는 코드를 적지 않았다"}`);
    for (const link of links) {
      const [file, rest] = link.split("#"), [name, token] = rest.split(":");
      const fn = declared(file, name);
      if (!fn) wrong.push(`${key}: ${file} 에 ${name} 이 없다`);
      else if (!words(fn).has(token)) wrong.push(`${key}: ${file}#${name} 이 ${token} 을 읽지 않는다 [${[...words(fn)].slice(0, 90).join(" ")}]`);
      else if (!called(file, name, fn)) wrong.push(`${key}: ${file}#${name} 을 부르는 곳이 없다`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("저장 요청이 있는 항목과 다른 곳에서 정하는 항목이 겹치거나 빠지지 않는다", () => {
  const all = [settingsControls({ workspace: true, limits: true, timezone: true, create: true, work: { agent: true, duty: true, trigger: true } }),
    settingsControls({ workspace: true, session: { editable: true } })];
  const paths = new Set(all.flat().filter(f => f.changes.length).map(f => f.key));
  for (const { key } of SETTING_FIELDS) assert.equal(paths.has(key), !elsewhereOf(key), key);
  const states = SETTING_FIELDS.map(f => elsewhereOf(f.key)?.state ?? "editable");
  assert.equal(states.length, 120);
  assert.ok(states.every(s => ["editable", "other", "server", "unsupported"].includes(s)));
  // 직접 정할 수 있다고 적은 층은 값을 받는 곳이 있거나, 어디서 정하는지 적혀 있다.
  for (const f of all[0]) for (const layer of SETTING_LAYERS) if (f.modes[layer] === "set") assert.ok(f.changes.length || f.elsewhere || f.separate_reason, `${f.key} ${layer}`);
});

test("다른 곳에서 바꾸는 항목은 실제로 있는 요청과 그 요청이 받는 칸을 알려 준다", async () => {
  const { registry } = await import("../capabilities/index.js");
  const { joinAppTools } = await import("../apps/builtin-tools.js");
  await joinAppTools();
  const inner = (z: any): any => { for (let i = 0; z && i < 8 && !z.shape; i++) z = z._def?.innerType ?? z._def?.schema; return z?.shape; };
  for (const { key } of SETTING_FIELDS) for (const { operation, path } of elsewhereOf(key)?.change ?? []) {
    const cap = registry.get(operation);
    assert.ok(cap, `${key}: ${operation} 이 없다`);
    let shape: any = cap.input;
    for (const part of path.split(".")) {
      assert.ok(shape && Object.hasOwn(shape, part), `${key}: ${operation} 은 ${path} 를 받지 않는다`);
      shape = inner(shape[part]);
    }
  }
});
