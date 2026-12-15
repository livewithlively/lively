// 암호 관리(#5918) — 셸이 직접 그리는 내장 앱(#/passwords). 사이트 로그인(아이디 · 비밀번호 · 2단계 인증 키)을 두고,
//  AI 는 이름만 보고 «넣어 줘» 를 부탁한다(vault_list · browser_fill_secret). 값은 연결한 컴퓨터의 열쇠로만 열린다(desktop/main/vault-device.mjs).
//  개인 로그인(내 로그인)은 서버에 값을 두지 않는다(원준 2026-12-06 «우리 서버에 개인 비번 안오는 방식 · 너도 못봐야함») —
//   저장 · 보기 · 고치기는 데스크톱 앱이 직접 띄우는 창에서 하고, 값은 그 컴퓨터의 키체인에만 있다(desktop/main/vault-local.mjs).
//   이 화면은 그 로그인의 메타(이름 · 사이트 · 칸 종류 · 권한 · 어느 컴퓨터)만 보고, 앱이 서명한 메타를 서버에 올린다(vault-api.ts registerLocalMeta).
//   공유 그룹의 로그인만 종전대로 이 화면의 양식으로 서버에 저장한다(그룹 사람끼리 나눠 써야 해서).
//   공유 그룹은 사람이 직접 만들고 이름 짓고 사람을 고른다(원준 2026-12-06 «누구 맘대로 근로팀 금고라고 돼있어?» — 조직 팀에서 저절로 생기지 않는다).
//  말(2026-12-06 «금고라는 말도 어색한데?»): «금고» 는 쓰지 않는다 — Apple 암호 · 구글 비밀번호 관리자처럼 «내 로그인» · «공유 그룹».
//   (라이블리의 «금고» 는 연결 토큰 보관함을 가리키는 말이기도 해서 둘이 섞였다.)
//
//  화면(2026-12-05 v2 — 원준 «UI 가 너무 심각하게 안 좋다 … 비슷한 앱 참고해서»): 1Password · Apple 암호 · Bitwarden 의 3단 문법.
//   왼쪽 = 로그인(모두 · 내 로그인 · 공유 그룹들 · [공유 그룹 만들기]) · 모아 보기(2단계 인증 · AI 권한) · 관리(AI 사용 기록 · 연결된 컴퓨터 · 사용 방법) · 이 컴퓨터 상태
//   가운데 = 찾기 + 로그인 목록(사이트 그림 · 이름 · 아이디)
//   오른쪽 = 고른 로그인(읽기) — 로그인 정보 카드 · AI 사용 권한(Aside Vault 처럼 로그인마다) · 최근 AI 사용 · 메모.
//            [고치기] · [새 로그인] 은 같은 자리에서 양식으로 바뀐다(창을 띄우지 않는다).
//  말: 칸 → 로그인 · 일회용 번호 씨앗 → 2단계 인증 키 · 기기 → 연결된 컴퓨터 · AI 규칙 → AI 사용 권한.
//  ⚠ 모든 요청은 사람 문(src/vault/gate.ts)을 지난다 — 웹 로그인 세션이거나, 등록된 이 컴퓨터의 서명(x-lively-vault-sig)이 실린 것만.
//   데스크톱 앱이면 화면이 메인에 서명을 받아 싣는다(vapi). 서명 열쇠는 메인 밖으로 나오지 않는다.
import { api, el, featureOn, loadPeopleAvatars, personDisplayName, personFace, relTime, replaceKids, secretInput, toast } from '../core.js';
import { confirmDialog, copyText } from '../ui-primitives.js';
import { icon } from './icons.js';
import { applyDesktopUpdate, desktopUpdateState } from '../desktop-update.js';
import { connectState as connectStateOf, type ConnectAction, type ConnectState } from '../lib/vault-connect.js';
import { localVault, registerLocalMeta, vaultBridge, vapi, type LocalSaveResult } from './vault-api.js';
import { syncThisComputer } from './vault-sync.js';   // #6211 — 연결 전 컴퓨터에 저장된 로그인을 올린다
import { friendlyVaultError, isTokenLoginRefusal } from '../lib/vault-sync-plan.js';
import { loginBridge, upgradeLoginButton } from './login-upgrade.js';   // #6238 토큰으로 열린 앱 → [계정으로 로그인]
import { approveAsOld, canPair, declinePair, pairAsNew, type PairResult, type PairStep, type PairView } from './vault-pair.js';   // 다른 컴퓨터 승인 — 번호는 앱 창에만   // 사람 문 요청 · 데스크톱 앱 다리(browser-host 와 같이 쓴다)   // 이 컴퓨터 연결 상태 — 순수 판정   // 구 데스크톱 앱 — 받아 둔 새 버전으로 그 자리에서 바꾸기(#1838 발치 띠와 같은 길)

type Field = 'username' | 'password' | 'otp';
type Policy = 'always' | 'ask' | 'never';
interface Item {
  id: string; owner: string; title: string; hosts: string[]; ai_policy: Policy; note: string | null; fields: Field[];
  username: string | null; updated_at: string | null; last_used_at: string | null; updated_by: string | null;
  //  store = device — 값은 device_key 컴퓨터에만(서버 · 이 화면에는 값이 없다). server — 공유 그룹 · 옛 팀 공유 · 옛 개인 로그인.
  store?: 'server' | 'device'; device_key?: string | null; device_label?: string | null; holders?: string[];
}
interface Device { id: string; key_id: string; label: string; created_at: string | null; last_seen_at: string | null; revoked_at: string | null }
/** 공유 그룹 — 사람이 만든 것. 옛 팀(legacy_teams)은 2026-12-06 전에 조직 팀으로 공유한 로그인이 남은 팀만(옮기기 안내용). */
interface Group { id: string; name: string; members: string[]; created_by: string | null }
interface LegacyTeam { id: number; name: string; members: string[] }
interface VState { me: string; via: string; this_device: string | null; groups: Group[]; legacy_teams?: LegacyTeam[]; items: Item[]; devices: Device[]; tombstones?: string[]; waiting_pairs?: PairView[]; mail_behind?: boolean }
interface Use { id: number; item_id: string; item_title: string | null; member_id: string; session_id: string | null; field: Field; host: string | null; outcome: string; reason: string | null; at: string | null }

const POLICIES: Policy[] = ['always', 'ask', 'never'];
const POLICY_LABEL: Record<Policy, string> = { always: '바로 넣기', ask: '매번 묻기', never: '쓰지 않음' };
const POLICY_HELP: Record<Policy, string> = {
  always: 'AI 가 부탁하면 묻지 않고 넣습니다. 저장한 웹사이트의 로그인 화면에서만 넣습니다.',
  ask: '넣기 전에 데스크톱 앱이 물어봅니다. [넣기]를 눌러야 넣습니다.',
  never: 'AI 는 이 로그인을 쓸 수 없습니다. 부탁이 오면 사람이 직접 입력하도록 넘깁니다.',
};
const FIELD_LABEL: Record<Field, string> = { username: '아이디', password: '비밀번호', otp: '2단계 인증 번호' };
const OUTCOME_LABEL: Record<string, string> = { sent: '보냄', filled: '넣음', declined: '거절함', refused: '막힘', failed: '실패' };
const OUTCOME_TONE: Record<string, string> = { sent: 'wait', filled: 'ok', declined: 'bad', refused: 'bad', failed: 'bad' };
/** 서버가 기록에 남기는 이유 코드(src/capabilities/vault.ts) — 데스크톱 앱이 남기는 이유는 이미 문장이다. */
const REASON_LABEL: Record<string, string> = { policy_never: '«쓰지 않음» 으로 막아 둔 로그인입니다.', no_device: '연결된 컴퓨터가 없어 넣지 못했습니다.' };

/** 이 화면이 라이블리 데스크톱 앱 안인가 — 다리 객체가 있으면 앱이다(판이 낡아 browserVault 가 없어도). */
const inDesktopApp = (): boolean => !!(window as unknown as { livelyDesktop?: unknown }).livelyDesktop;

/** 이 컴퓨터를 AI 가 값을 넣을 곳으로 쓸 수 있나 — 판정은 lib/vault-connect(순수). 여기서는 화면의 사실만 모아 넘긴다. */
function connectState(st: VState): ConnectState {
  return connectStateOf({ bridge: !!vaultBridge(), inDesktop: inDesktopApp(), thisDevice: !!st.this_device, active: st.devices.filter((d) => !d.revoked_at).length });
}

/** 구 데스크톱 앱 — 받아 둔 새 버전이 있으면 그 자리에서 다시 시작하는 버튼, 아직이면 언제 받는지 한 줄.
 *  side = 왼쪽 아래 작은 칸(보조 버튼 — 채운 버튼은 화면에 하나만: [연결된 컴퓨터] 의 알림 칸이 갖는다). */
function updateAction(side: boolean): HTMLElement {
  const wrap = el('div', { class: 'pw-upd' }, el('span', { class: 'pw-muted', text: '새 버전을 확인하는 중…' }));
  void desktopUpdateState().then((s) => {
    if (s?.ready) {
      const b = el('button', { type: 'button', class: side ? 'btn btn-ghost btn-sm' : 'btn btn-primary btn-sm', text: '다시 시작하여 업데이트', disabled: s.busy || null,
        onclick: () => { b.disabled = true; void applyDesktopUpdate(); } }) as HTMLButtonElement;
      replaceKids(wrap, b, el('span', { class: 'pw-muted', text: s.busy ? '지금 도는 작업이 끝나면 바꿀 수 있습니다.' : `새 버전${s.version ? '(' + s.version + ')' : ''}을 받아 두었습니다.` }));
    } else {
      replaceKids(wrap, el('span', { class: 'pw-muted', text: '앱은 켤 때와 6시간마다 새 버전을 스스로 받습니다. 받으면 여기에 [다시 시작] 버튼이 생깁니다 — 바로 받으려면 앱을 껐다 켜세요.' }));
    }
  });
  return wrap;
}

function connectActionEl(st: VState, a: ConnectAction, side = false): HTMLElement | null {
  if (a === 'register') return registerButton(st.me, reload, '이 컴퓨터 연결하기');
  if (a === 'update') return updateAction(side);
  if (a === 'download') return el('a', { class: 'btn btn-ghost btn-sm', href: 'https://github.com/livewithlively/lively/releases/latest', target: '_blank', rel: 'noopener', text: '데스크톱 앱 받기' });
  return null;
}

// ── 다른 컴퓨터 승인(#5918 · web/v2/vault-pair.ts) ──────────────────────────────────────────
//  원준 2026-12-06 «다른 컴퓨터 접근 … 계정은 ㅇㅇ 코드 보고 확인 가능한 방식으로». 새 컴퓨터(B)가 부탁하면 원래 컴퓨터(A) 화면에
//   «이 컴퓨터가 맞나요?» 가 뜨고, [네, 저예요] → A 앱 창에 번호 → B 앱 창에 그 번호 → 맞으면 A 의 내 로그인이 잠겨서 B 로 간다.
//  화면은 진행만 보인다(번호 · 값은 앱 창에만). 한 번에 하나 — pairRun 이 있는 동안 다른 승인을 시작하지 않는다.
let pairRun: { kind: 'new' | 'old'; label: string; step: PairStep | null; cancel?: () => void } | null = null;
const declined = new Set<string>();
const otherComputers = (st: VState): Device[] => st.devices.filter((d) => !d.revoked_at && d.key_id !== st.this_device);
const elsewhereCount = (st: VState): number => st.items.filter((i) => i.store === 'device' && i.owner === ownerKey(st) && !heldHere(st, i)).length;
const canImport = (st: VState): boolean => !!st.this_device && canPair() && otherComputers(st).length > 0;
const heldHereCount = (st: VState): number => st.items.filter((i) => i.store === 'device' && i.owner === ownerKey(st) && heldHere(st, i)).length;

function stepText(r: NonNullable<typeof pairRun>): [string, string] {
  switch (r.step?.kind) {
    case 'wait_old': return ['원래 쓰던 컴퓨터에서 승인하세요', '원래 쓰던 컴퓨터에서 라이블리 데스크톱 앱 ▸ 암호 관리를 여세요. «새 컴퓨터에서 내 로그인을 가져오려고 합니다» 가 뜨면 [네, 저예요]를 누르세요. 10분 안에 끝내야 합니다.'];
    case 'enter': return ['번호를 넣으세요', '이 컴퓨터에 뜬 창에, 원래 컴퓨터의 창에 보이는 번호 6자리를 넣으세요.'];
    case 'wait_bundle': return ['원래 컴퓨터가 번호를 확인하는 중', '번호가 맞으면 내 로그인이 잠겨서 옵니다.'];
    case 'show': return ['번호 창을 띄웠습니다', `«${r.label}» 의 라이블리 앱 창에, 이 컴퓨터의 창에 보이는 번호 6자리를 넣으세요.`];
    case 'sending': return ['번호가 맞았습니다', '내 로그인을 잠가 보내는 중입니다.'];
    default: return ['준비하는 중', ''];
  }
}
function pairToast(r: PairResult, kind: 'new' | 'old', label: string): void {
  if (r.ok) { toast(kind === 'new' ? `내 로그인 ${r.count}개를 이 컴퓨터로 가져왔습니다` : `«${label}» 로 내 로그인 ${r.count}개를 잠가 보냈습니다`); return; }
  const msg: Record<string, string> = {
    wrong: '번호가 맞지 않아 멈췄습니다 — 새 컴퓨터에서 처음부터 다시 하세요',
    expired: '10분이 지나 멈췄습니다 — 새 컴퓨터에서 처음부터 다시 하세요',
    aborted: kind === 'new' ? '원래 컴퓨터에서 승인을 멈췄습니다' : '새 컴퓨터에서 승인을 멈췄습니다',
    declined: '승인을 그만두었습니다',
  };
  toast(r.why === 'error' ? (r.error || '승인을 끝내지 못했습니다') : msg[r.why], r.why !== 'declined');
}
/** 새 컴퓨터 — [다른 컴퓨터에서 가져오기]. */
function startImport(st: VState): void {
  if (pairRun) return;
  const run = pairAsNew(st.me, (s) => { if (pairRun) { pairRun.step = s; paint(); } });
  pairRun = { kind: 'new', label: '', step: null, cancel: run.cancel };
  paint();
  void run.done.then((r) => { pairRun = null; pairToast(r, 'new', ''); reload(); });
}
function importButton(st: VState, cls: string, text = '다른 컴퓨터에서 가져오기'): HTMLElement {
  return el('button', { type: 'button', class: `${cls} pw-btn-ic`, disabled: pairRun ? true : null, onclick: () => startImport(st) }, icon('window', 'pw-ic'), el('span', { text }));
}
/** 원래 컴퓨터 — [네, 저예요]. */
function approve(st: VState, p: PairView): void {
  if (pairRun) return;
  const label = p.new_device?.label || '새 컴퓨터';
  //  [그만두기] = 앱의 번호 창을 닫는다 — 승인 흐름이 창이 닫힌 것을 보고(alive) 서버의 요청을 끝낸다.
  pairRun = { kind: 'old', label, step: null, cancel: () => { void localVault()?.pair?.({ op: 'cancel', pair_id: p.id }); } };
  paint();
  void approveAsOld(st.me, p, (s) => { if (pairRun) { pairRun.step = s; paint(); } }).then((r) => { pairRun = null; declined.add(p.id); pairToast(r, 'old', label); reload(); });
}
/** 진행 중인 승인 · 기다리는 승인 — 목록 위(로그인 화면)와 [연결된 컴퓨터] 위에 같은 칸. */
function pairPanel(st: VState): HTMLElement | null {
  if (pairRun) {
    const [t, d] = stepText(pairRun);
    const run = pairRun;
    return el('div', { class: 'pw-callout pw-pair', role: 'status', 'aria-live': 'polite' },
      el('div', {}, el('b', { text: t }), d ? el('p', { class: 'pw-muted', text: d }) : null),
      run.cancel ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '그만두기', onclick: () => run.cancel?.() }) : null);
  }
  if (!st.this_device) return null;
  const w = (st.waiting_pairs || []).find((p) => !declined.has(p.id) && p.state === 'waiting');
  if (!w) {
    //  이 컴퓨터가 믿는 컴퓨터의 우편을 놓쳤다(오래 꺼져 있어 쌓인 우편이 넘쳤거나 30일이 지나 지워졌다) — 다시 가져오면 꾸러미로 따라잡는다.
    if (!st.mail_behind || !canImport(st)) return null;
    return el('div', { class: 'pw-callout pw-pair', role: 'status' },
      el('div', {}, el('b', { text: '다른 컴퓨터에서 바뀐 로그인 일부를 받지 못했습니다' }),
        el('p', { class: 'pw-muted', text: '이 컴퓨터가 오래 꺼져 있던 사이에 다른 컴퓨터에서 고친 것이 다 오지 않았습니다. 원래 쓰던 컴퓨터에서 한 번 더 승인받으면 빠진 것을 채웁니다.' })),
      importButton(st, 'btn btn-primary btn-sm', '다른 컴퓨터에서 다시 가져오기'));
  }
  const label = w.new_device?.label || '새 컴퓨터';
  const n = heldHereCount(st);
  const yes = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '네, 저예요', onclick: () => approve(st, w) });
  const no = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '아니요', onclick: async () => {
    declined.add(w.id); paint();
    await declinePair(w.id);
    toast('승인하지 않았습니다 — 모르는 컴퓨터라면 [연결된 컴퓨터]에서 연결을 끊으세요');
  } });
  return el('div', { class: 'pw-callout pw-pair pw-pair-ask', role: 'alert' },
    el('div', {}, el('b', { text: `«${label}» 에서 내 로그인을 가져오려고 합니다` }),
      el('p', { class: 'pw-muted', text: canPair()
        ? `지금 그 컴퓨터에서 직접 [다른 컴퓨터에서 가져오기]를 눌렀다면 [네, 저예요]를 누르세요. 이 컴퓨터에 번호 창이 뜨고, 그 번호를 새 컴퓨터에 넣으면 이 컴퓨터의 내 로그인 ${n}개가 잠겨서 갑니다. 내가 한 것이 아니면 [아니요].`
        : '이 데스크톱 앱은 다른 컴퓨터 승인이 들어가기 전 판입니다. 새 버전으로 다시 시작한 뒤 승인하세요.' })),
    canPair() ? el('div', { class: 'pw-pair-btns' }, yes, no) : updateAction(false));
}
//  다른 곳(앱의 주기 동기화 — vault-autosave.ts)에서 새 승인 요청 · 받은 바뀜을 알리면 화면을 새로 그린다(진행 중이 아닐 때만).
//  ⚠ «자리가 문서에 있나» 로 가르지 않는다 — 그 자리는 탭의 가운데 칸이라 다른 화면이 서 있어도 문서에 있다(oursNow 머리말).
window.addEventListener('lively:vault-changed', () => { if (ctx && !pairRun && ctx.host.isConnected && oursNow(ctx.host)) reload(); });

// ── 이 컴퓨터에 두는 개인 로그인 ────────────────────────────────────────────────────
//  값은 데스크톱 앱의 창에서만 넣고 본다. 이 화면이 하는 일: 앱에 창을 열어 달라고 하고, 앱이 서명한 메타를 서버에 올린다.

/** 그 로그인의 값을 이 컴퓨터가 갖고 있고, 이 앱이 저장 창을 띄울 수 있나. */
//  값을 가진 컴퓨터 — 처음 저장한 컴퓨터 + 다른 컴퓨터 승인으로 받은 컴퓨터(holders). 옛 서버는 holders 가 없어 device_key 만 본다.
const holdersOf = (it: Item): string[] => (Array.isArray(it.holders) && it.holders.length ? it.holders : it.device_key ? [it.device_key] : []);
const heldHere = (st: VState, it: Item): boolean => !!st.this_device && holdersOf(it).includes(st.this_device);
const onThisComputer = (st: VState, it: Item): boolean => it.store === 'device' && heldHere(st, it) && !!localVault();
function computerName(st: VState, it: Item): string {
  if (heldHere(st, it)) return `이 컴퓨터(${it.device_label || '데스크톱 앱'})`;
  return `${it.device_label || '다른'} 컴퓨터`;
}
/** 앱 창의 결과 — 저장했으면 메타를 올리고 그 로그인을 연다. */
async function afterLocalSave(st: VState, r: LocalSaveResult, verb: string): Promise<boolean> {
  if (r.outcome === 'saved' && r.meta && r.sig) {
    try { await registerLocalMeta(r.meta, r.sig); }
    catch (e) { toast(`이 컴퓨터에는 ${verb}지만 목록에 올리지 못했습니다 — 다음에 이 화면을 열면 다시 올립니다. (${errMsg(e)})`, true); }
    toast(r.where ? `${verb} — ${r.where}` : verb);
    ui.view = 'items'; ui.mode = 'view'; ui.sel = r.meta.id; ui.q = '';
    if (!inScope({ owner: ownerKey(st), fields: r.meta.fields, ai_policy: r.meta.ai_policy } as unknown as Item, st, ui.scope)) ui.scope = 'all';
    reload();
    return true;
  }
  if (r.outcome === 'refused' || r.outcome === 'failed') toast(r.reason || '하지 못했습니다', true);
  return false;
}
/** 새 개인 로그인 — 앱이 저장 창을 띄운다. hosts · title 은 미리 채울 뿐(사람이 고친다). */
async function saveOnThisComputer(st: VState, prefill: { title?: string; hosts?: string[] } = {}): Promise<boolean> {
  const v = localVault();
  if (!v?.save) return false;
  try { return await afterLocalSave(st, await v.save({ member: st.me, title: prefill.title, ...(prefill.hosts ? { hosts: prefill.hosts } : {}) }), '저장했습니다'); }
  catch (e) { toast(errMsg(e), true); return false; }
}
async function editOnThisComputer(st: VState, it: Item): Promise<void> {
  const v = localVault();
  if (!v?.edit) return;
  try { await afterLocalSave(st, await v.edit({ item: it.id, member: st.me }), '고쳤습니다'); }
  catch (e) { toast(errMsg(e), true); }
}
/** 옛 개인 로그인 — 2026-12-06 전에 라이블리 서버에 저장한 내 로그인. 새 값은 넣지 못하고(서버가 거절) 옮기거나 지운다. */
const legacyPersonal = (st: VState, it: Item): boolean => it.store !== 'device' && it.owner === ownerKey(st);
/** 지우기 — 이 컴퓨터의 것이면 앱이 묻고 지운 뒤 서버 메타를 무덤표로. 다른 컴퓨터의 것이면 서버 메타만(그 컴퓨터가 다음에 묻는다).
 *  옛 개인 로그인(서버 보관)은 서버에서 지운다. */
async function removeDeviceItem(st: VState, it: Item): Promise<void> {
  if (legacyPersonal(st, it)) {
    if (!(await confirmDialog({ title: `«${it.title}» 로그인을 지울까요?`, message: '라이블리 서버에 저장된 값을 지웁니다. 되돌릴 수 없습니다. AI 사용 기록은 남습니다.', confirmText: '지우기', danger: true }))) return;
  } else if (onThisComputer(st, it)) {
    const r = await localVault()!.remove!({ item: it.id, member: st.me }).catch((e: unknown) => ({ ok: false, error: errMsg(e) } as { ok: boolean; declined?: boolean; error?: string }));
    if (!r.ok) { if (!r.declined) toast(r.error || '지우지 못했습니다', true); return; }
  } else if (!(await confirmDialog({ title: `«${it.title}» 로그인을 지울까요?`, message: `값은 ${computerName(st, it)}에만 있습니다. 그 컴퓨터에서 암호 관리를 열면 그 컴퓨터에서도 지울지 묻습니다.`, confirmText: '지우기', danger: true }))) return;
  try { await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/delete`, 'POST', {}); toast('지웠습니다'); ui.sel = null; ui.mode = 'view'; reload(); }
  catch (e) { toast(errMsg(e), true); }
}
/** 새 로그인 — 공유 그룹을 보고 있으면 그 그룹 양식, 아니면 개인(이 컴퓨터) — 앱이 없으면 왜 안 되는지 보이는 자리. */
function startNew(): void {
  if (!ctx) return;
  const st = ctx.st;
  if (ui.scope.startsWith('group:')) { go({ view: 'items', mode: 'new', sel: null }); return; }
  if (localVault() && st.this_device) { void saveOnThisComputer(st); return; }
  go({ view: 'items', mode: 'new', sel: null });
}

//  이 컴퓨터의 칸 중 서버 목록에 없는(또는 다른) 것을 올리고, 다른 곳에서 지운 것은 앱에 넘긴다(앱이 사람에게 묻는다).
//   한 화면에서 같은 것을 두 번 하지 않는다 — 올려도 목록이 다르게 보이면(정리 규칙 차이) 끝없이 다시 그리지 않게.
const syncTried = new Set<string>();
//  다른 곳에서 지운 칸을 사람이 [남겨 두기]로 고른 것 — 이 컴퓨터에 기억해 두고 다시 묻거나 올리지 않는다(격리 리뷰 4번).
const KEPT_KEY = 'lively.vault.keptDrops';
const keptDrops = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(KEPT_KEY) || '[]') as string[]); } catch { return new Set(); } };
async function syncLocal(st: VState): Promise<void> {
  const v = localVault();
  if (!v?.local) return;
  //  (#6211) 이 컴퓨터가 연결 전인데 이 컴퓨터에 저장해 둔 로그인이 있다 — 종전엔 여기서 멈춰, 그 로그인이 목록에 영영 안 올라갔다
  //   (자동 묻기로 저장한 것). 컴퓨터를 연결하고 올린다(vault-sync.ts). 로그인이 없으면 아무것도 하지 않는다(연결은 사람이 단추로).
  if (!st.this_device) {
    const r = await syncThisComputer(st.me, st).catch((e) => ({ local: 0, uploaded: 0, connectedNow: false, connected: false, failed: 1, error: errMsg(e) }));
    if (r.connectedNow) toast(`이 컴퓨터를 연결했습니다${r.uploaded ? ` — 이 컴퓨터에 저장해 둔 로그인 ${r.uploaded}개를 목록에 올렸습니다` : ''}`);
    else if (r.error && r.local > 0) toast(`이 컴퓨터에 저장한 로그인 ${r.local}개가 아직 목록에 없습니다 — ${r.error}`, true);
    if ((r.connectedNow || r.uploaded) && ctx?.st === st) reload();
    return;
  }
  const kept = keptDrops();
  const drop = (st.tombstones || []).filter((id) => !kept.has(id));
  const r = await v.local({ member: st.me, drop }).catch(() => null);
  if (!r?.ok || !r.items) return;
  //  물어본 칸 중 이 컴퓨터에 남아 있는 것 = [남겨 두기].
  const left = new Set(r.items.map((x) => x.meta.id));
  const keptNow = drop.filter((id) => left.has(id));
  if (keptNow.length) { keptNow.forEach((id) => kept.add(id)); try { localStorage.setItem(KEPT_KEY, JSON.stringify([...kept].slice(-500))); } catch { /* 프라이빗 모드 */ } }
  const byId = new Map(st.items.map((i) => [i.id, i]));
  let changed = 0;
  for (const { meta, sig } of r.items) {
    const cur = byId.get(meta.id);
    const key = `${meta.id}|${meta.title}|${meta.hosts.join(',')}|${meta.fields.join(',')}|${meta.ai_policy}`;
    const same = !!cur && cur.store === 'device' && `${cur.id}|${cur.title}|${cur.hosts.join(',')}|${cur.fields.join(',')}|${cur.ai_policy}` === key;
    if (same || syncTried.has(key) || kept.has(meta.id) || (st.tombstones || []).includes(meta.id)) continue;
    syncTried.add(key);
    try { await registerLocalMeta(meta, sig); changed++; } catch { /* 다음 화면에서 */ }
  }
  if (changed && ctx?.st === st) reload();
}

const errMsg = (e: unknown): string => (e as Error)?.message || String(e);

// ── 화면 상태 ─────────────────────────────────────────────────────────────────────
type View = 'items' | 'uses' | 'devices' | 'help' | 'group';
/** scope: all · me · group:<id>(공유 그룹) · team:<id>(옛 팀 공유) · otp(2단계 인증 있는 것) · pol:<policy>
 *  view group — 공유 그룹 만들기(gid null) · 관리(gid) · 옛 팀 옮기기(moveTeam). */
const ui = { view: 'items' as View, scope: 'all', q: '', sel: null as string | null, mode: 'view' as 'view' | 'edit' | 'new', usesFilter: 'all' as 'all' | 'ok' | 'bad',
  gid: null as string | null, moveTeam: null as number | null };
let ctx: { host: HTMLElement; st: VState; app: HTMLElement; detail: HTMLElement | null; list: HTMLElement | null } | null = null;

export async function renderPasswords(host: HTMLElement): Promise<void> {
  //  암호 관리가 꺼진 워크스페이스(기본 · 서버 vault/enabled.ts) — 칸을 부르지 않는다(주소가 없다 · 404). 주소로 들어온 사람에게 왜 비어 있는지만 말한다.
  if (!featureOn('vault')) {
    ctx = null;
    replaceKids(host, el('div', { class: 'pw-app pw-app-msg' }, el('div', { class: 'pw-locked' },
      el('span', { class: 'pw-locked-ic' }, icon('lock', 'pw-ic-lg')),
      el('h2', { text: '이 워크스페이스에는 암호 관리가 켜져 있지 않아요' }),
      el('p', { text: '암호 관리는 워크스페이스마다 관리자가 켜야 쓸 수 있어요.' }),
      el('a', { class: 'btn btn-primary btn-sm', href: '#/' }, '홈으로'))));
    return;
  }
  //  남의 화면이 서 있는 자리면(다른 화면에서 막 넘어왔다) 먼저 우리 자리로 만든다 — 아래 «읽는 사이 떠났나» 판정의 기준이다.
  if (!ctx || ctx.host !== host || !oursNow(host)) host.replaceChildren(el('div', { class: 'pw-app pw-app-msg' }, el('p', { class: 'pw-muted', text: '불러오는 중…' })));
  let st: VState;
  try { st = await vapi('/api/ui/vault/state'); }
  catch (e) {
    if (!oursNow(host)) return;   // 읽는 사이 다른 화면이 이 자리에 섰다 — 오류 화면으로 덮지 않는다
    ctx = null;
    //  (#6211) 토큰으로만 로그인한 데스크톱 앱 — [이 컴퓨터 연결하기]도 같은 문에서 거절된다. 누르면 실패할 단추 대신 할 일을 말한다.
    //  (#6238) 새 앱이면 그 할 일이 [계정으로 로그인] 단추다 — 앱이 브라우저 로그인을 넘겨받아 창을 사람 로그인으로 다시 싣는다.
    const bridge = loginBridge();
    const tokenOnly = isTokenLoginRefusal(errMsg(e));
    const said = friendlyVaultError(errMsg(e), !!bridge);
    replaceKids(host, el('div', { class: 'pw-app pw-app-msg' }, el('div', { class: 'pw-locked' },
      el('span', { class: 'pw-locked-ic' }, icon('lock', 'pw-ic-lg')),
      el('h2', { text: '암호 관리를 열 수 없습니다' }),
      el('p', { text: said }),
      tokenOnly ? null : el('p', { class: 'pw-muted', text: '암호 관리는 사람만 엽니다 — 웹에 로그인한 화면이나, 연결한 컴퓨터의 데스크톱 앱에서 여세요.' }),
      tokenOnly && bridge ? upgradeLoginButton(bridge) : null,
      vaultBridge() && !tokenOnly ? registerButton(null, () => void renderPasswords(host), '이 컴퓨터 연결하기') : null)));
    return;
  }
  if (!oursNow(host)) return;   // 읽는 사이 다른 화면이 이 자리에 섰다 — 그 화면을 덮지 않는다(아래 머리말)
  void loadPeopleAvatars();
  //  #/passwords?item=<id> — AI 가 저장한 뒤 준 주소 · 알림의 [보기]. 한 번만 따른다.
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('item');
  if (want && want !== lastWanted) { lastWanted = want; if (st.items.some((i) => i.id === want)) { ui.view = 'items'; ui.sel = want; ui.mode = 'view'; ui.scope = 'all'; ui.q = ''; } }
  if (ui.sel && !st.items.some((i) => i.id === ui.sel)) { ui.sel = null; if (ui.mode === 'edit') ui.mode = 'view'; }
  ctx = { host, st, app: el('div', { class: 'pw-app' }), detail: null, list: null };
  paint();
  void syncLocal(st);
}
let lastWanted: string | null = null;

/**
 * 그 자리(host)에 지금 서 있는 것이 **이 화면**인가 — 맨 위 요소가 이 화면의 뿌리(`.pw-app` — 불러오는 중 · 잠김 · 본 화면 모두 그 클래스다).
 *  빈 자리는 우리 것이 아니다: 셸이 다른 화면을 그리려고 막 비운 자리일 수 있다(그 화면이 늦게 서는 사이에 우리가 먼저 그리면 같은 사고다).
 *  이 화면은 한 번 그린 뒤 자리를 비워 두는 일이 없다 — 스스로 다시 그릴 때는 늘 뿌리가 서 있다.
 *
 *  ★ 왜 필요한가(운영 실측 · 윤상민 2026-12-15 «전체 화면이 암호 관리로 바뀌었고 … 연결 화면 + 브라우저는 사라져 있음 · 버그 너무 심각»):
 *   셸은 탭마다 가운데 자리(tab.center) **하나**에 화면을 갈아 그린다. 이 모듈은 마지막으로 그린 자리(ctx.host)를 쥐고 있어서, 사람이 그 탭에서
 *   다른 화면(가져오기)으로 간 뒤에도 그 자리는 문서에 그대로 있다. 그 상태에서 «목록이 바뀌었다»(lively:vault-changed — 웹 칸에서 로그인하고
 *   [저장]을 누르면 온다)가 오면 종전 판정(`document.contains(ctx.host)`)이 참이라 **지금 보고 있는 화면 자리에 암호 관리를 덮어 그렸다.**
 *   가져오기의 연결 창 · AI 브라우저가 통째로 사라졌고 주소는 #/connect 그대로였다. 암호 관리가 스스로 다시 그리는 길(이 신호 · 저장 뒤 ·
 *   승인 뒤의 paint)은 모두 이 판정을 지난다. 셸이 주소로 불러 그리는 길(renderPasswords 를 main.ts 가 부를 때)은 먼저 자리를 우리 것으로 만든다.
 */
function oursNow(host: HTMLElement): boolean {
  const top = host.firstElementChild;
  return !!top && top.classList.contains('pw-app');
}
const reload = (): void => { if (ctx && oursNow(ctx.host)) void renderPasswords(ctx.host); };
const go = (patch: Partial<typeof ui>): void => { Object.assign(ui, patch); paint(); };

function paint(): void {
  if (!ctx) return;
  if (!oursNow(ctx.host)) return;   // 이 자리에 다른 화면이 섰다 — 덮지 않는다(oursNow 머리말)
  const { host, st } = ctx;
  const app = el('div', { class: 'pw-app' + (ui.view === 'items' && (ui.sel || ui.mode === 'new') ? ' has-sel' : '') });
  ctx.app = app; ctx.detail = null; ctx.list = null;
  app.append(navPane(st));
  if (ui.view === 'items') {
    const list = el('section', { class: 'pw-col pw-list-col', 'aria-label': '로그인 목록' });
    const detail = el('section', { class: 'pw-col pw-det-col', 'aria-label': '로그인 상세' });
    ctx.list = list; ctx.detail = detail;
    app.append(list, detail);
    host.replaceChildren(app);
    paintList();
    paintDetail();
    return;
  }
  const main = el('section', { class: 'pw-col pw-wide-col' });
  app.append(main);
  host.replaceChildren(app);
  if (ui.view === 'uses') void renderUses(main, st);
  else if (ui.view === 'devices') renderDevices(main, st);
  else if (ui.view === 'group') void renderGroupForm(main, st);
  else renderHelp(main, st);
}

// ── 왼쪽: 로그인 · 모아 보기 · 관리 ─────────────────────────────────────────────────

const ownerKey = (st: VState): string => `member:${st.me}`;
function inScope(i: Item, st: VState, scope: string): boolean {
  if (scope === 'all') return true;
  if (scope === 'me') return i.owner === ownerKey(st);
  if (scope.startsWith('group:') || scope.startsWith('team:')) return i.owner === scope;
  if (scope === 'otp') return i.fields.includes('otp');
  if (scope.startsWith('pol:')) return i.ai_policy === scope.slice(4);
  return true;
}
function scopeTitle(st: VState, scope: string): string {
  if (scope === 'all') return '모든 로그인';
  if (scope === 'me') return '내 로그인';
  if (scope.startsWith('group:') || scope.startsWith('team:')) return shareName(st, scope);
  if (scope === 'otp') return '2단계 인증 있음';
  if (scope.startsWith('pol:')) return `AI ${POLICY_LABEL[scope.slice(4) as Policy] || ''}`;
  return '';
}
/** 함께 쓰는 곳의 이름 — 공유 그룹은 사람이 지은 이름 그대로. 옛 팀 공유는 «<팀> (예전 팀 공유)». */
function shareName(st: VState, owner: string): string {
  if (owner.startsWith('group:')) return st.groups.find((g) => `group:${g.id}` === owner)?.name || '공유 그룹';
  const t = (st.legacy_teams || []).find((x) => `team:${x.id}` === owner);
  return `${t?.name || '팀'} (예전 팀 공유)`;
}
function ownerName(st: VState, owner: string): string {
  return owner === ownerKey(st) ? '내 로그인' : shareName(st, owner);
}
const groupOfScope = (st: VState, scope: string): Group | null => (scope.startsWith('group:') ? st.groups.find((g) => `group:${g.id}` === scope) || null : null);

function navPane(st: VState): HTMLElement {
  const nav = el('nav', { class: 'pw-col pw-nav', 'aria-label': '암호 관리 메뉴' });
  const add = el('button', { type: 'button', class: 'pw-new', onclick: () => startNew() }, icon('plus', 'pw-ic'), el('span', { text: '새 로그인' }));
  const navBtn = (label: string, ic: string, on: boolean, count: number | null, act: () => void): HTMLElement =>
    el('button', { type: 'button', class: 'pw-nav-i' + (on ? ' on' : ''), 'aria-current': on ? 'page' : null, onclick: act },
      icon(ic, 'pw-ic'), el('span', { class: 'pw-nav-l', text: label }), count == null ? null : el('span', { class: 'pw-nav-n', text: String(count) }));
  const scopeBtn = (scope: string, label: string, ic: string): HTMLElement =>
    navBtn(label, ic, ui.view === 'items' && ui.scope === scope, st.items.filter((i) => inScope(i, st, scope)).length,
      () => go({ view: 'items', scope, mode: 'view', sel: null }));
  const active = st.devices.filter((d) => !d.revoked_at).length;
  nav.append(
    el('div', { class: 'pw-brand' }, el('span', { class: 'pw-brand-ic' }, icon('lock', 'pw-ic')), el('span', { text: '암호 관리' })),
    add,
    el('div', { class: 'pw-nav-g' }, el('div', { class: 'pw-nav-h', text: '로그인' }),
      scopeBtn('all', '모든 로그인', 'layers'),
      scopeBtn('me', '내 로그인', 'person')),
    el('div', { class: 'pw-nav-g' }, el('div', { class: 'pw-nav-h', text: '공유 그룹' }),
      ...st.groups.map((g) => scopeBtn(`group:${g.id}`, g.name, 'people')),
      ...(st.legacy_teams || []).map((t) => scopeBtn(`team:${t.id}`, `${t.name} (예전 팀 공유)`, 'people')),
      el('button', { type: 'button', class: 'pw-nav-i pw-nav-add' + (ui.view === 'group' && !ui.gid && ui.moveTeam == null ? ' on' : ''), onclick: () => go({ view: 'group', gid: null, moveTeam: null }) },
        icon('plus', 'pw-ic'), el('span', { class: 'pw-nav-l', text: '공유 그룹 만들기' }))),
    el('div', { class: 'pw-nav-g' }, el('div', { class: 'pw-nav-h', text: '모아 보기' }),
      scopeBtn('otp', '2단계 인증 있음', 'clock'),
      scopeBtn('pol:always', 'AI 바로 넣기', 'bolt'),
      scopeBtn('pol:ask', 'AI 매번 묻기', 'chat'),
      scopeBtn('pol:never', 'AI 쓰지 않음', 'minus')),
    el('div', { class: 'pw-nav-g' }, el('div', { class: 'pw-nav-h', text: '관리' }),
      navBtn('AI 사용 기록', 'timeline', ui.view === 'uses', null, () => go({ view: 'uses' })),
      navBtn('연결된 컴퓨터', 'window', ui.view === 'devices', active, () => go({ view: 'devices' })),
      navBtn('사용 방법', 'info', ui.view === 'help', null, () => go({ view: 'help' }))),
    deviceStatus(st));
  return nav;
}

/** 왼쪽 아래 — AI 가 값을 넣을 컴퓨터가 있는가. 없으면 무엇을 해야 하는지 한 줄. */
function deviceStatus(st: VState): HTMLElement {
  const c = connectState(st);
  return el('div', { class: 'pw-devstat pw-tone-' + c.tone }, el('div', { class: 'pw-devstat-t' }, el('span', { class: 'pw-dot' }), el('span', { text: c.title })),
    el('div', { class: 'pw-devstat-s', text: c.sub }), connectActionEl(st, c.action, true));
}

function registerButton(me: string | null, again: () => void, label = '이 컴퓨터 연결하기'): HTMLElement {
  const b = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: label }) as HTMLButtonElement;
  b.addEventListener('click', async () => {
    const v = vaultBridge();
    if (!v) return;
    b.disabled = true;
    try {
      const id = await v.identity();
      if (!id?.ok) throw new Error(id?.error || '이 컴퓨터의 열쇠를 만들지 못했습니다');
      const member = me || (await api('/api/ui/me/whoami').catch(() => null))?.member_id || '';
      if (!member) throw new Error('내 계정을 알지 못했습니다 — 다시 로그인해 주세요');
      const ts = Date.now();
      const s = await v.sign({ kind: 'register', member, ts });
      if (!s?.ok || !s.sig) throw new Error(s?.error || '서명하지 못했습니다');
      const r = await vapi('/api/ui/vault/devices', 'POST', { label: id.label, enc_pub: id.enc_pub, sign_pub: id.sign_pub, ts, proof: s.sig });
      toast(r?.existed ? '이미 연결된 컴퓨터입니다' : '이 컴퓨터를 연결했습니다');
      again();
    } catch (e) { toast(errMsg(e), true); b.disabled = false; }
  });
  return b;
}

// ── 가운데: 찾기 + 목록 ─────────────────────────────────────────────────────────────

/** 사이트 그림 — 바깥 아이콘 서비스를 부르지 않는다(어떤 사이트를 저장했는지 밖에 알리지 않게). 이름 첫 글자 + 주소로 정한 색. */
function siteTile(title: string, hosts: string[], size: 'sm' | 'md' | 'lg' = 'md'): HTMLElement {
  const host = (hosts[0] || '').replace(/^\./, '');
  const ch = title.trim().charAt(0) || host.charAt(0) || '?';
  let h = 0;
  for (const c of (host || title)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return el('span', { class: `pw-tile pw-tile-${size}`, style: `--tile-h:${h}`, 'aria-hidden': 'true', text: /[a-z]/i.test(ch) ? ch.toUpperCase() : ch });
}
const hostLabel = (h: string): string => (h.startsWith('.') ? `${h.slice(1)} (하위 주소까지)` : h);

function filtered(st: VState): Item[] {
  const q = ui.q.trim().toLowerCase();
  return st.items
    .filter((i) => inScope(i, st, ui.scope))
    .filter((i) => !q || i.title.toLowerCase().includes(q) || i.hosts.some((h) => h.includes(q)) || String(i.username || '').toLowerCase().includes(q))
    .sort((a, b) => a.title.localeCompare(b.title, 'ko'));
}

function paintList(): void {
  if (!ctx?.list) return;
  const { st, list } = ctx;
  const search = el('input', { type: 'search', class: 'pw-search-in', placeholder: '이름 · 사이트 · 아이디 찾기', 'aria-label': '로그인 찾기', value: ui.q }) as HTMLInputElement;
  const rows = el('div', { class: 'pw-items', role: 'listbox', 'aria-label': scopeTitle(st, ui.scope) });
  const count = el('span', { class: 'pw-list-n' });
  const fill = (): void => {
    const items = filtered(st);
    count.textContent = `${items.length}개`;
    if (!st.items.length) {
      replaceKids(rows, el('div', { class: 'pw-list-empty' }, el('p', { text: '아직 저장한 로그인이 없습니다.' }),
        canImport(st) ? importButton(st, 'btn btn-ghost btn-sm') : null,
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '사용 방법 보기', onclick: () => go({ view: 'help' }) })));
      return;
    }
    if (!items.length) {
      replaceKids(rows, el('div', { class: 'pw-list-empty' }, el('p', { text: ui.q ? `«${ui.q}» 와 맞는 로그인이 없습니다.` : '이 모음에는 로그인이 없습니다.' })));
      return;
    }
    replaceKids(rows, ...items.map((it) => itemRow(it, st)));
  };
  search.addEventListener('input', () => { ui.q = search.value; fill(); });
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown') return;
    e.preventDefault();
    (rows.querySelector('.pw-item') as HTMLElement | null)?.focus();
  });
  rows.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...(rows.querySelectorAll('.pw-item') as NodeListOf<HTMLElement>)];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    const next = all[e.key === 'ArrowDown' ? Math.min(all.length - 1, i + 1) : Math.max(0, i - 1)];
    next.focus(); next.click();
  });
  replaceKids(list,
    el('div', { class: 'pw-list-head' },
      pairPanel(st),
      el('div', { class: 'pw-list-title' }, el('h2', { text: scopeTitle(st, ui.scope) }), count, groupManageBtn(st)),
      shareHead(st),
      el('label', { class: 'pw-search' }, icon('search', 'pw-ic'), search)),
    rows);
  fill();
}

/** 공유 그룹을 보고 있으면 제목 줄 오른쪽에 [그룹 관리]. */
function groupManageBtn(st: VState): HTMLElement | null {
  const g = groupOfScope(st, ui.scope);
  return g ? el('button', { type: 'button', class: 'pw-link pw-list-act', text: '그룹 관리', onclick: () => go({ view: 'group', gid: g.id, moveTeam: null }) }) : null;
}
/** 공유 그룹을 보고 있으면 — 누가 함께 쓰나(얼굴). 옛 팀 공유면 — 왜 따로 보이고 어떻게 옮기나. */
function shareHead(st: VState): HTMLElement | null {
  const g = groupOfScope(st, ui.scope);
  if (g) {
    return el('div', { class: 'pw-share-head' },
      el('span', { class: 'pw-faces', title: g.members.map((m) => personDisplayName(m) || m).join(', ') },
        ...g.members.slice(0, 6).map((m) => personFace(m, 'pava pw-face', personDisplayName(m) || m)),
        g.members.length > 6 ? el('span', { class: 'pw-faces-more', text: `+${g.members.length - 6}` }) : null),
      el('span', { class: 'pw-muted', text: `${g.members.length}명이 함께 씁니다` }));
  }
  const t = ui.scope.startsWith('team:') ? (st.legacy_teams || []).find((x) => `team:${x.id}` === ui.scope) : null;
  if (t) {
    return el('div', { class: 'pw-callout pw-legacy' },
      el('div', {}, el('b', { text: `예전에 조직 팀 «${t.name}» 으로 함께 쓰던 로그인입니다` }),
        el('p', { class: 'pw-muted', text: '이제는 함께 쓸 사람을 직접 고른 공유 그룹을 씁니다. 공유 그룹으로 옮기면 팀 구성이 바뀌어도 그룹에 고른 사람만 봅니다.' })),
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '공유 그룹으로 옮기기', onclick: () => go({ view: 'group', gid: null, moveTeam: t.id }) }));
  }
  return null;
}

function itemRow(it: Item, st: VState): HTMLElement {
  const on = ui.sel === it.id && ui.mode !== 'new';
  const mixed = !(ui.scope === 'me' || ui.scope.startsWith('group:') || ui.scope.startsWith('team:'));
  const team = mixed && it.owner !== ownerKey(st) ? el('span', { class: 'pw-item-tag', text: shareName(st, it.owner) }) : null;
  return el('button', {
    type: 'button', class: 'pw-item' + (on ? ' on' : ''), role: 'option', 'aria-selected': String(on), 'data-id': it.id,
    onclick: () => select(it.id),
  },
  siteTile(it.title, it.hosts),
  el('span', { class: 'pw-item-main' },
    el('span', { class: 'pw-item-title', text: it.title }),
    el('span', { class: 'pw-item-sub', text: it.username || hostLabel(it.hosts[0] || '') })),
  team);
}

function select(id: string): void {
  if (!ctx) return;
  ui.sel = id; ui.mode = 'view';
  ctx.app.classList.add('has-sel');
  (ctx.list?.querySelectorAll('.pw-item') as NodeListOf<HTMLElement> | undefined)?.forEach((r) => {
    const on = r.dataset.id === id;
    r.classList.toggle('on', on); r.setAttribute('aria-selected', String(on));
  });
  paintDetail();
}

// ── 오른쪽: 상세 · 양식 ─────────────────────────────────────────────────────────────

function paintDetail(): void {
  if (!ctx?.detail) return;
  const { st, detail } = ctx;
  detail.scrollTop = 0;
  if (ui.mode === 'new') { replaceKids(detail, ui.scope.startsWith('group:') ? editor(st, null) : personalNew(st)); return; }
  const it = ui.sel ? st.items.find((i) => i.id === ui.sel) : null;
  if (it && ui.mode === 'edit') { replaceKids(detail, editor(st, it)); return; }
  if (it) { replaceKids(detail, itemView(st, it)); return; }
  //  아무것도 안 골랐다 — 넓은 화면이면 목록의 첫 로그인을 연다(다른 암호 관리 앱처럼). 없으면 첫걸음 안내.
  const first = filtered(st)[0];
  if (first && window.matchMedia('(min-width: 901px)').matches) { select(first.id); return; }
  replaceKids(detail, st.items.length ? el('div', { class: 'pw-det-empty' }, el('p', { text: '목록에서 로그인을 고르세요.' })) : welcome(st));
}

const backBtn = (): HTMLElement => el('button', { type: 'button', class: 'pw-back', onclick: () => { ui.sel = null; ui.mode = 'view'; ctx?.app.classList.remove('has-sel'); } },
  icon('chevL', 'pw-ic'), el('span', { text: '목록' }));

const iconBtn = (ic: string, label: string, act: () => void): HTMLButtonElement =>
  el('button', { type: 'button', class: 'pw-ibtn', title: label, 'aria-label': label, onclick: act }, icon(ic, 'pw-ic')) as HTMLButtonElement;

async function reveal(it: Item, f: Field): Promise<{ value: string; seconds_left?: number } | null> {
  try { const r = await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/reveal`, 'POST', { field: f }); return { value: String(r?.value ?? ''), seconds_left: r?.seconds_left }; }
  catch (e) { toast(errMsg(e), true); return null; }
}
async function copyField(it: Item, f: Field): Promise<void> {
  const v = f === 'username' && it.username ? it.username : (await reveal(it, f))?.value;
  if (v == null) return;
  toast((await copyText(v)) ? `${FIELD_LABEL[f]} 복사됨` : '복사하지 못했습니다', !v);
}

function itemView(st: VState, it: Item): HTMLElement {
  const fieldRow = (label: string, value: HTMLElement, ...acts: Array<HTMLElement | null>): HTMLElement =>
    el('div', { class: 'pw-fr' }, el('div', { class: 'pw-fr-main' }, el('div', { class: 'pw-fr-l', text: label }), value), el('div', { class: 'pw-fr-acts' }, ...acts));

  //  비밀번호 — 눈을 누르면 서버(사람 문)에서 받아 20초 보이고 다시 가린다.
  const passRow = (): HTMLElement => {
    const out = el('span', { class: 'pw-fr-v pw-mono pw-masked', text: '••••••••••••' });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const hide = (): void => { if (timer) clearTimeout(timer); timer = null; out.textContent = '••••••••••••'; out.classList.add('pw-masked'); eye.classList.remove('on'); eye.title = '비밀번호 보기'; };
    const eye = iconBtn('eye', '비밀번호 보기', async () => {
      if (timer) { hide(); return; }
      const r = await reveal(it, 'password');
      if (!r) return;
      out.textContent = r.value; out.classList.remove('pw-masked'); eye.classList.add('on'); eye.title = '가리기';
      timer = setTimeout(() => { if (out.isConnected) hide(); }, 20_000);
    });
    return fieldRow('비밀번호', out, eye, iconBtn('copy', '비밀번호 복사', () => void copyField(it, 'password')));
  };

  //  2단계 인증 번호 — 누르면 지금 번호와 남은 초. 바뀌는 때가 오면 한 번 더 받아 오고(최대 2분), 그다음엔 가린다.
  const otpRow = (): HTMLElement => {
    const box = el('span', { class: 'pw-fr-v' });
    const ring = el('span', { class: 'pw-ring', 'aria-hidden': 'true' });
    let tick: ReturnType<typeof setInterval> | null = null;
    let until = 0;
    const idle = (): void => {
      if (tick) { clearInterval(tick); tick = null; }
      replaceKids(box, el('button', { type: 'button', class: 'pw-link', text: '번호 보기', onclick: () => void show() }));
    };
    const show = async (): Promise<void> => {
      const r = await reveal(it, 'otp');
      if (!r || !box.isConnected) return;
      if (!until) until = Date.now() + 120_000;
      let left = Math.max(1, Number(r.seconds_left) || 30);
      const period = left > 30 ? 60 : 30;
      const code = r.value.length === 6 ? `${r.value.slice(0, 3)} ${r.value.slice(3)}` : r.value;
      replaceKids(box, el('span', { class: 'pw-otp' }, el('span', { class: 'pw-mono pw-otp-code', text: code }), ring));
      const draw = (): void => { ring.style.setProperty('--p', String(left / period)); ring.textContent = String(left); ring.classList.toggle('low', left <= 5); };
      draw();
      if (tick) clearInterval(tick);
      tick = setInterval(() => {
        if (!box.isConnected) { if (tick) clearInterval(tick); return; }
        left -= 1;
        if (left > 0) { draw(); return; }
        if (Date.now() < until) void show(); else { until = 0; idle(); }
      }, 1000);
    };
    idle();
    return fieldRow('2단계 인증 번호', box, iconBtn('copy', '2단계 인증 번호 복사', () => void copyField(it, 'otp')));
  };

  const sites = el('span', { class: 'pw-fr-v pw-sites' }, ...it.hosts.map((h) => {
    const bare = h.replace(/^\./, '');
    return el('a', { class: 'pw-site', href: `https://${bare}`, target: '_blank', rel: 'noopener noreferrer', title: `https://${bare} 열기` },
      el('span', { text: bare }), h.startsWith('.') ? el('span', { class: 'pw-site-sub', text: '하위 주소까지' }) : null, icon('ext', 'pw-ic-xs'));
  }));

  const device = it.store === 'device';
  const here = onThisComputer(st, it);
  //  컴퓨터 보관 — 이 화면에는 값이 없다. 무엇이 들어 있나 · 어디 있나만 보이고, 보기 · 고치기는 앱 창에서.
  const card = device
    ? el('section', { class: 'pw-card' },
      fieldRow('저장한 값', el('span', { class: 'pw-fr-v pw-fieldchips' }, ...(['username', 'password', 'otp'] as Field[]).filter((f) => it.fields.includes(f))
        .map((f) => el('span', { class: 'pw-chip', text: f === 'otp' ? '2단계 인증 키' : FIELD_LABEL[f] })))),
      fieldRow('보관 위치', el('span', { class: 'pw-fr-v pw-fr-text' }, el('span', {}, el('b', { text: computerName(st, it) }), el('span', { class: 'pw-fr-note', text: '의 키체인 — 라이블리 서버와 AI 에게는 값이 없습니다' })))),
      fieldRow('웹사이트', sites),
      el('div', { class: 'pw-card-foot' }, here
        ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => void editOnThisComputer(st, it) }, icon('eye', 'pw-ic'), el('span', { text: '보기 · 고치기' }))
        : el('p', { class: 'pw-muted', text: heldHere(st, it) && !localVault()
          ? '데스크톱 앱을 새 버전으로 바꾸면 여기서 보고 고칠 수 있습니다.'
          : `값은 ${computerName(st, it)}에만 있습니다 — 그 컴퓨터의 라이블리 데스크톱 앱 [암호 관리]에서 보고 고칩니다.` }),
        !here && !heldHere(st, it) && it.owner === ownerKey(st) && canImport(st) ? importButton(st, 'btn btn-ghost btn-sm', '이 컴퓨터로도 가져오기') : null))
    : el('section', { class: 'pw-card' },
      it.fields.includes('username') ? fieldRow('아이디', el('span', { class: 'pw-fr-v', text: it.username || '' }), iconBtn('copy', '아이디 복사', () => void copyField(it, 'username'))) : null,
      it.fields.includes('password') ? passRow() : null,
      it.fields.includes('otp') ? otpRow() : null,
      fieldRow('웹사이트', sites));
  //  옛 개인 로그인(서버 보관) — 이제 개인 값은 서버에 두지 않는다. 이 컴퓨터에 다시 저장하고 이것을 지우게 한다.
  const legacy = !device && it.owner === ownerKey(st)
    ? el('section', { class: 'pw-callout pw-legacy' },
      el('div', {}, el('b', { text: '라이블리 서버에 저장된 옛 개인 로그인입니다' }),
        el('p', { class: 'pw-muted', text: '개인 비밀번호는 이제 서버에 두지 않고 각자 컴퓨터의 키체인에만 둡니다. 이 컴퓨터에 다시 저장한 뒤 이 로그인을 지우세요.' })),
      localVault() && st.this_device
        ? el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '이 컴퓨터에 다시 저장', onclick: async () => {
          if (!(await saveOnThisComputer(st, { title: it.title, hosts: it.hosts }))) return;
          if (await confirmDialog({ title: `서버에 있던 «${it.title}» 를 지울까요?`, message: '이 컴퓨터에 새로 저장했습니다. 서버에 남은 옛 로그인은 지우는 것이 안전합니다.', confirmText: '지우기', danger: true })) {
            try { await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/delete`, 'POST', {}); toast('서버의 옛 로그인을 지웠습니다'); reload(); } catch (e) { toast(errMsg(e), true); }
          }
        } })
        : null)
    : null;

  return el('div', { class: 'pw-det' },
    backBtn(),
    el('header', { class: 'pw-det-head' },
      siteTile(it.title, it.hosts, 'lg'),
      el('div', { class: 'pw-det-ttl' }, el('h2', { text: it.title }),
        el('div', { class: 'pw-det-sub' }, el('span', { class: 'pw-chip' }, icon(it.owner === ownerKey(st) ? 'person' : 'people', 'pw-ic-xs'), el('span', { text: ownerName(st, it.owner) })),
          el('span', { text: it.last_used_at ? `AI 마지막 사용 ${relTime(it.last_used_at)}` : 'AI 가 아직 쓰지 않음' }))),
      device || legacyPersonal(st, it)
        ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-edit pw-danger', onclick: () => void removeDeviceItem(st, it) }, icon('trash', 'pw-ic'), el('span', { text: '지우기' }))
        : el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-edit', onclick: () => { ui.mode = 'edit'; paintDetail(); } }, icon('pen', 'pw-ic'), el('span', { text: '고치기' }))),
    legacy,
    card,
    policyCard(st, it),
    usesCard(st, it),
    it.note && !device ? el('section', { class: 'pw-card pw-card-pad' }, el('h3', { class: 'pw-card-h', text: '메모' }), el('p', { class: 'pw-note', text: it.note })) : null,
    el('p', { class: 'pw-meta', text: it.updated_at ? `${relTime(it.updated_at)} · ${personDisplayName(it.updated_by || '') || it.updated_by || ''} 님이 고침` : '' }));
}

/** AI 사용 권한 — Aside Vault 처럼 로그인마다. 읽는 화면에서 바로 바꾼다(바꾸면 곧바로 저장 · 알림으로 알린다). */
function policyCard(st: VState, it: Item): HTMLElement {
  const help = el('p', { class: 'pw-pol-help' });
  const seg = el('div', { class: 'pw-seg', role: 'radiogroup', 'aria-label': 'AI 사용 권한' });
  const paintSeg = (): void => {
    replaceKids(seg, ...POLICIES.map((p) => el('button', {
      type: 'button', role: 'radio', 'aria-checked': String(p === it.ai_policy), class: 'pw-seg-b pw-pol-' + p + (p === it.ai_policy ? ' on' : ''),
      onclick: () => void setPolicy(p),
    }, el('span', { class: 'pw-dot' }), el('span', { text: POLICY_LABEL[p] }))));
    help.textContent = POLICY_HELP[it.ai_policy];
  };
  const device = it.store === 'device';
  const setPolicy = async (p: Policy): Promise<void> => {
    if (p === it.ai_policy) return;
    //  컴퓨터 보관 — 권한도 그 컴퓨터가 쥔다(넣을 때 컴퓨터 쪽 · 서버 쪽 중 더 엄한 것을 따른다). 앱이 바꾸고(느슨해지면 묻는다) 서명한 메타를 올린다.
    if (device) {
      if (!onThisComputer(st, it)) { toast(`이 로그인의 권한은 ${computerName(st, it)}의 데스크톱 앱에서 바꿉니다`, true); return; }
      const r = await localVault()!.policy!({ item: it.id, member: st.me, ai_policy: p }).catch((e: unknown): LocalSaveResult => ({ outcome: 'failed', reason: errMsg(e) }));
      if (r.outcome !== 'saved' || !r.meta || !r.sig) { if (r.outcome !== 'declined') toast(r.reason || '바꾸지 못했습니다', true); return; }
      try { await registerLocalMeta(r.meta, r.sig); } catch (e) { toast(errMsg(e), true); }
      it.ai_policy = p; paintSeg(); toast(`AI 사용 권한을 «${POLICY_LABEL[p]}»(으)로 바꿨습니다`); paintListQuiet();
      return;
    }
    const before = it.ai_policy;
    it.ai_policy = p; paintSeg();
    try { await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}`, 'POST', { ai_policy: p }); toast(`AI 사용 권한을 «${POLICY_LABEL[p]}»(으)로 바꿨습니다`); paintListQuiet(); }
    catch (e) { it.ai_policy = before; paintSeg(); toast(errMsg(e), true); }
  };
  paintSeg();
  const where = it.hosts.map((h) => h.replace(/^\./, '')).join(' · ');
  return el('section', { class: 'pw-card pw-card-pad' },
    el('div', { class: 'pw-card-hrow' }, el('h3', { class: 'pw-card-h', text: 'AI 사용 권한' }), el('span', { class: 'pw-card-hint' }, icon('eye', 'pw-ic-xs'), el('span', { text: 'AI 는 값을 보지 못합니다' }))),
    seg, help,
    el('dl', { class: 'pw-facts' },
      el('dt', { text: '넣는 곳' }), el('dd', { text: `${where} 의 로그인 화면(https)만` }),
      el('dt', { text: '넣는 컴퓨터' }), el('dd', { text: device ? `${computerName(st, it)}의 라이블리 데스크톱 앱만` : '연결된 컴퓨터의 라이블리 데스크톱 앱' }),
      el('dt', { text: '쓰는 AI' }), el('dd', { text: it.owner === ownerKey(st) ? '내 세션의 AI' : it.owner.startsWith('group:') ? '이 그룹 사람들의 세션 AI(각자 자기 컴퓨터에서)' : '이 팀 사람들의 세션 AI(각자 자기 컴퓨터에서)' })));
}

/** 권한이 바뀌면 왼쪽 숫자와 목록 모음(«AI 바로 넣기» 등)만 다시 그린다 — 상세는 그대로. */
function paintListQuiet(): void {
  if (!ctx) return;
  const nav = ctx.app.querySelector('.pw-nav');
  if (nav) nav.replaceWith(navPane(ctx.st));
  paintList();
}

function usesCard(st: VState, it: Item): HTMLElement {
  const body = el('div', { class: 'pw-uses-mini' }, el('p', { class: 'pw-muted', text: '불러오는 중…' }));
  void vapi(`/api/ui/vault/uses?item=${encodeURIComponent(it.id)}&limit=5`).then((r) => {
    const uses: Use[] = r?.uses || [];
    if (!uses.length) { replaceKids(body, el('p', { class: 'pw-muted', text: 'AI 가 아직 이 로그인을 쓴 적이 없습니다.' })); return; }
    replaceKids(body, ...uses.map((u) => useRow(st, u, false)));
  }).catch((e) => replaceKids(body, el('p', { class: 'pw-muted', text: errMsg(e) })));
  return el('section', { class: 'pw-card pw-card-pad' },
    el('div', { class: 'pw-card-hrow' }, el('h3', { class: 'pw-card-h', text: '최근 AI 사용' }),
      el('button', { type: 'button', class: 'pw-link', text: '전체 기록 보기', onclick: () => go({ view: 'uses' }) })),
    body);
}

function useRow(st: VState, u: Use, withItem: boolean): HTMLElement {
  const who = u.member_id === st.me ? '내 AI' : `${personDisplayName(u.member_id) || u.member_id} 님의 AI`;
  const it = st.items.find((i) => i.id === u.item_id);
  const what = FIELD_LABEL[u.field] || u.field;
  const main = withItem ? `${u.item_title || '(지운 로그인)'} · ${what}` : what;
  const sub = [who, u.host || '', u.at ? relTime(u.at) : ''].filter(Boolean).join(' · ');
  const tone = OUTCOME_TONE[u.outcome] || 'wait';
  const link = withItem && !!it;
  return el(link ? 'button' : 'div', {
    type: link ? 'button' : null, class: 'pw-use' + (link ? ' pw-use-link' : ''), title: u.at ? new Date(u.at).toLocaleString('ko-KR') : null,
    onclick: link ? () => go({ view: 'items', scope: 'all', sel: u.item_id, mode: 'view' }) : null,
  },
  withItem ? siteTile(u.item_title || '?', it?.hosts || [u.host || ''], 'sm') : null,
  el('span', { class: 'pw-use-main' }, el('span', { class: 'pw-use-t', text: main }), el('span', { class: 'pw-use-s', text: sub }),
    u.reason && tone === 'bad' ? el('span', { class: 'pw-use-r', text: REASON_LABEL[u.reason] || u.reason }) : null),
  el('span', { class: 'pw-out pw-tone-' + tone, text: OUTCOME_LABEL[u.outcome] || u.outcome }));
}

/** 안전한 비밀번호 — 헷갈리는 글자(0 O l 1 I)를 빼고 20자. 네 종류가 꼭 하나씩 들어간다. */
function generatePassword(len = 20): string {
  const sets = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+'];
  const all = sets.join('');
  const rnd = (n: number): number => { const b = new Uint32Array(1); crypto.getRandomValues(b); return b[0] % n; };
  const out = sets.map((s) => s[rnd(s.length)]);
  while (out.length < len) out.push(all[rnd(all.length)]);
  for (let i = out.length - 1; i > 0; i--) { const j = rnd(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  return out.join('');
}

/** 새 로그인 · 고치기 — 상세 자리에서 양식으로. 고칠 때 비밀번호 · 2단계 인증 키를 비워 두면 그대로 둔다. */
function editor(st: VState, it: Item | null): HTMLElement {
  const fld = (label: string, control: HTMLElement, help?: string | null, side?: HTMLElement | null): HTMLElement =>
    el('div', { class: 'pw-f' }, el('div', { class: 'pw-f-top' }, el('span', { class: 'pw-f-l', text: label }), side || null), control, help ? el('p', { class: 'pw-f-h', text: help }) : null);
  const title = el('input', { class: 'pw-in', value: it?.title || '', placeholder: '예: 깃허브 회사 계정', maxlength: '120', 'aria-label': '이름' }) as HTMLInputElement;
  const hosts = el('input', { class: 'pw-in', value: it?.hosts.join(', ') || '', placeholder: '예: github.com', spellcheck: 'false', 'aria-label': '웹사이트 주소' }) as HTMLInputElement;
  const user = el('input', { class: 'pw-in', value: it?.username || '', autocomplete: 'off', spellcheck: 'false', placeholder: '아이디 또는 이메일', 'aria-label': '아이디' }) as HTMLInputElement;
  const hasPass = !!it?.fields.includes('password');
  const hasOtp = !!it?.fields.includes('otp');
  const pass = secretInput({ class: 'pw-in', placeholder: hasPass ? '바꿀 때만 입력 — 비워 두면 그대로' : '비밀번호', 'aria-label': '비밀번호' });
  const otp = secretInput({ class: 'pw-in', placeholder: hasOtp ? '바꿀 때만 입력 — 비워 두면 그대로' : '선택 — 예: JBSWY3DPEHPK3PXP', 'aria-label': '2단계 인증 키' });
  const note = el('textarea', { class: 'pw-in', rows: '3', placeholder: '선택 — 그룹 사람만 봅니다. AI 에게는 보이지 않습니다.', 'aria-label': '메모' }) as HTMLTextAreaElement;
  note.value = it?.note || '';
  const clearBox = (label: string): HTMLLabelElement => el('label', { class: 'pw-clear' }, el('input', { type: 'checkbox' }), el('span', { text: label })) as HTMLLabelElement;
  const clearPass = hasPass ? clearBox('비밀번호 지우기') : null;
  const clearOtp = hasOtp ? clearBox('인증 키 지우기') : null;
  const showBtn = (inp: HTMLInputElement): HTMLElement => {
    const b = el('button', { type: 'button', class: 'pw-ibtn', title: '입력한 값 보기', 'aria-label': '입력한 값 보기', 'aria-pressed': 'false' }, icon('eye', 'pw-ic'));
    b.addEventListener('click', () => { const on = inp.classList.toggle('is-shown'); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    return b;
  };
  const gen = el('button', { type: 'button', class: 'pw-link', text: '안전한 비밀번호 만들기' });
  gen.addEventListener('click', () => { pass.value = generatePassword(); pass.classList.add('is-shown'); if (clearPass) (clearPass.querySelector('input') as HTMLInputElement).checked = false; });

  let policy: Policy = it?.ai_policy || 'ask';
  const pol = el('div', { class: 'pw-opts', role: 'radiogroup', 'aria-label': 'AI 사용 권한' });
  const paintPol = (): void => {
    replaceKids(pol, ...POLICIES.map((p) => el('button', {
      type: 'button', class: 'pw-opt pw-pol-' + p + (p === policy ? ' on' : ''), role: 'radio', 'aria-checked': String(p === policy),
      onclick: () => { policy = p; paintPol(); },
    }, el('span', { class: 'pw-opt-t' }, el('span', { class: 'pw-dot' }), el('b', { text: POLICY_LABEL[p] })), el('span', { class: 'pw-opt-d', text: POLICY_HELP[p] }))));
  };
  paintPol();

  //  함께 쓸 그룹(새로 만들 때만) — 이 양식은 공유 그룹 로그인만 만든다(개인 로그인은 데스크톱 앱 창에서 그 컴퓨터에 — personalNew).
  let scope = ui.scope.startsWith('group:') ? ui.scope : (st.groups[0] ? `group:${st.groups[0].id}` : '');
  const scopes = el('div', { class: 'pw-opts pw-opts-2', role: 'radiogroup', 'aria-label': '함께 쓸 그룹' });
  const paintScopes = (): void => {
    replaceKids(scopes, ...st.groups.map((g) => {
      const k = `group:${g.id}`;
      return el('button', {
        type: 'button', class: 'pw-opt' + (k === scope ? ' on' : ''), role: 'radio', 'aria-checked': String(k === scope), onclick: () => { scope = k; paintScopes(); },
      }, el('span', { class: 'pw-opt-t' }, icon('people', 'pw-ic'), el('b', { text: g.name })),
      el('span', { class: 'pw-opt-d', text: `${g.members.map((m) => personDisplayName(m) || m).slice(0, 4).join(', ')}${g.members.length > 4 ? ` 외 ${g.members.length - 4}명` : ''} — 모두 보고, 각자의 AI 도 씁니다.` }));
    }));
  };
  paintScopes();

  const err = el('p', { class: 'pw-form-err', role: 'alert', hidden: true });
  const save = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: it ? '저장' : '저장하기' }) as HTMLButtonElement;
  const cancel = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '취소' });
  const close = (): void => {
    ui.mode = 'view';
    if (!ui.sel) ctx?.app.classList.remove('has-sel');
    paintDetail();
  };
  cancel.addEventListener('click', close);
  const del = it ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-danger' }, icon('trash', 'pw-ic'), el('span', { text: '이 로그인 지우기' })) : null;
  del?.addEventListener('click', async () => {
    if (!it || !(await confirmDialog({ title: `«${it.title}» 로그인을 지울까요?`, message: '저장한 값은 되돌릴 수 없습니다. AI 사용 기록은 남습니다.', confirmText: '지우기', danger: true }))) return;
    try { await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/delete`, 'POST', {}); toast('지웠습니다'); ui.sel = null; ui.mode = 'view'; reload(); }
    catch (e) { toast(errMsg(e), true); }
  });
  save.addEventListener('click', async () => {
    const b: Record<string, unknown> = { title: title.value, hosts: hosts.value, username: user.value, note: note.value, ai_policy: policy };
    if (pass.value) b.password = pass.value; else if (clearPass && (clearPass.querySelector('input') as HTMLInputElement).checked) b.password = null;
    if (otp.value) b.otp = otp.value; else if (clearOtp && (clearOtp.querySelector('input') as HTMLInputElement).checked) b.otp = null;
    if (!it) b.scope = scope;
    if (!title.value.trim()) { err.hidden = false; err.textContent = '이름을 적어 주세요.'; title.focus(); return; }
    if (!hosts.value.trim()) { err.hidden = false; err.textContent = '웹사이트 주소를 적어 주세요 — AI 는 이 주소의 로그인 화면에서만 넣습니다.'; hosts.focus(); return; }
    save.disabled = true; err.hidden = true;
    try {
      const r = it ? await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}`, 'POST', b) : await vapi('/api/ui/vault/items', 'POST', b);
      pass.value = ''; otp.value = '';
      toast(it ? '저장했습니다' : '새 로그인을 저장했습니다');
      ui.mode = 'view'; ui.sel = (r?.item?.id as string | undefined) || it?.id || null;
      if (!it && !inScope({ owner: scope === 'me' ? ownerKey(st) : scope, fields: [], ai_policy: policy } as unknown as Item, st, ui.scope)) ui.scope = 'all';
      if (!it) ui.q = '';
      reload();
    } catch (e) { err.hidden = false; err.textContent = errMsg(e); save.disabled = false; }
  });

  const form = el('div', { class: 'pw-det pw-form' },
    backBtn(),
    el('header', { class: 'pw-det-head' },
      it ? siteTile(it.title, it.hosts, 'lg') : el('span', { class: 'pw-tile pw-tile-lg pw-tile-new', 'aria-hidden': 'true' }, icon('plus', 'pw-ic')),
      el('div', { class: 'pw-det-ttl' }, el('h2', { text: it ? `${it.title} 고치기` : '새 로그인' }),
        el('div', { class: 'pw-det-sub', text: it ? ownerName(st, it.owner) : '여럿이 같이 쓰는 로그인을 공유 그룹에 저장합니다. 그룹의 값은 라이블리 서버에 잠가 둡니다. 개인 로그인은 데스크톱 앱에서 [새 로그인]을 누르면 그 컴퓨터에만 저장합니다.' }))),
    el('section', { class: 'pw-card pw-card-pad' },
      el('h3', { class: 'pw-card-h', text: '사이트' }),
      fld('이름', title, 'AI 가 이 이름으로 부탁합니다. 알아보기 쉽게 적으세요.'),
      fld('웹사이트 주소', hosts, '이 주소의 로그인 화면(https)에서만 넣습니다. 여럿이면 쉼표로 나눕니다. 앞에 점을 붙이면 하위 주소까지 넣습니다(.google.com → accounts.google.com). 누구나 글을 올리는 하위 주소가 있는 사이트는 점 없이 로그인 주소를 정확히 적으세요.')),
    el('section', { class: 'pw-card pw-card-pad' },
      el('h3', { class: 'pw-card-h', text: '로그인 정보' }),
      fld('아이디', user),
      fld('비밀번호', el('div', { class: 'pw-in-row' }, pass, showBtn(pass)), null, el('span', { class: 'pw-f-side' }, gen, clearPass)),
      fld('2단계 인증 키', el('div', { class: 'pw-in-row' }, otp, showBtn(otp)),
        '사이트의 2단계 인증(OTP) 설정 화면에서 «QR 코드를 스캔할 수 없나요?» 를 누르면 나오는 글자나 otpauth:// 주소를 붙여 넣으세요. 넣어 두면 AI 가 인증 번호까지 넣습니다.', clearOtp ? el('span', { class: 'pw-f-side' }, clearOtp) : null)),
    it ? null : el('section', { class: 'pw-card pw-card-pad' }, el('h3', { class: 'pw-card-h', text: '함께 쓸 그룹' }), scopes),
    el('section', { class: 'pw-card pw-card-pad' },
      el('div', { class: 'pw-card-hrow' }, el('h3', { class: 'pw-card-h', text: 'AI 사용 권한' }), el('span', { class: 'pw-card-hint', text: '상세 화면에서 언제든 바꿀 수 있습니다' })),
      pol),
    el('section', { class: 'pw-card pw-card-pad' }, el('h3', { class: 'pw-card-h', text: '메모' }), note),
    err,
    el('div', { class: 'pw-form-foot' }, del, el('span', { class: 'pw-grow' }), cancel, save));
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save.click(); }
  });
  if (!it) setTimeout(() => title.focus(), 0);
  return form;
}

/** 로그인이 하나도 없을 때 — 무엇을 하는 앱이고 어떻게 시작하는지. */
function welcome(st?: VState): HTMLElement {
  return el('div', { class: 'pw-welcome' },
    el('span', { class: 'pw-locked-ic' }, icon('lock', 'pw-ic-lg')),
    el('h2', { text: 'AI 가 대신 로그인하게 하세요' }),
    el('p', { class: 'pw-muted', text: '로그인 정보를 저장해 두면, AI 가 로그인 화면에서 이름으로 넣어 달라고 부탁합니다. 개인 로그인은 이 컴퓨터의 키체인에만 저장되고, 라이블리 서버와 AI 는 값을 보지 못합니다.' }),
    steps(),
    el('div', { class: 'pw-welcome-btns' },
      el('button', { type: 'button', class: 'btn btn-primary', text: '첫 로그인 저장하기', onclick: () => startNew() }),
      st && canImport(st) ? importButton(st, 'btn btn-ghost') : null));
}

/** 개인 로그인을 새로 저장하려는데 이 화면에서 앱 창을 띄울 수 없을 때 — 왜인지와 할 일. 여럿이 쓰는 로그인이면 공유 그룹으로 가는 길도. */
function personalNew(st: VState): HTMLElement {
  const c = connectState(st);
  const why = !inDesktopApp()
    ? '지금은 웹 브라우저로 보고 있습니다. 개인 로그인은 값이 라이블리 서버에 가지 않도록, 라이블리 데스크톱 앱이 그 컴퓨터의 키체인에만 저장합니다. 데스크톱 앱에서 [새 로그인]을 누르세요.'
    : !localVault()
      ? '지금 데스크톱 앱은 «이 컴퓨터에 저장» 이 들어가기 전 판입니다. 새 버전으로 다시 시작하면 [새 로그인]이 저장 창을 띄웁니다.'
      : '먼저 이 컴퓨터를 연결하세요. 연결하면 [새 로그인]이 저장 창을 띄우고, 값은 이 컴퓨터의 키체인에만 저장됩니다.';
  return el('div', { class: 'pw-det pw-form' },
    backBtn(),
    el('header', { class: 'pw-det-head' },
      el('span', { class: 'pw-tile pw-tile-lg pw-tile-new', 'aria-hidden': 'true' }, icon('plus', 'pw-ic')),
      el('div', { class: 'pw-det-ttl' }, el('h2', { text: '새 로그인' }), el('div', { class: 'pw-det-sub', text: '내 로그인 — 저장한 컴퓨터에만 둡니다' }))),
    el('section', { class: 'pw-callout' }, el('div', {}, el('b', { text: '개인 로그인은 데스크톱 앱에서 저장합니다' }), el('p', { class: 'pw-muted', text: why })),
      connectActionEl(st, c.action)),
    el('section', { class: 'pw-card pw-card-pad' }, el('h3', { class: 'pw-card-h', text: '다른 사람과 같이 쓰는 로그인이면' }),
      el('p', { class: 'pw-muted', text: '공유 그룹에 저장합니다. 그룹의 값은 그룹 사람끼리 나눠 써야 해서 라이블리 서버에 잠가 두고, 그룹 사람 각자의 컴퓨터로 보냅니다.' }),
      el('div', { class: 'pw-chips' }, ...st.groups.map((g) => el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: `«${g.name}» 에 저장`,
        onclick: () => go({ view: 'items', scope: `group:${g.id}`, mode: 'new', sel: null }) })),
      el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => go({ view: 'group', gid: null, moveTeam: null }) }, icon('plus', 'pw-ic'), el('span', { text: '공유 그룹 만들기' })))));
}

function steps(): HTMLElement {
  const s = (n: string, ic: string, t: string, d: string): HTMLElement =>
    el('li', { class: 'pw-step' }, el('span', { class: 'pw-step-top' }, el('span', { class: 'pw-step-n', text: n }), el('span', { class: 'pw-step-ic' }, icon(ic, 'pw-ic'))),
      el('b', { text: t }), el('span', { text: d }));
  return el('ol', { class: 'pw-steps' },
    s('1', 'window', '컴퓨터 연결', '라이블리 데스크톱 앱에서 [이 컴퓨터 연결하기]를 한 번 누릅니다.'),
    s('2', 'plus', '로그인 저장', '[새 로그인]을 누르면 데스크톱 앱이 저장 창을 띄웁니다. 값은 이 컴퓨터의 키체인에만 저장되고 서버에는 가지 않습니다.'),
    s('3', 'chat', 'AI 에게 부탁', '«깃허브에 로그인해 줘» 라고 하면 AI 가 이름으로 넣어 달라고 합니다. 저장된 게 없으면 AI 가 저장할지 먼저 묻습니다.'));
}

// ── AI 사용 기록 ───────────────────────────────────────────────────────────────────

function dayLabel(iso: string | null): string {
  if (!iso) return '때 모름';
  const d = new Date(iso); const today = new Date(); const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return '오늘';
  if (d.toDateString() === y.toDateString()) return '어제';
  return d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
}

async function renderUses(main: HTMLElement, st: VState): Promise<void> {
  const body = el('div', { class: 'pw-wide-body' }, el('p', { class: 'pw-muted', text: '불러오는 중…' }));
  const chips = el('div', { class: 'pw-chips', role: 'tablist', 'aria-label': '결과로 거르기' });
  replaceKids(main, el('div', { class: 'pw-wide' },
    el('header', { class: 'pw-wide-head' }, el('h2', { text: 'AI 사용 기록' }),
      el('p', { class: 'pw-muted', text: 'AI 가 로그인 값을 넣으려 한 때마다 남습니다. 값은 남기지 않습니다. 90일이 지난 기록은 지웁니다.' })),
    chips, body));
  let uses: Use[] = [];
  try { uses = (await vapi('/api/ui/vault/uses?limit=300')).uses || []; }
  catch (e) { replaceKids(body, el('p', { class: 'pw-muted', text: errMsg(e) })); return; }
  const paintUses = (): void => {
    const counts = { all: uses.length, ok: uses.filter((u) => u.outcome === 'filled').length, bad: uses.filter((u) => OUTCOME_TONE[u.outcome] === 'bad').length };
    replaceKids(chips, ...([['all', '전체'], ['ok', '넣음'], ['bad', '막힘 · 거절 · 실패']] as Array<[typeof ui.usesFilter, string]>).map(([k, label]) =>
      el('button', { type: 'button', role: 'tab', 'aria-selected': String(ui.usesFilter === k), class: 'pw-chipbtn' + (ui.usesFilter === k ? ' on' : ''), onclick: () => { ui.usesFilter = k; paintUses(); } },
        el('span', { text: label }), el('span', { class: 'pw-nav-n', text: String(counts[k]) }))));
    const shown = uses.filter((u) => ui.usesFilter === 'all' || (ui.usesFilter === 'ok' ? u.outcome === 'filled' : OUTCOME_TONE[u.outcome] === 'bad'));
    if (!shown.length) {
      replaceKids(body, el('div', { class: 'pw-list-empty' }, el('p', { text: uses.length ? '이 조건의 기록이 없습니다.' : 'AI 가 아직 로그인을 쓴 적이 없습니다.' })));
      return;
    }
    const groups = new Map<string, Use[]>();
    for (const u of shown) { const k = dayLabel(u.at); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(u); }
    replaceKids(body, ...[...groups].map(([day, list]) => el('section', { class: 'pw-day' }, el('h3', { class: 'pw-day-h', text: day }),
      el('div', { class: 'pw-card' }, ...list.map((u) => useRow(st, u, true))))));
  };
  paintUses();
}

// ── 연결된 컴퓨터 ──────────────────────────────────────────────────────────────────

function renderDevices(main: HTMLElement, st: VState): void {
  const active = st.devices.filter((d) => !d.revoked_at);
  const old = st.devices.filter((d) => d.revoked_at);
  const card = (d: Device): HTMLElement => {
    const mine = st.this_device === d.key_id;
    const cut = d.revoked_at ? null : el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-danger', text: '연결 끊기' });
    cut?.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: `«${d.label}» 연결을 끊을까요?`, message: '그 컴퓨터로는 더 이상 로그인 값을 보내지 않습니다. 다시 쓰려면 그 컴퓨터에서 다시 연결합니다.', confirmText: '연결 끊기', danger: true }))) return;
      try { await vapi(`/api/ui/vault/devices/${encodeURIComponent(d.id)}/revoke`, 'POST', {}); toast('연결을 끊었습니다'); reload(); }
      catch (e) { toast(errMsg(e), true); }
    });
    return el('div', { class: 'pw-dev' + (d.revoked_at ? ' off' : '') },
      el('span', { class: 'pw-dev-ic' }, icon('window', 'pw-ic')),
      el('span', { class: 'pw-use-main' },
        el('span', { class: 'pw-use-t' }, el('span', { text: d.label }), mine ? el('span', { class: 'pw-chip pw-chip-ok', text: '이 컴퓨터' }) : null),
        el('span', { class: 'pw-use-s', text: [`연결 ${d.created_at ? relTime(d.created_at) : ''}`, d.last_seen_at ? `마지막 사용 ${relTime(d.last_seen_at)}` : '', d.revoked_at ? `끊음 ${relTime(d.revoked_at)}` : ''].filter(Boolean).join(' · ') })),
      cut);
  };
  //  왼쪽 아래 상태와 같은 판정(connectState) — 할 일이 있을 때(warn)만 위에 띄운다.
  const cs = connectState(st);
  const connect = cs.tone === 'warn'
    ? el('div', { class: 'pw-callout' }, el('div', {}, el('b', { text: cs.title }), el('p', { class: 'pw-muted', text: cs.sub })), connectActionEl(st, cs.action))
    : null;
  replaceKids(main, el('div', { class: 'pw-wide' },
    el('header', { class: 'pw-wide-head' }, el('h2', { text: '연결된 컴퓨터' }),
      el('p', { class: 'pw-muted', text: 'AI 가 로그인 값을 넣는 곳은 라이블리 데스크톱 앱이 깔린 컴퓨터입니다. 값은 여기 있는 컴퓨터 앞으로만 잠가 보내고, 열쇠는 각 컴퓨터의 키체인에 있습니다. 모르는 컴퓨터가 보이면 바로 끊으세요.' })),
    connect,
    pairPanel(st),
    canImport(st) && !pairRun && !st.mail_behind ? el('section', { class: 'pw-card pw-card-pad pw-import' },   // 놓친 바뀜이 있으면 위 알림의 [다시 가져오기] 하나만
      el('div', {}, el('h3', { class: 'pw-card-h', text: '다른 컴퓨터에서 내 로그인 가져오기' }),
        el('p', { class: 'pw-muted', text: `원래 쓰던 컴퓨터가 승인하면, 그 컴퓨터의 내 로그인이 이 컴퓨터로 잠겨서 옵니다. 두 컴퓨터의 앱 창에 같은 번호가 맞아야 하고, 값은 라이블리 서버와 AI 에게 보이지 않습니다.${elsewhereCount(st) ? ` 지금 다른 컴퓨터에만 있는 내 로그인: ${elsewhereCount(st)}개.` : ''}` })),
      importButton(st, 'btn btn-primary btn-sm')) : null,
    active.length ? el('div', { class: 'pw-card' }, ...active.map(card)) : null,
    old.length ? el('details', { class: 'pw-old' }, el('summary', { text: `연결을 끊은 컴퓨터 ${old.length}대` }), el('div', { class: 'pw-card' }, ...old.map(card))) : null));
}

// ── 공유 그룹 만들기 · 관리 ─────────────────────────────────────────────────────────
//  사람이 이름을 짓고 함께 쓸 사람을 고른다(Apple 암호의 공유 그룹 · 1Password 의 공유 보관함과 같은 자리).
//  조직 팀에서 저절로 생기지 않는다(원준 2026-12-06 «누구 맘대로 근로팀 금고라고 돼있어?»). 그룹 사람이면 누구나 이름 · 사람을 고친다.
//  moveTeam — 옛 팀 공유 로그인을 새 그룹으로 옮길 때(이름 · 사람 기본값 = 그 팀).

interface Person { id: string; name: string }
let peopleCache: { at: number; list: Person[] } | null = null;
/** 그룹에 넣을 수 있는 사람 — 활성 · 사람 구성원(AI 구성원은 빼고). 서버도 같은 판정을 한다(humanMemberIdsAmong). */
async function groupCandidates(): Promise<Person[]> {
  if (peopleCache && Date.now() - peopleCache.at < 60_000) return peopleCache.list;
  const d = await api('/api/ui/org/members') as { members?: Array<{ id?: string; kind?: string; state?: string; display_name?: string | null }> };
  const list = (d?.members || [])
    .filter((m) => m && m.id && (m.kind || 'human') === 'human' && (m.state || 'active') === 'active')
    .map((m) => ({ id: String(m.id), name: String(m.display_name || m.id) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  peopleCache = { at: Date.now(), list };
  return list;
}

async function renderGroupForm(main: HTMLElement, st: VState): Promise<void> {
  const g = ui.gid ? st.groups.find((x) => x.id === ui.gid) || null : null;
  const team = ui.moveTeam != null ? (st.legacy_teams || []).find((t) => t.id === ui.moveTeam) || null : null;
  if (ui.gid && !g) { go({ view: 'items', scope: 'all', gid: null }); return; }
  const count = g ? st.items.filter((i) => i.owner === `group:${g.id}`).length : 0;
  const teamCount = team ? st.items.filter((i) => i.owner === `team:${team.id}`).length : 0;

  const chosen = new Set<string>(g ? g.members : team ? team.members : []);
  chosen.add(st.me);
  const name = el('input', { class: 'pw-in', value: g?.name || (team ? team.name : ''), maxlength: '60', placeholder: '예: 마케팅 계정 · 회계 · 대표 계정', 'aria-label': '그룹 이름' }) as HTMLInputElement;
  const people = el('div', { class: 'pw-people', role: 'group', 'aria-label': '함께 쓸 사람' }, el('p', { class: 'pw-muted', text: '사람 목록을 불러오는 중…' }));
  const picked = el('span', { class: 'pw-card-hint' });
  const find = el('input', { type: 'search', class: 'pw-in pw-people-find', placeholder: '이름으로 찾기', 'aria-label': '사람 찾기' }) as HTMLInputElement;
  let all: Person[] = [];
  const paintPeople = (): void => {
    picked.textContent = `${chosen.size}명 고름`;
    const q = find.value.trim().toLowerCase();
    //  고른 사람이 먼저(나는 맨 앞) — 누가 들었는지 한눈에.
    const rows = all.filter((p) => !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q))
      .sort((a, b) => Number(b.id === st.me) - Number(a.id === st.me) || Number(chosen.has(b.id)) - Number(chosen.has(a.id)) || a.name.localeCompare(b.name, 'ko'));
    replaceKids(people, ...rows.map((p) => {
      const me = p.id === st.me;
      const box = el('input', { type: 'checkbox', checked: chosen.has(p.id) || null, disabled: me || null, 'aria-label': p.name }) as HTMLInputElement;
      box.addEventListener('change', () => { if (box.checked) chosen.add(p.id); else chosen.delete(p.id); paintPeople(); });
      return el('label', { class: 'pw-person' + (chosen.has(p.id) ? ' on' : '') }, box, personFace(p.id, 'pava pw-face', p.name),
        el('span', { class: 'pw-person-n', text: p.name }), me ? el('span', { class: 'pw-chip', text: '나' }) : null);
    }), rows.length ? null : el('p', { class: 'pw-muted', text: q ? `«${find.value}» 와 맞는 사람이 없습니다.` : '고를 사람이 없습니다.' }));
  };
  find.addEventListener('input', paintPeople);

  const err = el('p', { class: 'pw-form-err', role: 'alert', hidden: true });
  const fail = (m: string): void => { err.hidden = false; err.textContent = m; };
  const save = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: g ? '저장' : team ? '옮기기' : '만들기' }) as HTMLButtonElement;
  const cancel = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '취소', onclick: () => go({ view: 'items', gid: null, moveTeam: null }) });
  save.addEventListener('click', async () => {
    if (!name.value.trim()) { fail('그룹 이름을 적어 주세요.'); name.focus(); return; }
    save.disabled = true; err.hidden = true;
    const body = { name: name.value, members: [...chosen] };
    try {
      const r = g ? await vapi(`/api/ui/vault/groups/${encodeURIComponent(g.id)}`, 'POST', body)
        : team ? await vapi(`/api/ui/vault/teams/${team.id}/move`, 'POST', body)
          : await vapi('/api/ui/vault/groups', 'POST', body);
      const id = String(r?.group?.id || g?.id || '');
      toast(g ? '그룹을 고쳤습니다' : team ? `${r?.moved ?? teamCount}개를 «${name.value.trim()}» 로 옮겼습니다` : `«${name.value.trim()}» 그룹을 만들었습니다`);
      Object.assign(ui, { view: 'items', scope: id ? `group:${id}` : 'all', gid: null, moveTeam: null, sel: null, mode: 'view', q: '' });
      reload();
    } catch (e) { fail(errMsg(e)); save.disabled = false; }
  });
  const leave = g ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '이 그룹에서 나가기' }) as HTMLButtonElement : null;
  leave?.addEventListener('click', async () => {
    if (!g || !(await confirmDialog({ title: `«${g.name}» 에서 나갈까요?`, message: '이 그룹의 로그인을 더는 보지 못하고, 내 AI 도 쓰지 못합니다. 다시 들어가려면 그룹 사람이 넣어 줘야 합니다.', confirmText: '나가기', danger: true }))) return;
    try { await vapi(`/api/ui/vault/groups/${encodeURIComponent(g.id)}`, 'POST', { leave: true }); toast('그룹에서 나왔습니다'); Object.assign(ui, { view: 'items', scope: 'all', gid: null }); reload(); }
    catch (e) { toast(errMsg(e), true); }
  });
  const del = g ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-danger', disabled: count > 0 || null, title: count > 0 ? `로그인 ${count}개를 먼저 지워야 합니다` : '' }, icon('trash', 'pw-ic'), el('span', { text: '그룹 지우기' })) as HTMLButtonElement : null;
  del?.addEventListener('click', async () => {
    if (!g || !(await confirmDialog({ title: `«${g.name}» 그룹을 지울까요?`, message: '그룹에 로그인이 없을 때만 지웁니다. 되돌릴 수 없습니다.', confirmText: '지우기', danger: true }))) return;
    try { await vapi(`/api/ui/vault/groups/${encodeURIComponent(g.id)}/delete`, 'POST', {}); toast('그룹을 지웠습니다'); Object.assign(ui, { view: 'items', scope: 'all', gid: null }); reload(); }
    catch (e) { toast(errMsg(e), true); }
  });

  const title = g ? `«${g.name}» 관리` : team ? '공유 그룹으로 옮기기' : '공유 그룹 만들기';
  const lead = team
    ? `예전에 조직 팀 «${team.name}» 으로 함께 쓰던 로그인 ${teamCount}개를 새 공유 그룹으로 옮깁니다. 지금 그 팀 사람을 미리 골라 두었습니다 — 함께 쓸 사람만 남기세요. 옮긴 뒤에는 팀 구성이 바뀌어도 그룹에 고른 사람만 봅니다.`
    : '여럿이 같이 쓰는 로그인(회사 SNS · 공용 계정 등)을 둘 그룹입니다. 그룹 사람 모두가 이 그룹의 로그인을 보고, 각자의 AI 도 자기 컴퓨터에서 씁니다. 그룹의 값은 사람끼리 나눠 써야 해서 라이블리 서버에 잠가 둡니다(내 로그인은 서버에 두지 않습니다).';
  replaceKids(main, el('div', { class: 'pw-wide pw-form' },
    el('header', { class: 'pw-wide-head' }, el('h2', { text: title }), el('p', { class: 'pw-muted', text: lead })),
    el('section', { class: 'pw-card pw-card-pad' },
      el('div', { class: 'pw-f' }, el('div', { class: 'pw-f-top' }, el('span', { class: 'pw-f-l', text: '그룹 이름' })), name,
        el('p', { class: 'pw-f-h', text: '그룹 사람 모두에게 이 이름으로 보입니다.' }))),
    el('section', { class: 'pw-card pw-card-pad' },
      el('div', { class: 'pw-card-hrow' }, el('h3', { class: 'pw-card-h', text: '함께 쓸 사람' }), picked),
      find, people),
    g ? el('p', { class: 'pw-muted pw-group-note', text: count ? `이 그룹에 로그인이 ${count}개 있습니다. 사람을 빼면 그 사람은 곧바로 이 로그인들을 보지 못합니다.` : '이 그룹에는 아직 로그인이 없습니다.' }) : null,
    err,
    el('div', { class: 'pw-form-foot' }, del, leave, el('span', { class: 'pw-grow' }), cancel, save)));
  if (!g) setTimeout(() => name.focus(), 0);
  try { all = await groupCandidates(); }
  catch (e) { replaceKids(people, el('p', { class: 'pw-form-err', text: `사람 목록을 불러오지 못했습니다 — ${errMsg(e)}` })); return; }
  //  목록에 없는 사람(이미 그룹에 있지만 비활성이 된 사람 등)도 고른 채로 보인다 — 저장하면 서버가 거절하니 빼게 한다.
  for (const id of chosen) if (!all.some((p) => p.id === id)) all.push({ id, name: personDisplayName(id) || id });
  paintPeople();
}

// ── 사용 방법 ──────────────────────────────────────────────────────────────────────

function renderHelp(main: HTMLElement, st: VState): void {
  const qa = (q: string, a: string): HTMLElement => el('details', { class: 'pw-qa' }, el('summary', { text: q }), el('p', { text: a }));
  replaceKids(main, el('div', { class: 'pw-wide' },
    el('header', { class: 'pw-wide-head' }, el('h2', { text: '사용 방법' }),
      el('p', { class: 'pw-muted', text: 'AI 가 사이트에 로그인해야 할 때, 비밀번호를 대화에 붙여 넣지 않고 맡기는 곳입니다.' })),
    steps(),
    el('section', { class: 'pw-card pw-card-pad' },
      el('h3', { class: 'pw-card-h', text: '세션에서는 이렇게 됩니다' }),
      el('div', { class: 'pw-chat' },
        el('div', { class: 'pw-bub me', text: '깃허브에 로그인해서 새 저장소 하나 만들어 줘' }),
        el('div', { class: 'pw-bub ai', text: '로그인 화면입니다. 저장된 «GitHub» 로그인으로 넣어 달라고 하겠습니다.' }),
        el('div', { class: 'pw-bub sys' }, icon('lock', 'pw-ic-xs'), el('span', { text: '데스크톱 앱 — «GitHub» 비밀번호를 github.com 에 넣을까요?   [넣기]' })),
        el('div', { class: 'pw-bub ai', text: '로그인됐습니다. 저장소를 만들겠습니다.' }))),
    el('section', { class: 'pw-card pw-card-pad' },
      el('h3', { class: 'pw-card-h', text: '자주 묻는 것' }),
      qa('AI 가 내 비밀번호를 볼 수 있나요?', '아니요. AI 는 로그인 이름(예: «GitHub»)만 봅니다. 개인 로그인의 값은 저장한 컴퓨터의 키체인에만 있고, 그 컴퓨터의 데스크톱 앱이 화면의 입력칸에 직접 넣습니다. 넣는 동안에는 AI 의 화면 캡처도 막습니다.'),
      qa('내 비밀번호가 라이블리 서버에 저장되나요?', '내 로그인은 아니요. 데스크톱 앱이 직접 띄우는 창에서 넣고, 그 컴퓨터의 키체인에만 저장합니다. 서버는 이름 · 사이트 · AI 사용 권한 · 어느 컴퓨터인지만 압니다. 그래서 다른 컴퓨터에서는 넣을 수 없습니다 — 그 컴퓨터에도 저장하세요. 공유 그룹의 로그인은 그룹 사람끼리 나눠 쓰도록 서버에 잠가 둡니다.'),
      qa('AI 가 «로그인을 저장할까요?» 라고 물으면?', '데스크톱 앱이 저장 창을 띄웁니다. 웹사이트 주소(AI 가 연 탭의 실제 주소)를 확인하고 아이디 · 비밀번호를 넣은 뒤 [저장]을 누르세요. 원하지 않으면 [저장 안 함]. 저장하면 창과 AI 가 어디에 저장됐는지 알려 줍니다.'),
      qa('엉뚱한 사이트에 넣지는 않나요?', '저장한 웹사이트 주소의 https 로그인 화면에서만 넣습니다. 넣기 직전에 주소를 다시 확인하고, 그사이 페이지가 바뀌면 넣지 않습니다.'),
      qa('다른 사람과 함께 쓰려면?', `왼쪽의 [공유 그룹 만들기]로 함께 쓸 사람을 골라 그룹을 만들고, 그 그룹을 연 채 [새 로그인]을 누르세요. 그룹 사람 모두가 보고, 각자의 AI 도 자기 컴퓨터에서 쓸 수 있습니다. 그룹 이름과 사람은 그룹 사람 누구나 [그룹 관리]에서 바꿉니다.${st.groups.length ? '' : ' (아직 든 공유 그룹이 없습니다.)'}`),
      qa('«바로 넣기» · «매번 묻기» · «쓰지 않음» 은 무엇이 다른가요?', '«매번 묻기» 는 넣기 전에 데스크톱 앱이 물어보고 [넣기]를 눌러야 넣습니다. «바로 넣기» 는 묻지 않고 넣습니다. «쓰지 않음» 은 AI 가 쓸 수 없고 사람이 직접 입력합니다.'),
      qa('누가 언제 썼는지 볼 수 있나요?', '왼쪽 [AI 사용 기록]에 AI 가 넣으려 한 때 · 로그인 · 사이트 · 결과가 남습니다. 로그인 상세 화면 아래에도 최근 기록이 있습니다.'),
      qa('웹 화면에서도 AI 가 넣나요?', '값을 넣는 일은 라이블리 데스크톱 앱이 깔린 컴퓨터에서만 합니다. 웹 화면에서는 목록 · 권한 · 기록을 보고, 공유 그룹 로그인을 저장 · 수정합니다. 개인 로그인 저장은 데스크톱 앱에서 합니다.'))));
}
