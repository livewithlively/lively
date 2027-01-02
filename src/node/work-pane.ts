// 에이전트의 실행으로 도는 위탁과 정기 작업의 판(#6830) — 자리(폴더 · 저장소)를 만들고 이 컴퓨터의 tmux 에 띄운다. 노드 에이전트와 셀프호스트의 게이트웨이가 함께 쓴다.
//  판이 스스로 게이트웨이에 말한다(판 프로그램은 job-pane 의 것) — 여기서 끝을 지켜보지 않는다.
//  저장소를 받는 데 몇 분이 걸릴 수 있어, 부탁을 받으면 곧바로 답하고 뒤에서 준비한다. 준비하지 못하면 부트 비밀로 까닭을 알린다.
//  판 프로그램과 설정(부트 비밀이 든다)은 작업 폴더에 판의 계정만 읽는 파일로 두고, 판이 읽자마자 지운다 — 명령줄과 처음 환경에 싣지 않는다(#4422).
import crypto from "node:crypto";
import { WORK_AT_ENV } from "../agent-jobs/pane-terms.js";
import { BOOT_SOURCE, JOB_BOOT_ENV, JOB_ID_ENV, JOB_PORT_ENV, JOB_SAY_ENV, JOB_WS_ENV } from "../agent-jobs/runner.js";
import type { WorkAt } from "../agent-jobs/work-runner.js";
import { SESSION_ID_RE } from "../org/auth/agent-identity.js";
import { HARNESSES } from "../terminal/catalog.js";
import { nodeCodexBin } from "../terminal/node-codex-bin.js";
import { resolveWinLaunchArgv, winLaunchFs } from "../terminal/win-launch.js";
import { HEADLESS } from "./headless.js";
import { PANE_PORT, PANE_SOURCE, type PaneConf } from "./job-pane.js";
import { redactTaskError, taskSecretValues } from "./task-secrets.js";
import { TASK_GW_URL, closeTaskPane, openTaskPane, prepareTaskDir, prepareTaskPlace, taskLeaseFile, type TaskPlaceInput } from "./tasks.js";

export interface WorkPaneInput extends TaskPlaceInput {
  harness: string;
  jobId: number;
  /** `box-<사람>-<8자리>`. 게이트웨이가 작업 행에 먼저 적고 보낸다. */
  sessionId: string;
  boot: string;
  /** 판이 보고할 주소 — 노드는 게이트웨이의 바깥 주소, 셀프호스트의 게이트웨이는 제 루프백. */
  report: string;
  /**
   * 하네스의 훅과 MCP 가 붙을 주소와 워크스페이스(#4012 T5). 한 박스에 게이트웨이가 둘 있거나 앱 로그인이 다른 곳을 가리키면, 싣지 않은 판은 `~/.lively/gateway-url` 을 읽어
   *  **남의 워크스페이스에 붙는다**(2026-09-16 실사고 — olddev 의 83개 테넌트 증류 배치가 운영 자료를 읽고 지식을 썼다). 노드엔 DB 가 없으므로 보낸 쪽(게이트웨이)이 싣는다.
   */
  gatewayUrl?: string | null;
  tenantSlug?: string | null;
  /** 저장소 정책 session_max_file_gb · session_disk_freeze_enabled — 이것도 보내는 쪽이 싣는다. */
  maxFileGb?: number;
  freezableScope?: boolean;
  /** Claude 토큰을 빌려 도는 판인가(tasks.TaskPane). */
  borrowed?: boolean;
}

interface Work { taskId: number; /** 더 띄우지 않는다. */ dropped: boolean; busy: boolean; at: number; done: Promise<void> }
/** 이 프로세스가 맡은 준비 — 세션 번호로. 끝난 것도 잠시 남긴다(같은 부탁을 두 번 받아도 판은 하나). */
const works = new Map<string, Work>();
const KEEP_MS = 10 * 60_000;
const nap = (ms: number): Promise<void> => new Promise((ok) => { setTimeout(ok, ms); });

/** 맡는다. 곧바로 답하고 뒤에서 준비한다. 받은 값의 꼴이 틀리면 던진다 — 명령과 경로에 들어가는 값이다. */
export function startWork(i: WorkPaneInput): { sessionId: string } {
  if (!SESSION_ID_RE.test(String(i.sessionId))) throw new Error("위탁의 세션 번호 꼴이 아닙니다");
  if (![i.jobId, i.taskId].every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error("작업이나 위탁의 번호 꼴이 아닙니다");
  if (!i.boot) throw new Error("부트 비밀이 없습니다");
  if (!TASK_GW_URL.test(String(i.report))) throw new Error("보고할 게이트웨이의 주소 꼴이 아닙니다");
  if (!HEADLESS[i.harness] || !HARNESSES.some((h) => h.key === i.harness)) throw new Error(`위탁을 지원하지 않는 하네스입니다: ${i.harness}`);
  for (const [k, w] of works) if (!w.busy && Date.now() - w.at > KEEP_MS) works.delete(k);
  if (works.has(i.sessionId)) return { sessionId: i.sessionId };
  const before = [...works].filter(([, w]) => w.taskId === i.taskId), me: Work = { taskId: i.taskId, dropped: false, busy: true, at: 0, done: Promise.resolve() };
  for (const [, w] of before) w.dropped = true;
  works.set(i.sessionId, me);
  me.done = prepare(i, me, before).catch((e) => tellFailed(i, me, e)).finally(() => { me.busy = false; me.at = Date.now(); });
  return { sessionId: i.sessionId };
}

/** 멈춘다 — 준비 중이면 띄우지 않고, 떠 있으면 판을 닫는다(판이 하네스까지 거둔다). 이미 없으면 조용히. */
export async function stopWork(sessionId: string): Promise<{ ok: true }> {
  if (!SESSION_ID_RE.test(String(sessionId))) throw new Error("위탁의 세션 번호 꼴이 아닙니다");
  const w = works.get(sessionId);
  if (w) w.dropped = true;
  await closeTaskPane(sessionId);
  return { ok: true };
}

/** 준비하던 것이 끝나기를 기다린다(노드가 스스로 다시 뜨기 전). ms 를 넘으면 그냥 돌아온다 — 잃은 준비는 게이트웨이가 다시 맡긴다. */
export async function worksSettled(ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end && [...works.values()].some((w) => w.busy);) await nap(200);
}

async function prepare(i: WorkPaneInput, me: Work, before: Array<[string, Work]>): Promise<void> {
  //  같은 위탁의 앞 판과는 작업 폴더와 저장소가 같다 — 그 준비가 끝나기를 기다렸다가 걷고 시작한다.
  for (const [id, w] of before) { await w.done; await closeTaskPane(id); }
  if (me.dropped) return;
  const place = await prepareTaskPlace(i);
  if (me.dropped) return;
  const taskDir = await prepareTaskDir(place.baseWs, place.sharedBase, i.taskId, place.osUser);
  const nonce = crypto.randomBytes(8).toString("hex"), program = taskLeaseFile(taskDir, "pane.cjs", nonce), conf = taskLeaseFile(taskDir, "pane.json", nonce);
  const win = process.platform === "win32", bin = i.harness === "codex" ? nodeCodexBin() : HARNESSES.find((h) => h.key === i.harness)!.bin;
  const at: WorkAt = { taskDir, workspace: place.workspace, bin: win ? resolveWinLaunchArgv([bin], process.env, winLaunchFs) : [bin], port: PANE_PORT, tenant: i.tenantSlug ?? null };
  const env = { [JOB_ID_ENV]: String(i.jobId), [JOB_BOOT_ENV]: i.boot, [JOB_PORT_ENV]: PANE_PORT, [JOB_WS_ENV]: at.tenant, [WORK_AT_ENV]: JSON.stringify(at), [JOB_SAY_ENV]: JSON.stringify({ task_dir: taskDir, workspace: place.workspace }) };
  const q = (v: string): string => `'${v.replaceAll("'", "'\"'\"'")}'`;
  if (me.dropped) return;
  await openTaskPane({
    id: i.sessionId, user: i.user, osUser: place.osUser, workspace: place.workspace, taskId: i.taskId, harness: i.harness,
    gatewayUrl: i.gatewayUrl, tenantSlug: i.tenantSlug, maxFileGb: i.maxFileGb, freezableScope: i.freezableScope, borrowed: !!i.borrowed,
    //  판의 계정이 이 프로세스의 node 를 못 쓸 수 있다(격리 박스) — 그때는 그 계정의 PATH 에서 찾는다. 실패한 일(본체의 1)만 셸로 남겨 사람이 들여다본다.
    argv: win ? [process.execPath, program, conf]
      : ["sh", "-lc", `n=${q(process.execPath)}; [ -x "$n" ] || n=node; "$n" ${q(program)} ${q(conf)}; [ $? != 1 ] || exec "\${SHELL:-sh}"`],
    secrets: [[program, PANE_SOURCE], [conf, JSON.stringify({ jobId: i.jobId, gateway: i.report, env, source: BOOT_SOURCE, drop: [program] } satisfies PaneConf)]],
  });
  if (me.dropped) await closeTaskPane(i.sessionId);   // 띄우는 사이에 멈추라는 말이 왔다
}

/** 준비하지 못했다고 알린다. 상태 코드가 4xx 면(자격 · 등록) 다시 해도 안 된다는 뜻이다. 못 알리면 게이트웨이의 시작 상한이 끝낸다. */
async function tellFailed(i: WorkPaneInput, me: Work, e: unknown): Promise<void> {
  const git = i.repoAuth?.secret, err = redactTaskError(e, taskSecretValues({ b: i.boot, t: git?.https_token, k: git?.ssh_private_key }));
  console.warn(`[work] 위탁 #${i.taskId} 의 판을 띄우지 못했다: ${err.message}`);
  const body = JSON.stringify({ stage: "prepare", status: Number((err as { status?: unknown }).status) || 0, message: err.message });
  const headers = { authorization: `Bearer ${i.boot}`, "content-type": "application/json", ...(i.tenantSlug ? { "x-lively-workspace": i.tenantSlug } : {}) };
  for (let n = 1; !me.dropped && n <= 5; n++) {
    const r = await fetch(`${i.report}/api/agent-jobs/${i.jobId}/boot-failed`, { method: "POST", headers, body, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (r && r.status < 500) return;
    await nap(2000 * n);
  }
}
