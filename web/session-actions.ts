// session-actions.ts — AI 세션 **종료·목록제거 확인창의 단일 정의**(#1582).
//
// 왜 한 곳에 두나: 같은 동작(DELETE /api/ui/terminal/sessions/:id)이 네 화면에 흩어져 있었고, 화면마다
//  이름도 설명도 달랐다 — AI 세션 탭만 '종료' + 라이블리 모달 + "대화록은 남아요"(#1062)로 고쳐졌고,
//  대시보드 위젯·⋯메뉴·프로젝트 상세는 '삭제' + 브라우저 confirm + **"되돌릴 수 없어요"** 로 남아 있었다.
//  그 문구는 사실이 아니다(아래) — 그런데 가장 파괴적으로 읽히는 말이라, 사람들이 세션을 안 지우고
//  쌓아 두다가 박스 메모리를 잡아먹었다(상민님 신고). 어휘가 갈라지면 반드시 한쪽이 거짓말을 한다.
//
// ── 종료가 실제로 하는 일 (src/terminal/sessions.ts killSession) ──
//  ① tmux kill-session → 그 세션에서 돌던 작업이 즉시 중단된다(여기까지가 되돌릴 수 없는 부분)
//  ② org_session_state(desired-state) 행 삭제 → '복원 가능' 카드가 사라져 [복원] 경로가 끊긴다
//  파일은 **한 줄도 건드리지 않는다** — 작업 폴더·워크트리·커밋·로컬 대화록(~/.claude/…/<uuid>.jsonl) 전부 그대로다.
//  게다가 조직이 세션 공유를 켜 두었으면 대화록이 중앙에도 남아, 「📜 세션 기록」에서 다시 보고
//  「💬 이어 질문하기」(claude --resume)로 그 대화를 이어받을 수 있다.
//
// ⚠ 그래서 어느 쪽으로도 **단언하면 틀린다**: "되돌릴 수 없다"도 거짓이고, "대화록은 항상 남는다"도
//  조직이 세션 공유를 안 켰거나 그 하네스가 캡처 대상이 아니면(관리탭 [세션 공유]의 하네스 목록 — 기본 claude·codex) 거짓이다. 확인창을 그리기
//  직전에 서버에 정책을 물어(sessionLogPolicy) 그 조직·그 세션에서 참인 문장만 쓴다.
import { api, el, toast } from './core.js';
// ⚠ confirmDialog 는 **정의처(ui-primitives)에서 직접** 가져온다 — admin.ts 배럴을 거치면 이 leaf 가
//  페이지 모듈을 역방향으로 끌어와 순환이 된다(admin-collector-presets.ts 와 같은 이유).
import { confirmDialog } from './ui-primitives.js';
import { RESTORE_FORCE_LABEL } from './lib/restore-force.js';   // #3870 — 버튼 글자는 서버 안내 문구가 지목하는 그 이름

// ── 세션 로그 정책(서버 = 단일 진실) ──
export interface SessionLogPolicy { enabled: boolean; harnesses: string[]; retentionDays: number }
// 조회는 세션당 한 번이면 충분하고(조직 설정이라 화면 도중 바뀌지 않는다) 확인창을 여는 순간에만 필요하다.
//  그래서 미리 받아두지 않고 lazy + 프로세스 캐시. 실패하면 null 을 캐시하지 않는다(다음 확인창에서 재시도).
let policyCache: SessionLogPolicy | null = null;
export async function sessionLogPolicy(): Promise<SessionLogPolicy | null> {
  if (policyCache) return policyCache;
  try {
    const d = await api('/api/ui/terminal/session-log-policy');
    const p: SessionLogPolicy = {
      enabled: !!(d && d.enabled),
      harnesses: Array.isArray(d && d.harnesses) ? d.harnesses.map((h) => String(h)) : [],
      retentionDays: Number(d && d.retentionDays) || 0,
    };
    policyCache = p;
    return p;
  } catch { return null; }   // 게이트웨이가 구버전이거나 네트워크가 죽었을 때 — 확인창은 '항상 참인' 문구로 폴백
}

// 대상 세션들의 하네스 집합. 목록이 비면(호출부가 안 넘겼으면) 판정을 못 하므로 보수 문구로 간다.
const harnessesOf = (sessions?: Array<{ harness?: string }>): string[] =>
  [...new Set((sessions || []).map((s) => String((s && s.harness) || '')).filter(Boolean))];

// 이 종료로 **중앙 세션 기록에 남는가** — 'all'(전부 남음) · 'none'(하나도 안 남음) · 'some'(섞임) · 'unknown'(판정 불가).
//  unknown = 정책을 못 받았거나 하네스를 모르는 경우 → 있지도 않은 안전을 약속하지 않는다.
type LogFate = 'all' | 'none' | 'some' | 'unknown';
function logFate(policy: SessionLogPolicy | null, harnesses: string[]): LogFate {
  if (!policy) return 'unknown';
  if (!policy.enabled) return 'none';          // 조직이 세션 공유를 안 켰다 = 중앙에 아무것도 안 올라간다
  if (!harnesses.length) return 'unknown';
  const kept = harnesses.filter((h) => policy.harnesses.includes(h)).length;
  return kept === harnesses.length ? 'all' : kept ? 'some' : 'none';
}

// 확인창 하단 안내문 — **그 조직·그 세션에서 참인 문장만**.
//  어느 경우에도 공통으로 참인 사실이 하나 있다: 종료는 파일을 건드리지 않는다. 그걸 먼저 말하고,
//  대화록이 중앙에 남는지는 판정 결과에 따라 덧붙인다.
function keepNote(fate: LogFate, policy: SessionLogPolicy | null): string {
  const keep = '작업 폴더와 파일은 그대로 남습니다.';
  const days = policy && policy.retentionDays > 0 ? ` (기록 ${policy.retentionDays}일 보관)` : '';
  // ⚠ 이모지는 칩(「」) **밖에** 둔다 — 칩 라벨에 공백이 있으면 nowrap 이 안 걸려(uiKeyCls) 좁은 확인창에서
  //  '📜' 와 '세션 기록' 이 서로 다른 줄로 갈라진다(실측). 이모지를 앞에 빼면 갈라져도 문장이 안 깨진다.
  if (fate === 'all') return `${keep} 대화 기록도 지워지지 않습니다. [세션 기록]에 남고, 거기서 [이어 질문하기]로 계속할 수 있습니다.${days}`;
  if (fate === 'some') return `${keep} 대화 기록은 수집을 켠 AI의 세션만 [세션 기록]에 남아 [이어 질문하기]로 계속할 수 있습니다. 나머지는 이 컴퓨터에만 남습니다.${days}`;
  if (fate === 'none') return `${keep} 대화 기록도 이 종료로는 지워지지 않지만, [세션 기록]에 올라가지 않아 웹에서 다시 열 수는 없습니다.`;
  return `${keep} 대화 기록도 이 종료로는 지워지지 않습니다.`;   // unknown — 확인된 사실만
}

// ── 종료 확인(라이브 세션) — 카드 단건·일괄·⋯메뉴·프로젝트 상세가 **모두 이걸 쓴다**. ──
//  sessions 를 넘기면 하네스로 안내문을 정확히 고르고, 안 넘기면 '항상 참인' 보수 문구가 된다.
export async function confirmSessionEnd(opts: {
  title: string; lines?: string[]; sessions?: Array<{ harness?: string }>;
}): Promise<boolean> {
  const policy = await sessionLogPolicy();
  const fate = logFate(policy, harnessesOf(opts.sessions));
  return confirmDialog({
    title: opts.title, danger: true, confirmText: '종료', cancelText: '취소',
    message: '실행 중인 작업이 있으면 함께 중단됩니다.',
    //  #3778 — 종료는 터미널만 내린다(retireSession). 세션은 목록에 「복원」으로 남는다 — 그 사실을 먼저 말한다.
    lines: [...(opts.lines || []), '끝낸 세션은 목록에 남습니다. [복원]을 누르면 대화를 계속할 수 있습니다.'],
    note: keepNote(fate, policy),
    // 기록이 실제로 남는 경우에만 증거를 건넨다 — 안 남는데 링크를 주면 빈 목록이 약속을 배신한다.
    extra: fate === 'all' || fate === 'some' ? sessionLogLink() : null,
  });
}

// ── 강제로 되살리기(#3870) — 복원이 «모른다» 로 멈췄을 때 사람이 고르는 자리. ──
//  여기 있는 다른 확인창과 성격이 다르다(파괴가 아니라 **생성**). 그래도 확인을 받는 이유는 #3752 ④ 의 규율이다:
//  force 는 «옛 세션이 실은 살아 있을 수도 있음을 알고 새로 만든다» 는 선언이라, 화면이 대신 골라 주지 않는다.
//  잃는 것은 없다(대화는 이어지고 옛 세션도 안 죽인다) — 그래서 위험 색을 쓰지 않고, 생길 수 있는 일만 말한다.
export async function confirmForceRestore(opts: { name?: string }): Promise<boolean> {
  const who = opts.name ? `「${opts.name}」` : '이 세션';
  return confirmDialog({
    title: `${who}${eulReul(opts.name || '이 세션')} 강제로 되살릴까요?`,
    confirmText: RESTORE_FORCE_LABEL, cancelText: '취소',
    message: '서버가 이 세션이 있는 곳의 상태를 확인하지 못했습니다. 세션이 끝났는지 응답만 늦는지 알 수 없습니다.',
    lines: [
      '그대로 새 세션을 열고 대화를 이어받습니다. 지금까지의 대화는 그대로 따라옵니다.',
      '옛 세션이 실행 중이었다면 잠시 두 개가 되지만, 비어 있는 쪽은 자동으로 정리됩니다.',
    ],
    note: '급하지 않으면 [취소]를 누르고 잠시 뒤 다시 열어 보세요. 대부분 그사이에 상태를 다시 볼 수 있게 됩니다.',
  });
}

// 목적격 조사 — 「자기소개」을(를) 같은 기계 표기를 없앤다. 끝글자가 한글이면 받침으로 을/를, 아니면(숫자·영문·기호) 종전 표기.
export function eulReul(name: string): string {
  const c = (name || '').trim().slice(-1).charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28 ? '을' : '를';
  return '을(를)';
}
// 주격 조사 — 같은 규칙으로 이/가.
export function iGa(name: string): string {
  const c = (name || '').trim().slice(-1).charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28 ? '이' : '가';
  return '이(가)';
}

// ── 휴지통(#1851) — 지난 세션의 다음 단계. 잃는 것이 **없다**(표식 하나가 붙어 목록에서 빠질 뿐) → 위험 색 없이, 되돌릴 수 있다고 말한다. ──
//  원준 2026-08-23: "휴지통으로 보낸다는 내용이 떠야" — 종전 '지울까요?'(완전 삭제) 창과 반드시 달라야 한다.
//  원준 2026-08-24: "처음에는 팝업을 띄우되 [다시 보지 않기]를 체크하면 다음부턴 버튼만 눌러 바로 보내게" — 잃는 것이 없는
//  동작이라 매번 묻는 게 마찰이다. 체크는 **[휴지통으로]를 눌러 확정했을 때만** 기억한다(취소하면 안 남는다 — 웹터미널
//  첫 진입 안내의 '다시 보지 않기'와 같은 규칙). 되돌리는 문은 휴지통 화면 머리의 [다시 묻기](apps/builtin/trash).
const TRASH_SKIP_KEY = 'lively.v2.trash.skipConfirm';   // '1' = 묻지 않고 바로 휴지통으로. 브라우저 로컬(기기별).
export function trashConfirmSkipped(): boolean {
  try { return localStorage.getItem(TRASH_SKIP_KEY) === '1'; } catch (_) { return false; }   // 스토리지 차단 — 그냥 묻는다
}
export function setTrashConfirmSkipped(on: boolean): void {
  try { if (on) localStorage.setItem(TRASH_SKIP_KEY, '1'); else localStorage.removeItem(TRASH_SKIP_KEY); } catch (_) { /* noop */ }
}
//  원준 2026-08-24 "가독성 너무 안 좋고 딸깍 한 팝업 같다": 종전엔 같은 말(잃는 게 없다·되돌릴 수 있다)을 네 줄로 되풀이하고
//  회색 상자 두 개(note·체크행)가 쌓여 입력창처럼 보였다. #1582 규약대로 **잃는 것만** 말한다 — 여기선 없으니 한 문장이면 된다.
//  구조: 제목(무엇을) → 본문 1문장(무슨 일이 일어나나) → 보조 1줄(되돌리는 길·완전 삭제 자리) → 선택 1줄(묻지 않기) → 버튼.
export async function confirmSessionTrash(opts: { title: string; n?: number }): Promise<boolean> {
  if (trashConfirmSkipped()) return true;
  const n = opts.n || 1;
  const skip = el('input', { type: 'checkbox', id: 'sess-trash-skip' }) as HTMLInputElement;
  const ok = await confirmDialog({
    title: opts.title, confirmText: '휴지통으로', cancelText: '취소',
    message: (n > 1 ? `세션 ${n}개가 ` : '') + '목록에서 빠지고 휴지통으로 갑니다. 대화와 설정은 그대로 남습니다.',
    lines: ['휴지통에서 [되돌리기]를 누르면 지난 세션으로 돌아옵니다. 완전히 지우는 건 휴지통에서만 할 수 있습니다.'],
    extra: el('label', { class: 'ov-confirm-opt', for: 'sess-trash-skip' }, skip,
      el('span', { class: 'n', text: '다음부터 묻지 않고 바로 보내기' }),
      el('span', { class: 'h', text: '휴지통 화면에서 되돌릴 수 있습니다' })),
  });
  if (ok && skip.checked) setTrashConfirmSkipped(true);
  return ok;
}

/**
 * 도는 세션을 휴지통으로(#3870, 원준 2026-10-05) — **늘 묻는다.** 위 창의 «다음부터 묻지 않기» 는 잃는 것이 없는 동작이라 둔 것인데,
 *  여기는 잃는 것이 있다: 하던 작업이 그 자리에서 멈춘다. 그래서 건너뛰기 표식(trashConfirmSkipped)을 읽지도 적지도 않는다.
 *  대화는 남는다 — 휴지통에서 되돌리면 지난 세션으로 돌아오고 이어서 열 수 있다.
 */
export async function confirmSessionTrashLive(opts: { title: string }): Promise<boolean> {
  return confirmDialog({
    title: opts.title, danger: true, confirmText: '멈추고 휴지통으로', cancelText: '취소',
    message: '아직 켜져 있는 세션입니다. 하던 작업이 멈추고 휴지통으로 갑니다.',
    lines: ['대화는 그대로 남습니다. 휴지통에서 [되돌리기]를 누르면 지난 세션으로 돌아오고, 다시 열 수 있습니다.'],
  });
}

/**
 * 세션의 태스크를 완료 처리한다(#3870 — 사이드바 ✓). 세션 = 태스크(#4084)라 «이 일 끝났다» 는 태스크에도 적혀야 한다.
 *  **있는 태스크만** 끝낸다(only_existing) — 태스크가 없는 세션(프로젝트 밖 · 이름 전 · 세션=태스크 이전에 만든 것)에 새로 만들어
 *  끝내지 않는다. 서버가 task:null 로 답하고, 그건 실패가 아니다(false).
 *  @returns 완료 처리한 태스크가 있었나. 요청 실패는 던진다.
 */
export async function completeSessionTask(sessionId: string): Promise<boolean> {
  const r: any = await api('/api/ui/terminal/sessions/' + encodeURIComponent(sessionId) + '/task', { method: 'POST', body: JSON.stringify({ status: 'done', reason: '사이드바에서 완료 처리', only_existing: true }) });
  return !!(r && r.task);
}

// ── 완전 삭제(휴지통 안에서만, #1851) — 두 창. 어느 쪽도 keepNote(종료·지우기용)를 쓰지 않는다: 그 문구는 "대화 기록은 안 지워진다"가
//  핵심 약속인데, 여기선 **지운다**(중앙 기록이 있으면 #1850 파기까지 함께 간다). 사실과 반대인 안심 문구가 제일 나쁘다(#1582 규약).
//  · confirmSessionPurgeLocal — 중앙 기록이 **없는** 세션 하나(되살리기 좌표만 있는 것). 잃는 것 = 되살리기.
//  · confirmSessionPurgeMany — 휴지통 비우기·여러 개 선택. 발자국을 모아 한 창에서 고른다(단일 창과 같은 모양·규칙).
export async function confirmSessionPurgeLocal(opts: { title: string }): Promise<boolean> {
  return confirmDialog({
    title: opts.title, danger: true, confirmText: '완전 삭제', cancelText: '취소',
    message: '이 세션이 목록에서 완전히 사라지고, [되살리기]로는 다시 열 수 없습니다.',
    note: '작업 폴더·파일·커밋은 그대로 남습니다. 이 세션은 중앙 대화 기록이 없어 지울 기록도 없습니다.',
  });
}

/** 휴지통 조작 한 곳(#1851) — POST /api/ui/terminal/session-trash. ids 는 그 세션의 모든 이름(박스 id + 대화 uuid)을 넘긴다
 *  (서버도 desired-state 의 uuid 를 덧붙이지만, 기록만 남은 세션은 프론트가 아는 uuid 가 전부다). */
export async function sessionTrashOp(op: SessionTrashOpName, ids: string[] = [], opts: { stopLive?: boolean } = {}): Promise<{ done: string[]; skipped: Array<{ id: string; why: string }> }> {
  //  #3870 — 휴지통으로 보내기는 **누르는 순간** 목록에서 빠진다(아래 watchSessionTrash). 서버가 받은 것만 굳히고(ack),
  //   하나도 못 받았거나 요청이 실패하면 되돌린다(fail) — 부르는 쪽은 종전대로 이유를 말한다.
  const held = trashWatch && (op !== 'trash' || ids.length) ? trashWatch(op, ids) : null;
  let r: any;
  //  stopLive(#3870) — 도는 세션을 멈추고 넣는다. 화면이 confirmSessionTrashLive 로 묻고 나서만 켠다(서버 기본은 거부).
  try { r = await api('/api/ui/terminal/session-trash', { method: 'POST', body: JSON.stringify(opts.stopLive && op === 'trash' ? { op, ids, stop_live: true } : { op, ids }) }); }
  catch (e) { if (held) held.fail(); throw e; }
  const out = { done: Array.isArray(r && r.done) ? r.done.map((x: unknown) => String(x)) : [], skipped: Array.isArray(r && r.skipped) ? r.skipped : [] };
  if (held) { if (out.done.length || op !== 'trash') held.ack(out.done); else held.fail(); }
  return out;
}
export type SessionTrashOpName = 'trash' | 'untrash' | 'purge' | 'empty';
/**
 * 휴지통 조작을 지켜보는 자리(#3870) — 새 셸(v2/main.ts)이 한 번 건다.
 *  종전엔 서버 답과 목록 한 판을 다 받은 뒤에야 줄이 빠졌다(매니지드 실측 0.6~1.2초 — 그동안 누른 줄이 그대로 서 있다).
 *  보내는 자리가 여럿이라(사이드바 · 곁칸 세션 목록 · 대화창 · 지난 세션 화면) 낙관 반영을 자리마다 두지 않고 이 한 곳에 건다.
 *  · 보내기(trash) — 부르면 그 이름들의 세션을 곧바로 목록에서 뺀다. ack(done) 은 서버가 받은 이름으로 굳히고, fail() 은 되돌린다.
 *  · 그 밖(되돌리기 · 완전 삭제 · 비우기) — 서버가 답하면 ack 로 알린다(셸이 받아 둔 목록의 옛 표식을 다시 받는다).
 *  · 안 걸려 있으면(클래식 화면 — 액자 안은 문서가 달라 이 값이 비어 있다) 종전 그대로다.
 */
export type SessionTrashWatch = (op: SessionTrashOpName, ids: string[]) => { ack: (done: string[]) => void; fail: () => void };
let trashWatch: SessionTrashWatch | null = null;
export function watchSessionTrash(fn: SessionTrashWatch | null): void { trashWatch = fn; }
/** 세션의 모든 이름 — 휴지통 표식은 두 이름에 다 붙어야 한다(views.ts mergeSessions 가 둘을 한 장으로 접는다). */
export const sessionNames = (s: { id: string; logId?: string | null }): string[] => [s.id, ...(s.logId ? [s.logId] : [])];

// ── 클래식 화면(AI 세션 탭 · 대시보드 「내 AI 세션」 · 프로젝트 상세)의 [종료]·[지우기] 한 곳(#3778) ──────────────────
//  종전 다섯 자리는 DELETE …/sessions/:id 를 reclaim 없이 불렀다 = 되살리기 좌표(폴더·설정·대화 id)까지 그 자리에서 지웠다.
//  새 화면은 같은 세션을 «지난 세션 → 휴지통 → 완전 삭제» 세 단으로 보내는데 클래식만 한 번에 끝까지 갔다(휴지통을 안 거친다).
//   · 도는 세션 [종료]      = 터미널만 내린다(?reclaim=1) — 좌표가 남아 「복원」으로 다시 열 수 있다.
//   · 이미 멈춘 세션 [지우기] = 휴지통으로 — 표식만 붙는다. 되돌리기도 완전 삭제도 휴지통 화면의 몫이다.
export type RetireTarget = { id: string; logId?: string | null; restorable?: boolean; node?: { id?: string } | null };
/** 그 세션을 제 상태에 맞는 길로 보낸다 — 어디로 갔는지를 돌려준다(토스트가 그 말을 한다). 실패는 던진다. */
export async function retireSession(s: RetireTarget): Promise<'ended' | 'trashed'> {
  if (s.restorable) {
    const r = await sessionTrashOp('trash', sessionNames(s));
    if (!r.done.length) throw new Error(r.skipped[0]?.why || '휴지통으로 보내지 못했습니다');
    return 'trashed';
  }
  const nd = s.node && s.node.id;
  await api('/api/ui/terminal/sessions/' + encodeURIComponent(s.id) + '?reclaim=1' + (nd ? '&node=' + encodeURIComponent(nd) : ''), { method: 'DELETE' });
  return 'ended';
}
/** 여러 개 — 하나가 실패해도 나머지는 간다. 센 것만 돌려준다(문구는 부르는 쪽이 제 화면 말로 짠다). */
export async function retireSessions(list: RetireTarget[]): Promise<{ ended: number; trashed: number; failed: number; why: string }> {
  const out = { ended: 0, trashed: 0, failed: 0, why: '' };
  const rs = await Promise.allSettled(list.map((s) => retireSession(s)));
  for (const r of rs) {
    if (r.status === 'fulfilled') out[r.value]++;
    else { out.failed++; out.why = (r.reason && r.reason.message) || String(r.reason); }
  }
  return out;
}
/** 결과 한 줄 — 「3개 종료 · 2개 휴지통으로 · 1개 실패」. 하나도 못 했으면 이유를 말한다. */
export function retiredToastText(r: { ended: number; trashed: number; failed: number; why: string }): string {
  if (!r.ended && !r.trashed) return '세션을 종료하지 못했습니다. ' + (r.why || '');
  return [r.ended ? `세션 ${r.ended}개를 종료했습니다.` : '', r.trashed ? `세션 ${r.trashed}개를 휴지통으로 보냈습니다. 휴지통에서 되돌릴 수 있습니다.` : '',
    r.failed ? `${r.failed}개는 종료하지 못했습니다. ${r.why || ''}` : ''].filter(Boolean).join(' ');
}
/** 여러 세션을 다시 연 결과. 상태를 확인하지 못한 것은 실패와 다르다 — 무엇을 하면 되는지 말한다(#3870). */
export function restoredToastText(done: number, unknown: number, fail: number): string {
  return [done || !(unknown || fail) ? `세션 ${done}개를 다시 열었습니다. 대화도 이어서 할 수 있습니다.` : '세션을 다시 열지 못했습니다.',
    unknown ? `${unknown}개는 상태를 확인하지 못했습니다. 그 세션을 열어 [강제로 되살리기]를 누르세요.` : '', fail && done ? `${fail}개는 열지 못했습니다.` : ''].filter(Boolean).join(' ');
}
/** 휴지통에 있는 세션을 뺀 목록 — 클래식 목록은 휴지통을 그리지 않는다(서버가 trashedAt 을 얹어 준다). */
export function notTrashed<T>(rows: T[]): T[] { return rows.filter((s) => !(s && (s as { trashedAt?: string | null }).trashedAt)); }

// ── 프로젝트 아카이브(#1851) — 삭제가 아니라 '평소 화면에서 치우기'. 도는 세션이 있으면 멈춘다는 사실만 위험으로 말한다. ──
export async function confirmProjectArchive(opts: { name: string; liveN: number }): Promise<boolean> {
  return confirmDialog({
    title: `「${opts.name}」${eulReul(opts.name)} 보관할까요?`, danger: opts.liveN > 0, confirmText: '보관', cancelText: '취소',
    message: opts.liveN > 0
      ? `지금 실행 중인 세션 ${opts.liveN}개는 바로 멈추고 지난 세션이 됩니다.`
      : '이 프로젝트와 그 아래 세션이 사이드바·보드에서 빠집니다.',
    lines: [
      '태스크·팀원·지식 연결·세션 기록은 전부 그대로입니다.',
      '[지난 세션]의 [보관한 프로젝트]에서 언제든 해제하면 원래 위치로 돌아옵니다.',
    ],
    note: '언제든 되돌릴 수 있습니다.',
  });
}

/** 보드에서 보관 · 보관 해제(#6565) — 셸 사이드바(v2/side.ts setArchived)와 같은 일이다. 내 도는 세션은 먼저 멈추고, 묻는 창의 수는 실제로 멈출
 *  세션을 센 것이다. 돌려주는 값 = 실제로 바꿨나(취소 · 실패면 false). */
export async function archiveProjectFlow(p: { id: number; name: string }, on: boolean): Promise<boolean> {
  try {
    if (on) {
      const r: any = await api('/api/ui/v6/projects/' + p.id + '/sessions');
      const live = ((r && r.sessions) || []).filter((s: any) => s && s.owned && !s.restorable);
      if (!await confirmProjectArchive({ name: p.name, liveN: live.length })) return false;
      const out = await retireSessions(live);
      if (out.failed) toast(`세션 ${out.failed}개를 멈추지 못했습니다. ${out.why}`, true);
    }
    await api('/api/ui/v6/projects/' + p.id + '/archive', { method: 'POST', body: JSON.stringify({ archived: on }) });
    toast(on ? '프로젝트를 보관했습니다.' : '보관을 해제했습니다.');
    return true;
  } catch (e: any) { toast((on ? '보관하지 못했습니다. ' : '보관을 해제하지 못했습니다. ') + ((e && e.message) || e), true); return false; }
}

// ── 프로젝트 휴지통(#1851, 원준 2026-08-24) — 프로젝트는 폴더다. 버리면 **그 아래 내 세션이 함께** 들어가고(도는 세션은 그 자리에서 멈춤),
//  휴지통에서 [복원]하면 함께 돌아온다. 잃는 것은 돌던 실행뿐 — 그래서 위험색은 도는 세션이 있을 때만.
export async function confirmProjectTrash(opts: { name: string; sessN: number; liveN: number; othersLive: number }): Promise<boolean> {
  const bits = [`프로젝트와 그 안의 내 세션 ${opts.sessN}개가 함께 휴지통으로 갑니다.`];
  if (opts.liveN > 0) bits.push(`그중 실행 중인 ${opts.liveN}개는 바로 멈춥니다.`);
  return confirmDialog({
    title: `「${opts.name}」${eulReul(opts.name)} 휴지통으로 보낼까요?`, danger: opts.liveN > 0, confirmText: '휴지통으로', cancelText: '취소',
    message: bits.join(' '),
    lines: opts.othersLive > 0
      ? [`⚠ 다른 사람의 세션 ${opts.othersLive}개가 실행 중이라 지금은 보낼 수 없습니다. 그 세션이 끝난 뒤에 다시 시도해 주세요.`]
      : ['휴지통에서 [복원]하면 프로젝트와 세션이 함께 원래 위치로 돌아옵니다. 완전히 지우는 일은 휴지통 안에서만 할 수 있습니다.'],
    note: '태스크, 팀원, 지식 연결은 그대로 남습니다.',
  });
}
// ── 프로젝트를 휴지통으로 — **어느 화면에서 누르든 같은 길**(#3778) ──────────────────────────────────────
//  종전엔 새 셸 사이드바만 휴지통(되돌릴 수 있음)으로 보냈고, 프로젝트 앱의 [삭제] 다섯 자리(행 ⋯ · 일괄 · 설정 · 사이드바 「휴지통」 드롭 ·
//  홈 위젯)는 `/delete`(하드 삭제 — 태스크·팀원·연결 소실, 클릭업 원본까지 삭제)를 불렀다. 같은 말 «삭제» 가 자리마다 다른 일을 했다.
//  확인창의 숫자는 서버가 실제로 묶을 것과 같은 함수로 센 것을 받는다(GET …/trash-preview) — 못 받으면 숫자 없이 묻되, 도는 세션이
//  멈출 수 있다는 사실은 말한다(모르는 것을 «없다» 로 단언하지 않는다).
export interface ProjectTrashPreview { sessions: number; live_mine: number; live_others: number }
export async function fetchProjectTrashPreview(id: number): Promise<ProjectTrashPreview | null> {
  try {
    const r: any = await api('/api/ui/v6/projects/' + id + '/trash-preview');
    return { sessions: Number(r?.sessions) || 0, live_mine: Number(r?.live_mine) || 0, live_others: Number(r?.live_others) || 0 };
  } catch { return null; }
}
/** 하나를 휴지통으로. 돌려주는 값 = 실제로 보냈나(취소·거절·실패면 false). 토스트는 여기서 띄운다. */
export async function trashProjectFlow(p: { id: number; name: string }): Promise<boolean> {
  const pv = await fetchProjectTrashPreview(p.id);
  const ok = pv
    ? await confirmProjectTrash({ name: p.name, sessN: pv.sessions, liveN: pv.live_mine, othersLive: pv.live_others })
    : await confirmDialog({
        title: `「${p.name}」${eulReul(p.name)} 휴지통으로 보낼까요?`, confirmText: '휴지통으로', cancelText: '취소',
        message: '프로젝트와 그 안의 내 세션을 함께 휴지통으로 보냅니다. 실행 중인 내 세션은 바로 멈춥니다.',
        lines: ['휴지통에서 [복원]하면 프로젝트와 세션이 함께 원래 위치로 돌아옵니다. 완전히 지우는 일은 휴지통 안에서만 할 수 있습니다.'],
        note: '태스크, 팀원, 지식 연결은 그대로 남습니다.',
      });
  if (!ok || (pv && pv.live_others > 0)) return false;
  try {
    const res: any = await api('/api/ui/v6/projects/' + p.id + '/trash', { method: 'POST', body: JSON.stringify({ trashed: true }) });
    const sk = Array.isArray(res?.sessions?.skipped) ? res.sessions.skipped : [];
    toast('휴지통으로 보냈습니다. 휴지통에서 [복원]을 누르면 세션도 함께 돌아옵니다.' + (sk.length ? ` 세션 ${sk.length}개는 보내지 못했습니다. ${sk[0].why}` : ''));
    return true;
  } catch (e: any) { toast('휴지통으로 보내지 못했습니다. ' + (e?.message || e), true); return false; }
}
/** 여럿을 한 번에 — 확인은 한 번, 결과는 세어서 말한다. 돌려주는 값 = 보낸 개수. */
export async function trashProjectsFlow(list: Array<{ id: number; name?: string }>): Promise<number> {
  if (!list.length) return 0;
  if (list.length === 1) return (await trashProjectFlow({ id: list[0].id, name: String(list[0].name || '#' + list[0].id) })) ? 1 : 0;
  if (!await confirmDialog({
    title: `프로젝트 ${list.length}개를 휴지통으로 보낼까요?`, confirmText: '휴지통으로', cancelText: '취소',
    message: '프로젝트마다 그 안의 내 세션을 함께 휴지통으로 보냅니다. 실행 중인 내 세션은 바로 멈춥니다.',
    lines: ['휴지통에서 [복원]하면 프로젝트와 세션이 함께 돌아옵니다. 다른 사람의 세션이 실행 중인 프로젝트는 건너뜁니다.'],
    note: '태스크, 팀원, 지식 연결은 그대로 남습니다.',
  })) return 0;
  let done = 0, failed = 0; let why = '';
  for (const p of list) {
    try { await api('/api/ui/v6/projects/' + p.id + '/trash', { method: 'POST', body: JSON.stringify({ trashed: true }) }); done++; }
    catch (e: any) { failed++; why = e?.message || String(e); }
  }
  toast(done ? `프로젝트 ${done}개를 휴지통으로 보냈습니다.` + (failed ? ` ${failed}개는 보내지 못했습니다. ${why}` : '') : '휴지통으로 보내지 못했습니다. ' + why, failed > 0);
  return done;
}

// ── 보관(reclaim=1) ── tmux 만 내리고 desired-state 는 남긴다. 잃는 것은 **돌던 실행뿐**이고,
//  설정·대화 좌표가 DB 에 남아 [되살리기](POST …/restore)가 --resume 으로 그 대화를 이어 붙인다.
//  그래서 이 약속만은 조직의 세션공유 설정과 무관하게 참이다(중앙 기록이 아니라 desired-state + 로컬 대화록에 기댄다).
export async function confirmSessionArchive(opts: { title: string; working: boolean }): Promise<boolean> {
  return confirmDialog({
    title: opts.title, danger: opts.working, confirmText: '보관', cancelText: '취소',
    message: opts.working ? '지금 실행 중인 작업은 바로 멈춥니다.' : '실행 중인 터미널을 끕니다.',
    lines: [
      '설정과 대화는 그대로 남습니다.',
      '[보관한 세션]에서 [되살리기]를 누르면 그 대화를 계속할 수 있습니다.',
    ],
  });
}

// 종료·제거 뒤 토스트 — '어디서 다시 볼 수 있는지'를 결과 메시지에서도 한 번 더 말한다(확인창을 읽지 않고
//  누른 사람에게 남는 유일한 안내라서). 중앙에 안 남는 경우엔 그 약속을 하지 않는다.
export async function endedToast(n: number, sessions?: Array<{ harness?: string }>): Promise<string> {
  const policy = await sessionLogPolicy();
  const head = n === 1 ? '세션을 종료했습니다' : `세션 ${n}개를 종료했습니다`;
  return logFate(policy, harnessesOf(sessions)) === 'all' ? `${head}. 대화는 세션 기록에 남아 있습니다.` : head + '.';
}

// 「📜 세션 기록」으로 가는 링크 — 확인창에서 '정말 남나?'를 그 자리에서 확인하고 싶은 사람을 위해
//  새 탭으로 연다(현재 확인창·작업 흐름을 끊지 않는다). 세션 기록 화면이 곧 그 약속의 증거다.
export function sessionLogLink(text?: string): HTMLElement {
  return el('a', {
    class: 'btn-text', target: '_blank', rel: 'noopener',
    href: location.pathname + '#/sessions', text: text || '세션 기록 열어보기',
  }) as HTMLElement;
}

// ── 세션 기록 **완전 삭제**(#1850) ── 위 두 확인창과 잃는 것이 근본적으로 다르다.
//  · '종료'·'지우기' 는 **대화록을 건드리지 않는다**(그게 위 문구들의 핵심 약속이다).
//  · 이건 그 대화록 자체를 지운다 — 그래서 위 keepNote 를 재사용하면 정반대를 말하게 된다. 문구를 따로 짠다.
//
//  ── P2: 범위를 사람이 고른다 ──
//  종전엔 "이 세션이 만든 지식·프로젝트는 그대로 남아요 — 필요하면 각각 따로 지우세요"라고 **숙제를 떠넘겼다**.
//  원준 지적(2026-08-23): *"무슨 필요하면 각각 따로 지우라고 하냐... 지워지는 범위를 사용자가 체크해서 고르고
//  그거까지 제대로 삭제가 되는 기능이 필요함."* 그래서 확인창이 먼저 **이 세션이 남긴 것**을 조회해 보여주고,
//  고른 것만 함께 정리한다. 기본값은 **대화 기록만** — 무턱대고 지식·프로젝트를 지우지 않는다.
//  고친 지식은 지우지 않고 **세션 직전 판으로 되돌린다**(세션 전에도 있던 남의 것이므로).
export interface Footprint {
  tmux_session_id: string | null;
  knowledge_created: Array<{ name: string; title: string | null; touched_after?: boolean; others_during?: boolean }>;
  knowledge_edited: Array<{ name: string; title: string | null; touched_after?: boolean; others_during?: boolean }>;
  projects: Array<{ id: number; name: string; created_here: boolean; touched_after?: boolean; other_sessions?: number }>;
  sources: Array<{ id: number; title: string | null; kind: string | null; linked?: boolean }>;
  tasks: Array<{ id: number; name: string; project_name: string | null }>;         // #1850 P4 — 살아남는 프로젝트 안에 만든 작업
  categories: Array<{ id: number; key: string; name: string | null }>;             // #1850 P4 — 이 세션의 지식만 담은 분류
  activities: number;
}
export interface PurgeChoice { log: boolean; knowledge: string[]; revert: string[]; projects: number[]; sources: number[]; tasks: number[]; categories: number[]; activities: boolean }

export async function fetchFootprint(sid: string, node: string): Promise<Footprint | null> {
  try {
    const d: any = await api(`/api/ui/v6/sessions/${encodeURIComponent(sid)}/footprint?node=${encodeURIComponent(node || '')}`);
    return {
      tmux_session_id: d?.tmux_session_id ?? null,
      knowledge_created: Array.isArray(d?.knowledge_created) ? d.knowledge_created : [],
      knowledge_edited: Array.isArray(d?.knowledge_edited) ? d.knowledge_edited : [],
      projects: Array.isArray(d?.projects) ? d.projects : [],
      sources: Array.isArray(d?.sources) ? d.sources : [],
      tasks: Array.isArray(d?.tasks) ? d.tasks : [],
      categories: Array.isArray(d?.categories) ? d.categories : [],
      activities: Number(d?.activities) || 0,
    };
  } catch { return null; }   // 못 읽으면 대화 기록만 지우는 종전 흐름으로(있지도 않은 목록을 지어내지 않는다)
}

// 체크 한 줄 — 라벨 + (있으면) 그 안에 무엇이 들었는지 이름까지. 목록 없이 개수만 보이면 무엇을 지우는지 모른다.
function checkRow(id: string, label: string, names: string[], hint?: string): { el: HTMLElement; box: HTMLInputElement } {
  const box = el('input', { type: 'checkbox', id }) as HTMLInputElement;
  const kids: any[] = [el('span', { class: 'n', text: label })];
  if (hint) kids.push(el('span', { class: 'h', text: hint }));
  // ⚠ 제목을 그대로 이어 붙이면 안 된다 — 우리 지식 제목은 200자짜리도 있어서(실측) 확인창이 글자 벽이 된다.
  //  무엇이 사라지는지 알아볼 만큼만 보이면 된다: 한 줄에 하나씩, 42자에서 자른다.
  for (const n of names.slice(0, 5)) kids.push(el('span', { class: 'l', text: '· ' + (n.length > 42 ? n.slice(0, 42) + '…' : n) }));
  if (names.length > 5) kids.push(el('span', { class: 'l', text: `· 외 ${names.length - 5}건` }));
  return { el: el('label', { class: 'sess-purge-row', for: id }, box, el('span', { class: 'b' }, ...kids)), box };
}

// ── 결과물까지 함께 (원준 결정 2026-08-24) ──
//  "보관할 거면 아카이브로 보낼 거다. 휴지통으로 보내고 지우는 건 이 세션이 맘에 안 들 때니까 결과도 되돌려야 한다."
//  → 완전 삭제 창은 이 세션이 남긴 것(만든 지식·고친 지식·만든 프로젝트·자료·작업 기록)을 **기본 체크**로 보여 주고,
//    사람이 풀어서 남긴다. 규칙 B: **그 뒤에 남이 손댄 것은 고를 수 없다** — "남는 것"으로 이유와 함께 보여 준다.
//  세션 하나를 버리며 남의 작업을 날릴 수는 없다(서버도 같은 판정으로 한 번 더 거른다).
export type FpItem = { key: string; label: string; sub?: string };
export type FpGroup = { kind: 'kc' | 'ke' | 'pj' | 'src' | 'tk' | 'ct' | 'ac'; title: string; hint?: string; items: FpItem[]; count: number };
export type FpKeep = { label: string; why: string };

// 발자국을 '고를 수 있는 묶음'과 '남는 것'으로 가른다 — 단일·일괄 확인창이 같은 판정을 쓴다.
export function splitFootprint(fps: Footprint[]): { groups: FpGroup[]; keep: FpKeep[] } {
  const kc: FpItem[] = [], ke: FpItem[] = [], pj: FpItem[] = [], src: FpItem[] = [], tk: FpItem[] = [], ct: FpItem[] = [];
  const keep: FpKeep[] = [];
  let acts = 0;
  const seen = new Set<string>();
  for (const fp of fps) {
    for (const k of fp.knowledge_created) {
      const key = 'k:' + k.name; if (seen.has(key)) continue; seen.add(key);
      if (k.touched_after) keep.push({ label: k.title || k.name, why: '이 세션이 끝난 뒤에 수정된 문서라 지우지 않습니다' });
      else if (k.others_during) keep.push({ label: k.title || k.name, why: '이 세션이 실행되는 동안 다른 사람도 고친 문서라 지우지 않습니다' });
      else kc.push({ key: k.name, label: k.title || k.name });
    }
    for (const k of fp.knowledge_edited) {
      const key = 'k:' + k.name; if (seen.has(key)) continue; seen.add(key);
      if (k.touched_after) keep.push({ label: k.title || k.name, why: '이 세션이 끝난 뒤에 또 수정된 문서라 되돌리지 않습니다' });
      else if (k.others_during) keep.push({ label: k.title || k.name, why: '이 세션이 실행되는 동안 다른 사람도 고친 문서라 되돌리지 않습니다' });
      else ke.push({ key: k.name, label: k.title || k.name });
    }
    for (const t of fp.tasks || []) {
      const key = 't:' + t.id; if (seen.has(key)) continue; seen.add(key);
      tk.push({ key: String(t.id), label: t.name + (t.project_name ? ` (${t.project_name})` : '') });
    }
    for (const c of fp.categories || []) {
      const key = 'c:' + c.id; if (seen.has(key)) continue; seen.add(key);
      ct.push({ key: String(c.id), label: c.name || c.key });
    }
    for (const p of fp.projects) {
      const key = 'p:' + p.id; if (seen.has(key)) continue; seen.add(key);
      if (!p.created_here) continue;                       // 이 세션이 만들지 않은 프로젝트는 애초에 대상이 아니다(붙어만 있던 것)
      if (p.other_sessions) keep.push({ label: `#${p.id} ${p.name}`, why: `다른 세션 ${p.other_sessions}개가 연결된 프로젝트라 지우지 않습니다` });
      else if (p.touched_after) keep.push({ label: `#${p.id} ${p.name}`, why: '이 세션이 끝난 뒤에 수정된 프로젝트라 지우지 않습니다' });
      else pj.push({ key: String(p.id), label: `#${p.id} ${p.name}` });
    }
    for (const x of fp.sources) {
      const key = 's:' + x.id; if (seen.has(key)) continue; seen.add(key);
      src.push({ key: String(x.id), label: x.title || `자료 #${x.id}` });
    }
    acts += fp.activities || 0;
  }
  const groups: FpGroup[] = [];
  if (kc.length) groups.push({ kind: 'kc', title: `만든 지식 ${kc.length}건 지우기`, items: kc, count: kc.length });
  if (ke.length) groups.push({ kind: 'ke', title: `고친 지식 ${ke.length}건 이 세션 전 내용으로 되돌리기`, items: ke, count: ke.length });
  if (pj.length) groups.push({ kind: 'pj', title: `만든 프로젝트 ${pj.length}건 지우기`, hint: '그 안의 작업·첨부·폴더도 함께', items: pj, count: pj.length });
  // 자료는 세션이 '만든' 것이 아니다 — 올렸거나 수집된 원본이 이 세션의 지식에 붙어 있는 것이다(원준 지적). 붙어 있는 관계로 말한다.
  //  지식에 붙은 자료는 **그 지식을 지울 때만** 함께 지워진다(서버도 같은 규칙) — 인용만 남고 근거가 사라지는 일이 없게.
  if (src.length) groups.push({ kind: 'src', title: `원본 자료 ${src.length}건 지우기`, hint: '지식에 연결된 자료는 그 지식을 지울 때만 함께 지웁니다', items: src, count: src.length });
  if (tk.length) groups.push({ kind: 'tk', title: `만든 태스크 ${tk.length}건 지우기`, hint: '남는 프로젝트 안에 이 세션이 만든 작업입니다', items: tk, count: tk.length });
  if (ct.length) groups.push({ kind: 'ct', title: `만든 분류 ${ct.length}건 지우기`, hint: '이 세션의 지식만 들어 있는 분류입니다', items: ct, count: ct.length });
  if (acts) groups.push({ kind: 'ac', title: `작업 기록 ${acts}건 지우기`, items: [], count: acts });
  return { groups, keep };
}

// 확인창 한 판 — 단일·일괄이 같은 모양. 돌려주는 것은 kind 별 on/off (이름 목록은 호출자가 fp 로 다시 푼다).
async function purgeDialog(opts: {
  title: string; message: string; lines?: string[]; groups: FpGroup[]; keep: FpKeep[]; noFootprint?: boolean; kept: string[];
}): Promise<Set<string> | null> {
  const boxes: { kind: string; box: HTMLInputElement }[] = [];
  const rows: HTMLElement[] = [];
  if (opts.groups.length) {
    rows.push(el('p', { class: 'sess-purge-h' },
      el('span', { text: '함께 지울 것' }),
      el('span', { class: 'sub', text: '체크를 해제하면 그 항목은 지우지 않습니다' })));
    for (const g of opts.groups) {
      const r = checkRow('pg-' + g.kind, g.title, g.items.map((i) => i.label), g.hint);
      r.box.checked = true;                                 // 기본 체크(원준 결정 ②) — "버린다 = 결과도 버린다"
      rows.push(r.el); boxes.push({ kind: g.kind, box: r.box });
    }
    // 한 번에 전부 풀기 — 체크를 하나씩 풀지 않아도 "세션만 지우기"로 갈 수 있게.
    const only = el('button', { class: 'btn-text sess-purge-only', type: 'button', text: '결과물은 남기고 대화 기록만 지우기' });
    only.addEventListener('click', () => { for (const b of boxes) { b.box.checked = false; b.box.dispatchEvent(new Event('change')); } });
    rows.push(only);
  } else if (opts.noFootprint) {
    // 다리(대화 uuid ↔ tmux 세션)가 없으면 작업 기록을 **찾을 수 없다**. 없다고 단언하지 않는다.
    rows.push(el('p', { class: 'sess-purge-h' },
      el('span', { text: '이 세션이 만든 지식·프로젝트·작업 기록은 찾지 못했습니다' }),
      el('span', { class: 'sub', text: '있더라도 이 삭제로는 지워지지 않고 그대로 남습니다' })));
  }
  // 「남는 것」은 **선택을 따라 움직인다**(원준 2026-08-24: "내가 위에서 선택하는 것에 따라 동적으로 바뀌어야").
  //  고를 수 없는 것(남이 손댄 것)에 더해, 체크를 푼 묶음의 항목이 그 이유("체크를 풀어서")와 함께 여기로 내려온다.
  //  확인 직전에 "결국 무엇이 남나"를 한 자리에서 읽게 — 체크 상태를 머릿속에서 합산시키지 않는다.
  const keepBox = el('div', { class: 'sess-purge-keepbox' });
  const paintKeep = () => {
    const list: FpKeep[] = [...opts.keep];
    for (const g of opts.groups) {
      const b = boxes.find((x) => x.kind === g.kind);
      if (!b || b.box.checked) continue;
      if (g.items.length) for (const it of g.items) list.push({ label: it.label, why: g.kind === 'ke' ? '체크를 해제해서 이 세션이 고친 내용을 그대로 둡니다' : '체크를 해제해서 지우지 않습니다' });
      else list.push({ label: g.title.replace(/ 지우기$/, ''), why: '체크를 해제해서 지우지 않습니다' });
    }
    keepBox.replaceChildren();
    if (!list.length) return;
    keepBox.append(el('p', { class: 'sess-purge-h' }, el('span', { text: `남는 것 · ${list.length}` })));
    for (const k of list.slice(0, 8)) keepBox.append(el('p', { class: 'sess-purge-keep' }, el('span', { class: 'n', text: k.label }), el('span', { class: 'w', text: k.why })));
    if (list.length > 8) keepBox.append(el('p', { class: 'sess-purge-keep' }, el('span', { class: 'w', text: `외 ${list.length - 8}건` })));
  };
  for (const b of boxes) b.box.addEventListener('change', paintKeep);
  rows.push(keepBox);
  paintKeep();
  const ok = await confirmDialog({
    title: opts.title, danger: true, confirmText: '완전 삭제', cancelText: '취소',
    message: opts.message,
    lines: [...(opts.lines || []), ...opts.kept],
    extra: rows.length ? el('div', { class: 'sess-purge' }, ...rows) : null,
  });
  if (!ok) return null;
  return new Set(boxes.filter((b) => b.box.checked).map((b) => b.kind));
}

// fp + kind 선택 → 이 세션의 실제 이름 목록(서버는 어차피 발자국 밖 이름을 거른다).
function choiceOf(fp: Footprint | null, on: Set<string>): PurgeChoice {
  const kc = (fp?.knowledge_created ?? []).filter((k) => !k.touched_after && !k.others_during);
  const ke = (fp?.knowledge_edited ?? []).filter((k) => !k.touched_after && !k.others_during);
  const pj = (fp?.projects ?? []).filter((p) => p.created_here && !p.touched_after && !p.other_sessions);
  const delKn = on.has('kc') && kc.length > 0;
  return {
    log: true,
    knowledge: delKn ? kc.map((k) => k.name) : [],
    revert: on.has('ke') ? ke.map((k) => k.name) : [],
    projects: on.has('pj') ? pj.map((p) => p.id) : [],
    // 지식에 붙은 자료(linked)는 그 지식을 지울 때만 — 서버도 같은 규칙으로 거른다.
    sources: on.has('src') ? (fp?.sources ?? []).filter((x) => x.linked === false || delKn).map((x) => x.id) : [],
    tasks: on.has('tk') ? (fp?.tasks ?? []).map((t) => t.id) : [],
    categories: on.has('ct') ? (fp?.categories ?? []).map((c) => c.id) : [],
    activities: on.has('ac'),
  };
}

//  «만든 프로젝트 지우기» 를 체크하면 그 프로젝트의 폴더도 지워진다(묶음 힌트가 그렇게 말한다) — 그래서 이 줄은 «그 밖의» 를 붙여 말한다.
const KEPT_FILES = '이 세션이 쓰던 작업 폴더의 파일과 커밋은 그대로 남습니다(함께 지우기로 체크한 프로젝트의 폴더는 제외).';
function keptLines(opts: { remoteNode?: string | null; live?: boolean }): string[] {
  const kept = [KEPT_FILES];
  if (opts.remoteNode) kept.push(`대화 파일이 다른 컴퓨터(${opts.remoteNode})에도 있다면 그건 여기서 지울 수 없습니다.`);
  // 아직 도는 세션을 지우면 **이후 대화도 중앙에 안 올라간다**(재수집을 막는 장치라 그 세션 전체가 대상에서 빠진다).
  if (opts.live) kept.push('이 세션은 계속 쓸 수 있지만, 앞으로의 대화도 중앙 기록에 남지 않습니다.');
  return kept;
}

export async function confirmSessionPurge(opts: {
  sid: string; node?: string | null; title: string; lines?: string[]; remoteNode?: string | null; live?: boolean;
}): Promise<PurgeChoice | null> {
  const fp = await fetchFootprint(opts.sid, opts.node || '');
  const { groups, keep } = splitFootprint(fp ? [fp] : []);
  const on = await purgeDialog({
    title: opts.title,
    message: '대화 기록이 영구히 지워지고, 되돌릴 수 없습니다.',
    lines: opts.lines, groups, keep, noFootprint: !!fp && !fp.tmux_session_id, kept: keptLines(opts),
  });
  return on ? choiceOf(fp, on) : null;
}

// 일괄(비우기·여러 개 선택) — 발자국을 전부 모아 **한 창**에서 고른다. 결과는 세션별 선택으로 풀어 돌려준다.
//  projects 를 주면 **프로젝트 묶음까지 같은 창**에서 말한다(원준 2026-08-27 검증: 프로젝트 완전 삭제가 창을 두 번 띄웠고,
//  [휴지통 비우기]는 결과물 창 없이 기록만 지웠다). 프로젝트 본체의 한계(감사 스냅샷에 본문이 남아 WIKI 휴지통에서 되살아난다)도
//  여기서 정직하게 말한다 — 그 한계를 없앨지는 별도 결정(trash-screen-3-proposals-and-flow-audit-1850 갭 4).
export async function confirmSessionPurgeMany(opts: {
  sessions: Array<{ sid: string | null; node: string; label: string }>; title: string;
  projects?: Array<{ id: number; name: string; sessN: number }>;
}): Promise<Map<string, PurgeChoice> | null> {
  const fps = new Map<string, Footprint | null>();
  await Promise.all(opts.sessions.filter((s) => s.sid).map(async (s) => { fps.set(s.sid!, await fetchFootprint(s.sid!, s.node)); }));
  const withLog = opts.sessions.filter((s) => s.sid).length;
  const { groups, keep } = splitFootprint([...fps.values()].filter((x): x is Footprint => !!x));
  const pj = opts.projects || [];
  const what = [pj.length ? `프로젝트 ${pj.length}개` : '', opts.sessions.length ? `세션 ${opts.sessions.length}개` : ''].filter(Boolean).join('와 ');
  const lines: string[] = [];
  if (withLog) lines.push(`세션 ${withLog}개는 중앙 대화 기록도 함께 지워집니다.`);
  //  #3778 — 프로젝트 완전 삭제는 이제 이름·본문(감사 스냅샷)까지 비운다(project_purge_v6). 종전 문구 «이름·본문만 WIKI 휴지통에 남아요» 는 거짓이 된다.
  if (pj.length) lines.push('프로젝트의 태스크·팀원·연결과 프로젝트 폴더(안의 파일 포함)까지 지워집니다.');
  const on = await purgeDialog({
    title: opts.title,
    message: `${what || '고른 항목'}${iGa(what || '고른 항목')} 완전히 사라지고, 되돌릴 수 없습니다.`,
    lines,
    //  ★ 발치 한 줄은 **실제로 남는 것**만 말한다(#1582). 종전엔 프로젝트를 함께 지울 때도 «작업 폴더의 파일·커밋은 그대로 남아요» 라고
    //   했는데 서버는 그 프로젝트 폴더를 지운다(projects-v6 folder_deleted) — 잃는 쪽으로 틀린 약속이었다(삭제 경로 점검 2026-09-20).
    groups, keep, kept: [pj.length ? '프로젝트에 속하지 않은 세션의 작업 폴더·파일·커밋은 그대로 남습니다.' : KEPT_FILES],
  });
  if (!on) return null;
  const out = new Map<string, PurgeChoice>();
  for (const s of opts.sessions) if (s.sid) out.set(s.sid, choiceOf(fps.get(s.sid) ?? null, on));
  return out;
}

// 완전 삭제 실행 — 서버가 실제로 지운 양을 돌려준다(화면은 그 값으로만 말한다, 추정 금지).
export interface PurgeResult {
  bytes: number; subagents: number; localFiles: number; localPending: string | null;
  knowledge_deleted: number; knowledge_reverted: number; knowledge_revert_failed: string[];
  projects_deleted: number; folders_deleted: number; sources_deleted: number;
  tasks_deleted: number; categories_deleted: number; activities_deleted: number;
}
export async function purgeSessionRecord(sid: string, node: string, choice?: PurgeChoice | null): Promise<PurgeResult> {
  // ⚠ content-type 을 여기서 또 넣지 마라 — api() 가 'Content-Type' 을 넣는데 대소문자가 다른 키가 하나 더 있으면 fetch 가
  //  둘을 합쳐 `application/json, application/json` 으로 보내고, 서버 express.json 이 그걸 JSON 으로 안 읽어 **본문이 통째로
  //  빈다**(실측 2026-08-24: 완전 삭제 창의 선택이 서버에 한 번도 닿지 않았다 — knowledge_deleted 가 늘 0). api() 가 이제
  //  대소문자 무관하게 하나로 정리하지만, 호출처도 넣지 않는 게 맞다.
  const r: any = await api(`/api/ui/v6/sessions/${encodeURIComponent(sid)}/purge?node=${encodeURIComponent(node || '')}`, {
    method: 'POST', body: JSON.stringify(choice || { log: true }),
  });
  return {
    bytes: Number(r?.log?.bytes) || 0, subagents: Number(r?.log?.subagents) || 0,
    localFiles: Number(r?.localFiles) || 0, localPending: r?.localPending || null,
    knowledge_deleted: Number(r?.knowledge_deleted) || 0,
    folders_deleted: Number(r?.folders_deleted) || 0, sources_deleted: Number(r?.sources_deleted) || 0,
    knowledge_reverted: Number(r?.knowledge_reverted) || 0,
    knowledge_revert_failed: Array.isArray(r?.knowledge_revert_failed) ? r.knowledge_revert_failed : [],
    projects_deleted: Number(r?.projects_deleted) || 0,
    tasks_deleted: Number(r?.tasks_deleted) || 0,
    categories_deleted: Number(r?.categories_deleted) || 0,
    activities_deleted: Number(r?.activities_deleted) || 0,
  };
}

// 완전 삭제 뒤 토스트 — 실제로 일어난 일만. 못 한 것(되돌리기 실패·원격 파일)도 숨기지 않는다.
export function purgedToast(r: PurgeResult): string {
  const kb = r.bytes >= 1024 ? `${Math.round(r.bytes / 1024).toLocaleString()}KB` : `${r.bytes}B`;
  const gone = [r.knowledge_deleted ? `지식 ${r.knowledge_deleted}건` : '', r.projects_deleted ? `프로젝트 ${r.projects_deleted}건` : '', r.folders_deleted ? `폴더 ${r.folders_deleted}개` : '',
    r.sources_deleted ? `자료 ${r.sources_deleted}건` : '', r.tasks_deleted ? `태스크 ${r.tasks_deleted}건` : '', r.categories_deleted ? `분류 ${r.categories_deleted}건` : '',
    r.activities_deleted ? `작업 기록 ${r.activities_deleted}건` : '', r.localFiles ? `대화 파일 ${r.localFiles}개` : '', r.subagents ? `서브에이전트 기록 ${r.subagents}개` : ''].filter(Boolean);
  return [`대화 기록 ${kb}를 완전히 지웠습니다.`, gone.length ? `${gone.join(', ')}도 함께 지웠습니다.` : '',
    r.knowledge_reverted ? `지식 ${r.knowledge_reverted}건은 이 대화 전의 내용으로 되돌렸습니다.` : '',
    r.knowledge_revert_failed.length ? `지식 ${r.knowledge_revert_failed.length}건은 되돌릴 버전을 찾지 못해 그대로 두었습니다.` : '',
    r.localPending ? `${r.localPending} 컴퓨터에 있는 파일은 지우지 못했습니다.` : ''].filter(Boolean).join(' ');
}

// ── 초대받은 세션에서 나가기(#3870, 원준 2026-10-14) ───────────────────────────────────────────────
//  «초대받은 뒤에 나갈 수가 있나? … 만든 사람은 나가는 경로 없어야 되고, 초대받은 사람에 한해서 나갈 수 있도록.»
//  ⇒ 이 함수는 **초대받은 사람의 자리**에서만 부른다(부르는 쪽이 views.isInvitedSess 로 가른다) — 서버도 만든 사람의 요청은 거절한다.
//  되돌리기는 내 손에 없다(다시 들어오려면 만든 사람이 다시 초대해야 한다) — 그래서 늘 묻는다.

/** 신호 — 셸(v2/main.ts)이 받아 그 세션 창을 닫고 목록을 다시 받는다. */
export const SESSION_LEFT_EVENT = 'lively:session-left';

/** 묻고 나간다. 나갔으면 true. 실패는 토스트로 말하고 false. */
export async function leaveInvitedSession(s: { id: string; label?: string | null }): Promise<boolean> {
  const name = String(s.label || s.id);
  const ok = await confirmDialog({
    title: `「${name}」 세션에서 나갈까요?`, danger: true, confirmText: '나가기', cancelText: '취소',
    message: '내 목록에서 빠지고, 이 세션을 더는 열 수 없습니다.',
    lines: ['다시 보려면 만든 사람에게 다시 초대해 달라고 하세요. 세션과 대화는 그대로 남습니다.'],
  });
  if (!ok) return false;
  try {
    await api('/api/ui/terminal/sessions/' + encodeURIComponent(s.id) + '/leave-invite', { method: 'POST', body: '{}' });
  } catch (e: any) { toast('세션에서 나가지 못했습니다. ' + (e?.message || ''), true); return false; }
  toast('세션에서 나왔습니다.');
  window.dispatchEvent(new CustomEvent(SESSION_LEFT_EVENT, { detail: { id: s.id } }));
  return true;
}
