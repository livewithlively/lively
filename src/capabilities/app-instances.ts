// AppInstance capability(#1780 v2.1) — 설치된 AppPackage와 탭에 열리는 실행 단위를 분리한다.
// 프로젝트 소속은 instance의 nullable 맥락이며 권한이 아니다: 연결·조회 때 프로젝트 존재와 가시성을 다시 확인한다.
import { z } from "zod";
import { itemsPool } from "../db/client.js";
import type { LivelyUser } from "../context.js";
import type { Capability, CapabilityCtx } from "./types.js";
import { HttpError } from "./rest-util.js";
import { canSeeProjectRow } from "../v6/visibility.js";
import { listSessions } from "../terminal/terminal-sessions.js";
import { getSessionState, sessionListRowsFor, type SessionListRow } from "../sessions/session-state.js";
import { parseAppManifest, type LivelyAppManifest } from "../apps/manifest.js";
import { appIconOf } from "../apps/builtin-decl.js";
import { serverDeclOf } from "../apps/app-server-config.js";
import { appViewFor, canSeeApp } from "../apps/visibility.js";
import { asPublished, viewAppFor } from "../apps/app-view.js";
import { normalizeInstanceProject, normalizeInstanceState } from "../apps/instance-policy.js";
import * as apps from "../org/store/apps.js";
import * as instances from "../org/store/app-instances.js";
import { resolveWorkerPlacement, startWorkerForInstance, stopWorkerForInstance, workerRunForInstance, workerRunsForInstances } from "../apps/worker-service.js";
import { nodeOnline, nodeSessionsFor, nodeSupports } from "../node/registry.js";
import { getNode } from "../node/store.js";
import { nodeOpenTo } from "../node/node-access.js";

const INSTANCE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUBJECT_RE = /^[A-Za-z0-9._:-]{1,160}$/;
const actorOf = (user: LivelyUser): string => user?.userId || user?.email || "unknown";

function instanceId(value: unknown): string {
  const id = String(value ?? "").trim();
  if (!INSTANCE_ID_RE.test(id)) throw new HttpError(400, "instance_id 형식 오류");
  return id;
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > max) throw new HttpError(400, `문자열은 ${max}자 이하여야 합니다`);
  return text;
}

function projectFilter(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "null" || value === "") return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "project_id 는 양의 정수 또는 null 이어야 합니다");
  return id;
}

async function activeApp(appId: unknown): Promise<{ app: apps.OrgApp; manifest: LivelyAppManifest }> {
  const id = String(appId ?? "").trim();
  if (!id) throw new HttpError(400, "app_id 가 필요합니다");
  const app = await apps.getApp(id);
  if (!app) throw new HttpError(404, `앱 없음: ${id}`);
  if (app.status !== "active" || !app.enabled) throw new HttpError(409, `앱 '${id}' 이 활성 상태가 아닙니다`);
  return { app, manifest: parseAppManifest(app.manifest) };
}

async function assertProject(projectId: number | null, ctx?: CapabilityCtx): Promise<void> {
  if (projectId === null) return;
  const exists = (await itemsPool.query("SELECT 1 FROM project WHERE id=$1 AND level='project'", [projectId])).rows.length > 0;
  if (!exists || !(await canSeeProjectRow(projectId, ctx?.viewer ?? null))) {
    throw new HttpError(404, `프로젝트 #${projectId} 없음`);
  }
}

async function visibleSessionMeta(sessionId: string, user: LivelyUser): Promise<{ projectId: number | null; appId: string }> {
  const owner = actorOf(user);
  const desired = await getSessionState(sessionId);
  if (desired?.owner === owner) return { projectId: desired.project_id ?? null, appId: desired.app_id || "ai-session" };
  const live = (await listSessions(user)).find((s) => s.id === sessionId);
  if (!live) throw new HttpError(404, `세션 없음: ${sessionId}`);
  return {
    projectId: live.projectId && live.projectId > 0 ? Number(live.projectId) : null,
    appId: live.appId || "ai-session",
  };
}

function publicAppMeta(app: apps.OrgApp, manifest: LivelyAppManifest): Record<string, unknown> {
  const source = (app.source ?? {}) as { kind?: unknown };
  const builtin = source.kind === "builtin";
  return {
    id: app.id,
    title: app.title,
    source: { kind: builtin ? "builtin" : "installed" },
    instances: manifest.instances,
    system: builtin ? (manifest.system ?? null) : null,
    runtime: manifest.runtime ? { kind: "worker", placement: manifest.runtime.placement,
      idle_timeout_sec: manifest.runtime.idle_timeout_sec, memory_mb: manifest.runtime.memory_mb } : null,
    ui: { pages: manifest.ui.pages.map((p) => ({ key: p.key, title: p.title, display: p.display })) },
    //  #4485 후속 — 서버가 화면을 만드는 앱(web.server): 화면 파일(ui.pages)이 없어도 화면 앱이다.
    server: serverDeclOf(manifest) !== null,
    icon: appIconOf(app),   // #4769 — 사이드바의 설치한 앱 줄이 그 앱의 그림을 그린다
  };
}

async function decorate(instance: instances.AppInstanceRow): Promise<Record<string, unknown>> {
  const { app } = await activeApp(instance.app_id);
  //  #4667 인스턴스 주인이 보는 판의 제목 · 화면 목록 — 공개 앱에 남의 초안이 걸려 있으면 공개 판의 것(초안이 새지 않게 · 격리 리뷰 NB-6).
  const shown = (await viewAppFor(app, { userId: instance.owner_member })).app;
  return { ...instance, app: publicAppMeta(shown, parseAppManifest(shown.manifest)), worker: await workerRunForInstance(instance.id) };
}

// ── 목록 장식 — 왕복을 **행 수에 비례시키지 않는다**(#2234) ──────────────────────
//  종전엔 행마다 decorate() 를 순차로 await 했다: 인스턴스당 org_app 1회 + worker run 2회.
//  실측 2026-08-27(dev, jang 계정 92건): 이 목록 하나가 **4.38초**(같은 판의 다른 다섯 축은 0.07~0.44초).
//  이 축은 부팅 첫 그림의 배리어에 함께 묶여 있어(web/v2/main.ts loadData) 그 4.4초가 그대로 첫 화면의
//  '아무것도 모르는 상태'가 됐다 — 좌측 세션 행이 전부 unresolved 로 떨어져 이름은 브라우저 기억으로,
//  소속 줄은 'AI 세션' 으로 그려진다(원준 신고 2026-08-27 스크린샷이 그 창이다).
//  ⚠ **판정은 그대로**여야 한다: 앱이 없으면 404, 활성이 아니면 409 — 목록은 그 행만 건너뛴다.
async function decorateAll(rows: instances.AppInstanceRow[]): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  if (!rows.length) return out;
  const [installed, workers] = await Promise.all([
    apps.listApps(),
    workerRunsForInstances(rows.map((r) => r.id)),
  ]);
  const byId = new Map(installed.map((a) => [a.id, a]));
  //  #4667 공개 판을 볼 주인의 앱만 판 머리를 한 번에 읽는다 — 초안이 없는 앱(거의 전부)은 추가 조회가 없다.
  const pubFor = (r: instances.AppInstanceRow): boolean => { const a = byId.get(r.app_id); return !!a && appViewFor(a, { userId: r.owner_member }) === "published"; };
  const heads = await apps.listPublishedHeads([...new Set(rows.filter(pubFor).map((r) => r.app_id))]);
  const meta = new Map<string, Record<string, unknown> | null>();   // (app_id, 주인, 공개 판?) → 공개 메타(못 쓰는 앱이면 null)
  for (const r of rows) {
    const head = pubFor(r) ? heads.get(r.app_id) : undefined;
    const key = `${r.app_id}\0${r.owner_member}\0${head ? 1 : 0}`;   // 보이는지 · 어느 판인지가 주인마다 다르다
    if (!meta.has(key)) {
      const app = byId.get(r.app_id);
      //  activeApp() 과 같은 문턱 — 없거나 비활성인 앱의 인스턴스는 목록에서 뺀다(위 머리말). #4667 주인이 못 보는 앱(남의 나만 보는 앱)도 뺀다.
      const usable = app && app.status === "active" && app.enabled && canSeeApp(app, { userId: r.owner_member });
      const shown = usable && head ? asPublished(app, head) : app;
      meta.set(key, usable && shown ? publicAppMeta(shown, parseAppManifest(shown.manifest)) : null);
    }
    const app = meta.get(key);
    if (!app) continue;
    out.set(r.id, { ...r, app, worker: workers.get(r.id) ?? null });
  }
  return out;
}

function requestedExecution(value: unknown): { kind: "central" | "remote"; node_id?: string } | null {
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "execution 은 객체여야 합니다");
  const x = value as Record<string, unknown>;
  if (x.kind !== "central" && x.kind !== "remote") throw new HttpError(400, "execution.kind 는 central 또는 remote 여야 합니다");
  const nodeId = x.node_id == null ? undefined : String(x.node_id).trim();
  return { kind: x.kind, ...(nodeId ? { node_id: nodeId } : {}) };
}

// ── 세션 인스턴스에 **지금의 정본**을 얹는다(#2022) ────────────────────────────────
//  화면이 세션 이름·소속을 아는 길은 세션 목록 응답 하나뿐이었다. 그래서 목록이 오기 전(부팅 첫 그림)과
//  목록에서 빠진 세션(회수·정리된 박스, 오프라인 노드)에서 이름이 `세션 <id꼬리>` 로, 소속이 '프로젝트 없음'
//  으로 떨어졌다 — 정작 그 값은 desired-state(DB)에 그대로 있는데도. 인스턴스 행이 이미 세션 id 를 subject 로
//  쥐고 있으므로 여기서 함께 실어 보낸다. 저장된 title 은 그 순간의 스냅샷이라 늙는다(실측: 'claude · resume',
//  '/status', box id 그대로) — 그래서 **덮지 않고 별도 필드**로 준다. 화면이 정본을 먼저 쓰고 title 은 폴백이다.
//   · subject_label      — 지금의 이름   · subject_project_id — 지금의 소속
//   · subject_state      — 'known'(어느 쪽으로든 아는 세션) | 'gone'(desired-state 도 노드 스냅샷도 없다 = 되살릴 수 없다)
//
//  ⚠ 여기서 **tmux 를 훑지 않는다.** 이 목록은 화면 폴링마다 불리는데(20초), 같은 폴링이 이미
//   /api/ui/terminal/sessions 로 tmux 를 한 번 훑는다 — 두 번째 스캔을 여기에 얹을 이유가 없다.
//   재료는 둘 다 싸다: desired-state 는 세션 목록과 함께 쓰는 행(바뀐 줄만 다시 받는다, #6887), 노드 세션은 게이트웨이 메모리 스냅샷.
//  ⚠ 건별 조회를 만들지 않는다 — 인스턴스 수만큼 왕복하면 목록 한 번이 수십 쿼리가 된다.
//  ⚠ 노출 범위는 세션 목록과 같다 — 내 세션이거나 프로젝트 세션(#452 로 로그인 전원 공개)일 때만 이름을 싣는다.
async function sessionSubjects(
  rows: instances.AppInstanceRow[],
  user: LivelyUser,
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  const sessionRows = rows.filter((r) => r.subject_kind === "session" && !!r.subject_ref);
  if (!sessionRows.length) return out;
  const owner = actorOf(user);
  const ids = sessionRows.map((r) => String(r.subject_ref));
  const states = await sessionListRowsFor(ids).catch(() => new Map<string, SessionListRow>());
  const nodeSeen = new Map(nodeSessionsFor(owner).map((s) => [s.id, s]));
  for (const r of sessionRows) {
    const id = String(r.subject_ref);
    const st = states.get(id);
    const nd = nodeSeen.get(id);
    if (!st && !nd) { out.set(r.id, { subject_state: "gone" }); continue; }
    const mine = !st || st.owner === owner || !!st.project_id;   // 세션 목록과 같은 노출 범위
    const label = mine ? String(st?.label || nd?.label || "").trim() : "";
    const projectId = mine ? (Number(st?.project_id || nd?.projectId || 0) || null) : null;
    out.set(r.id, {
      subject_state: "known",
      // id 를 그대로 쓴 이름은 이름이 아니다 — 화면이 그걸 '아는 이름'으로 오해하지 않게 비워 보낸다.
      subject_label: label && label !== id ? label : null,
      subject_project_id: projectId,
    });
  }
  return out;
}

const listInput = {
  app_id: z.string().optional(),
  project_id: z.number().int().positive().nullable().optional(),
  include_closed: z.boolean().optional(),
  //  #3855·#3857 — 좌측 목록의 보임 축은 «목록에 둠(active)» 과 «치움(closed·user)» 두 가지다. 한 왕복에 함께 싣는다.
  dismissed: z.boolean().optional(),
};
const appInstanceList: Capability = {
  name: "app_instance_list",
  title: "내 앱 인스턴스 목록",
  description: "현재 사용자의 앱 실행 인스턴스를 조회한다. project_id=null 필터는 프로젝트 비소속 인스턴스만 뜻한다.",
  scope: null,
  input: listInput,
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/app-instances"], parse: (req) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    return {
      app_id: q.app_id ? String(q.app_id) : undefined,
      project_id: projectFilter(q.project_id),
      include_closed: q.include_closed === "true",
      dismissed: q.dismissed === "1" || q.dismissed === "true",
    };
  } }] },
  handler: async (input: z.infer<z.ZodObject<typeof listInput>>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const rows = await instances.listAppInstances(actorOf(user), {
      appId: input.app_id,
      projectId: input.project_id,
      includeClosed: input.include_closed,
    });
    // project_id 는 분류·provenance일 뿐 인스턴스 조회 권한이 아니다. 앱 자체가 비활성이면 목록에서만 제외한다(decorateAll).
    const [subjects, decorated] = await Promise.all([sessionSubjects(rows, user), decorateAll(rows)]);
    const visible: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      const face = decorated.get(row.id);
      if (!face) continue;
      visible.push({ ...face, ...(subjects.get(row.id) ?? {}) });
    }
    //  치운 세션은 **id 만** 싣는다 — 폴링마다 오는 판이라 장식·조인을 얹지 않는다(「치운 세션」 화면은 전용 창구가 싣는다).
    if (!input.dismissed) return { instances: visible };
    return { instances: visible, dismissed_sessions: await instances.listDismissedSessionRefs(actorOf(user)) };
  },
};

const createInput = {
  app_id: z.string(),
  project_id: z.number().int().positive().nullable().optional(),
  subject_kind: z.enum(["session"]).optional(),
  subject_ref: z.string().optional(),
  page_key: z.string().optional(),
  title: z.string().optional(),
  state: z.record(z.unknown()).optional(),
  execution: z.object({ kind: z.enum(["central", "remote"]), node_id: z.string().optional() }).optional(),
};
const appInstanceOpen: Capability = {
  name: "app_instance_open",
  title: "앱 인스턴스 열기",
  description: "앱 실행 인스턴스를 만든다. 「세션 목록」 앱은 본인 세션을 subject로 주면 같은 인스턴스를 멱등 확보한다.",
  scope: null,
  input: createInput,
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/app-instances"], parse: (req) => ({ ...((req.body ?? {}) as Record<string, unknown>) }) }] },
  handler: async (input: z.infer<z.ZodObject<typeof createInput>>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const { app, manifest } = await activeApp(input.app_id);
    //  #4667 남이 만들고 있는(나만 보는) 앱으로는 인스턴스를 열지 못한다 — 없는 앱과 같다.
    if (!canSeeApp(app, { userId: String(user?.userId ?? ""), scopes: user?.scopes ?? [] })) throw new HttpError(404, `앱 없음: ${app.id}`);
    let projectId = normalizeInstanceProject(manifest, input.project_id);
    const requested = requestedExecution(input.execution);
    let placement: ReturnType<typeof resolveWorkerPlacement>;
    try { placement = resolveWorkerPlacement(manifest, requested); }
    catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "worker placement 오류"); }
    if (placement?.kind === "remote") {
      const node = await getNode(placement.nodeId!);
      if (!node) throw new HttpError(409, "컴퓨터를 찾을 수 없습니다. 목록에서 지워졌을 수 있습니다. 다른 컴퓨터를 선택해 주세요.");
      if (!node.enabled) throw new HttpError(409, "선택한 컴퓨터는 사용이 꺼져 있습니다. 다른 컴퓨터를 선택해 주세요.");
      if (!nodeOpenTo(node, actorOf(user))) throw new HttpError(403, "쓸 수 없는 컴퓨터입니다. 내가 연결했거나 관리자가 팀에 공유한 컴퓨터를 선택해 주세요.");
      if (!nodeOnline(placement.nodeId!) || !nodeSupports(placement.nodeId!, "startWorker") || !nodeSupports(placement.nodeId!, "stageWorkerChunk")) {
        throw new HttpError(409, !nodeOnline(placement.nodeId!) ? "선택한 컴퓨터가 연결돼 있지 않습니다. 컴퓨터가 켜져 있고 라이블리가 실행 중인지 확인해 주세요." : "선택한 컴퓨터의 라이블리가 옛 버전이라 앱을 실행할 수 없습니다. 그 컴퓨터에서 라이블리를 업데이트해 주세요.");
      }
    }

    let subjectKind: string | null = input.subject_kind ?? null;
    let subjectRef = input.subject_ref ? String(input.subject_ref).trim() : null;
    if ((subjectKind === null) !== (subjectRef === null)) throw new HttpError(400, "subject_kind 와 subject_ref 는 함께 지정해야 합니다");
    if (subjectRef && !SUBJECT_RE.test(subjectRef)) throw new HttpError(400, "subject_ref 형식 오류");
    if (subjectKind === "session") {
      const session = await visibleSessionMeta(subjectRef!, user);
      // 일반 세션은 ai-session builtin, 앱이 띄운 세션은 그 AppPackage가 실행 정체성이다.
      if (app.id !== session.appId) throw new HttpError(409, `이 세션의 앱은 '${session.appId}' 입니다`);
      // 세션의 실제 귀속이 권위다. 클라이언트가 다른 visible 프로젝트를 넣어 화면만 잘못 소속시키는 길을 닫는다.
      projectId = normalizeInstanceProject(manifest, session.projectId);
    }
    if (manifest.instances.multiplicity === "single") {
      subjectKind = "singleton";
      subjectRef = app.id;
    }
    await assertProject(projectId, ctx);

    const result = await instances.createAppInstance({
      appId: app.id,
      owner: actorOf(user),
      projectId,
      subjectKind,
      subjectRef,
      pageKey: optionalText(input.page_key, 64),
      title: optionalText(input.title, 200),
      state: normalizeInstanceState(input.state),
      executionHostKind: placement?.kind ?? null,
      executionHostId: placement?.nodeId ?? null,
      // subject 기반 재-open에서 위치를 생략했다면 기존 위치를 유지한다. 새 인스턴스 INSERT에는 위 기본 위치가 들어간다.
      preserveExecutionOnConflict: requested === null,
    });
    try { await startWorkerForInstance(app, manifest, result.instance); }
    catch (error) {
      await instances.closeAppInstance(result.instance.id, actorOf(user), "system").catch(() => { /* 실패 인스턴스 고아 방지 best-effort */ });
      throw new HttpError(503, `worker 시작 실패: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { instance: await decorate(result.instance), created: result.created };
  },
};

const getInput = { instance_id: z.string() };
const appInstanceGet: Capability = {
  name: "app_instance_get",
  title: "앱 인스턴스 조회",
  description: "현재 사용자가 소유한 앱 인스턴스와 신뢰 가능한 셸 메타데이터를 조회한다.",
  scope: null,
  input: getInput,
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/app-instances/:id"], parse: (req) => ({ instance_id: (req.params as Record<string, string>)?.id }) }] },
  handler: async (input: z.infer<z.ZodObject<typeof getInput>>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const found = await instances.getAppInstance(instanceId(input.instance_id), actorOf(user));
    if (!found) throw new HttpError(404, "앱 인스턴스가 없습니다");
    return { instance: await decorate(found) };
  },
};

const updateInput = {
  instance_id: z.string(),
  title: z.string().nullable().optional(),
  page_key: z.string().nullable().optional(),
  state: z.record(z.unknown()).optional(),
};
const appInstanceUpdate: Capability = {
  name: "app_instance_update",
  title: "앱 인스턴스 상태 수정",
  description: "현재 사용자가 소유한 앱 인스턴스의 표시 제목·페이지·복원 상태를 부분 수정한다.",
  scope: null,
  input: updateInput,
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/app-instances/:id/update"], parse: (req) => ({
    ...((req.body ?? {}) as Record<string, unknown>), instance_id: (req.params as Record<string, string>)?.id,
  }) }] },
  handler: async (input: z.infer<z.ZodObject<typeof updateInput>>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const id = instanceId(input.instance_id);
    const before = await instances.getAppInstance(id, actorOf(user));
    if (!before) throw new HttpError(404, "앱 인스턴스가 없습니다");
    const updated = await instances.patchAppInstance(id, actorOf(user), {
      title: optionalText(input.title, 200),
      pageKey: optionalText(input.page_key, 64),
      state: normalizeInstanceState(input.state),
    });
    if (!updated) throw new HttpError(400, "병합된 state 는 128KiB 이하여야 합니다");
    return { instance: await decorate(updated!) };
  },
};

const projectInput = { instance_id: z.string(), project_id: z.number().int().positive().nullable() };
const appInstanceSetProject: Capability = {
  name: "app_instance_set_project",
  title: "앱 인스턴스 프로젝트 소속 변경",
  description: "앱 인스턴스를 프로젝트에 소속시키거나(project_id), 비소속으로 되돌린다(null). 앱 정책과 프로젝트 가시성을 집행한다.",
  scope: null,
  input: projectInput,
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/app-instances/:id/project"], parse: (req) => ({
    instance_id: (req.params as Record<string, string>)?.id,
    project_id: (req.body as Record<string, unknown>)?.project_id ?? null,
  }) }] },
  handler: async (input: z.infer<z.ZodObject<typeof projectInput>>, user: LivelyUser, ctx?: CapabilityCtx) => {
    const id = instanceId(input.instance_id);
    const before = await instances.getAppInstance(id, actorOf(user));
    if (!before) throw new HttpError(404, "앱 인스턴스가 없습니다");
    if (before.subject_kind === "session") {
      throw new HttpError(409, "세션에서 연 앱은 그 세션의 프로젝트를 따릅니다. 세션의 프로젝트를 바꿔 주세요.");
    }
    const { manifest } = await activeApp(before.app_id);
    const projectId = normalizeInstanceProject(manifest, input.project_id);
    await assertProject(projectId, ctx);
    const updated = await instances.setAppInstanceProject(id, actorOf(user), projectId);
    return { instance: await decorate(updated!) };
  },
};

const closeInput = { instance_id: z.string() };
const appInstanceClose: Capability = {
  name: "app_instance_close",
  title: "앱 인스턴스 닫기",
  description: "현재 사용자가 소유한 앱 인스턴스를 닫힌 상태로 바꾼다. subject가 있는 인스턴스는 다시 열면 같은 정체성으로 복원된다.",
  scope: null,
  input: closeInput,
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/app-instances/:id/close"], parse: (req) => ({ instance_id: (req.params as Record<string, string>)?.id }) }] },
  handler: async (input: z.infer<z.ZodObject<typeof closeInput>>, user: LivelyUser) => {
    const id = instanceId(input.instance_id);
    const before = await instances.getAppInstance(id, actorOf(user));
    if (!before) throw new HttpError(404, "앱 인스턴스가 없습니다");
    try { await stopWorkerForInstance(id, "instance_closed"); }
    catch (error) { throw new HttpError(503, `worker 종료 실패: ${error instanceof Error ? error.message : String(error)}`); }
    if (!(await instances.closeAppInstance(id, actorOf(user), "user"))) throw new HttpError(404, "앱 인스턴스가 없습니다");
    return { ok: true, instance_id: id };
  },
};

// ── #3855·#3857 세션의 «보임 축» — 사람이 목록에서 치우고, 보고, 되돌리는 창구 ─────────────────────
//  정본은 org_app_instance 다: 내 세션 인스턴스 active = «목록에 둠», closed·사유 user = «치움».
//  ⚠ 세션·박스를 절대 안 건드린다. 실행 축(회수·종료)은 정책이 하고, 보임 축은 사람만 바꾼다(상민님 결정 2026-09-10).
//  ⚠ 남의 세션 id 를 넣어도 바뀌는 것은 **내 행**뿐이다(owner=나) — 그래서 세션 가시성 조회를 여기서 다시 하지 않는다.
//   이름·소속을 싣는 자리(sessionSubjects)가 이미 세션 목록과 같은 노출 범위를 지킨다.
const SESSION_IDS_MAX = 1000;
function sessionIdList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, "session_ids 는 배열이어야 합니다");
  const ids = [...new Set(value.map((v) => String(v ?? "").trim()).filter(Boolean))];
  if (!ids.length) throw new HttpError(400, "session_ids 가 비었습니다");
  if (ids.length > SESSION_IDS_MAX) throw new HttpError(400, `session_ids 는 ${SESSION_IDS_MAX}개 이하여야 합니다`);
  for (const id of ids) if (!SUBJECT_RE.test(id)) throw new HttpError(400, "session_ids 형식 오류");
  return ids;
}
const sessionIdsInput = { session_ids: z.array(z.string()).min(1).max(SESSION_IDS_MAX) };

const appInstanceSessionDismiss: Capability = {
  name: "app_instance_session_dismiss",
  title: "세션을 내 목록에서 치우기",
  description: "내 좌측 목록에서 세션을 치운다(세션은 그대로 돈다). 상태가 바뀌어도 저절로 돌아오지 않고, 되돌리기나 다시 열기로만 돌아온다.",
  scope: null,
  input: sessionIdsInput,
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/app-instances/sessions/dismiss"], parse: (req) => ({ session_ids: (req.body as Record<string, unknown>)?.session_ids }) }] },
  handler: async (input: z.infer<z.ZodObject<typeof sessionIdsInput>>, user: LivelyUser) => {
    const n = await instances.dismissSessionInstances(actorOf(user), sessionIdList(input.session_ids));
    return { ok: true, dismissed: n };
  },
};

const appInstanceSessionRestore: Capability = {
  name: "app_instance_session_restore",
  title: "치운 세션을 내 목록으로 되돌리기",
  description: "내가 치운 세션을 좌측 목록으로 되돌린다. 시스템이 닫은 인스턴스(되살리기·완전 삭제 등)는 되살리지 않는다.",
  scope: null,
  input: sessionIdsInput,
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/app-instances/sessions/restore"], parse: (req) => ({ session_ids: (req.body as Record<string, unknown>)?.session_ids }) }] },
  handler: async (input: z.infer<z.ZodObject<typeof sessionIdsInput>>, user: LivelyUser) => {
    const n = await instances.reopenSessionInstances(actorOf(user), sessionIdList(input.session_ids));
    return { ok: true, restored: n };
  },
};

const appInstanceSessionDismissedList: Capability = {
  name: "app_instance_session_dismissed_list",
  title: "내가 치운 세션 목록",
  description: "내가 좌측 목록에서 치운 세션(사유 user)을 치운 순서로 돌려준다. 지금의 이름·소속·되살릴 수 있는지(subject_state)를 함께 싣는다.",
  scope: null,
  input: {},
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/app-instances/sessions/dismissed"], parse: () => ({}) }] },
  handler: async (_input: Record<string, never>, user: LivelyUser) => {
    const rows = await instances.listDismissedSessionInstances(actorOf(user));
    const subjects = await sessionSubjects(rows, user);
    return { sessions: rows.map((r) => ({
      id: r.id, session_id: r.subject_ref, app_id: r.app_id, title: r.title, closed_at: r.closed_at,
      ...(subjects.get(r.id) ?? {}),
    })) };
  },
};

export const appInstanceCapabilities: Capability[] = [
  appInstanceList, appInstanceOpen, appInstanceGet, appInstanceUpdate, appInstanceSetProject, appInstanceClose,
  appInstanceSessionDismiss, appInstanceSessionRestore, appInstanceSessionDismissedList,
];
