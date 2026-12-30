// 맥락 잡 샌드박스의 **배선** (#4012 T3 L2) — 소스를 읽어 못박는다. 사양 spec-sandbox-core 의 W 행.
//
//  왜 소스인가: 스케줄러·위탁 도구는 DB·노드 레지스트리에 묶여 단위로 돌리기 어렵고, 이 배선의 고장은 조용하다 —
//   분기 하나가 빠지면 샌드박스 판 폴더를 멤버 경계로 읽어 «영원히 실행 중» 이 되거나(감시), 판을 tmux 로 죽이려다
//   아무것도 안 하거나(취소), 맥락 잡이 다시 멤버 PC 로 샌다(경로). 판정 자체는 sandbox-task.test 가 잰다.
//  판을 띄우고 지켜보고 걷는 것(agent-runtime/delegated-sandbox)은 진짜 저장소로 돌리는 delegated-sandbox.pg-test 가 본다 — 여기서는 보지 않는다.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const src = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, " ")
  .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
const SCHED = src("src/node/task-scheduler.ts");
const DELEGATE = src("src/capabilities/delegate.ts");
const STORE = src("src/node/task-store.ts");
const SCHEMA = src("src/org/schema/sessions-infra.ts");
const REAPER = src("src/node/failed-session-reaper.ts");
const fn = (s: string, name: string): string => {
  const i = s.search(new RegExp(`(async function|function) ${name}\\b`));
  assert.ok(i >= 0, `함수 없음: ${name}`);
  const j = s.indexOf("\n}\n", i);
  return s.slice(i, j < 0 ? undefined : j);
};

// W1 경로 — 후보는 schedulingRoute 가 정하고, 맥락 잡이면 원격을 안 본다.
{
  const f = fn(SCHED, "candidatesFor");
  assert.match(f, /schedulingRoute\(sandboxAvailable\(\), isContextJob\(t\)\)/, "W1 경로 판정");
  assert.match(f, /route\.central === "sandbox"/, "W1 샌드박스 후보");
  assert.match(f, /route\.central === "tmux" && capCentral\(\) > 0/, "W1 종전 중앙은 tmux 경로일 때만");
  //  ⚠ indexOf 가 -1 이면 «앞에 있다» 가 거짓으로 참이 된다(첫 판이 그렇게 헛돌았다 — 변이 L12). 존재부터 본다.
  const cut = f.indexOf("if (!route.remotes) return");
  assert.ok(cut >= 0, "W1 원격 차단 줄이 있다");
  assert.ok(cut < f.indexOf("schedulableRemotes()"), "W1 ★ 원격 순회 **전에** 끊는다");
  assert.match(f, /capacity: CAP_SANDBOX/, "W1 샌드박스 용량");
  assert.doesNotMatch(f.slice(f.indexOf('route.central === "sandbox"'), f.indexOf('route.central === "tmux"')), /nodeHarnesses\(null\)/,
    "W1 샌드박스 하네스는 기준선을 합치지 않는다(없는 걸 있다고 하지 않는다)");
}

// W2 배정 — node_pref 무시 · 자격 없으면 즉시 실패.
{
  const f = fn(SCHED, "assignOne");
  assert.match(f, /on = sandboxJob \? \{ \.\.\.t, node_pref: null \} : /, "W2 맥락 잡은 고정 노드를 따르지 않는다");
  assert.match(f, /matchNode\(on, nodes\)/, "W2 고를 때"); assert.match(f, /capacityReason\(on, nodes\)/, "W2 못 고른 까닭을 말할 때도");
  const gate = fn(SCHED, "sandboxLogin").split("const cred = ")[1] ?? "";
  assert.match(gate, /markFinished\(t\.id, false/, "W2 자격 없음 → 접수에서 실패로 닫는다");
  assert.match(gate, /code: "no_credential"/, "W2 코드");
}

// W3 회수·도구 — 샌드박스 폴더로 가른다. 도는 판을 멈추는 것은 agent-runtime/delegated-sandbox 가 한다(그 pg-test).
{
  const reap = fn(SCHED, "reapKill");
  assert.match(reap, /reapSandboxTask\(String\(t\.task_dir\), false\)/, "W3 회수는 치우기");
  assert.match(reap, /revokeSessionHookToken/, "W3 회수기가 토큰도 회수(취소 경로)");
  assert.match(DELEGATE, /sandboxed = [^;]*\.isSandboxTaskDir\(t\.task_dir\);\s*if \(t\.node_id === CENTRAL_NODE_ID\) \{\s*if \(sandboxed\) \{\s*[^}]*tailTask\(t\.task_dir, from, null\)/, "W3 로그 tail 은 직접 읽기");
  assert.match(REAPER, /SELECT id, node_id, session_id, requester, task_dir,/, "W3 회수기가 폴더 좌표를 읽는다");
}

// W4 표지 — 기본 제공 맥락 잡이 싣고, 스토어가 쓴다.
{
  const distill = src("apps/builtin/distill/server/jobs/distill.ts");
  const classify = src("apps/builtin/distill/server/jobs/classify.ts");
  const manage = src("apps/builtin/distill/server/jobs/manage.ts");
  const agent = src("src/scheduler/actions/agent.ts");
  const mapb = src("src/scheduler/actions/map-bootstrap.ts");
  assert.equal((distill.match(/execProfile: "context"/g) ?? []).length, 1, "W4 증류");
  assert.equal((classify.match(/execProfile: "context"/g) ?? []).length, 2, "W4 분류(레인·단일)");
  assert.match(manage, /execProfile: o\.repo \? null : "context"/, "W4 관리 — 레포 없는 판만");
  assert.doesNotMatch(agent + mapb, /execProfile/, "W4 사용자 에이전트·레포 부트스트랩은 맥락 잡이 아니다");
  assert.match(src("src/scheduler/actions/_headless.ts"), /execProfile: o\.execProfile \?\? null/, "W4 접수가 넘긴다");
  assert.match(STORE, /\.\.\.\(execProfile \? \["exec_profile"\] : \[\]\)/, "W4 스토어가 칼럼을 쓴다");
}

// W6~W9 — codex 패리티(#4012 T2).
{
  const reap = fn(SCHED, "reapKill");
  assert.ok(reap.indexOf("harvestSandboxReturn(") >= 0 && reap.indexOf("harvestSandboxReturn(") < reap.indexOf("reapSandboxTask("),
    "W6 회수기: 수확이 치우기보다 먼저");
  assert.match(REAPER, /task_dir, harness, finished_at/, "W6 회수기가 하네스를 읽는다");
  const login = fn(SCHED, "sandboxLogin");
  assert.match(login, /solo: codex && duty\.harvest \? t\.ai_account : null/, "W7 접근 토큰만 준 판은 함께 돈다(#6830)");
  assert.match(login, /solo: codex \? `login:openai:\$\{t\.requester\}` : null/, "W7 의뢰자의 로그인");
  assert.match(fn(SCHED, "soloBusy"), /runningCountFor\(\{ account, harness: "codex", taskDirPrefix: sandboxDataRoot\(\), except: t\.id \}, db\)/, "W7 좌표 — 로그인마다 센다(#6830)");
  const cand = fn(SCHED, "candidatesFor");
  assert.match(cand, /route\.central === "sandbox" \? await sandboxLeaseFor\(t\) : await leaseEnvFor\(t\)/, "W8 자격 표 가르기");
  assert.ok(cand.indexOf("schedulingRoute(") < cand.indexOf("sandboxLeaseFor("), "W8 경로가 먼저 정해진다");
  assert.ok(/if \(row\.guest\) continue;/.test(cand) && cand.indexOf("row.guest") < cand.indexOf("nodes.push({\n      id: r.id"), "W8 (#6707) 고객 기기의 격리 실행은 위탁 후보가 아니다");
  const creds = readFileSync(path.join(ROOT, "web/admin-credentials.ts"), "utf8");
  assert.match(creds, /kind: 'codex_auth_json'[^\n]*memberOnly: true/, "W9 등록 화면 종류(개인 전용)");
  const verify = src("src/org/credentials/credential-verify.ts");
  assert.match(verify, /\[CODEX_AUTH_KIND\]: \(token\) => describeCodexAuth\(parseCodexAuth\(token\)\)/, "W9 확인기");
  const store = src("src/node/task-store.ts");
  assert.match(store, /task_dir LIKE \$3 ESCAPE/, "W7 접두 LIKE 는 이스케이프한다");
}

// W10 — 고른 AI 계정(#6830). 움직임은 ai-accounts/duty.pg-test 가 본다. 여기서는 실 데이터베이스 없이 순서와 갈래만 못박는다.
{
  const fin = fn(SCHED, "finish");
  assert.ok(fin.indexOf("noteDuty(") >= 0 && fin.indexOf("noteDuty(") < fin.indexOf("by.close("), "W10 ★ 계정의 막힘을 종결보다 먼저 적는다 — 뒤면 다음 차례가 막힌 계정을 또 고른다");
  assert.match(fin, /broken = !account \? auth : auth && stuck && first && first\.code !== "limit" \? movedFailure\(/, "W10 고른 계정이 거절된 것은 첫 판의 로그인이 풀렸거나 구독이 막혀 넘어온 위탁이 아니면 자격 실패로 다루지 않는다");
  assert.match(fin, /if \(broken && isContextJob\(t\)\) await notifyHeadless/, "W10 남의 계정이 거절된 것을 의뢰자에게 알리지 않는다");
  assert.match(fin, /if \(broken\) \{/, "W10 정기 작업을 끄지 않는다");
  const assign = fn(SCHED, "assignOne");
  assert.ok(assign.indexOf("matchNode(") >= 0 && assign.indexOf("matchNode(") < assign.indexOf("startSandboxed("), "W10 자리가 난 뒤에 토큰을 빌린다 — 빌리는 일은 그 사람의 중앙 홈을 읽을 수 있다");
  assert.match(SCHED, /\(t\.ai_account \? `고른 AI 계정의 로그인이나[^`]*` : lease\s*\?/, "W10 고른 계정으로 돈 판이 멈췄을 때 의뢰자의 로그인을 탓하지 않는다");
  assert.match(REAPER, /repo, ai_account,/, "W10 회수기도 계정을 읽는다(갱신된 로그인의 주인)");
  assert.match(SCHEMA, /ALTER TABLE org_task ADD COLUMN IF NOT EXISTS ai_account TEXT/, "W10 스키마");
  for (const f of ["distill", "classify", "manage"]) assert.match(src(`apps/builtin/distill/server/jobs/${f}.ts`), /agentKeyInCharge\(\)/, `W10 ${f} 가 맡은 에이전트를 넘긴다`);
}

// W5 스키마.
assert.match(SCHEMA, /ALTER TABLE org_task ADD COLUMN IF NOT EXISTS exec_profile TEXT/, "W5");

console.log("✓ sandbox-wiring — 경로·배정·멈춤·회수·도구·표지·스키마·codex 패리티 · 고른 계정 배선 (W1~W10)");
