// 암호 관리(#5918)의 화면(#/passwords). 사이트 로그인(아이디 · 비밀번호 · 2단계 인증 키)을 두고,
//  AI 는 이름만 보고 «넣어 줘» 를 부탁한다(vault_list · browser_fill_secret). 값은 연결한 컴퓨터의 열쇠로만 열린다(desktop/main/vault-device.mjs).
//  개인 로그인(내 로그인)은 서버에 값을 두지 않는다(원준 2026-12-06 «우리 서버에 개인 비번 안오는 방식 · 너도 못봐야함») —
//   저장 · 보기 · 고치기는 데스크톱 앱이 직접 띄우는 창에서 하고, 값은 그 컴퓨터의 키체인에만 있다(desktop/main/vault-local.mjs).
//   이 화면은 그 로그인의 메타(이름 · 사이트 · 칸 종류 · 권한 · 어느 컴퓨터)만 보고, 앱이 서명한 메타를 서버에 올린다(api.ts registerLocalMeta).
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
//  화면(2026-12-28 v3 — 원준 «여러 계정이면 좀 묶어서 … 단계 하나 더 · 사람들 이름 … 아바타 · 좀 이쁘게»):
//   가운데 목록은 **사이트** 한 줄씩이다(sites.ts groupBySite). 계정이 여럿인 사이트를 누르면 오른쪽에 그 사이트의 계정들(siteView)이 서고,
//   계정을 누르면 상세(itemView)로 들어간다. 계정이 하나면 바로 상세다. 찾기는 사람 이름으로도 되고, 맞은 계정을 바로 보인다.
//   계정에 사람을 붙이면(people.ts · 서버 vault_item.people) 그 사람의 워크스페이스 얼굴이 저절로 나온다. «모아 보기» 는 목록 머리의 거르기로 옮겼다.
//  말: 칸 → 로그인 · 일회용 번호 씨앗 → 2단계 인증 키 · 기기 → 연결된 컴퓨터 · AI 규칙 → AI 사용 권한.
//  ⚠ 모든 요청은 사람 문(apps/builtin/passwords/server/gate.ts)을 지난다 — 웹 로그인 세션이거나, 등록된 이 컴퓨터의 서명(x-lively-vault-sig)이 실린 것만.
//   데스크톱 앱이면 화면이 메인에 서명을 받아 싣는다(vapi). 서명 열쇠는 메인 밖으로 나오지 않는다.
import { confirmDialog, copyText, el, icon, relTime, replaceKids, secretInput, showCtxMenu, toast } from '@lively/ui';
import { api, applyDesktopUpdate, desktopUpdateState, featureOn, loadPeopleAvatars, onPeopleChanged, personDisplayName, personFace, productOn, state } from '@lively/shell';
import { connectState as connectStateOf, type ConnectAction, type ConnectState } from './connect.js';
import { localVault, registerLocalMeta, vaultBridge, vapi, type LocalSaveResult } from './api.js';   // 사람 문 요청 · 데스크톱 앱 다리(browserVault)
import { syncThisComputer } from './sync.js';   // #6211 — 연결 전 컴퓨터에 저장된 로그인을 올린다
import { friendlyVaultError, isTokenLoginRefusal } from './sync-plan.js';
import { loginBridge, upgradeLoginButton } from './login-upgrade.js';   // #6238 토큰으로 열린 앱 → [계정으로 로그인]
import { MAX_NAME, MAX_PEOPLE, parsePerson, personFromText, togglePerson } from './people.js';
import { iconNow, look, siteIcon, type SiteIcon } from './site-icon.js';
import { groupBySite, ownTitle, siteOf, type Grouped } from './sites.js';
import { approveAsOld, canPair, declinePair, pairAsNew, type PairResult, type PairStep, type PairView } from './pair.js';   // 다른 컴퓨터 승인 — 번호는 앱 창에만

type Field = 'username' | 'password' | 'otp';
type Policy = 'always' | 'ask' | 'never';
interface Item {
  id: string; owner: string; title: string; hosts: string[]; ai_policy: Policy; note: string | null; fields: Field[];
  username: string | null; created_at?: string | null; updated_at: string | null; last_used_at: string | null; updated_by: string | null;
  //  store = device — 값은 device_key 컴퓨터에만(서버 · 이 화면에는 값이 없다). server — 공유 그룹 · 옛 팀 공유 · 옛 개인 로그인.
  store?: 'server' | 'device'; device_key?: string | null; device_label?: string | null; holders?: string[];
  /** 이 계정에 붙인 사람 — member:<id>(구성원) · name:<글자>(그 밖). 옛 서버는 없다. */
  people?: string[];
}
interface Device { id: string; key_id: string; label: string; created_at: string | null; last_seen_at: string | null; revoked_at: string | null }
/** 공유 그룹 — 사람이 만든 것. 옛 팀(legacy_teams)은 2026-12-06 전에 조직 팀으로 공유한 로그인이 남은 팀만(옮기기 안내용). */
interface Group { id: string; name: string; members: string[]; created_by: string | null }
interface LegacyTeam { id: number; name: string; members: string[] }
interface VState { me: string; via: string; this_device: string | null; groups: Group[]; legacy_teams?: LegacyTeam[]; items: Item[]; devices: Device[]; tombstones?: string[]; waiting_pairs?: PairView[]; mail_behind?: boolean }
interface Use { id: number; item_id: string; item_title: string | null; member_id: string; session_id: string | null; field: Field; host: string | null; outcome: string; reason: string | null; at: string | null }

const POLICIES: Policy[] = ['always', 'ask', 'never'];
const POLICY_LABEL: Record<Policy, string> = { always: '바로 입력', ask: '매번 묻기', never: '쓰지 않음' };
const policyToast = (p: Policy): string => `AI 사용 권한을 ${POLICY_LABEL[p]}${p === 'ask' ? '로' : '으로'} 바꿨습니다`;
const POLICY_HELP: Record<Policy, string> = {
  always: 'AI가 부탁하면 묻지 않고 입력합니다. 저장한 웹사이트의 로그인 화면에서만 입력합니다.',
  ask: '입력하기 전에 데스크톱 앱이 물어봅니다. [입력]을 눌러야 입력합니다.',
  never: 'AI는 이 로그인을 쓸 수 없습니다. 부탁이 오면 사람이 직접 입력하도록 넘깁니다.',
};
const FIELD_LABEL: Record<Field, string> = { username: '아이디', password: '비밀번호', otp: '2단계 인증 번호' };
const OUTCOME_LABEL: Record<string, string> = { sent: '보냄', filled: '입력함', declined: '거절함', refused: '막힘', failed: '실패' };
const OUTCOME_TONE: Record<string, string> = { sent: 'wait', filled: 'ok', declined: 'bad', refused: 'bad', failed: 'bad' };
/** 서버가 기록에 남기는 이유 코드(apps/builtin/passwords/server/tools.ts) — 데스크톱 앱이 남기는 이유는 이미 문장이다. */
const REASON_LABEL: Record<string, string> = { policy_never: '[쓰지 않음]으로 막아 둔 로그인입니다.', no_device: '연결된 컴퓨터가 없어 입력하지 못했습니다.' };

/** 이 화면이 라이블리 데스크톱 앱 안인가 — 다리 객체가 있으면 앱이다(판이 낡아 browserVault 가 없어도). */
const inDesktopApp = (): boolean => !!(window as unknown as { livelyDesktop?: unknown }).livelyDesktop;

/** 이 컴퓨터를 AI 가 값을 넣을 곳으로 쓸 수 있나 — 판정은 connect.ts(순수). 여기서는 화면의 사실만 모아 넘긴다. */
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
      replaceKids(wrap, b, el('span', { class: 'pw-muted', text: s.busy ? '지금 실행 중인 작업이 끝나면 바꿀 수 있습니다.' : `새 버전${s.version ? '(' + s.version + ')' : ''}을 받아 두었습니다.` }));
    } else {
      replaceKids(wrap, el('span', { class: 'pw-muted', text: '앱은 켤 때와 6시간마다 새 버전을 자동으로 받습니다. 받으면 여기에 [다시 시작] 버튼이 생깁니다. 바로 받으려면 앱을 껐다 켜세요.' }));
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

// ── 다른 컴퓨터 승인(#5918 · pair.ts) ──────────────────────────────────────────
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
    case 'wait_old': return ['원래 쓰던 컴퓨터에서 승인하세요', '원래 쓰던 컴퓨터에서 라이블리 데스크톱 앱의 [암호 관리]를 여세요. "새 컴퓨터에서 내 로그인을 가져오려고 합니다"가 뜨면 [네, 저예요]를 누르세요. 10분 안에 끝내야 합니다.'];
    case 'enter': return ['번호를 입력하세요', '이 컴퓨터에 뜬 창에, 원래 컴퓨터의 창에 보이는 번호 6자리를 입력하세요.'];
    case 'wait_bundle': return ['원래 컴퓨터가 번호를 확인하는 중', '번호가 맞으면 내 로그인이 잠겨서 옵니다.'];
    case 'show': return ['번호 창을 띄웠습니다', `${r.label}의 라이블리 앱 창에, 이 컴퓨터의 창에 보이는 번호 6자리를 입력하세요.`];
    case 'sending': return ['번호가 맞았습니다', '내 로그인을 잠가 보내는 중입니다.'];
    default: return ['준비하는 중', ''];
  }
}
function pairToast(r: PairResult, kind: 'new' | 'old', label: string): void {
  if (r.ok) { toast(kind === 'new' ? `내 로그인 ${r.count}개를 이 컴퓨터로 가져왔습니다.` : `${label}(으)로 내 로그인 ${r.count}개를 암호화해 보냈습니다`); return; }
  const msg: Record<string, string> = {
    wrong: '번호가 맞지 않아 멈췄습니다. 새 컴퓨터에서 처음부터 다시 하세요.',
    expired: '10분이 지나 멈췄습니다. 새 컴퓨터에서 처음부터 다시 하세요.',
    aborted: kind === 'new' ? '원래 컴퓨터에서 승인을 멈췄습니다' : '새 컴퓨터에서 승인을 멈췄습니다',
    declined: '승인을 그만두었습니다',
  };
  toast(r.why === 'error' ? '승인을 끝내지 못했습니다. ' + (r.error || '') : msg[r.why], r.why !== 'declined');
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
        el('p', { class: 'pw-muted', text: '이 컴퓨터가 오래 꺼져 있어서 다른 컴퓨터에서 고친 로그인 일부를 받지 못했습니다. 원래 쓰던 컴퓨터에서 다시 승인받으면 나머지를 받습니다.' })),
      importButton(st, 'btn btn-primary btn-sm', '다른 컴퓨터에서 다시 가져오기'));
  }
  const label = w.new_device?.label || '새 컴퓨터';
  const n = heldHereCount(st);
  const yes = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '네, 저예요', onclick: () => approve(st, w) });
  const no = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '아니요', onclick: async () => {
    declined.add(w.id); paint();
    await declinePair(w.id);
    toast('승인하지 않았습니다. 모르는 컴퓨터라면 [연결된 컴퓨터]에서 연결을 끊으세요');
  } });
  return el('div', { class: 'pw-callout pw-pair pw-pair-ask', role: 'alert' },
    el('div', {}, el('b', { text: `${label}에서 내 로그인을 가져오려고 합니다` }),
      el('p', { class: 'pw-muted', text: canPair()
        ? `지금 그 컴퓨터에서 직접 [다른 컴퓨터에서 가져오기]를 눌렀다면 [네, 저예요]를 누르세요. 이 컴퓨터에 나온 번호를 새 컴퓨터에 입력하면 이 컴퓨터의 내 로그인 ${n}개를 암호화해 보냅니다. 내가 한 것이 아니면 [아니요]를 누르세요.`
        : '이 데스크톱 앱은 다른 컴퓨터 승인이 들어가기 전 판입니다. 새 버전으로 다시 시작한 뒤 승인하세요.' })),
    canPair() ? el('div', { class: 'pw-pair-btns' }, yes, no) : updateAction(false));
}
//  다른 곳(앱의 주기 동기화 — autosave.ts)에서 새 승인 요청 · 받은 바뀜을 알리면 화면을 새로 그린다(진행 중이 아닐 때만).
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
    catch (e) { toast(`이 컴퓨터에는 ${verb}만 목록에 올리지 못했습니다. 다음에 이 화면을 열면 다시 올립니다. ${errMsg(e)}`, true); }
    toast(verb);   // 저장한 곳은 앱의 저장 창이 이미 보였다
    ui.view = 'items'; ui.mode = 'view'; ui.sel = r.meta.id; ui.q = ''; ui.filter = '';
    if (!inScope({ owner: ownerKey(st), fields: r.meta.fields, ai_policy: r.meta.ai_policy } as unknown as Item, st, ui.scope)) ui.scope = 'all';
    reload();
    return true;
  }
  if (r.outcome === 'refused' || r.outcome === 'failed') toast('저장하지 못했습니다. ' + (r.reason || ''), true);
  return false;
}
/** 새 개인 로그인 — 앱이 저장 창을 띄운다. hosts · title 은 미리 채울 뿐(사람이 고친다). */
async function saveOnThisComputer(st: VState, prefill: { title?: string; hosts?: string[] } = {}): Promise<boolean> {
  const v = localVault();
  if (!v?.save) return false;
  try { return await afterLocalSave(st, await v.save({ member: st.me, title: prefill.title, ...(prefill.hosts ? { hosts: prefill.hosts, icon: iconNow(iconHost(prefill.hosts))?.src } : {}) }), '저장했습니다'); }
  catch (e) { toast('저장하지 못했습니다. ' + errMsg(e), true); return false; }
}
async function editOnThisComputer(st: VState, it: Item): Promise<void> {
  const v = localVault();
  if (!v?.edit) return;
  try { await afterLocalSave(st, await v.edit({ item: it.id, member: st.me, icon: iconNow(iconHost(it.hosts))?.src }), '고쳤습니다'); }
  catch (e) { toast('저장하지 못했습니다. ' + errMsg(e), true); }
}
/** 옛 개인 로그인 — 2026-12-06 전에 라이블리 서버에 저장한 내 로그인. 새 값은 넣지 못하고(서버가 거절) 옮기거나 지운다. */
const legacyPersonal = (st: VState, it: Item): boolean => it.store !== 'device' && it.owner === ownerKey(st);
/** 지우기 — 이 컴퓨터의 것이면 앱이 묻고 지운 뒤 서버 메타를 무덤표로. 다른 컴퓨터의 것이면 서버 메타만(그 컴퓨터가 다음에 묻는다).
 *  옛 개인 로그인(서버 보관)은 서버에서 지운다. */
async function removeDeviceItem(st: VState, it: Item): Promise<void> {
  if (legacyPersonal(st, it)) {
    if (!(await confirmDialog({ title: `${it.title} 로그인을 지울까요?`, message: '라이블리 서버에 저장된 값을 지웁니다. 되돌릴 수 없습니다. AI 사용 기록은 남습니다.', confirmText: '지우기', danger: true }))) return;
  } else if (onThisComputer(st, it)) {
    const r = await localVault()!.remove!({ item: it.id, member: st.me }).catch((e: unknown) => ({ ok: false, error: errMsg(e) } as { ok: boolean; declined?: boolean; error?: string }));
    if (!r.ok) { if (!r.declined) toast('지우지 못했습니다. ' + (r.error || ''), true); return; }
  } else if (!(await confirmDialog({ title: `${it.title} 로그인을 지울까요?`, message: `값은 ${computerName(st, it)}에만 있습니다. 그 컴퓨터에서 암호 관리를 열면 그 컴퓨터에서도 지울지 묻습니다.`, confirmText: '지우기', danger: true }))) return;
  try { await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/delete`, 'POST', {}); toast('지웠습니다'); ui.sel = null; ui.mode = 'view'; reload(); }
  catch (e) { toast('지우지 못했습니다. ' + errMsg(e), true); }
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
  //   (자동 묻기로 저장한 것). 컴퓨터를 연결하고 올린다(sync.ts). 로그인이 없으면 아무것도 하지 않는다(연결은 사람이 단추로).
  if (!st.this_device) {
    const r = await syncThisComputer(st.me, st).catch((e) => ({ local: 0, uploaded: 0, connectedNow: false, connected: false, failed: 1, error: errMsg(e) }));
    if (r.connectedNow) toast(`이 컴퓨터를 연결했습니다${r.uploaded ? `. 이 컴퓨터에 저장해 둔 로그인 ${r.uploaded}개를 목록에 올렸습니다` : ''}`);
    else if (r.error && r.local > 0) toast(`이 컴퓨터에 저장한 로그인 ${r.local}개가 아직 목록에 없습니다. ${r.error}`, true);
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
/** scope: all · me · group:<id>(공유 그룹) · team:<id>(옛 팀 공유). filter: ''(모두) · otp(2단계 인증 있는 것) · AI 사용 권한.
 *  site — 고른 사이트(sites.ts 의 열쇠) · sel — 고른 계정. 계정이 여럿인 사이트는 sel 없이 사이트 화면이 선다.
 *  view group — 공유 그룹 만들기(gid null) · 관리(gid) · 옛 팀 옮기기(moveTeam). */
const ui = { view: 'items' as View, scope: 'all', filter: '' as '' | 'otp' | Policy, q: '', site: null as string | null, sel: null as string | null, mode: 'view' as 'view' | 'edit' | 'new', usesFilter: 'all' as 'all' | 'ok' | 'bad',
  gid: null as string | null, moveTeam: null as number | null };
let ctx: { host: HTMLElement; st: VState; app: HTMLElement; detail: HTMLElement | null; list: HTMLElement | null } | null = null;

export async function renderPasswords(host: HTMLElement): Promise<void> {
  //  암호 관리가 꺼진 워크스페이스(서버 vault/enabled.ts)는 주소로 들어온 사람에게 안내를 보여 준다.
  if (!featureOn('vault') || !productOn(state.me, 'passwords')) {
    ctx = null;
    replaceKids(host, el('div', { class: 'pw-app pw-app-msg' }, el('div', { class: 'pw-locked' },
      el('span', { class: 'pw-locked-ic' }, icon('lock', 'pw-ic-lg')),
      el('h2', { text: '이 워크스페이스에는 암호 관리가 켜져 있지 않습니다' }),
      el('p', { text: '암호 관리가 필요하면 워크스페이스 관리자에게 문의하세요.' }),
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
      tokenOnly ? null : el('p', { class: 'pw-muted', text: '암호 관리는 사람만 열 수 있습니다. 웹에 로그인한 화면이나, 연결한 컴퓨터의 데스크톱 앱에서 여세요.' }),
      tokenOnly && bridge ? upgradeLoginButton(bridge) : null,
      vaultBridge() && !tokenOnly ? registerButton(null, () => void renderPasswords(host), '이 컴퓨터 연결하기') : null)));
    return;
  }
  if (!oursNow(host)) return;   // 읽는 사이 다른 화면이 이 자리에 섰다 — 그 화면을 덮지 않는다(아래 머리말)
  //  #/passwords?item=<id> — AI 가 저장한 뒤 준 주소 · 알림의 [보기]. 한 번만 따른다.
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('item');
  if (want && want !== lastWanted) { lastWanted = want; if (st.items.some((i) => i.id === want)) { ui.view = 'items'; ui.sel = want; ui.mode = 'view'; ui.scope = 'all'; ui.filter = ''; ui.q = ''; } }
  if (ui.sel && !st.items.some((i) => i.id === ui.sel)) { ui.sel = null; if (ui.mode === 'edit') ui.mode = 'view'; }
  ctx = { host, st, app: el('div', { class: 'pw-app' }), detail: null, list: null };
  paint();
  //  이름은 명부에서 읽는다 — 명부가 늦게 오면 그때 이름을 채운다(얼굴은 personFace 가 스스로 다시 칠한다).
  if (!namesReady) void loadPeopleAvatars().then(() => { namesReady = true; repaintNames(); });
  void syncLocal(st);
}
let lastWanted: string | null = null;
let namesReady = false;
/** 사람 이름이 새로 왔다(명부를 다 읽었거나 누가 프로필을 고쳤다) — 이름이 보이는 자리만 다시 그린다. 양식 · 이름 붙이기 창을 열어 둔 때는 건드리지 않는다. */
function repaintNames(): void {
  if (!ctx || !oursNow(ctx.host) || ui.view !== 'items' || ui.mode !== 'view' || closePicker) return;
  paintList(); paintDetail(true);
}
onPeopleChanged(() => repaintNames());
/** 이 자리를 떠난다 — 자리를 비워, 아직 돌아오지 않은 읽기가 떠난 뒤에 그리지 않게 한다(oursNow). */
export function leavePasswords(host: HTMLElement): void {
  if (ctx?.host === host) ctx = null;
  host.replaceChildren();
}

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
 *   승인 뒤의 paint)은 모두 이 판정을 지난다. 셸이 주소로 불러 그리는 길(ui/main.ts 의 mount)은 먼저 자리를 우리 것으로 만든다.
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
  closePicker?.();
  const { host, st } = ctx;
  const app = el('div', { class: 'pw-app' + (ui.view === 'items' && (currentPick(st).group || ui.mode === 'new') ? ' has-sel' : '') });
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
  return true;
}
const FILTER_LABEL: Record<'otp' | Policy, string> = { otp: '2단계 인증 있음', always: `AI ${POLICY_LABEL.always}`, ask: `AI ${POLICY_LABEL.ask}`, never: `AI ${POLICY_LABEL.never}` };
const passFilter = (i: Item, f: typeof ui.filter): boolean => !f || (f === 'otp' ? i.fields.includes('otp') : i.ai_policy === f);
const visibleItems = (st: VState): Item[] => st.items.filter((i) => inScope(i, st, ui.scope) && passFilter(i, ui.filter));
/** 지금 고른 사이트와 계정 — 계정 하나를 골랐으면 그 계정이 든 사이트도 함께. 목록이 바뀌어(지움 · 거르기) 사이트에 계정이 하나만 남으면 그 계정이다. */
function currentPick(st: VState): { group: Grouped<Item> | null; it: Item | null } {
  const groups = groupBySite(visibleItems(st));
  const sel = ui.sel ? st.items.find((i) => i.id === ui.sel) || null : null;
  if (sel) return { group: [groups, groupBySite(st.items)].map((gs) => gs.find((g) => g.items.some((i) => i.id === sel.id))).find(Boolean) || null, it: sel };
  const group = (ui.site && groups.find((g) => g.site.key === ui.site)) || null;
  return { group, it: group?.items.length === 1 ? group.items[0] : null };
}
function scopeTitle(st: VState, scope: string): string {
  if (scope === 'all') return '모든 로그인';
  if (scope === 'me') return '내 로그인';
  if (scope.startsWith('group:') || scope.startsWith('team:')) return shareName(st, scope);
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
      () => go({ view: 'items', scope, mode: 'view', site: null, sel: null }));
  const active = st.devices.filter((d) => !d.revoked_at).length;
  //  좁은 화면(휴대폰 · 펼친 아이폰 · 태블릿 세로) — 메뉴가 두세 줄로 늘어섰다. 자주 가는 두 갈래와 [＋] 만 두고 나머지는 ⋯ 안으로.
  const narrow = matchMedia('(max-width: 900px)');
  narrow.addEventListener('change', () => { if (nav.isConnected && ctx) nav.replaceWith(navPane(ctx.st)); }, { once: true });   // 접는 폰을 펼치거나 창을 넓히면 메뉴 구성이 바뀐다
  if (narrow.matches) {
    const shares = [...st.groups.map((g) => ({ scope: `group:${g.id}`, name: g.name })), ...(st.legacy_teams || []).map((t) => ({ scope: `team:${t.id}`, name: `${t.name} (예전 팀 공유)` }))];
    const seg = (scope: string, label: string): HTMLElement => {
      const on = ui.view === 'items' && ui.scope === scope;
      return el('button', { type: 'button', class: on ? 'on' : '', 'aria-current': on ? 'page' : null, onclick: () => go({ view: 'items', scope, mode: 'view', site: null, sel: null }) },
        `${label} ${st.items.filter((i) => inScope(i, st, scope)).length}`);
    };
    const more = el('button', { type: 'button', class: 'pw-more', 'aria-label': '메뉴 더 보기', 'aria-haspopup': 'menu', onclick: () => {
      const r = more.getBoundingClientRect();
      showCtxMenu(r.right, r.bottom + 4, [
        ...shares.map((g) => ({ label: g.name, icon: 'person', run: () => go({ view: 'items', scope: g.scope, mode: 'view', site: null, sel: null }) })),
        { label: '공유 그룹 만들기', icon: 'plus', run: () => go({ view: 'group', gid: null, moveTeam: null }) },
        { sep: true, label: '' },
        { label: 'AI 사용 기록', icon: 'clock', run: () => go({ view: 'uses' }) },
        { label: `연결된 컴퓨터 ${active}`, icon: 'window', run: () => go({ view: 'devices' }) },
        { label: '사용 방법', icon: 'info', run: () => go({ view: 'help' }) },
      ], { title: '암호 관리' });
    } }, icon('more', 'pw-ic'));
    nav.append(el('div', { class: 'pw-seg' }, seg('all', '모두'), seg('me', '내 로그인')), more, add, deviceStatus(st));
    return nav;
  }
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
  if (c.tone === 'ok') return el('div', { class: 'pw-devline pw-tone-ok', title: c.sub }, el('span', { class: 'pw-dot' }), el('span', { text: c.title }));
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
      if (!id?.ok) throw new Error(id?.error || '이 컴퓨터의 암호화 키를 만들지 못했습니다');
      const member = me || (await api('/api/ui/me/whoami').catch(() => null))?.member_id || '';
      if (!member) throw new Error('내 계정을 확인하지 못했습니다. 다시 로그인해 주세요');
      const ts = Date.now();
      const s = await v.sign({ kind: 'register', member, ts });
      if (!s?.ok || !s.sig) throw new Error(s?.error || '서명하지 못했습니다');
      const r = await vapi('/api/ui/vault/devices', 'POST', { label: id.label, enc_pub: id.enc_pub, sign_pub: id.sign_pub, ts, proof: s.sig });
      toast(r?.existed ? '이미 연결된 컴퓨터입니다' : '이 컴퓨터를 연결했습니다');
      again();
    } catch (e) { toast('이 컴퓨터를 연결하지 못했습니다. ' + errMsg(e), true); b.disabled = false; }
  });
  return b;
}

// ── 가운데: 찾기 + 목록 ─────────────────────────────────────────────────────────────

/** 사이트 그림 — 유명한 곳은 담아 둔 로고(public/site-logos) → 그 사이트의 파비콘(site-icon.ts — 라이블리 서버가 받아 온다) → 이름 첫 글자. 아이콘이 늦게 오면 첫 글자를 보이다가 바꾼다. */
const TILE_HUES = [214, 262, 334, 8, 26, 168, 192, 236];
function tileHue(seed: string): number {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TILE_HUES[h % TILE_HUES.length];
}
const logoUrl = (name: string): string => `./site-logos/${name}.svg`;
const iconHost = (hosts: string[]): string => (hosts[0] || '').replace(/^\./, '');
function siteTile(title: string, hosts: string[], size: 'sm' | 'md' | 'lg' = 'md'): HTMLElement {
  const host = iconHost(hosts); const site = siteOf(host);
  const cls = `pw-tile pw-tile-${size}`;
  if (site.logo) return el('span', { class: `${cls} pw-tile-full`, 'aria-hidden': 'true' }, el('img', { src: logoUrl(site.logo), alt: '', draggable: 'false' }));
  const t = el('span', { class: `${cls} pw-tile-letter`, style: `--tile-h:${tileHue(site.key || title)}`, 'aria-hidden': 'true', text: (site.name || title.trim()).charAt(0).toUpperCase() || '?' });
  const put = (i: SiteIcon | null): void => {
    if (!i) return;
    t.className = `${cls} ${i.edge ? 'pw-tile-full' : 'pw-tile-white'}${i.small ? ' pw-tile-small' : ''}`;
    if (i.edge) t.style.background = i.edge;
    replaceKids(t, el('img', { src: i.src, alt: '', draggable: 'false' }));
  };
  const now = host ? iconNow(host) : null;
  if (now !== undefined) put(now); else void siteIcon(host).then(put);
  return t;
}
/** 상세 머리의 옅은 바탕색 — 그 사이트 아이콘의 색. */
/** 여러 색 로고는 «가장 많은 색» 이 그 회사의 인상과 다를 수 있다 — 구글은 빨강이 먼저 잡혀 오류처럼 보인다. 그런 곳만 정해 둔다. */
const TINT: Record<string, string> = { 'google.com': '#4285f4', 'instagram.com': '#d62976' };   // DS-EXCEPTION 브랜드색
function tintBy(host: HTMLElement, hosts: string[]): HTMLElement {
  const h = iconHost(hosts); const site = siteOf(h);
  const put = (c: string): void => host.style.setProperty('--site-tint', c);
  put(TINT[site.key] || 'var(--muted-2)');
  if (h && !TINT[site.key]) void (site.logo ? look(logoUrl(site.logo)) : siteIcon(h)).then((i) => put(i ? i.tint || 'var(--muted-2)' : `hsl(${tileHue(site.key)} 60% 55%)`));
  return host;
}
/** 주소 하나를 화면 글로. */
const hostText = (h: string): string => h.replace(/^\./, '');

// ── 계정에 붙인 사람 ────────────────────────────────────────────────────────────────

const peopleOf = (it: Item): string[] => (Array.isArray(it.people) ? it.people : []);
function personName(v: string): string {
  const p = parsePerson(v);
  return !p ? '' : p.kind === 'member' ? (personDisplayName(p.id) || p.id) : p.name;
}
/** 얼굴 — 구성원이면 워크스페이스 얼굴 그대로(프로필이 바뀌면 저절로 바뀐다), 이름만 적은 사람이면 회색 동그라미에 첫 글자. */
function faceOf(v: string, size = ''): HTMLElement {
  const p = parsePerson(v);
  const cls = `pava pw-face${size ? ' pw-face-' + size : ''}`;
  if (p?.kind === 'member') return personFace(p.id, cls, personName(v));
  return el('span', { class: `${cls} pw-face-plain`, title: personName(v), text: personName(v).charAt(0).toUpperCase() });
}
/** 사람이 없는 계정의 자리. */
const noFace = (size = ''): HTMLElement => el('span', { class: `pw-face pw-face-none${size ? ' pw-face-' + size : ''}`, 'aria-hidden': 'true' }, icon('person', 'pw-ic'));
function faceStack(values: string[], max: number, size = ''): HTMLElement | null {
  const uniq = [...new Set(values)];
  if (!uniq.length) return null;
  const rest = uniq.length - max;
  return el('span', { class: 'pw-faces', title: uniq.map(personName).join(', ') }, ...uniq.slice(0, max).map((v) => faceOf(v, size)), rest > 0 ? el('span', { class: 'pw-faces-more', text: `+${rest}` }) : null);
}
function namesText(it: Item): string {
  const n = peopleOf(it).map(personName).filter(Boolean);
  return n.length > 2 ? `${n.slice(0, 2).join(', ')} 외 ${n.length - 2}명` : n.join(', ');
}
/**
 * 계정을 부르는 말 — 사람이 지은 이름 → 붙인 사람 → 아이디 순. 모두 없으면 «이름 없는 계정» 과 마지막으로 쓴 때.
 *  내 로그인은 아이디가 서버에 없다(값과 함께 그 컴퓨터에만 있다). 그래서 이름을 붙이기 전에는 때로만 가를 수 있다.
 */
/** 이름 없는 계정은 언제 저장했고 언제 썼는지로 가른다 — 처음에는 모든 계정이 이름 없이 서 있다. */
function whenText(it: Item): string {
  const d = it.created_at ? new Date(it.created_at) : null;
  return [d && !Number.isNaN(d.getTime()) ? `${d.getMonth() + 1}월 ${d.getDate()}일 저장` : '', it.last_used_at ? `${relTime(it.last_used_at)} AI가 사용` : ''].filter(Boolean).join('\n');
}
function accountLabel(it: Item): { main: string; sub: string; blank: boolean } {
  const own = ownTitle(it); const names = namesText(it);
  const when = it.last_used_at ? `${relTime(it.last_used_at)} AI가 사용` : it.updated_at ? `${relTime(it.updated_at)} 저장` : '';
  if (own) return { main: own, sub: [names, it.username].filter(Boolean).join(' · ') || when, blank: false };
  if (names) return { main: names, sub: it.username || when, blank: false };
  if (it.username) return { main: it.username, sub: when, blank: false };
  return { main: '이름 없는 계정', sub: when, blank: true };
}

/** 계정을 세우는 차례 — 이름 순, 이름 없는 것은 뒤로. 사이트 화면과 상세의 얼굴 줄이 같은 차례를 쓴다. */
const accountOrder = (items: readonly Item[]): Item[] => items.map((it) => ({ it, l: accountLabel(it) }))
  .sort((a, b) => Number(a.l.blank) - Number(b.l.blank) || a.l.main.localeCompare(b.l.main, 'ko') || a.it.id.localeCompare(b.it.id)).map((x) => x.it);

let closePicker: (() => void) | null = null;
/** 이름 붙이기 창 — 구성원을 고르거나 이름을 직접 적는다. 고르면 바로 저장한다. after 는 뒤에 보이는 자리를 다시 그린다. */
function openPeoplePicker(anchor: HTMLElement, st: VState, it: Item, after: () => void): void {
  closePicker?.();
  if (!ctx) return;
  const app = ctx.app;
  const input = el('input', { type: 'text', class: 'pw-in', placeholder: '이름 검색 또는 직접 입력', maxlength: String(MAX_NAME), autocomplete: 'off', spellcheck: 'false', 'aria-label': '사람 이름' }) as HTMLInputElement;
  const list = el('div', { class: 'pw-pop-list', role: 'group', 'aria-label': '사람' });
  const box = el('div', { class: 'pw-pop', role: 'dialog', 'aria-label': '이 계정을 쓰는 사람' },
    el('div', { class: 'pw-pop-h' }, el('b', { text: '이 계정을 쓰는 사람' }), el('button', { type: 'button', class: 'pw-ibtn', 'aria-label': '닫기', onclick: () => closePicker?.() }, icon('x', 'pw-ic'))),
    //  누구의 계정인지 모를 때 — 아이디는 서버에도 이 화면에도 없다. 데스크톱 앱이 제 창에서 보여 준다.
    it.store === 'device' && it.fields.includes('username') && onThisComputer(st, it)
      ? el('button', { type: 'button', class: 'pw-pop-id', onclick: () => void editOnThisComputer(st, it) }, icon('eye', 'pw-ic-xs'), el('span', { text: '아이디 보기' })) : null,
    input, list);
  let members: Person[] = [];
  let saved = [...peopleOf(it)];
  let seq = 0;
  let chain: Promise<unknown> = Promise.resolve();
  const put = (next: string[]): void => {
    const mine = ++seq;
    it.people = next; draw(); after();
    //  한 번에 하나씩 보낸다 — 빨리 두 번 누르면 뒤의 것이 먼저 도착해 앞의 것에 덮일 수 있다.
    chain = chain.then(async () => {
      try {
        const r = await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/people`, 'POST', { people: next });
        saved = Array.isArray(r?.item?.people) ? r.item.people : next;
        if (mine === seq) { it.people = [...saved]; }
      } catch (e) {
        if (mine === seq) { it.people = [...saved]; if (box.isConnected) draw(); after(); }
        toast('함께 쓰는 사람을 바꾸지 못했습니다. ' + errMsg(e), true);
      }
    });
  };
  const toggle = (v: string): void => {
    const cur = peopleOf(it);
    if (!cur.includes(v) && cur.length >= MAX_PEOPLE) { toast(`한 계정에 ${MAX_PEOPLE}명까지 붙일 수 있습니다`, true); return; }
    input.value = '';
    put(togglePerson(cur, v)); input.focus();
  };
  const row = (v: string, on: boolean, tail?: string): HTMLElement => el('button', { type: 'button', class: 'pw-pop-row' + (on ? ' on' : ''), role: 'checkbox', 'aria-checked': String(on), onclick: () => toggle(v) },
    faceOf(v), el('span', { class: 'pw-pop-n', text: personName(v) }), tail ? el('span', { class: 'pw-pop-tail', text: tail }) : null, on ? icon('check', 'pw-ic pw-pop-ck') : null);
  const draw = (): void => {
    const cur = peopleOf(it); const q = input.value.trim().toLowerCase();
    const plain = cur.filter((v) => parsePerson(v)?.kind === 'name' || !members.some((m) => `member:${m.id}` === v)).filter((v) => !q || personName(v).toLowerCase().includes(q));
    const rows = members.filter((m) => !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q))
      .sort((a, b) => Number(cur.includes(`member:${b.id}`)) - Number(cur.includes(`member:${a.id}`)) || Number(b.id === st.me) - Number(a.id === st.me) || a.name.localeCompare(b.name, 'ko'));
    const typed = personFromText(input.value, members).value;
    const addNew = typed?.startsWith('name:') && !cur.includes(typed) ? typed : null;
    replaceKids(list, ...plain.map((v) => row(v, true)), ...rows.map((m) => row(`member:${m.id}`, cur.includes(`member:${m.id}`), m.id === st.me ? '나' : undefined)),
      addNew ? el('button', { type: 'button', class: 'pw-pop-row pw-pop-add', onclick: () => toggle(addNew) }, faceOf(addNew), el('span', { class: 'pw-pop-n', text: `${personName(addNew)} 추가` }), icon('plus', 'pw-ic pw-pop-ck')) : null);
  };
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const v = personFromText(input.value, members).value;
    if (v && !peopleOf(it).includes(v)) toggle(v);
  });
  const away = (e: Event): void => { if (!box.isConnected) { closePicker?.(); return; } if (!box.contains(e.target as Node) && !anchor.contains(e.target as Node)) closePicker?.(); };
  const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !e.isComposing) { e.stopPropagation(); closePicker?.(); } };
  closePicker = () => {
    closePicker = null;
    document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc, true); window.removeEventListener('resize', place);
    box.remove();
  };
  const at = anchor.getBoundingClientRect();
  const place = (): void => {
    const w = 300; const h = Math.min(box.offsetHeight || 360, window.innerHeight - 24);
    const y = at.bottom + 8 + h > window.innerHeight - 12 ? Math.max(12, at.top - 8 - h) : at.bottom + 8;
    box.style.setProperty('--x', `${Math.max(12, Math.min(at.left, window.innerWidth - w - 12))}px`); box.style.setProperty('--y', `${y}px`);
  };
  draw(); app.append(box); place(); input.focus({ preventScroll: true });
  document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', esc, true); window.addEventListener('resize', place);
  void groupCandidates().then((l) => { members = l; if (box.isConnected) { draw(); place(); } }).catch((e) => toast('구성원 목록을 불러오지 못했습니다. ' + errMsg(e), true));
}


type Row = { group: Grouped<Item> } | { group: Grouped<Item>; it: Item };
/** 목록의 줄 — 평소에는 사이트마다 한 줄. 찾는 말이 사이트에 맞으면 그 사이트, 계정(이름 · 사람 · 아이디)에 맞으면 맞은 계정을 바로 보인다. */
function listRows(st: VState): Row[] {
  const q = ui.q.trim().toLowerCase();
  const groups = groupBySite(visibleItems(st));
  if (!q) return groups.map((group) => ({ group }));
  return groups.flatMap((group): Row[] => {
    if (group.site.name.toLowerCase().includes(q) || group.site.key.includes(q)) return [{ group }];
    return group.items.filter((i) => [i.title, i.username || '', ...i.hosts, ...peopleOf(i).map(personName)].some((x) => x.toLowerCase().includes(q))).map((it) => ({ group, it }));
  });
}

function paintList(): void {
  if (!ctx?.list) return;
  const { st, list } = ctx;
  const search = el('input', { type: 'search', class: 'pw-search-in', placeholder: '사이트, 사람, 아이디 찾기', 'aria-label': '로그인 찾기', value: ui.q }) as HTMLInputElement;
  const rows = el('div', { class: 'pw-items', role: 'listbox', 'aria-label': scopeTitle(st, ui.scope) });
  const count = el('span', { class: 'pw-list-n' });
  const fill = (): void => {
    const found = listRows(st);
    count.textContent = `${found.reduce((n, r) => n + ('it' in r ? 1 : r.group.items.length), 0)}개`;
    if (!st.items.length) {
      replaceKids(rows, el('div', { class: 'pw-list-empty' }, el('p', { text: '아직 저장한 로그인이 없습니다.' }),
        canImport(st) ? importButton(st, 'btn btn-ghost btn-sm') : null,
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '사용 방법 보기', onclick: () => go({ view: 'help' }) })));
      return;
    }
    if (!found.length) {
      replaceKids(rows, el('div', { class: 'pw-list-empty' }, el('p', { text: ui.q ? `"${ui.q}"에 맞는 로그인이 없습니다.` : ui.filter ? `${FILTER_LABEL[ui.filter]}에 해당하는 로그인이 없습니다.` : '이 그룹에는 아직 로그인이 없습니다.' })));
      return;
    }
    replaceKids(rows, ...found.map((r) => listRow(r, st)));
    markRows();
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
      el('div', { class: 'pw-find' }, el('label', { class: 'pw-search' }, icon('search', 'pw-ic'), search), filterBtn(st)),
      ui.filter ? el('button', { type: 'button', class: 'pw-filter-chip', 'aria-label': `${FILTER_LABEL[ui.filter]} 거르기 끄기`, onclick: () => setFilter('') }, el('span', { text: FILTER_LABEL[ui.filter] }), icon('x', 'pw-ic-xs')) : null),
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
      el('div', {}, el('b', { text: `예전에 조직 팀 ${t.name}에서 함께 쓰던 로그인입니다` }),
        el('p', { class: 'pw-muted', text: '이제는 함께 쓸 사람을 직접 고른 공유 그룹을 씁니다. 공유 그룹으로 옮기면 팀 구성이 바뀌어도 그룹에 고른 사람만 봅니다.' })),
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '공유 그룹으로 옮기기', onclick: () => go({ view: 'group', gid: null, moveTeam: t.id }) }));
  }
  return null;
}

const setFilter = (f: typeof ui.filter): void => { ui.filter = f; ui.sel = null; ui.site = null; paint(); };
/** 거르기 — 종전 왼쪽 메뉴의 «모아 보기» 네 줄. */
function filterBtn(st: VState): HTMLElement {
  const b = el('button', { type: 'button', class: 'pw-filter' + (ui.filter ? ' on' : ''), title: '거르기', 'aria-label': '거르기', 'aria-haspopup': 'menu' }, icon('sliders', 'pw-ic'));
  b.addEventListener('click', () => {
    const inside = st.items.filter((i) => inScope(i, st, ui.scope));
    const r = b.getBoundingClientRect();
    showCtxMenu(r.right - 210, r.bottom + 6, [
      { label: '모두 보기', checked: !ui.filter, hint: String(inside.length), run: () => setFilter('') },
      { label: '', sep: true },
      ...(['otp', ...POLICIES] as Array<'otp' | Policy>).map((f) => ({ label: FILTER_LABEL[f], checked: ui.filter === f, hint: String(inside.filter((i) => passFilter(i, f)).length), run: () => setFilter(f) })),
    ], { minWidth: 210 });
  });
  return b;
}

/** 목록 한 줄 — 사이트(계정 여럿이면 개수와 얼굴들) 또는 찾기에 맞은 계정. */
function listRow(r: Row, st: VState): HTMLElement {
  const { site, items } = r.group;
  const it = 'it' in r ? r.it : items.length === 1 ? items[0] : null;
  const attrs = { type: 'button', class: 'pw-item', role: 'option', 'data-key': site.key, 'data-id': 'it' in r ? r.it.id : null, onclick: () => ('it' in r ? openAccount(r.it.id, false) : pickSite(st, r.group)) };
  if (!it) {
    return el('button', attrs, siteTile(site.name, items[0].hosts),
      el('span', { class: 'pw-item-main' }, el('span', { class: 'pw-item-title', text: site.name }), el('span', { class: 'pw-item-sub', text: `계정 ${items.length}개` })),
      faceStack(accountOrder(items).flatMap(peopleOf), 3, 'xs'), icon('chevR', 'pw-ic-xs pw-item-go'));
  }
  //  계정 하나 — 사람이 지은 이름이 있으면 그 이름, 없으면 사이트 이름. 아래 줄에 누구의 것인지.
  const own = ownTitle(it); const l = accountLabel(it);
  const shared = ui.scope === 'all' && it.owner !== ownerKey(st) ? shareName(st, it.owner) : '';
  const sub = [shared, (own && it.username) || namesText(it) || it.username || l.sub].filter(Boolean).join(' · ');
  return el('button', attrs, siteTile(it.title, it.hosts),
    el('span', { class: 'pw-item-main' }, el('span', { class: 'pw-item-title', text: own || site.name }), el('span', { class: 'pw-item-sub', text: sub })),
    faceStack(peopleOf(it), 2, 'xs'), el('span', { class: 'pw-item-go' }));
}
/** 고른 줄 표시 — 계정 줄은 그 계정, 사이트 줄은 그 사이트. */
function markRows(): void {
  if (!ctx?.list) return;
  const pick = ui.mode === 'new' ? { group: null, it: null } : currentPick(ctx.st);
  (ctx.list.querySelectorAll('.pw-item') as NodeListOf<HTMLElement>).forEach((r) => {
    const on = r.dataset.id ? r.dataset.id === pick.it?.id : !!pick.group && r.dataset.key === pick.group.site.key;
    r.classList.toggle('on', on); r.setAttribute('aria-selected', String(on));
  });
}
function show(): void { ctx?.app.classList.add('has-sel'); markRows(); paintDetail(); }
function pickSite(st: VState, g: Grouped<Item>): void { ui.site = g.site.key; ui.sel = g.items.length === 1 ? g.items[0].id : null; ui.mode = 'view'; show(); }
/** 계정 상세로. inside — 사이트 화면에서 들어왔다(누른 단추가 사라지니 «뒤로» 에 초점을 옮긴다). */
function openAccount(id: string, inside = true): void {
  ui.sel = id; ui.mode = 'view'; show();
  if (inside) (ctx?.detail?.querySelector('.pw-crumb') as HTMLElement | null)?.focus({ preventScroll: true });
}

// ── 오른쪽: 상세 · 양식 ─────────────────────────────────────────────────────────────

function paintDetail(keep = false): void {
  if (!ctx?.detail) return;
  closePicker?.();
  const { st, detail } = ctx;
  if (!keep) detail.scrollTop = 0;
  if (ui.mode === 'new') { replaceKids(detail, ui.scope.startsWith('group:') ? editor(st, null) : personalNew(st)); return; }
  const { group, it } = currentPick(st);
  if (it && ui.mode === 'edit') { replaceKids(detail, editor(st, it)); return; }
  if (it) { replaceKids(detail, itemView(st, it, group)); return; }
  if (group) { replaceKids(detail, siteView(st, group)); return; }
  //  아무것도 안 골랐다 — 넓은 화면이면 목록의 첫 사이트를 연다(다른 암호 관리 앱처럼). 없으면 첫걸음 안내.
  const first = listRows(st)[0];
  if (first && window.matchMedia('(min-width: 901px)').matches) { if ('it' in first) openAccount(first.it.id, false); else pickSite(st, first.group); return; }
  replaceKids(detail, st.items.length ? el('div', { class: 'pw-det-empty' }, el('p', { text: '목록에서 로그인을 고르세요.' })) : welcome(st));
}

/** 휴대폰에서 목록으로. */
const backBtn = (): HTMLElement => el('button', { type: 'button', class: 'pw-back', onclick: () => { ui.sel = null; ui.site = null; ui.mode = 'view'; ctx?.app.classList.remove('has-sel'); markRows(); } },
  icon('chevL', 'pw-ic'), el('span', { text: '목록' }));

/** 계정이 여럿인 사이트 — 누구의 계정인지 얼굴로 고른다. 누르면 그 계정으로 들어간다. */
function siteView(st: VState, g: Grouped<Item>): HTMLElement {
  const hosts = g.items[0].hosts;
  const grid = el('div', { class: 'pw-accs' });
  const draw = (): void => {
    replaceKids(grid, ...accountOrder(g.items).map((it) => {
      const l = accountLabel(it);
      const people = peopleOf(it);
      const name = l.blank ? el('button', { type: 'button', class: 'pw-acc-name', text: '이름 붙이기' }) : null;
      name?.addEventListener('click', () => openPeoplePicker(name, st, it, () => { draw(); paintList(); }));
      return el('div', { class: 'pw-acc' + (l.blank ? ' pw-acc-blank' : '') },
        el('button', { type: 'button', class: 'pw-acc-main', onclick: () => openAccount(it.id) },
          el('span', { class: 'pw-acc-face' }, people.length ? faceStack(people, 2, 'lg') : noFace('lg')),
          el('span', { class: 'pw-acc-t', text: l.main }),
          el('span', { class: 'pw-acc-s', text: (l.blank && whenText(it)) || l.sub })),
        name || el('span', { class: `pw-acc-pol pw-pol-${it.ai_policy}` }, el('span', { class: 'pw-dot' }), el('span', { text: `AI ${POLICY_LABEL[it.ai_policy]}` })));
    }));
  };
  draw();
  const canAdd = !!localVault() && !!st.this_device && !ui.scope.startsWith('group:');
  return tintBy(el('div', { class: 'pw-det pw-site-det' },
    backBtn(),
    el('header', { class: 'pw-hero' }, siteTile(g.site.name, hosts, 'lg'),
      el('div', { class: 'pw-det-ttl' }, el('h2', { text: g.site.name }), el('div', { class: 'pw-det-sub' }, el('span', { text: `계정 ${g.items.length}개` }), el('span', { text: g.site.key }))),
      canAdd ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-edit', onclick: () => void saveOnThisComputer(st, { hosts: [hosts[0]] }) }, icon('plus', 'pw-ic'), el('span', { text: '계정 추가' })) : null),
    grid), hosts);
}

const iconBtn = (ic: string, label: string, act: () => void): HTMLButtonElement =>
  el('button', { type: 'button', class: 'pw-ibtn', title: label, 'aria-label': label, onclick: act }, icon(ic, 'pw-ic')) as HTMLButtonElement;

async function reveal(it: Item, f: Field): Promise<{ value: string; seconds_left?: number } | null> {
  try { const r = await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/reveal`, 'POST', { field: f }); return { value: String(r?.value ?? ''), seconds_left: r?.seconds_left }; }
  catch (e) { toast('값을 불러오지 못했습니다. ' + errMsg(e), true); return null; }
}
async function copyField(it: Item, f: Field): Promise<void> {
  const v = f === 'username' && it.username ? it.username : (await reveal(it, f))?.value;
  if (v == null) return;
  toast((await copyText(v)) ? `${FIELD_LABEL[f]}을(를) 복사했습니다.` : '복사하지 못했습니다.', !v);
}

function itemView(st: VState, it: Item, group: Grouped<Item> | null): HTMLElement {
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
    const bare = hostText(h);
    return el('a', { class: 'pw-site', href: `https://${bare}`, target: '_blank', rel: 'noopener noreferrer', title: `https://${bare} 열기` },
      el('span', { text: bare }), h.startsWith('.') ? el('span', { class: 'pw-site-sub', text: '하위 주소까지' }) : null, icon('ext', 'pw-ic-xs'));
  }));

  const device = it.store === 'device';
  const here = onThisComputer(st, it);
  //  컴퓨터 보관 — 이 화면에는 값이 없다(가림표는 «저장돼 있다» 는 표시다). 눈을 누르면 데스크톱 앱이 제 창에서 보여 준다.
  const card = device
    ? el('section', { class: 'pw-card' },
      ...(['username', 'password', 'otp'] as Field[]).filter((f) => it.fields.includes(f)).map((f) => {
        const label = f === 'otp' ? '2단계 인증 키' : FIELD_LABEL[f];
        return fieldRow(label, el('span', { class: 'pw-fr-v pw-mono pw-masked', text: '••••••••••••' }), here ? iconBtn('eye', `${label} 보기`, () => void editOnThisComputer(st, it)) : null);
      }),
      fieldRow('웹사이트', sites),
      el('div', { class: 'pw-card-foot' }, icon('lock', 'pw-ic'), el('p', { class: 'pw-muted', text: here
        ? `${computerName(st, it)}의 키체인에 저장되어 있습니다. 라이블리 서버와 AI는 값을 볼 수 없습니다.`
        : heldHere(st, it) && !localVault()
          ? '데스크톱 앱을 새 버전으로 바꾸면 여기서 보고 고칠 수 있습니다.'
          : `값은 ${computerName(st, it)}에만 있습니다. 그 컴퓨터의 라이블리 데스크톱 앱 [암호 관리]에서 보고 고칠 수 있습니다.` }),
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
          if (await confirmDialog({ title: `서버에 있던 ${it.title} 로그인을 지울까요?`, message: '이 컴퓨터에 새로 저장했습니다. 서버에 남은 옛 로그인은 지우는 것이 안전합니다.', confirmText: '지우기', danger: true })) {
            try { await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/delete`, 'POST', {}); toast('서버에 저장돼 있던 옛 로그인을 지웠습니다.'); reload(); } catch (e) { toast('지우지 못했습니다. ' + errMsg(e), true); }
          }
        } })
        : null)
    : null;

  const siteName = siteOf(it.hosts[0] || '').name || it.title;
  const many = !!group && group.items.length > 1;
  //  맨 위 — 이 사이트의 다른 계정으로 바로 건너간다.
  const top = many
    ? el('div', { class: 'pw-topbar' },
      el('button', { type: 'button', class: 'pw-crumb', onclick: () => { ui.site = group.site.key; ui.sel = null; show(); } }, icon('chevL', 'pw-ic'), el('span', { text: `${group.site.name} 계정 ${group.items.length}개` })),
      el('div', { class: 'pw-switch', role: 'group', 'aria-label': '다른 계정' }, ...accountOrder(group.items).map((x) => {
        const l = accountLabel(x); const first = peopleOf(x)[0];
        return el('button', { type: 'button', class: 'pw-switch-b' + (x.id === it.id ? ' on' : ''), title: l.main, 'aria-label': l.main, 'aria-current': x.id === it.id ? 'true' : null, onclick: () => openAccount(x.id) }, first ? faceOf(first) : noFace());
      })))
    : backBtn();
  const hero = el('header', { class: 'pw-hero' });
  const drawHero = (): void => {
    const l = accountLabel(it); const people = peopleOf(it);
    const add = el('button', { type: 'button', class: 'pw-ppl-add' + (people.length ? ' quiet' : '') }, icon(people.length ? 'pen' : 'adduser', 'pw-ic-xs'), el('span', { text: people.length ? '사람 바꾸기' : '사람 이름 붙이기' }));
    add.addEventListener('click', () => openPeoplePicker(add, st, it, () => { drawHero(); paintList(); }));
    const own = !!ownTitle(it);
    const title = many || own ? l.main : siteName;
    //  이름이 곧 제목이면(계정이 여럿인 사이트) 얼굴을 제목 옆에 두고, 아니면 제목 아래에 사람을 따로 보인다.
    const asTitle = people.length > 0 && title === namesText(it);
    replaceKids(hero, siteTile(it.title, it.hosts, 'lg'),
      el('div', { class: 'pw-det-ttl' }, el('div', { class: 'pw-h' }, asTitle ? faceStack(people, 3) : null, el('h2', { text: title }), asTitle ? add : null),
        el('div', { class: 'pw-det-sub' }, title !== siteName ? el('span', { text: siteName }) : null,
          el('span', { text: ownerName(st, it.owner) }),
          el('span', { text: it.last_used_at ? `${relTime(it.last_used_at)} AI가 사용` : 'AI가 아직 사용하지 않음' })),
        asTitle ? null : el('div', { class: 'pw-ppl' }, ...people.map((v) => el('span', { class: 'pw-ppl-chip' }, faceOf(v, 'xs'), el('span', { text: personName(v) }))), add)),
      el('div', { class: 'pw-hero-acts' },
        device ? (here ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-edit', onclick: () => void editOnThisComputer(st, it) }, icon('pen', 'pw-ic'), el('span', { text: '고치기' })) : null)
          : legacyPersonal(st, it) ? null
            : el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-edit', onclick: () => { ui.sel = it.id; ui.mode = 'edit'; paintDetail(); } }, icon('pen', 'pw-ic'), el('span', { text: '고치기' })),
        device || legacyPersonal(st, it) ? iconBtn('trash', `${own ? l.main : siteName} 로그인 지우기`, () => void removeDeviceItem(st, it)) : null));
  };
  drawHero();

  return tintBy(el('div', { class: 'pw-det' },
    top, hero, legacy, card, policyCard(st, it), usesCard(st, it),
    it.note && !device ? el('section', { class: 'pw-card pw-card-pad' }, el('h3', { class: 'pw-card-h', text: '메모' }), el('p', { class: 'pw-note', text: it.note })) : null,
    el('p', { class: 'pw-meta', text: it.updated_at ? `${relTime(it.updated_at)} ${personDisplayName(it.updated_by || '') || it.updated_by || ''} 님이 고침` : '' })), it.hosts);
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
      if (r.outcome !== 'saved' || !r.meta || !r.sig) { if (r.outcome !== 'declined') toast('AI 사용 설정을 바꾸지 못했습니다. ' + (r.reason || ''), true); return; }
      try { await registerLocalMeta(r.meta, r.sig); } catch (e) { toast('목록에 올리지 못했습니다. ' + errMsg(e), true); }
      it.ai_policy = p; paintSeg(); toast(policyToast(p)); paintListQuiet();
      return;
    }
    const before = it.ai_policy;
    it.ai_policy = p; paintSeg();
    try { await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}`, 'POST', { ai_policy: p }); toast(policyToast(p)); paintListQuiet(); }
    catch (e) { it.ai_policy = before; paintSeg(); toast('AI 사용 설정을 바꾸지 못했습니다. ' + errMsg(e), true); }
  };
  paintSeg();
  const where = it.hosts.map(hostText).join(' · ');
  return el('section', { class: 'pw-card pw-card-pad' },
    el('div', { class: 'pw-card-hrow' }, el('h3', { class: 'pw-card-h', text: 'AI 사용 권한' }), el('span', { class: 'pw-card-hint' }, icon('eye', 'pw-ic-xs'), el('span', { text: 'AI는 값을 보지 못합니다' }))),
    seg, help,
    el('details', { class: 'pw-more' }, el('summary', { text: '입력하는 곳과 컴퓨터 보기' }), el('dl', { class: 'pw-facts' },
      el('dt', { text: '입력하는 곳' }), el('dd', { text: `${where}의 로그인 화면(https)만` }),
      el('dt', { text: '입력하는 컴퓨터' }), el('dd', { text: device ? `${computerName(st, it)}의 라이블리 데스크톱 앱만` : '연결된 컴퓨터의 라이블리 데스크톱 앱' }),
      el('dt', { text: '쓰는 AI' }), el('dd', { text: it.owner === ownerKey(st) ? '내 세션의 AI' : it.owner.startsWith('group:') ? '이 그룹 사람들의 세션 AI(각자 자기 컴퓨터에서)' : '이 팀 사람들의 세션 AI(각자 자기 컴퓨터에서)' }))));
}

/** 권한이 바뀌면 왼쪽 숫자와 목록 모음(«AI 바로 입력» 등)만 다시 그린다 — 상세는 그대로. */
function paintListQuiet(): void {
  if (!ctx) return;
  const nav = ctx.app.querySelector('.pw-nav');
  if (nav) nav.replaceWith(navPane(ctx.st));
  paintList();
}

function usesCard(st: VState, it: Item): HTMLElement {
  const body = el('div', { class: 'pw-uses-mini' }, el('p', { class: 'pw-muted', text: '불러오는 중…' }));
  void vapi(`/api/ui/vault/uses?item=${encodeURIComponent(it.id)}&limit=3`).then((r) => {
    const uses: Use[] = r?.uses || [];
    if (!uses.length) { replaceKids(body, el('p', { class: 'pw-muted', text: 'AI가 아직 이 로그인을 쓴 적이 없습니다.' })); return; }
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
  //  어느 계정이었나 — 사이트 이름과 계정 이름. 지운 로그인은 그때 남긴 이름만 안다.
  const label = it ? accountLabel(it) : null; const site = it ? siteOf(it.hosts[0] || '').name : '';
  const account = it && label ? (label.blank || ownTitle(it) ? ownTitle(it) || site : `${site} · ${label.main}`) : `${u.item_title || '이름 모름'} (지운 로그인)`;
  const main = withItem ? account : what;
  const sub = [withItem ? what : '', who, withItem ? u.host || '' : '', u.at ? relTime(u.at) : ''].filter(Boolean).join(' · ');
  const tone = OUTCOME_TONE[u.outcome] || 'wait';
  const link = withItem && !!it;
  return el(link ? 'button' : 'div', {
    type: link ? 'button' : null, class: 'pw-use' + (link ? ' pw-use-link' : ''), title: u.at ? new Date(u.at).toLocaleString('ko-KR') : null,
    onclick: link ? () => go({ view: 'items', scope: 'all', filter: '', q: '', sel: u.item_id, mode: 'view' }) : null,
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
  const pass = secretInput({ class: 'pw-in', placeholder: hasPass ? '바꿀 때만 입력하세요. 비우면 그대로 둡니다' : '비밀번호', 'aria-label': '비밀번호' });
  const otp = secretInput({ class: 'pw-in', placeholder: hasOtp ? '바꿀 때만 입력하세요. 비우면 그대로 둡니다' : '선택 (예: JBSWY3DPEHPK3PXP)', 'aria-label': '2단계 인증 키' });
  const note = el('textarea', { class: 'pw-in', rows: '3', placeholder: '선택. 그룹 사람만 볼 수 있고 AI에게는 보이지 않습니다.', 'aria-label': '메모' }) as HTMLTextAreaElement;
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
      el('span', { class: 'pw-opt-d', text: `${g.members.map((m) => personDisplayName(m) || m).slice(0, 4).join(', ')}${g.members.length > 4 ? ` 외 ${g.members.length - 4}명` : ''}. 모두 보고, 각자의 AI도 씁니다.` }));
    }));
  };
  paintScopes();

  const err = el('p', { class: 'pw-form-err', role: 'alert', hidden: true });
  const save = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: it ? '저장' : '저장하기' }) as HTMLButtonElement;
  const cancel = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '취소' });
  const close = (): void => {
    ui.mode = 'view';
    if (ctx && !currentPick(ctx.st).group) ctx.app.classList.remove('has-sel');
    markRows(); paintDetail();
  };
  cancel.addEventListener('click', close);
  const del = it ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-danger' }, icon('trash', 'pw-ic'), el('span', { text: '이 로그인 지우기' })) : null;
  del?.addEventListener('click', async () => {
    if (!it || !(await confirmDialog({ title: `${it.title} 로그인을 지울까요?`, message: '저장한 값은 되돌릴 수 없습니다. AI 사용 기록은 남습니다.', confirmText: '지우기', danger: true }))) return;
    try { await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/delete`, 'POST', {}); toast('지웠습니다'); ui.sel = null; ui.mode = 'view'; reload(); }
    catch (e) { toast('지우지 못했습니다. ' + errMsg(e), true); }
  });
  save.addEventListener('click', async () => {
    const b: Record<string, unknown> = { title: title.value, hosts: hosts.value, username: user.value, note: note.value, ai_policy: policy };
    if (pass.value) b.password = pass.value; else if (clearPass && (clearPass.querySelector('input') as HTMLInputElement).checked) b.password = null;
    if (otp.value) b.otp = otp.value; else if (clearOtp && (clearOtp.querySelector('input') as HTMLInputElement).checked) b.otp = null;
    if (!it) b.scope = scope;
    if (!title.value.trim()) { err.hidden = false; err.textContent = '이름을 적어 주세요.'; title.focus(); return; }
    if (!hosts.value.trim()) { err.hidden = false; err.textContent = '웹사이트 주소를 적어 주세요. AI는 이 주소의 로그인 화면에서만 입력합니다.'; hosts.focus(); return; }
    save.disabled = true; err.hidden = true;
    try {
      const r = it ? await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}`, 'POST', b) : await vapi('/api/ui/vault/items', 'POST', b);
      pass.value = ''; otp.value = '';
      toast(it ? '저장했습니다' : '새 로그인을 저장했습니다');
      ui.mode = 'view'; ui.sel = (r?.item?.id as string | undefined) || it?.id || null;
      if (!it && !inScope({ owner: scope === 'me' ? ownerKey(st) : scope, fields: [], ai_policy: policy } as unknown as Item, st, ui.scope)) ui.scope = 'all';
      if (!it) { ui.q = ''; ui.filter = ''; }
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
      fld('이름', title, 'AI가 이 이름으로 부탁합니다. 알아보기 쉽게 적으세요.'),
      fld('웹사이트 주소', hosts, '이 주소의 로그인 화면(https)에서만 입력합니다. 여러 개면 쉼표로 나눕니다. 앞에 점을 붙이면 하위 주소에서도 입력합니다(예: .google.com은 accounts.google.com도 포함). 누구나 글을 올리는 하위 주소가 있는 사이트는 점 없이 로그인 주소를 정확히 적으세요.')),
    el('section', { class: 'pw-card pw-card-pad' },
      el('h3', { class: 'pw-card-h', text: '로그인 정보' }),
      fld('아이디', user),
      fld('비밀번호', el('div', { class: 'pw-in-row' }, pass, showBtn(pass)), null, el('span', { class: 'pw-f-side' }, gen, clearPass)),
      fld('2단계 인증 키', el('div', { class: 'pw-in-row' }, otp, showBtn(otp)),
        '사이트의 2단계 인증(OTP) 설정 화면에서 "QR 코드를 스캔할 수 없나요?"를 누르면 나오는 글자나 otpauth:// 주소를 붙여 넣으세요. 저장하면 AI가 인증 번호도 입력합니다.', clearOtp ? el('span', { class: 'pw-f-side' }, clearOtp) : null)),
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
    el('h2', { text: 'AI가 대신 로그인하게 하세요' }),
    el('p', { class: 'pw-muted', text: '로그인 정보를 저장해 두면 AI가 로그인 화면에서 저장한 이름으로 입력을 부탁합니다. 개인 로그인은 이 컴퓨터의 키체인에만 저장되고, 라이블리 서버와 AI는 값을 볼 수 없습니다.' }),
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
      ? '지금 데스크톱 앱은 [이 컴퓨터에 저장]을 지원하지 않는 이전 버전입니다. 새 버전으로 다시 시작하면 [새 로그인]에서 저장할 수 있습니다.'
      : '먼저 이 컴퓨터를 연결하세요. 연결하면 [새 로그인]이 저장 창을 띄우고, 값은 이 컴퓨터의 키체인에만 저장됩니다.';
  return el('div', { class: 'pw-det pw-form' },
    backBtn(),
    el('header', { class: 'pw-det-head' },
      el('span', { class: 'pw-tile pw-tile-lg pw-tile-new', 'aria-hidden': 'true' }, icon('plus', 'pw-ic')),
      el('div', { class: 'pw-det-ttl' }, el('h2', { text: '새 로그인' }), el('div', { class: 'pw-det-sub', text: '내 로그인. 저장한 컴퓨터에만 보관합니다' }))),
    el('section', { class: 'pw-callout' }, el('div', {}, el('b', { text: '개인 로그인은 데스크톱 앱에서 저장합니다' }), el('p', { class: 'pw-muted', text: why })),
      connectActionEl(st, c.action)),
    el('section', { class: 'pw-card pw-card-pad' }, el('h3', { class: 'pw-card-h', text: '다른 사람과 같이 쓰는 로그인이면' }),
      el('p', { class: 'pw-muted', text: '공유 그룹에 저장합니다. 그룹의 값은 그룹 사람끼리 나눠 써야 해서 라이블리 서버에 잠가 두고, 그룹 사람 각자의 컴퓨터로 보냅니다.' }),
      el('div', { class: 'pw-chips' }, ...st.groups.map((g) => el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: `${g.name}에 저장`,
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
    s('3', 'chat', 'AI에게 부탁', '"깃허브에 로그인해 줘"라고 하면 AI가 저장한 로그인을 이름으로 찾아 입력을 부탁합니다. 저장한 것이 없으면 저장할지 먼저 묻습니다.'));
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
      el('p', { class: 'pw-muted', text: 'AI가 로그인 값을 입력하려고 한 때마다 남습니다. 값은 남기지 않습니다. 90일이 지난 기록은 지웁니다.' })),
    chips, body));
  let uses: Use[] = [];
  try { uses = (await vapi('/api/ui/vault/uses?limit=300')).uses || []; }
  catch (e) { replaceKids(body, el('p', { class: 'pw-muted', text: errMsg(e) })); return; }
  const paintUses = (): void => {
    const counts = { all: uses.length, ok: uses.filter((u) => u.outcome === 'filled').length, bad: uses.filter((u) => OUTCOME_TONE[u.outcome] === 'bad').length };
    replaceKids(chips, ...([['all', '전체'], ['ok', '입력함'], ['bad', '막힘 · 거절 · 실패']] as Array<[typeof ui.usesFilter, string]>).map(([k, label]) =>
      el('button', { type: 'button', role: 'tab', 'aria-selected': String(ui.usesFilter === k), class: 'pw-chipbtn' + (ui.usesFilter === k ? ' on' : ''), onclick: () => { ui.usesFilter = k; paintUses(); } },
        el('span', { text: label }), el('span', { class: 'pw-nav-n', text: String(counts[k]) }))));
    const shown = uses.filter((u) => ui.usesFilter === 'all' || (ui.usesFilter === 'ok' ? u.outcome === 'filled' : OUTCOME_TONE[u.outcome] === 'bad'));
    if (!shown.length) {
      replaceKids(body, el('div', { class: 'pw-list-empty' }, el('p', { text: uses.length ? '이 조건의 기록이 없습니다.' : 'AI가 아직 로그인을 쓴 적이 없습니다.' })));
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
      if (!(await confirmDialog({ title: `${d.label} 연결을 끊을까요?`, message: '그 컴퓨터로는 더 이상 로그인 값을 보내지 않습니다. 다시 쓰려면 그 컴퓨터에서 다시 연결합니다.', confirmText: '연결 끊기', danger: true }))) return;
      try { await vapi(`/api/ui/vault/devices/${encodeURIComponent(d.id)}/revoke`, 'POST', {}); toast('연결을 끊었습니다'); reload(); }
      catch (e) { toast('컴퓨터 연결을 끊지 못했습니다. ' + errMsg(e), true); }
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
      el('p', { class: 'pw-muted', text: 'AI가 로그인 값을 입력하는 곳은 라이블리 데스크톱 앱이 깔린 컴퓨터입니다. 값은 여기 있는 컴퓨터에만 암호화해 보내고, 암호를 푸는 키는 각 컴퓨터의 키체인에 있습니다. 모르는 컴퓨터가 보이면 바로 연결을 끊으세요.' })),
    connect,
    pairPanel(st),
    canImport(st) && !pairRun && !st.mail_behind ? el('section', { class: 'pw-card pw-card-pad pw-import' },   // 놓친 바뀜이 있으면 위 알림의 [다시 가져오기] 하나만
      el('div', {}, el('h3', { class: 'pw-card-h', text: '다른 컴퓨터에서 내 로그인 가져오기' }),
        el('p', { class: 'pw-muted', text: `원래 쓰던 컴퓨터가 승인하면, 그 컴퓨터의 내 로그인이 이 컴퓨터로 잠겨서 옵니다. 두 컴퓨터의 앱 창에 같은 번호가 맞아야 하고, 값은 라이블리 서버와 AI에게 보이지 않습니다.${elsewhereCount(st) ? ` 지금 다른 컴퓨터에만 있는 내 로그인: ${elsewhereCount(st)}개.` : ''}` })),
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
    }), rows.length ? null : el('p', { class: 'pw-muted', text: q ? `"${find.value}"에 맞는 사람이 없습니다.` : '고를 사람이 없습니다.' }));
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
      toast(g ? '그룹을 고쳤습니다' : team ? `${r?.moved ?? teamCount}개를 ${name.value.trim()} 그룹으로 옮겼습니다` : `${name.value.trim()} 그룹을 만들었습니다`);
      Object.assign(ui, { view: 'items', scope: id ? `group:${id}` : 'all', gid: null, moveTeam: null, sel: null, mode: 'view', q: '' });
      reload();
    } catch (e) { fail(errMsg(e)); save.disabled = false; }
  });
  const leave = g ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '이 그룹에서 나가기' }) as HTMLButtonElement : null;
  leave?.addEventListener('click', async () => {
    if (!g || !(await confirmDialog({ title: `${g.name} 그룹에서 나갈까요?`, message: '이 그룹의 로그인을 더는 볼 수 없고, 내 AI도 쓸 수 없습니다. 다시 들어가려면 그룹 사람이 추가해 줘야 합니다.', confirmText: '나가기', danger: true }))) return;
    try { await vapi(`/api/ui/vault/groups/${encodeURIComponent(g.id)}`, 'POST', { leave: true }); toast('그룹에서 나왔습니다'); Object.assign(ui, { view: 'items', scope: 'all', gid: null }); reload(); }
    catch (e) { toast('그룹에서 나가지 못했습니다. ' + errMsg(e), true); }
  });
  const del = g ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm pw-danger', disabled: count > 0 || null, title: count > 0 ? `로그인 ${count}개를 먼저 지워야 합니다` : '' }, icon('trash', 'pw-ic'), el('span', { text: '그룹 지우기' })) as HTMLButtonElement : null;
  del?.addEventListener('click', async () => {
    if (!g || !(await confirmDialog({ title: `${g.name} 그룹을 지울까요?`, message: '그룹에 로그인이 없을 때만 지웁니다. 되돌릴 수 없습니다.', confirmText: '지우기', danger: true }))) return;
    try { await vapi(`/api/ui/vault/groups/${encodeURIComponent(g.id)}/delete`, 'POST', {}); toast('그룹을 지웠습니다'); Object.assign(ui, { view: 'items', scope: 'all', gid: null }); reload(); }
    catch (e) { toast('그룹을 지우지 못했습니다. ' + errMsg(e), true); }
  });

  const title = g ? `${g.name} 관리` : team ? '공유 그룹으로 옮기기' : '공유 그룹 만들기';
  const lead = team
    ? `예전에 조직 팀 ${team.name}에서 함께 쓰던 로그인 ${teamCount}개를 새 공유 그룹으로 옮깁니다. 지금 그 팀 사람을 미리 골라 두었습니다. 함께 쓸 사람만 남기세요. 옮긴 뒤에는 팀 구성이 바뀌어도 그룹에 고른 사람만 봅니다.`
    : '여럿이 같이 쓰는 로그인(회사 SNS · 공용 계정 등)을 둘 그룹입니다. 그룹 사람 모두가 이 그룹의 로그인을 보고, 각자의 AI도 자기 컴퓨터에서 씁니다. 그룹의 값은 사람끼리 나눠 써야 해서 라이블리 서버에 잠가 둡니다(내 로그인은 서버에 두지 않습니다).';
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
  catch (e) { replaceKids(people, el('p', { class: 'pw-form-err', text: `사람 목록을 불러오지 못했습니다. ${errMsg(e)}` })); return; }
  //  목록에 없는 사람(이미 그룹에 있지만 비활성이 된 사람 등)도 고른 채로 보인다 — 저장하면 서버가 거절하니 빼게 한다.
  for (const id of chosen) if (!all.some((p) => p.id === id)) all.push({ id, name: personDisplayName(id) || id });
  paintPeople();
}

// ── 사용 방법 ──────────────────────────────────────────────────────────────────────

function renderHelp(main: HTMLElement, st: VState): void {
  const qa = (q: string, a: string): HTMLElement => el('details', { class: 'pw-qa' }, el('summary', { text: q }), el('p', { text: a }));
  replaceKids(main, el('div', { class: 'pw-wide' },
    el('header', { class: 'pw-wide-head' }, el('h2', { text: '사용 방법' }),
      el('p', { class: 'pw-muted', text: 'AI가 사이트에 로그인해야 할 때 쓸 비밀번호를 저장하는 곳입니다. 비밀번호를 대화에 붙여 넣지 않아도 됩니다.' })),
    steps(),
    el('section', { class: 'pw-card pw-card-pad' },
      el('h3', { class: 'pw-card-h', text: '세션에서는 이렇게 됩니다' }),
      el('div', { class: 'pw-chat' },
        el('div', { class: 'pw-bub me', text: '깃허브에 로그인해서 새 저장소 하나 만들어 줘' }),
        el('div', { class: 'pw-bub ai', text: '로그인 화면입니다. 저장된 GitHub 로그인으로 입력해 달라고 하겠습니다.' }),
        el('div', { class: 'pw-bub sys' }, icon('lock', 'pw-ic-xs'), el('span', { text: '데스크톱 앱: GitHub 비밀번호를 github.com에 입력할까요?   [입력]' })),
        el('div', { class: 'pw-bub ai', text: '로그인됐습니다. 저장소를 만들겠습니다.' }))),
    el('section', { class: 'pw-card pw-card-pad' },
      el('h3', { class: 'pw-card-h', text: '자주 묻는 것' }),
      qa('AI가 내 비밀번호를 볼 수 있나요?', '아니요. AI는 로그인 이름(예: GitHub)만 봅니다. 개인 로그인의 값은 저장한 컴퓨터의 키체인에만 있고, 그 컴퓨터의 데스크톱 앱이 화면의 입력칸에 직접 입력합니다. 입력하는 동안에는 AI의 화면 캡처도 막습니다.'),
      qa('내 비밀번호가 라이블리 서버에 저장되나요?', '내 로그인은 아니요. 데스크톱 앱이 직접 띄우는 창에서 입력하고, 그 컴퓨터의 키체인에만 저장합니다. 서버에는 이름, 사이트, AI 사용 권한, 저장한 컴퓨터만 기록합니다. 다른 컴퓨터에서도 쓰려면 그 컴퓨터의 [암호 관리]에서 [다른 컴퓨터에서 가져오기]를 누르고 이 컴퓨터에서 승인하세요. 그 뒤로는 새로 저장하거나 고친 로그인이 자동으로 옮겨집니다. 공유 그룹의 로그인은 그룹 사람끼리 나눠 쓰도록 서버에 암호화해 저장합니다.'),
      qa('AI가 "로그인을 저장할까요?"라고 물으면?', '데스크톱 앱이 저장 창을 띄웁니다. 웹사이트 주소(AI가 연 탭의 실제 주소)를 확인하고 아이디 · 비밀번호를 입력한 뒤 [저장]을 누르세요. 원하지 않으면 [저장 안 함]. 저장하면 창과 AI가 어디에 저장됐는지 알려 줍니다.'),
      qa('엉뚱한 사이트에 입력하지는 않나요?', '저장한 웹사이트 주소의 https 로그인 화면에서만 입력합니다. 입력하기 직전에 주소를 다시 확인하고, 그사이 페이지가 바뀌면 입력하지 않습니다.'),
      qa('다른 사람과 함께 쓰려면?', `왼쪽의 [공유 그룹 만들기]로 함께 쓸 사람을 골라 그룹을 만들고, 그 그룹을 연 채 [새 로그인]을 누르세요. 그룹 사람 모두가 보고, 각자의 AI도 자기 컴퓨터에서 쓸 수 있습니다. 그룹 이름과 사람은 그룹 사람 누구나 [그룹 관리]에서 바꿉니다.${st.groups.length ? '' : ' (아직 든 공유 그룹이 없습니다.)'}`),
      qa('[바로 입력], [매번 묻기], [쓰지 않음]은 무엇이 다른가요?', '[매번 묻기]는 입력하기 전에 데스크톱 앱이 물어보고, [입력]을 눌러야 입력합니다. [바로 입력]은 묻지 않고 입력합니다. [쓰지 않음]은 AI가 쓸 수 없고 사람이 직접 입력합니다.'),
      qa('누가 언제 썼는지 볼 수 있나요?', '왼쪽 [AI 사용 기록]에 AI가 입력하려고 한 때, 로그인, 사이트, 결과가 남습니다. 로그인 상세 화면 아래에도 최근 기록이 있습니다.'),
      qa('웹 화면에서도 AI가 입력하나요?', '값은 라이블리 데스크톱 앱이 깔린 컴퓨터에서만 입력합니다. 웹 화면에서는 목록, 권한, 기록을 보고, 공유 그룹 로그인을 저장하고 수정합니다. 개인 로그인은 데스크톱 앱에서 저장합니다.'))));
}
