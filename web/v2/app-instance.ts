// v2 AppInstance 클라이언트(#1780 v2.1) — 상단 탭 하나가 이 실행 인스턴스 하나를 연다.
// AppPackage 설치와 분리되어 같은 앱을 여러 번, 서로 다른 프로젝트 맥락으로 열 수 있다.
import { api, el, state, toast } from '../core.js';
import { productOn, viewOf } from '../lib/product-routes.js';
import { josa } from '../lib/studio-flow.js';   // «을(를)» 대신 받침으로 고른 조사(점검 7-3)

export interface AppWorkerRuntime {
  kind: 'worker';
  placement: 'any' | 'central' | 'remote';
  idle_timeout_sec: number;
  memory_mb: number;
}

export interface AppWorkerRun {
  id: string;
  status: 'prepared' | 'starting' | 'ready' | 'idle' | 'running' | 'stopping' | 'stopped' | 'failed';
  host_kind: 'central' | 'remote';
  host_id: string | null;
  pid: number | null;
  exit_code: number | null;
  reason: string | null;
  started_at: string | null;
  ready_at: string | null;
  stopped_at: string | null;
}

export type AppExecution = { kind: 'central' } | { kind: 'remote'; node_id: string };

export interface AppInstanceRecord {
  id: string;
  app_id: string;
  owner_member: string;
  project_id: number | null;
  subject_kind: string | null;
  subject_ref: string | null;
  page_key: string | null;
  title: string | null;
  // ── 세션 인스턴스의 **지금의 정본**(#2022) — 서버가 desired-state(DB)/라이브를 조인해 실어 준다.
  //  위 title 은 인스턴스를 연 그 순간의 스냅샷이라 늙는다(실측 'claude · resume'·'/status'·box id 그대로).
  //  세션이 목록에 아직·영영 없을 때 화면은 이 값으로 이름·소속을 그린다(main.ts sessFallback).
  subject_label?: string | null;
  subject_project_id?: number | null;
  subject_state?: 'live' | 'restorable' | 'gone';
  state: Record<string, unknown>;
  execution_host_kind: 'central' | 'remote' | null;
  execution_host_id: string | null;
  status: 'active' | 'closed';
  closed_at?: string | null;
  //  #3857 — 왜 닫혔나. 'user' = 사람이 목록에서 치웠다 · 나머지는 시스템 뒷정리(restore·kill·purge·janitor·system).
  closed_reason?: string | null;
  worker: AppWorkerRun | null;
  created_at?: string | null;
  updated_at?: string | null;   // 좌측 목록의 정렬 키(#1883) — 창이 없어도 최근 활동 순으로 선다.
  app: {
    id: string;
    title: string;
    source: { kind: 'builtin' | 'installed' };
    instances: { project: 'global' | 'optional' | 'required'; multiplicity: 'single' | 'multiple' };
    system: { renderer: 'session' | 'browser' | 'classic'; route?: string; home?: string } | null;
    runtime: AppWorkerRuntime | null;
    ui: { pages: Array<{ key: string; title: string; display: string[] }> };
    server?: boolean;   // #4485 후속 — 서버가 화면을 만드는 앱(web.server · 옛 게이트웨이는 없다)
    icon?: { path: string; color: string; color_dark?: string } | null;   // #4769 선언한 앱 아이콘
  };
}

function instanceEnabled(row: AppInstanceRecord): boolean {
  return !!row && (row.app?.source?.kind !== 'builtin' || productOn(state.me, row.app_id));
}

const cache = new Map<string, AppInstanceRecord>();
export function cachedAppInstance(id: string): AppInstanceRecord | null {
  const row = cache.get(id);
  return row && instanceEnabled(row) ? row : null;
}
function remember(instance: AppInstanceRecord): AppInstanceRecord { cache.set(instance.id, instance); return instance; }

/**
 * 내 앱 인스턴스 목록(#1780 v2.2 §2.2) — status=active 만. 창(탭)이 없어도 인스턴스는 살아 있으므로
 *  좌측 목록은 이 서버 사실을 읽는다(브라우저 탭 목록이 아니다, #1883).
 */
export async function listAppInstances(): Promise<AppInstanceRecord[]> {
  //  #3855·#3857 — 보임 축의 나머지 반쪽(내가 치운 세션 id)을 **같은 왕복**에 받는다. 두 판을 따로 받으면
  //   한쪽만 도착한 틱에 «목록에 둠» 과 «치움» 이 서로 다른 시점의 사실로 섞인다.
  //  revalidate(#4989) — 셸이 8초마다 다시 묻는 목록이다. 같은 답이면 서버가 본문 없이 304 로 답한다(lib/net.ts 머리말).
  const out: any = await api('/api/ui/app-instances?dismissed=1', { revalidate: true });
  const rows: AppInstanceRecord[] = Array.isArray(out?.instances) ? out.instances.filter(instanceEnabled) : [];
  for (const r of rows) if (r && r.id) remember(r);
  //  치운 세션 id 는 **그 판의 배열에 묶어** 돌려준다(dismissedRefsOf, #3870). 읽기는 겹쳐 뜬다 — 모듈 변수 하나에 두면
  //   «마지막에 도착한 판» 의 값이 되어, 셸이 제 판을 적을 때 다른 판의 치움과 섞인다(위 «한 왕복» 이 깨진다).
  if (Array.isArray(out?.dismissed_sessions)) dismissedOf.set(rows, out.dismissed_sessions.map((x: unknown) => String(x)));
  return rows;
}

const dismissedOf = new WeakMap<AppInstanceRecord[], string[]>();
/**
 * listAppInstances 가 돌려준 **바로 그 배열**과 한 왕복에 온, 내가 치운 세션 id(#3857).
 *  ⚠ 서버가 안 실어 보낸 판이면 null — 부르는 쪽은 직전 값을 그대로 쓴다. 빈 집합으로 덮으면 치운 세션이 한 틱에
 *   전부 되살아난다(#869 의 «못 본 판» 과 같은 모양).
 */
export function dismissedRefsOf(rows: AppInstanceRecord[]): string[] | null { return dismissedOf.get(rows) || null; }

/** 세션을 내 목록에서 치운다(#3857) — 세션은 그대로 돈다. 서버 정본(org_app_instance 사유 user)에 적는다. */
export async function dismissSessions(sessionIds: string[]): Promise<number> {
  const out: any = await api('/api/ui/app-instances/sessions/dismiss', { method: 'POST', body: JSON.stringify({ session_ids: sessionIds }) });
  return Number(out?.dismissed) || 0;
}

/** 치운 세션을 목록으로 되돌린다(#3857). 사람이 치운 것만 되돌아온다. */
export async function restoreDismissedSessions(sessionIds: string[]): Promise<number> {
  const out: any = await api('/api/ui/app-instances/sessions/restore', { method: 'POST', body: JSON.stringify({ session_ids: sessionIds }) });
  return Number(out?.restored) || 0;
}

export interface DismissedSession {
  id: string;
  session_id: string;
  app_id: string;
  title: string | null;
  closed_at: string | null;
  subject_label?: string | null;
  subject_project_id?: number | null;
  subject_state?: 'known' | 'gone';
}
/** 「치운 세션」 화면의 재료 — 치운 순서(최근 먼저), 지금의 이름·소속과 함께. */
export async function listDismissedSessions(): Promise<DismissedSession[]> {
  const out: any = await api('/api/ui/app-instances/sessions/dismissed');
  return Array.isArray(out?.sessions) ? out.sessions : [];
}

export async function getAppInstance(id: string): Promise<AppInstanceRecord> {
  const out: any = await api('/api/ui/app-instances/' + encodeURIComponent(id));
  if (!out?.instance?.id) throw new Error('앱 화면 정보를 받지 못했어요.');
  if (!instanceEnabled(out.instance)) throw Object.assign(new Error('이 웍스에서는 이 앱을 사용할 수 없어요.'), { status: 403 });
  return remember(out.instance as AppInstanceRecord);
}

export async function createAppInstance(appId: string, opts?: {
  projectId?: number | null;
  subjectKind?: 'session';
  subjectRef?: string;
  page?: string;
  title?: string;
  state?: Record<string, unknown>;
  execution?: AppExecution;
}): Promise<AppInstanceRecord> {
  const out: any = await api('/api/ui/app-instances', {
    method: 'POST',
    body: JSON.stringify({
      app_id: appId,
      project_id: opts?.projectId ?? null,
      ...(opts?.subjectKind ? { subject_kind: opts.subjectKind, subject_ref: opts.subjectRef } : {}),
      ...(opts?.page ? { page_key: opts.page } : {}),
      ...(opts?.title ? { title: opts.title } : {}),
      ...(opts?.state ? { state: opts.state } : {}),
      ...(opts?.execution ? { execution: opts.execution } : {}),
    }),
  });
  if (!out?.instance?.id) throw new Error('앱 화면을 만들지 못했어요.');
  return remember(out.instance as AppInstanceRecord);
}

/** 기존 세션 route를 ai-session builtin AppInstance로 멱등 등록한다. 화면 렌더 실패와 결합하지 않게 호출자가 오류를 처리한다.
 *  ⚠ 이름을 **모르면 안 보낸다**(#2022) — 서버는 conflict 시 title 을 COALESCE 로 덮으므로, 세션 목록이 늦은
 *   한 판이 자리표시자('AI 세션')를 저장된 멀쩡한 이름 위에 굳혀 버린다. 안 보내면 이전 값이 그대로 산다. */
export function ensureSessionAppInstance(appId: string, sessionId: string, opts?: { projectId?: number | null; title?: string; execution?: AppExecution }): Promise<AppInstanceRecord> {
  return createAppInstance(appId || 'ai-session', {
    projectId: opts?.projectId ?? null,
    subjectKind: 'session',
    subjectRef: sessionId,
    ...(opts?.title ? { title: opts.title } : {}),
    execution: opts?.execution,
  });
}

/** 설치된 앱을 새 실행 인스턴스로 열고 그 인스턴스 route로 이동한다. */
export async function openInstalledApp(app: {
  id: string;
  title: string;
  pages?: Array<{ key: string }>;
  runtime?: AppWorkerRuntime | null;
  system?: { renderer?: string; home?: string } | null;
}, projectId?: number | null, extra?: {
  /** #4769 앱에 줄 값(#/open/<앱>?… 의 물음표 뒤) — 인스턴스 state 로 실어 앱이 lively.state 로 읽는다. */
  state?: Record<string, unknown>;
  /** 주소를 바꾸는 법 — 없으면 location.hash. 라우터 안에서 부르면 replace 로 넘겨 뒤로 가기에 자리를 남기지 않는다. */
  go?: (hash: string) => void;
  /** 열지 못했을 때(서버 오류 · 이상한 답) 까닭을 받는다 — 주면 여기서 알리지 않고 부른 쪽이 제 말로 알린다(앱빌더 ③ 「앱 화면을 열지 못했어요(까닭)」 · 점검 6-15).
   *  사람이 동의 · 실행 자리를 거절한 것은 실패가 아니라 부르지 않는다. */
  onError?: (why: string) => void;
}): Promise<boolean> {
  try {
    if (app.runtime) {
      const { ensureAppGrant } = await import('./app-session.js');
      if (!(await ensureAppGrant(app.id, app.title))) return false;
    }
    const execution = app.runtime ? await chooseAppExecution(app.title, app.runtime) : undefined;
    if (app.runtime && !execution) return false;
    const page = app.pages && app.pages[0] ? app.pages[0].key : undefined;
    const state = app.system?.renderer === 'browser' ? { url: app.system.home || 'https://www.google.com/' } : extra?.state;
    let instance = await createAppInstance(app.id, { projectId: projectId ?? null, page, title: app.title, state, execution: execution ?? undefined });
    //  #4769 멱등 재열기(single · subject)는 옛 state 를 지킬 수 있다 — 이번에 줄 값이 있으면 그 값으로 덮는다(없으면 앱은 그냥 열린다).
    if (extra?.state && JSON.stringify(instance.state ?? {}) !== JSON.stringify(extra.state)) {
      try { instance = await updateAppInstance(instance.id, { state: extra.state }); } catch (_) { /* 값 없이도 앱은 열린다 */ }
    }
    const hash = '#/i/' + encodeURIComponent(instance.id);
    if (extra?.go) extra.go(hash); else location.hash = hash;
    return true;
  } catch (e: any) {
    const why = String(e && e.message ? e.message : e);
    if (extra?.onError) extra.onError(why); else toast('앱을 열지 못했어요. ' + why, true);
    return false;
  }
}

/**
 * single-instance 빌트인 앱의 인스턴스를 멱등 확보한다(#1891 inbox).
 *
 * 서버가 multiplicity='single' 인 앱을 subject(singleton, app_id) 로 멱등 처리하므로,
 *  여러 번 불러도 같은 인스턴스가 돌아온다. 실패는 **삼킨다** — 인스턴스는 정체성·프로젝트 귀속을
 *  주는 것이지 화면을 그리는 조건이 아니다(앱이 아직 안 깔린 게이트웨이에서도 화면은 떠야 한다).
 */
export async function ensureSingletonAppInstance(appId: string, title: string, restored?: AppInstanceRecord): Promise<AppInstanceRecord | null> {
  // 공유받은 화면은 이미 서버에서 원본과 공개 대상을 확인했다. 소유자와 설정을 합치지 않는다.
  if (restored) return instanceEnabled(restored) ? restored : null;
  if (appId === 'passwords' || !productOn(state.me, appId)) return null;
  if (Array.isArray(state.me?.product_apps)) {
    if (appId === 'trash') return null;
    const owner = viewOf(appId);
    if (owner) { appId = owner.id; title = owner.title; }
  }
  try { return await createAppInstance(appId, { title }); }
  catch { return null; }
}

export async function closeAppInstance(id: string): Promise<void> {
  cache.delete(id);
  await api('/api/ui/app-instances/' + encodeURIComponent(id) + '/close', { method: 'POST', body: '{}' });
}

export async function restartAppInstance(id: string): Promise<AppInstanceRecord> {
  const out: any = await api('/api/ui/app-instances/' + encodeURIComponent(id) + '/restart', { method: 'POST', body: '{}' });
  if (!out?.instance?.id) throw new Error('앱을 실행하는 데 필요한 프로그램을 다시 시작하지 못했어요.');
  return remember(out.instance as AppInstanceRecord);
}

export async function updateAppInstance(id: string, patch: { title?: string | null; page?: string | null; state?: Record<string, unknown> }): Promise<AppInstanceRecord> {
  const out: any = await api('/api/ui/app-instances/' + encodeURIComponent(id) + '/update', {
    method: 'POST',
    body: JSON.stringify({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.page !== undefined ? { page_key: patch.page } : {}),
      ...(patch.state ? { state: patch.state } : {}),
    }),
  });
  if (!out?.instance?.id) throw new Error('앱 화면 정보를 바꾸지 못했어요.');
  return remember(out.instance as AppInstanceRecord);
}

interface ExecutionNode {
  id: string;
  name: string;
  online: boolean;
  agent_latest: boolean | null;
}

/** runtime.placement 선언 안에서만 실제 실행 위치를 고른다. 취소·가용 원격 노드 없음은 null. */
export async function chooseAppExecution(title: string, runtime: AppWorkerRuntime): Promise<AppExecution | null> {
  if (runtime.placement === 'central') return { kind: 'central' };
  let nodes: ExecutionNode[] = [];
  try {
    const out: any = await api('/api/ui/nodes?usable=1');
    nodes = (Array.isArray(out?.nodes) ? out.nodes : []).filter((n: any) => n?.online === true && n?.agent_latest === true)
      .map((n: any) => ({ id: String(n.id), name: String(n.name || n.id), online: true, agent_latest: true }));
  } catch { /* 선택 창에서 중앙 실행은 계속 가능하다. remote 전용은 아래에서 막는다. */ }
  if (runtime.placement === 'remote' && !nodes.length) {
    toast('이 앱을 실행할 수 있는 최신 버전의 컴퓨터가 연결되어 있지 않아요.', true);
    return null;
  }
  if (runtime.placement === 'any' && !nodes.length) return { kind: 'central' };
  return await executionDialog(title, runtime.placement === 'any', nodes);
}

function executionDialog(title: string, allowCentral: boolean, nodes: ExecutionNode[]): Promise<AppExecution | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (choice: AppExecution | null): void => {
      if (done) return;
      done = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(choice);
    };
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') finish(null); };
    const choices: HTMLElement[] = [];
    if (allowCentral) choices.push(el('button', { class: 'v2-exec-opt', type: 'button', onclick: () => finish({ kind: 'central' }) },
      el('b', { text: '라이블리 서버' }),
      el('span', { text: '조직 서버에서 계속 실행해요.' }),
      el('small', { text: '기본' })));
    for (const node of nodes) choices.push(el('button', { class: 'v2-exec-opt', type: 'button', onclick: () => finish({ kind: 'remote', node_id: node.id }) },
      el('b', { text: node.name }),
      el('span', { text: '원격 컴퓨터에서 같은 방식으로 실행해요.' }),
      el('small', { text: node.id })));
    const overlay = el('div', { class: 'v2-exec-ov', role: 'dialog', 'aria-modal': 'true', 'aria-label': title + ' 실행 위치 선택',
      onclick: (event: Event) => { if (event.target === overlay) finish(null); } },
      el('div', { class: 'v2-exec' },
        el('h3', { text: josa('「' + title + '」', '을') + ' 어디에서 실행할까요?' }),
        el('p', { text: '앱 화면은 지금 탭에 열려요. 아래에서는 앱의 프로그램을 실행할 컴퓨터를 골라요.' }),
        el('div', { class: 'v2-exec-list' }, ...choices),
        el('div', { class: 'v2-exec-actions' }, el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '취소', onclick: () => finish(null) }))));
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);
    choices[0]?.focus();
  });
}
