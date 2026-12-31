// v2/quick-session.ts — 홈 입력창에서 세션을 연다.
// 프로젝트가 정해졌으면 생성 요청 자체가 그 프로젝트의 canonical workspace에서 시작하고, 아니면 개인 workspace 루트에서 시작한다.
//   · initialPrompt — 서버가 하네스 입력창이 뜬 뒤 넣는다(session-first-prompt.ts). 화면은 낙관적으로 그 턴을 먼저 그린다.
//  실행 컴퓨터·제공자(하네스)·모델·추론강도는 홈 입력창의 네 칸이 정해 넘긴다(#1758·#3778) — 안 넘기면 그 기억이 기본이다.
//  자동 승인·라이블리 모드·기록 범위는 [⚙] 「새 세션 기본값」(#3778 안 C, v2/run-prefs.ts)이 정한 값이
//  run 에 실려 온다. 종전엔 자동 승인만 클래식 폼의 마지막 값이 **말없이** 따라왔다 — 이제 [⚙]가 그 값을 보여 준다.
import { api, toast } from '../core.js';
import { runPrefs, type RunPick } from './run-picker.js';
import { rememberCreated } from './created-cache.js';
import { openWithRoom } from './computer-full.js';   // #6824 고른 컴퓨터가 꽉 찼으면 고르게 한다
import { runAi } from './ai-connected.js';   // #6015 후속 — 고른 적 없으면 연결한 AI

/** 이 화면이 만든 세션의 첫 지시 — 세션 화면이 마운트될 때 꺼내 낙관적으로 그린다(서버가 실제 주입). */
const firstPrompts = new Map<string, string>();
/**
 * 이 세션의 첫 지시를 등록한다 — 화면이 그 세션으로 옮겨 갔을 때 낙관적으로 먼저 그린다.
 *  홈 입력창(openQuickSession)이 쓰던 자리인데, **멈춘 세션을 말로 되살리는 경로**(#2439 session-chat
 *  reviveWithPrompt)도 같은 것을 필요로 한다 — 되살린 새 세션으로 옮겨 가는 순간 방금 친 말이 화면에서
 *  사라지면 사람은 그 말이 갔는지 알 수 없다. 저장처를 둘로 두면 반드시 한쪽이 갈리므로 여기 하나만 둔다.
 */
export function rememberFirstPrompt(sessionId: string, text: string): void {
  const t = String(text || '').trim();
  if (sessionId && t) firstPrompts.set(sessionId, t);
}
export function takeFirstPrompt(sessionId: string): string | null {
  const t = firstPrompts.get(sessionId) ?? null;
  firstPrompts.delete(sessionId);
  return t;
}
/** 이 화면이 **방금 새로 만든** 세션(spawnSession) — 기록이 아직 없다는 것을 이미 안다. 되살린 세션(같은 첫 지시 규약을 쓰지만
 *  기록이 있다)과 가르려고 따로 든다. 세션 화면이 기록 읽기를 기다리지 않고 첫 지시를 먼저 세운다(Emil 안 13, session-chat opts.fresh). 일회용. */
const spawned = new Set<string>();
export function takeJustSpawned(sessionId: string): boolean { return spawned.delete(sessionId); }

/**
 * #3891 — 사람이 친 글인데 **그 세션에 전달하지 못한 것** — 그 세션 화면이 뜰 때 입력칸에 되돌려 둔다.
 *  firstPrompt 와 반대 뜻이다: 저건 «보냈으니 도는 모양으로 먼저 그려라», 이건 «안 갔으니 다시 보낼 수 있게 돌려줘라».
 *  멈춘 세션에 말을 걸어 되살렸는데(reviveWithPrompt) 말 전달만 실패하면, 화면은 새 세션으로 옮겨 가고 글은 여기로 온다
 *  — 제자리에 남으면 사이드바에 같은 세션이 두 줄 서고 사람은 옛 대화창에 갇힌다(실측 2026-09-11). 같은 이유로 여기 한 곳에 둔다.
 */
const unsentDrafts = new Map<string, string>();
export function rememberUnsentDraft(sessionId: string, text: string): void {
  const t = String(text || '').trim();
  if (sessionId && t) unsentDrafts.set(sessionId, t);
}
export function takeUnsentDraft(sessionId: string): string | null {
  const t = unsentDrafts.get(sessionId) ?? null;
  unsentDrafts.delete(sessionId);
  return t;
}

// 이름은 **서버가 짓는다**(#1808, src/terminal/session-name.ts) — initialPrompt 를 넘기면 그 값으로 label 이 정해진다.
//  종전엔 여기서 앞 27자를 잘라 label 로 같이 보냈는데, 그 규칙이 클라와 서버 두 곳에 있으면 반드시 갈라진다.

let creating = false;
export function isCreatingQuickSession(): boolean { return creating; }

/**
 * 세션을 **만들기만** 한다 — 생성 전문 캐시(created-cache)·첫 지시 낙관 렌더 등록·프로젝트 붙이기까지.
 *  화면을 어디로 옮길지는 **호출자가** 정한다: 홈(openQuickSession)은 주소를 그 세션으로 옮기고,
 *  프로젝트 셸의 새 세션 자리(v2/panes-parts.ts)는 셸을 살린 채 그 칸만 갈아 끼운다.
 *  ⚠ 이 세 가지(캐시·낙관 렌더·프로젝트 붙이기)를 생성처마다 따로 하면 반드시 한 곳이 빠진다 —
 *   실제로 프로젝트 쪽 생성에는 캐시가 빠져 있어 방금 만든 세션이 "찾을 수 없어요"로 떨어졌다(원준 2026-08-20 신고:
 *   "엔터 친 다음에 클로드 미러링이 새로고침 안 하면 안 나온다"). 그래서 생성은 여기 한 곳만 남긴다.
 *  @returns 만든 세션 id, 실패면 null(이유는 toast 로 이미 말했다).
 */
export interface SpawnOpts {
  projectId?: number | null; projectName?: string; run?: RunPick | null;
  /** 초대(#3778 @이름) — 구성원 id. 서버가 디렉터리로 다시 검증한다. */
  invites?: string[];
  /** 선행 프로젝트(#3778) — 미소속으로 열어 서버가 프로젝트를 만들 때, 그 프로젝트가 뒤따를 앞 일. 프로젝트를 골랐으면 무시. */
  predecessorId?: number | null;
  /**
   * #4084 세션 = 태스크 — 이 태스크를 **맡은** 세션으로 연다(projectId 필수, 그 프로젝트의 태스크). 지시를 비워 보내면
   *  서버가 «태스크 #<id> 진행해» + 본문으로 채우고, 세션 이름은 태스크 이름이 된다(project-routes.ts).
   */
  taskId?: number | null;
  /** #4135 — 태스크 **여러 개**를 이 순서대로 맡겨 연다(곁칸 «프로젝트» 앱의 [담기]). 1번이 taskId 와 같은 길로 이어지고,
   *  서버가 첫 지시 = 순서 안내 + 1번 본문 + 적은 말(있으면)로 짓는다. 지시를 비워도 된다. */
  taskIds?: number[] | null;
  /** 세션 이름 — 주면 서버가 **사람이 지은 이름**으로 박는다(AI 의 session_rename 이 덮지 못한다). 앱빌더가 «"이름" 앱 제작» 을 싣는다(#4632). */
  label?: string;
  /**
   * #6023 — run 없이 부르는 자리(태스크 «세션 열기» · 계획 항목 …)가 «어느 컴퓨터에서 열까요» 창(node-pick.ts)에서 고른 자리.
   *  '' = 중앙 · 노드 id · 안 주면(undefined) 종전대로 싣지 않는다. run 이 있으면 run.node 가 이긴다.
   */
  node?: string;
}
export async function spawnSession(text: string, opts?: SpawnOpts): Promise<{ id: string; session: any } | null> {
  const t = String(text || '').trim();
  const taskId = opts && opts.taskId && opts.projectId ? Number(opts.taskId) : 0;
  const taskIds = opts && opts.projectId && Array.isArray(opts.taskIds) ? opts.taskIds.map(Number).filter((n) => n > 0) : [];
  // 지시가 비어도 되는 건 태스크에서 열 때뿐이다 — 첫 지시는 서버가 그 태스크로 채운다.
  if ((!t && !taskId && !taskIds.length) || creating) return null;
  if (!t && opts?.run?.request_settings?.response) {
    toast('이번 요청의 답변 방식을 쓰려면 첫 지시를 입력하세요.', true);
    return null;
  }
  creating = true;
  try {
    const p = runPrefs();
    const run = opts && opts.run;
    const harness = run?.harness || await runAi(p);
    const flags = run ? run.flags : (p.flags && typeof p.flags === 'object' ? p.flags : {});
    // 실행 노드(#1744) — '' = 중앙 컴퓨터(기본, 필드 생략). 노드면 그 PC 에서 세션이 뜨고 첫 지시는 노드가 로컬로 넣는다
    //  (server createSession 이 노드에선 injectFirstPrompt 로, DB 아웃박스 대신). 노드가 없거나 안 고른 경우 run.node 는 ''.
    const node = run ? run.node : (opts && typeof opts.node === 'string' ? opts.node : '');
    const pid = opts && opts.projectId ? Number(opts.projectId) : 0;
    // 새 프로젝트 이름은 **미소속으로 열 때만** 뜻이 있다 — 프로젝트를 이미 골랐으면 이름을 지을 자리가 아니다.
    const newName = pid > 0 ? '' : String((opts && opts.projectName) || '').trim();
    const endpoint = pid > 0 ? `/api/ui/v6/projects/${pid}/sessions` : '/api/ui/terminal/sessions';
    const out: any = await openWithRoom((again) => api(endpoint, {
      method: 'POST',
      body: JSON.stringify({
        harness, flags, ...(t ? { initialPrompt: t } : {}),
        ...(run?.agentKey ? { agent_key: run.agentKey } : {}),
        ...(run?.sessionAssets ? { session_assets: run.sessionAssets } : {}),
        ...(run?.session_settings ? { session_settings: run.session_settings } : {}),
        ...(run?.request_settings ? { request_settings: run.request_settings } : {}),
        ...(opts && opts.label && opts.label.trim() ? { label: opts.label.trim() } : {}),
        ...(taskIds.length ? { taskIds } : taskId > 0 ? { taskId } : {}),
        // [⚙] 기본값 넷(#3778) — run 이 없으면(구 호출자) 종전대로 기억된 자동 승인만.
        autoApprove: run ? run.autoApprove : !!p.autoApprove,
        ...(run && run.mode === 'readonly' ? { readOnly: true } : {}),
        ...(run && run.mode === 'incognito' ? { incognito: true } : {}),
        ...(run && run.writeVis ? { writeVis: run.writeVis } : {}),
        // 초대(#3778 @이름) — 홈·프로젝트 입구 둘 다 같은 필드(프로젝트 입구는 PR #823 이 싣는다).
        ...(opts && opts.invites && opts.invites.length ? { invites: opts.invites } : {}),
        // 프로젝트를 고른 경우는 엔드포인트가 이미 말했다(위) — 새 **이름**만 홈 입구에서 바디로 간다(#3778).
        //  서버(first-prompt-project)가 그 이름으로 프로젝트를 만들고 그 폴더를 cwd 로 준다. 비우면 종전 그대로.
        ...(pid > 0 ? {} : { rootKey: 'personal', ...(newName ? { projectName: newName } : {}) }),
        ...((again ?? node) ? { node } : {}),
      }),
    }));
    if (!out) return null;   // 그만두었다. 입력한 글은 부르는 쪽이 돌려준다
    const id = out && out.session && out.session.id ? String(out.session.id) : '';
    if (!id) throw new Error('세션 번호를 받지 못했어요.');
    rememberCreated(out.session);   // 노드 세션은 목록 반영이 한 박자 늦다 — 라우트가 이 전문으로 먼저 그린다(created-cache 머리말)
    //  #4906 — 기억할 첫 지시는 **서버가 넣을 글**(응답 initialPrompt — src/terminal/session-launch.ts launchReply)이다. 태스크에서 연 세션은
    //   친 글이 비고(서버가 태스크로 채운다), 태스크 여러 개 · 첨부를 옮긴 홈 첫 지시는 서버가 글을 다시 짓는다. 친 글로 기억하면 세션 화면의
    //   «다 쳤다» · 에코 맞추기가 빗나가고, 비었으면 숨겨 붙이기를 못 타 빈 터미널부터 보였다(#4794 §10-2). 옛 서버(필드 없음)면 종전대로 친 글.
    const sent = typeof out.initialPrompt === 'string' && out.initialPrompt.trim() ? out.initialPrompt : t;
    if (sent) firstPrompts.set(id, sent);
    spawned.add(id);
    await linkPredecessor(out.session, pid, opts && opts.predecessorId);
    return { id, session: out.session };
  } catch (e: any) {
    toast('세션을 열지 못했어요. ' + (e && e.message ? e.message : e), true);   // 해요체 · «—» 없이(점검 7-1) — 부르는 쪽은 null 만 보고 다시 알리지 않는다
    return null;
  } finally { creating = false; }
}

/**
 * 세션을 열고 그 화면으로 간다. 실패하면 toast 로 이유를 말하고 false(입력은 호출자가 돌려준다).
 *  opts.projectId — 홈 런처가 고른 행선지. 프로젝트 세션 API 한 번으로 cwd와 DB 소속을 함께 확정한다.
 *  opts.run — 입력창 옆 세 칸(제공자·모델·추론강도)이 고른 값(#1758). 없으면 저장된 직전 설정 그대로 연다.
 */
/**
 * 선행 프로젝트(#3778) — 홈 입구에서 고른 «앞선 일». 서버가 이 세션을 위해 만든 프로젝트(응답 session.projectId)가 그 일을
 *  뒤따르게 엣지 하나(from=새 프로젝트 → to=선행, relation follow_up — 프로젝트 상세의 «선행 추가»와 같은 호출).
 *  프로젝트를 이미 골랐으면(pickedPid) 선행은 그 프로젝트의 속성이라 여기서 걸지 않는다. 실패해도 세션은 이미 열렸으니 말만 한다.
 */
async function linkPredecessor(session: any, pickedPid: number, pre?: number | null): Promise<void> {
  const to = Number(pre) || 0;
  const made = Number(session && session.projectId) || 0;
  if (!to || pickedPid > 0 || !made || made === to) return;
  try { await api(`/api/ui/v6/projects/${made}/link`, { method: 'POST', body: JSON.stringify({ to, relation: 'follow_up' }) }); }
  catch (e: any) { toast('선행 프로젝트는 못 걸었어요. 프로젝트 상세에서 다시 걸 수 있어요. ' + (e && e.message ? e.message : ''), true); }
}

export async function openQuickSession(text: string, opts?: SpawnOpts): Promise<boolean> {
  const made = await spawnSession(text, opts);
  if (!made) return false;
  location.hash = '#/s/' + encodeURIComponent(made.id);
  return true;
}
