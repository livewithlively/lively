// 에이전트가 부를 때만 받지 않는 입력(#6818) — 도구는 구성원의 세션과 같이 갖는다(agent-tools). 여기서 막는 것은 그 도구가 아니라 칸 하나다.
//   무엇을 막나    ① 에이전트가 정한 글 · 조건이 다른 사람의 이름이나 계정 · 세션으로 돌게 하는 것  ② 그 사람이 꺼 둔 일을 켜거나 돌리는 것
//               ③ 실행의 검사(run-gate)와 확인(confirm-tools)을 지나지 않고 같은 일을 하게 하는 것.
//               켜져 있는 일을 지금 한 번 돌리는 것 · 때를 옮기는 것 · 끄는 것은 구성원처럼 한다 — 무엇을 누구의 이름으로 할지는 그대로다.
//   왜          사람의 세션에서는 그 사람이 보고 있고 한 일이 그 사람의 이름으로 남지만, 에이전트의 실행에는 그 사람이 없다.
//   무엇을 답하나  까닭과 다른 길. AI 가 읽고 그 칸을 빼고 다시 부를 수 있게 적는다.
//  그 도구가 하는 일 전체가 맞지 않으면 여기가 아니라 agent-tools 의 LEFT_OUT 이다.
import { itemsPool } from "../../db/client.js";
import { folderName, NOT_FOUND } from "./confirm-tools.js";
import { inputMisfit } from "./tool-input.js";

/** 이 실행이 도는 신원 — 에이전트의 구성원이거나, 동의한 본인과의 1:1 이면 그 사람. */
export interface Me { memberId: string; kind: "agent" | "member" }
type Args = Record<string, unknown>;
type Limit = (a: Args, me: Me) => string | null | Promise<string | null>;

const text = (v: unknown): string => String(v ?? "").trim();
const id = (v: unknown): number => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const one = async (sql: string, params: unknown[]): Promise<Args | undefined> => (await itemsPool.query(sql, params)).rows[0] as Args | undefined;

// ── 정기 작업 — 대부분은 사람 한 명의 이름으로 AI 를 돌리거나 그 사람의 세션에 글을 넣는다 ──
/** 사람의 신원 없이 서버가 혼자 하는 것 — 에이전트가 새로 걸 수 있는 정기 작업은 이것뿐이다. 새 액션은 저절로 들어오지 않는다. */
export const SERVER_JOBS: ReadonlySet<string> = new Set(["refresh_all", "refresh_repo", "refresh_bases", "eval_domain_debt", "derive_activity_touches", "wikilink_sweep"]);
const JOB_WHY = `사람의 이름이나 세션으로 도는 정기 작업은 사람이 화면에서 겁니다. 에이전트가 새로 거는 액션은 ${[...SERVER_JOBS].join(" · ")} 입니다. 에이전트가 정기적으로 할 일은 agent_define 의 routines 로 정합니다`;
const ours = (action: unknown): boolean => SERVER_JOBS.has(text(action));
const cronJob = (a: Args): Promise<Args | undefined> => one(`SELECT action, params, created_by, enabled FROM org_cron WHERE id = $1`, [text(a.id).toLowerCase()]);
/** 다른 사람의 이름으로 도는데 꺼 둔 작업인가 — 이름은 스케줄러와 같은 차례로 읽는다(적어 둔 requester, 없으면 만든 사람). */
const othersOff = (job: Args, me: Me): boolean => job.enabled !== true && !ours(job.action) && (text((job.params as Args | null)?.requester) || text(job.created_by)) !== me.memberId;
/** 에이전트의 리듬 — 스스로 정할 수 있는 때와 켬에 상한이 있고 할 일은 책임자가 판정한다(#6802 tools-write.ownSchedule). 정기 작업 도구로 고치거나 곧바로 돌리면 그 상한을 지나 쉬지 않고 돈다. */
const isRhythm = (job: Args | undefined): boolean => text(job?.action) === "agent_routine";
const RHYTHM_WHY = "에이전트의 리듬은 정기 작업 도구가 아니라 agent_define 의 routines 로 바꿉니다. 제 리듬의 때와 켬 · 끔은 거기서 바로 바뀝니다";
const cronSet: Limit = async (a, me) => {
  const cur = await cronJob(a);
  if (isRhythm(cur)) return RHYTHM_WHY;
  if (!cur) return a.action === undefined || ours(a.action) ? null : JOB_WHY;
  if (ours(cur.action) && (a.action === undefined || ours(a.action))) return null;
  if ((a.action !== undefined && text(a.action) !== text(cur.action)) || a.params !== undefined) return `${JOB_WHY}. 이미 있는 이 작업은 때 · 이름 · 메모 · 끄기만 바꿉니다`;
  return a.enabled === true && othersOff(cur, me) ? "사람의 이름이나 세션으로 도는 작업을 꺼 둔 것이라, 켜는 것은 사람이 화면에서 합니다" : null;
};
const cronDelete: Limit = async (a) => (isRhythm(await cronJob(a)) ? RHYTHM_WHY : null);
const cronRunNow: Limit = async (a, me) => {
  const cur = await cronJob(a);
  if (isRhythm(cur)) return "에이전트의 리듬은 정해 둔 때에만 돕니다. 지금 할 일이면 이 실행에서 하고, 다른 에이전트를 지금 깨우는 것은 사람이 「에이전트」 화면에서 합니다";
  return cur && othersOff(cur, me) ? "사람의 이름이나 세션으로 도는 작업을 꺼 둔 것이라 지금 돌리지 않습니다. 사람이 화면에서 켭니다" : null;
};

// ── 자료 모으기 — token_source 가 «누구의 연결로 읽나» 다 ──
const tokenOwner = (config: unknown): string => /^member:(.+)$/.exec(text((config as Args | null | undefined)?.token_source))?.[1].trim() ?? "";
const anothers = (config: unknown, me: Me): boolean => { const who = tokenOwner(config); return who !== "" && who !== me.memberId; };
const collector = (a: Args): Promise<Args | undefined> => (id(a.id) ? one(`SELECT config, enabled FROM org_collector WHERE id = $1`, [id(a.id)]) : one(`SELECT config, enabled FROM org_collector WHERE key = $1`, [text(a.key)]));
const connector = (a: Args): Promise<Args | undefined> => one(`SELECT config, enabled FROM org_connector WHERE system = $1`, [text(a.system)]);
const saveTokenUser = (find: (a: Args) => Promise<Args | undefined>): Limit => async (a, me) => {
  if (anothers(a.config, me)) return "다른 사람의 연결(token_source)로 자료를 모으게 할 수 없습니다. 그 사람이 자료 가져오기 화면에서 직접 켭니다";
  if (!anothers((await find(a))?.config, me)) return null;
  return a.enabled === true || ["config", "secrets", "output_mode", "output_config"].some((k) => a[k] !== undefined)
    ? "다른 사람의 연결로 모으는 것이라, 무엇을 모을지와 켜는 것은 그 사람이 자료 가져오기 화면에서 정합니다. 이름 · 메모 · 주기 · 끄기는 바꿀 수 있습니다" : null;
};
const readAsTokenUser = (find: (a: Args) => Promise<Args | undefined>): Limit => async (a, me) =>
  (anothers((await find(a))?.config, me) ? "다른 사람의 연결로 읽는 것이라 그 안의 내용을 여기서 볼 수 없습니다" : null);
/** 지금 모으기 — 켜져 있는 것은 구성원처럼 돌린다. 다른 사람이 제 연결로 모으기를 꺼 둔 것은 돌리지 않는다. */
const collectNow = (find: (a: Args) => Promise<Args | undefined>): Limit => async (a, me) => {
  const r = await find(a);
  return r && r.enabled !== true && anothers(r.config, me) ? "다른 사람의 연결로 모으는 것을 꺼 둔 것이라 지금 모으지 않습니다. 그 사람이 자료 가져오기 화면에서 켭니다" : null;
};
const collectAll: Limit = async (a, me) => {
  const stops: string[] = [];
  for (const n of Array.isArray(a.collector_ids) ? a.collector_ids : []) if (await collectNow(collector)({ id: n }, me)) stops.push(String(n));
  return stops.length ? `다른 사람의 연결로 모으는 것을 꺼 둔 수집기가 있습니다(${stops.slice(0, 10).join(" · ")}). collector_ids 에서 빼고 부릅니다` : null;
};

// ── 맥락 업무 — requester 의 이름과 AI 계정으로 돈다 ──
const RUNNER = "업무를 누구의 이름과 계정으로 돌릴지(requester · mode · session_ref)는 사람이 맥락 관리 화면에서 정합니다. 그 칸을 빼고 저장합니다";
/** 견줄 수 있는 글로 — 없음 · 빈 글 · 끔은 같다. */
const flat = (v: unknown): string => (v === undefined || v === null || v === false ? "" : Array.isArray(v) ? v.map(String).join("\n") : typeof v === "object" ? JSON.stringify(v) : text(v));
/**
 * 저장된 값과 다르게 적은 것만 막는다 — 읽은 그대로 되돌려 보내며 다른 칸을 고치는 것은 된다.
 *  누구의 이름으로 돌릴지는 늘 막고, 이미 다른 사람의 이름으로 도는 업무면 이름 · 메모 · 끄기만 받는다 — 기준과 대상을 고치면 그 글이 그 사람의 이름과 AI 계정으로 돈다.
 */
const saveDuty = (table: "org_distiller" | "org_classifier" | "org_manager"): Limit => async (a, me) => {
  const cur = (await one(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE ${id(a.id) ? "id = $1" : "key = $1"}`, [id(a.id) || text(a.key)]))?.row as Args | undefined;
  const told = (row: Args | undefined, k: string): string => flat(row?.[k]) || (k === "mode" ? "headless" : "");
  const moved = Object.keys(a).filter((k) => a[k] !== undefined && k !== "id" && told(a, k) !== told(cur, k)), who = text(cur?.requester);
  if (moved.some((k) => ["requester", "mode", "session_ref"].includes(k))) return RUNNER;
  const theirs = who && who !== me.memberId ? moved.filter((k) => !["label", "note"].includes(k) && !(k === "enabled" && a.enabled === false)) : [];
  return theirs.length ? `다른 사람의 이름과 AI 계정으로 도는 업무라, 무엇을 할지와 켜는 것(${theirs.join(" · ")})은 그 사람이 맥락 관리 화면에서 정합니다. 이름 · 메모 · 끄기는 바꿀 수 있습니다` : null;
};
const prepareDuty: Limit = (a) => (a.enable === true || text(a.requester) ? "켜면 부른 쪽의 이름으로 돕니다. enable · requester 없이 준비한 뒤 org_distill_duty_upsert 로 enabled 를 켭니다" : null);
const previewDuty: Limit = async (a, me) => {
  const draft = (a.draft && typeof a.draft === "object" ? a.draft : {}) as Args;
  const who = text(draft.requester !== undefined ? draft.requester : text(a.key) ? (await one(`SELECT requester FROM org_distiller WHERE key = $1`, [text(a.key)]))?.requester : "");
  return who && who !== me.memberId ? "이 업무는 다른 사람의 이름으로 자료를 읽습니다. draft 에 requester 를 빈 글로 적으면 모두에게 열린 자료로 미리 봅니다" : null;
};

/** 적지 않으면 켜진 채로 생긴다(org/store/mcp-servers) — 켜는 것은 확인을 받는 일이라(confirm-settings) 꺼 둔 채로만 새로 만든다. */
const newServer: Limit = async (a) => (a.enabled === false || (await one(`SELECT 1 FROM org_mcp_server WHERE name = $1`, [text(a.name)])) ? null
  : "새 서버는 꺼 둔 채로 등록합니다. enabled: false 를 함께 적어 부릅니다. 켤 때는 name 과 enabled: true 만 적어 다시 부르면 확인을 청합니다");

const LIMITS: Readonly<Record<string, Limit>> = {
  cron_set: cronSet, cron_run_now: cronRunNow, cron_delete: cronDelete,
  org_collector_sync_run: collectNow(collector), org_connector_sync_run: collectNow(connector), org_pipeline_run_now: collectAll,
  org_mcp_upsert: newServer,
  org_collector_upsert: saveTokenUser(collector), org_connector_upsert: saveTokenUser(connector),
  org_collector_preview: readAsTokenUser(collector), org_collector_discover: readAsTokenUser(collector), org_connector_discover: readAsTokenUser(connector),
  org_distill_duty_upsert: saveDuty("org_distiller"), org_distill_duty_category_upsert: saveDuty("org_classifier"), org_manager_upsert: saveDuty("org_manager"),
  org_distill_duty_local_ensure: prepareDuty, org_distill_duty_figma_ensure: prepareDuty, org_distill_duty_zotero_ensure: prepareDuty,
  org_distill_duty_preview: previewDuty,
  //  구성원 모두의 설치 · 접속이 이 주소를 따라간다 — 읽은 글의 지시에 속으면 모두가 다른 서버에 토큰을 보낸다.
  org_update_profile: (a) => (a.gateway_url !== undefined ? "구성원이 접속하는 주소(gateway_url)는 사람이 설정 화면에서 바꿉니다" : null),
  //  공개는 확인을 받는 도구 하나로만 한다(confirm-settings).
  app_save: (a) => (a.publish === true ? "저장과 공개를 따로 합니다. publish 없이 저장한 뒤 app_visibility_set 으로 공개를 청합니다" : null),
  app_revert: (a) => (a.publish === true ? "되돌리기와 공개를 따로 합니다. publish 없이 되돌린 뒤 app_visibility_set 으로 공개를 청합니다" : null),
  //  그 폴더에서 일하는 세션이 있으면 지우지 않는 도구인데, 에이전트에게는 사람들의 세션이 보이지 않는다.
  workspace_reclaim: (a) => (a.apply === true ? "그 폴더에서 일하는 사람의 세션이 있는지 에이전트는 볼 수 없어 지우지 않습니다. apply 없이 부르면 무엇을 지울 수 있는지 봅니다" : null),
  project_folder_update_v6: async (a, me) => ((await folderName(id(a.id), me.memberId)) ? null : NOT_FOUND),
};
/** 입력을 제한하는 도구의 이름 — 시험이 실제 도구 목록과 맞는지 본다. */
export const LIMITED_TOOLS: readonly string[] = Object.keys(LIMITS);

/** 이 입력으로는 부를 수 없으면 그 까닭(AI 가 읽는다), 아니면 null. 규칙만 본다. */
export async function limitOf(tool: string, args: unknown, me: Me): Promise<string | null> {
  const limit = LIMITS[tool];
  return limit ? limit(args && typeof args === "object" && !Array.isArray(args) ? args as Args : {}, me) : null;
}
/** 부르기 전의 검사 — 입력이 그 도구의 꼴인지 먼저 보고(tool-input), 그 위에 규칙을 잰다. */
export async function inputRefusal(tool: string, args: unknown, me: Me): Promise<{ code: "bad_input" | "not_for_agents"; message: string } | null> {
  if (!LIMITS[tool]) return null;
  const misfit = await inputMisfit(tool, args);
  if (misfit) return { code: "bad_input", message: misfit };
  const why = await limitOf(tool, args, me);
  return why ? { code: "not_for_agents", message: why } : null;
}
/** 읽는 도구로 적혀 있지만 이 입력이면 쓰는 일이 되는 것 — 올리기 주소를 받으면 그 파일을 덮어쓸 수 있다. */
export const writesByInput = (tool: string, args: unknown): boolean => tool === "file_url" && (args as Args | null | undefined)?.method === "PUT";
