// pc-link-prompt.ts — 데스크톱 앱으로 워크스페이스에 들어왔는데 이 PC 가 여기에 연결돼 있지 않으면 한 번 묻는다(#6501, 상민 2026-12-17
//  «앱에서 로그인했는데 노드 안 붙어 있으면 이 컴퓨터에 이 워크스페이스를 연결할까요? 같은 거 하나 띄워 주긴 해야 할 듯»).
//
//  · 판정(묻나 · 무엇을 권하나 · 문구)은 lib/pc-link-prompt-rules.ts(순수). 여기는 때를 고르고 창을 띄우고 앱의 동작을 부른다.
//  · 연결 자체는 설정 «내 컴퓨터» 의 [이 PC를 여기에도 연결] 과 **같은 동작**(다리 workspace('add'))이다 — 새 길을 만들지 않는다.
//    앱이 네이티브 확인 창을 한 번 더 띄운다(페이지가 이 PC 를 조용히 웹에 열지 못하게 — desktop main COMPUTER_WORKSPACE). 그 창의
//    [취소] 도 [나중에] 와 같게 친다.
//  · 다른 창(공유 안내 · 영상 · 설정 창 · 확인 창 · 앱 문)이 떠 있으면 닫힐 때까지 기다린다 — 창은 한 번에 하나.
//  · 브라우저 · 구 앱(다리에 workspace 가 없다) · 팝아웃 · 끼워 넣은 판에서는 아무것도 하지 않는다(부르는 쪽이 팝아웃 · 끼워 넣은 판을 거른다).
import { toast } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import { actionResult, readComputerState, type ComputerState } from '../lib/computer-rules.js';
import { linkPromptAction, linkPromptCopy, linkPromptRouteOk, linkPromptSnoozed } from '../lib/pc-link-prompt-rules.js';
import { computerBridge } from './me-computer.js';

/** [나중에] 를 누른 때(ms). 워크스페이스마다 출처가 달라 localStorage 가 저절로 워크스페이스별이다. */
const SNOOZE_KEY = 'lively.pcLinkPrompt.snoozedAt';
/** 다른 창이 떠 있는 것 — 이 가운데 하나라도 있으면 기다린다. */
const BUSY_SEL = '.ov-back, .sg-back, .v2me-back, .apg-back, .wf-modal, [aria-modal="true"]';

export type PcLinkPromptOutcome =
  | 'no-bridge' | 'snoozed' | 'not-needed' | 'gave-up'
  | 'dismissed' | 'cancelled' | 'linked' | 'failed' | 'updated-only';

let started = false;

const readSnooze = (): unknown => { try { const v = localStorage.getItem(SNOOZE_KEY); return v === null ? null : Number(v); } catch (_) { return null; } };
const writeSnooze = (at: number | null): void => {
  try { if (at === null) localStorage.removeItem(SNOOZE_KEY); else localStorage.setItem(SNOOZE_KEY, String(at)); } catch (_) { /* 프라이빗 모드 — 다음에 또 물을 뿐 */ }
};
type Bridge = NonNullable<ReturnType<typeof computerBridge>>;
/**
 * 앱이 도는 작업(설치 · 업데이트 · 켜기)을 끝낼 때까지 기다린다 — 앱은 작업이 끝나면 상태를 밀어 준다(onChange · desktop pushComputerChange).
 *  상태를 다시 묻지 않는다(묻는 것마다 앱이 `lively status` 를 돈다). 상한을 넘기면 null.
 */
function settledState(bridge: Bridge, deadline: number): Promise<ComputerState | null> {
  return new Promise((done) => {
    let finished = false, off: (() => void) | null = null;
    const finish = (v: ComputerState | null): void => { if (finished) return; finished = true; clearTimeout(timer); off?.(); done(v); };
    const timer = setTimeout(() => finish(null), Math.max(0, deadline - Date.now()));
    off = bridge.onChange((raw) => { const s = readComputerState(raw); if (s && !s.busy) finish(s); });
    if (finished) off();   // 구독하는 그 자리에서 답이 왔다 — 받은 뒤에 끊는다
  });
}
/**
 * 지금 띄워도 되나 — 지나가는 자리가 아니고, **보이는** 다른 창이 없고, 셸이 잠겨 있지 않다.
 *  ★ 보이는 것만 센다 — 곁칸 [웹] 은 페이지 대화상자 카드(aria-modal)를 숨긴 채 늘 문서에 둔다(v2/panes-parts.ts pn-web-dlg).
 *   그걸 세면 [웹] 칸이 열려 있는 동안 영영 묻지 않는다. 숨은 요소(display:none 안)는 그림 상자가 0개다.
 */
const shown = (e: Element): boolean => e.getClientRects().length > 0;
const free = (): boolean => linkPromptRouteOk(location.hash)
  && !Array.from(document.querySelectorAll(BUSY_SEL)).some(shown)
  && !document.querySelector('#v2-root[inert]');

/** 다른 창이 닫힐 때까지 기다린다. 상한을 넘기면 false. 앱이 먼저 묻는 창들이 같은 규칙을 쓴다(#6707 me-guest.ts). */
export async function waitForFree(pollMs = 1500, deadline = Date.now() + 30 * 60_000): Promise<boolean> {
  while (!free()) {
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return true;
}

/**
 * 셸이 선 뒤 한 번 부른다. 끝난 사유를 돌려준다(시험이 그 값을 본다 — 화면은 쓰지 않는다).
 *  o.name — 지금 워크스페이스의 이름(문구에 넣는다) · o.openComputer — 실패 알림의 [내 컴퓨터] 가 여는 곳(설정 «내 컴퓨터»)
 *  o.pollMs · o.maxWaitMs — 다른 창이 닫히기를 기다리는 간격과 상한 · o.again — 한 번만 도는 막음을 건너뛴다(시험).
 */
export async function maybePromptPcLink(o: {
  name?: () => string; openComputer?: () => void; pollMs?: number; maxWaitMs?: number; again?: boolean;
} = {}): Promise<PcLinkPromptOutcome> {
  if (started && !o.again) return 'not-needed';
  started = true;
  const bridge = computerBridge();
  if (!bridge || typeof bridge.workspace !== 'function') return 'no-bridge';
  if (linkPromptSnoozed(readSnooze(), Date.now())) return 'snoozed';
  const pollMs = o.pollMs ?? 1500, deadline = Date.now() + (o.maxWaitMs ?? 30 * 60_000);
  const waitFree = (): Promise<boolean> => waitForFree(pollMs, deadline);
  if (!(await waitFree())) return 'gave-up';
  let s: ComputerState | null;
  try { s = readComputerState(await bridge.state()); } catch (_) { return 'not-needed'; }   // 상태를 못 읽었으면 묻지 않는다
  //  앱이 다른 작업 중이면(앱을 켜자마자 도는 업데이트 등) 끝나기를 기다렸다가 그때의 상태로 정한다 — 바쁘다고 이번 화면에서 영영 안 묻지 않게.
  if (s?.busy) { s = await settledState(bridge, deadline); if (!s) return 'gave-up'; }
  const action = linkPromptAction(s);
  if (!action) return 'not-needed';
  //  상태를 읽는 사이(앱이 `lively status` 를 돈다 — 몇 초) 다른 창이 떴거나 다른 창에서 미뤘을 수 있다 — 다시 본다.
  if (!(await waitFree())) return 'gave-up';
  if (linkPromptSnoozed(readSnooze(), Date.now())) return 'snoozed';
  const name = (o.name?.() || '').trim();
  const copy = linkPromptCopy(action, name);
  const yes = await confirmDialog({ title: copy.title, message: copy.message, note: copy.note, confirmText: copy.confirmText, cancelText: copy.cancelText });
  if (!yes) { writeSnooze(Date.now()); return 'dismissed'; }
  const ws = name ? `«${name}»` : '이 워크스페이스';
  const call = async (fn: () => Promise<unknown>) => {
    try { return actionResult(await fn()); } catch (e) { return { ok: false, cancelled: false, text: String((e as { message?: string })?.message || e) }; }
  };
  //  실패는 오류 알림 + [내 컴퓨터] — 다시 하는 자리 · 자세한 상태가 거기 있다.
  const failed = (text: string): void => {
    toast(text, { error: true, ...(o.openComputer ? { action: { label: '내 컴퓨터', run: o.openComputer } } : {}) });
  };
  //  [연결] 뒤에는 앱이 네이티브 확인 창을 띄운다 — 기다리는 알림이 그 창을 가리킨다(두 번째 창이 왜 뜨는지 사람이 안다).
  if (action === 'kit-update') {
    const up = toast('앱의 확인 창에서 [업데이트]를 누르면 라이블리 도구를 업데이트하고 이어서 연결합니다.', { loading: true });
    const r1 = await call(() => bridge.kitUpdate());
    up.dismiss();
    if (r1.cancelled) { writeSnooze(Date.now()); return 'cancelled'; }
    if (!r1.ok) { failed(r1.text || '라이블리 도구를 업데이트하지 못했습니다.'); return 'failed'; }
    let next: ReturnType<typeof readComputerState> = null;
    try { next = readComputerState(await bridge.state()); } catch (_) { /* 아래에서 안내한다 */ }
    if (next?.workspaceLink === 'connected') { writeSnooze(null); toast(`이 컴퓨터를 ${ws}에 연결했습니다.`); return 'linked'; }
    if (linkPromptAction(next) !== 'link') {
      //  도구는 올렸는데 앱이 아직 «추가 연결을 안다» 고 말하지 않는다 — 억지로 부르지 않고 연결할 자리를 알린다.
      //   미뤄 둔다 — 안 미루면 다음에 켤 때 또 «업데이트하고 연결» 을 권해 같은 업데이트를 되풀이한다.
      writeSnooze(Date.now());
      failed('라이블리 도구를 업데이트했습니다. 「내 컴퓨터」에서 이 컴퓨터를 연결해 주세요.');
      return 'updated-only';
    }
  }
  const busy = toast('앱의 확인 창에서 [여기에도 연결]을 누르면 이 컴퓨터를 연결합니다.', { loading: true });
  const r = await call(() => bridge.workspace!('add'));
  if (r.cancelled) { busy.dismiss(); writeSnooze(Date.now()); return 'cancelled'; }
  if (!r.ok) { busy.dismiss(); failed(r.text || '이 컴퓨터를 연결하지 못했습니다.'); return 'failed'; }
  writeSnooze(null);
  busy.done(`이 컴퓨터를 ${ws}에 연결했습니다. 이제 새 세션과 가져오기가 이 컴퓨터에서 실행됩니다.`);
  return 'linked';
}
