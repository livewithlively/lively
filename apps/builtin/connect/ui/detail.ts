// detail.ts — 새 셸 [외부 앱 연결] 화면 (#1719, 원준 2026-08-20).
//
// 왜 사이드바 일급 자리인가: 종전에 이 기능은 관리탭 안쪽([설정 ▸ 외부 서비스 관리])에만 있었다. 그런데
//  "AI가 내 노션·슬랙을 쓸 수 있나"는 **설정이 아니라 능력**이다 — 시키기 전에 알아야 하고, 안 되면 그
//  자리에서 켜야 한다. 관리탭 두 단계 뒤에 있으면 아무도 안 켜고, 안 켜면 AI가 할 수 있는 일이 반토막이다.
//
// 무엇을 재사용하나(새로 만들지 않은 것):
//  · 서비스 표(LOGIN_SERVICES)와 판정(partition) — me-logins.ts 한 곳. **표가 두 벌이 되면 조용히 어긋난다**
//    (admin-credentials.ts CRED_KINDS 주석이 같은 교훈을 이미 적어 뒀다).
//  · 브랜드 타일(svcTile) · 토큰 폼(svcTokenForm) · 슬랙 대화 정책(slackChannelPolicyCard) · git 자격 오버레이.
//  · 발급 방법·발급처 링크 — CRED_KINDS 의 help·docUrl 을 **그대로 읽는다**(내가 지어내면 틀린다).
//
// 구조: 목록(#/connect) → 앱 상세(#/connect/<key>). 한 화면에 다 펼치지 않는 이유 — 앱마다 설정이 다르고
//  (슬랙은 대화별 허용, 토큰형은 발급 안내) 그걸 목록에 다 펴면 12개가 스크롤 3배가 된다. 상세는 그 앱에
//  대한 **모든 것이 있는 한 자리**다: 지금 상태 · 무엇을 허용하는지 · 설정 · 연결/해제.
import {
  aiOffConfirm, api, chatgptWhat, COLLECT_KINDS, collectorPeriod, collectorSettingsHref, intervalName, kindOn, SINCE_OPTS, sinceValue, CRED_KINDS, dbSourceEditor, disconnectPlan, feedTargetsEditor, hasScope, isChatgptRoute, loadAdmin, LOGIN_SERVICES, markEmbedded, memberOffRoute,
  openGitCredentialManager, openRepoChoices, outlookAdminConsentBox, ownAiStepsHtml, partition, projectOutboundEditor, readSlackOff, reposPanel, routeCollects, routeLinked,
  rowView, slackChannelPolicyCard, type SlackOff, slackOffConfirm, slackOffDetail, slackOffNote, slackOffToast, state, svcTokenForm, type SvcView, tokenCheckOf, wireOwnAiSteps,
} from '@lively/shell';
import { confirmDialog, el, errorNote, iconPath, overlay, relTime, skeleton, sv, svcTile, toast, uiText } from '@lively/ui';
import { codePaneTitle } from './hub-model.js';
import { NOTION_PICK_TIP, notionCollectedLine, notionCollectedPages } from './notion-pick.js';
import { type ConnectAppStatus, loadConnectStatus, routeParts, routesAppFor, type RoutesCtx, setAiRoutes } from './routes.js';
import { openConnectSession } from './run.js';
//  #3778 — 상세 «연결 두 가지» 의 잣대(순수). 화면은 그리기만 하고 판정은 저기서 한다(그래서 시험된다).
//  #2556 — 관리탭 [데이터 연결] 묶음을 여기로 걷어 왔다. 화면만 옮겼고 **패널은 그것 그대로 부른다**(사본 0):
//   레포·DB 는 아래 [코드와 데이터] 두 화면이, 아웃바운드 둘은 노션·클릭업 **앱 상세의 [내보내기] 칸**이 편다.
//   그 패널들은 host 에 붙은 표식(markEmbedded)을 보고 자기 제목만 접는다 — 저장 경로·조회 경로는 한 벌.
//  #2243 — 조직 층(admin.ts 의 «조직에 열기» 카드)은 이 화면에서 뺐다. 셀프서브 앱에서 «조직이 열었나»는 사용자의
//   세계관이 아니고(원준 2026-08-28), 관리자의 도구 발행·닫기는 관리 ▸ AI 능력 ▸ AI 도구에 그대로 있다.

type Svc = (typeof LOGIN_SERVICES)[number];

// 화면이 그때그때 서버에서 읽는다 — 연결 상태는 서버에만 있고 셸 데이터(V2Data)에는 없다.
async function load(): Promise<{ v: SvcView }> {
  const creds = await api('/api/ui/me/credentials');
  const oauth = await api('/api/ui/me/oauth/connectors').catch(() => ({ connectors: [] }));
  return { v: partition(oauth, creds) };
}

//  (#5999 결정 4) 상세의 «두 축 · 안 쓴다» 결정 줄은 걷었다 — 연결은 한 번이고 그 뒤는 스위치가 곧 상태다. 목록의 셈은 app.ts 가 한다.


//  ⚠ 표(LOGIN_SERVICES)만 뒤지면 안 된다 — 관리자가 등록한 커넥터는 서버에서 와서 v.all 에만 있다.
const findSvc = (v: SvcView, key: string): Svc | undefined =>
  (v.all as Svc[]).find((s) => s.key === key) || LOGIN_SERVICES.find((s) => s.key === key);

async function removeAppCredential(svc: Svc, cred: any): Promise<void> {
  const setTools = (enabled: boolean) => api('/api/ui/me/connect/tools', {
    method: 'POST', body: JSON.stringify({ app: svc.key, enabled }),
  });
  // 남아 있는 개인 토큰으로 도구가 바뀌는 순간이 없도록 먼저 끈다. 끄기 실패 시 해제를 진행하지 않는다.
  if (cred?.otherGithubCredential) await setTools(false);
  if (cred) await api('/api/ui/me/credential/delete', {
    method: 'POST', body: JSON.stringify({ kind: svc.token, scope_key: cred.scope_key || '' }),
  });
  if (!cred?.otherGithubCredential) await setTools(true).catch(() => undefined);
}

/**
 * (#6065 가져오기 서랍의 [연결 끊기]) 내 연결을 끊는 길 — 끊을 것이 없거나 못 읽었으면 null.
 *  · 내 계정 연결(OAuth · 토큰)이 있으면 종전대로 그것을 끊는다(로그인 정보 삭제 — 상세의 해제와 같다).
 *  · (#5999 · 2026-12-14 상민 «클로드로 연결돼 있는데 해제 왜 못하냐») 로그인 정보는 없고 **내 AI 계정에 연결해 둔 앱의 길**(`ai` 길)로만
 *    이어져 있으면 그 길을 끈다 — 라이블리에 지울 로그인 정보가 없는 길이라 종전엔 단추가 서지 않았다. 끄면 앞으로 내 그 AI 계정으로
 *    이 앱을 모으지 않는다(서버 me_connect_route_set). AI 계정 안의 연결 · 이미 모은 자료는 그대로다 — 확인 창이 그대로 말한다.
 *  · (#6709) 슬랙은 서버가 정한 범위로 끊는다(slackDisconnector) — 끊을 내 연결이 없는데 팀 수집이 남아 있으면 run 없이 까닭(note)만 준다.
 *  어느 쪽인지는 lib disconnectPlan(순수 — 시험 있음)이 정한다. 돌려준 run: 잃는 것을 묻고(확인 창) 끊는다. 끊었으면 true, 그만뒀으면 false,
 *   실패는 알림 뒤 false.
 */
export async function appDisconnector(key: string): Promise<{ run: (() => Promise<boolean>) | null; note: string | null } | null> {
  if (key !== 'slack') { const run = await credDisconnector(key); return run && { run, note: null }; }
  const off = await slackOff();
  if (off && off.scope !== 'none') return { run: () => cutSlack(off), note: null };
  const run = await credDisconnector(key), note = off ? slackOffNote(off) : null;   // 토큰을 붙여 넣은 연결 · AI 계정의 연결 · 옛 서버
  return run || note ? { run, note: run ? null : note } : null;
}

/** (#6709) 슬랙 연결을 어디까지 끊을 수 있나 — 못 읽으면 null. */
const slackOff = (): Promise<SlackOff | null> => api('/api/ui/org/slack/disconnect', { method: 'POST', body: '{}' }).then(readSlackOff, () => null);   // scope 없이 — 보기만 한다
/** 묻고 끊는다. 확인 창이 말한 범위를 그대로 보낸다 — 그사이 바뀌었으면 서버가 거절한다. */
async function cutSlack(off: SlackOff): Promise<boolean> {
  if (!await confirmDialog({ ...slackOffConfirm(off), danger: true })) return false;
  try {
    const { v } = await load(), svc = findSvc(v, 'slack'), cred = svc?.token ? v.credMap.get(svc.token) : null;
    await api('/api/ui/org/slack/disconnect', { method: 'POST', body: JSON.stringify({ scope: off.scope }) });
    //  종전 해제와 같은 뒷정리 — 토큰을 붙여 넣은 연결이 함께 있으면 지우고, 꺼 둔 «직접 사용» 스위치를 기본(켜짐)으로 돌린다.
    if (svc) await removeAppCredential(svc, cred?.has_secret ? cred : null);
    toast(slackOffToast(off));
    return true;
  } catch (e: any) { toast('연결을 끊지 못했습니다. ' + ((e && e.message) || ''), true); return false; }
}

async function credDisconnector(key: string): Promise<(() => Promise<boolean>) | null> {
  let v: SvcView;
  try { ({ v } = await load()); } catch (_) { return null; }
  const svc = findSvc(v, key);
  if (!svc) return null;
  const cred = svc.token ? v.credMap.get(svc.token) : null;
  const viaOAuth = !!(svc.oauth && v.oauthMap.get(svc.oauth)?.connected);
  const viaToken = !!cred?.has_secret;
  //  길은 로그인 정보가 없을 때만 읽는다 — 있으면 종전 해제라 길을 볼 일이 없다. 못 읽으면 끊을 `ai` 길을 모른다(단추를 세우지 않는다).
  const connApp = viaOAuth || viaToken ? null : routesAppFor(await loadConnectStatus().catch(() => null), svc.key, svc.label);
  const plan = disconnectPlan({ viaOAuth, viaToken }, connApp && !connApp.error ? connApp : null);
  if (!plan) return null;
  if (plan.kind === 'ai') {
    const app = { app: svc.key, label: connApp?.label || svc.label };
    return async () => {
      if (!await confirmDialog({ ...aiOffConfirm(app.label, plan.routes), danger: true })) return false;
      return setAiRoutes(app, plan.routes, false);
    };
  }
  return async () => {
    if (!await confirmDialog({
      title: svc.label + ' 연결을 해제할까요?', danger: true, confirmText: '연결 해제',
      message: 'AI가 이 앱을 내 계정으로 쓰지 못하게 됩니다.',
      note: cred?.otherGithubCredential
        ? '현재 연결을 지우고 AI의 직접 사용을 끕니다. 따로 저장한 깃허브 인증 정보는 남아 있습니다.'
        : '저장해 둔 로그인 정보가 지워집니다. 다시 쓰려면 처음부터 연결해야 합니다.',
    })) return false;
    try {
      if (viaOAuth) await api('/api/ui/me/oauth/disconnect', { method: 'POST', body: JSON.stringify({ server: svc.oauth }) });
      await removeAppCredential(svc, viaToken ? cred : null);
      toast('연결을 해제했습니다');
      return true;
    } catch (e: any) { toast('연결을 해제하지 못했습니다. ' + ((e && e.message) || ''), true); return false; }
  };
}

/** 이 앱이 지금 어떤 상태인가 — 세 갈래. 목록의 구역도, 상세의 문구도 이 하나로 갈린다. */
type State = 'on' | 'off' | 'blocked';
function stateOf(v: SvcView, svc: Svc): State {
  //  ★ «켜져 있나»는 목록 배치가 아니라 **자격 원본**으로 판정한다. 준비 중이 목록에서 connected 를 이기므로
  //   배치로 물으면 이미 연결해 둔 앱이 상세에서 «준비 중»이 돼 스위치가 잠긴다 — 돌고 있는 것을 못 끄게 된다.
  if ((svc.oauth && v.oauthMap.get(svc.oauth)?.connected) || (svc.token && v.credMap.get(svc.token)?.has_secret)) return 'on';
  if (v.connected.some((s: Svc) => s.key === svc.key)) return 'on';
  if (v.blockedOAuth.some((s: Svc) => s.key === svc.key)) return 'blocked';
  if (v.soon.some((s: Svc) => s.key === svc.key)) return 'blocked';   // #2243 카탈로그가 준비 중이라 한 앱도 같은 자리
  return 'off';
}

/** 우리 자산(코드 저장소·데이터베이스) 타일 — 앱 타일과 같은 라운드 스퀘어에 우리 색. 글자 «{ }»·«DB» 를 쓰지 않는다. */
function assetTile(ic: string): HTMLElement {
  return el('span', { class: 'svc-tile cn-asset-tile', 'aria-hidden': 'true' }, icon(ic));
}

// ══ 목록 (#/connect) ═══════════════════════════════════════════════════════════
//  #5965(2026-12-08) — 목록은 연결 화면(app.ts)이 그린다: AI 계정 · 쓰던 앱 · 데이터베이스 · 코드 저장소가 같은 모양의 칸으로 한 화면에 서고,
//   칸을 누르면 오른쪽에 아래 상세(renderConnectApp · renderConnectData)가 열린다. 종전 목록(앱마다 한 줄 + 맨 아래 «코드와 데이터» 묶음)은 걷었다.

/** 연결 화면의 앱 칸에 보탤 것 — 내 연결 표(me-logins)의 앱. 관리자가 등록한 «표에 없는 앱»(dynamic)과, 연결 상태를 못 읽었을 때 쓸 기본 앱. 못 읽으면 null. */
export async function loadMyApps(): Promise<Array<{ key: string; label: string; dynamic: boolean; connected: boolean }> | null> {
  try {
    const { v } = await load();
    const on = new Set((v.connected as Svc[]).map((s) => s.key));
    return (v.all as Svc[]).map((s) => ({ key: s.key, label: s.label, dynamic: (s as { dynamic?: boolean }).dynamic === true, connected: on.has(s.key) }));
  } catch (_) { return null; }
}

/** (#4970) 계정 연결 길이 있어도 개인 토큰 칸을 늘 보이는 앱 — 위 «개인 토큰으로 연결» 주석. */
const PAT_ALWAYS = new Set(['gitlab', 'github']);

/** (#4970) [연결 도와줘] — 리브에게 외부 앱 연결을 맡긴다(리브 세션이 없으면 연결 말로 열고, 있으면 그 세션에 넣는다 — me_liv_open).
 *  로그인된 AI 도 리브 세션도 없으면 «쓰는 AI 에서 하기» 를 그 자리에 펼친다. 다시 눌러도 같은 리브 세션으로 간다 — 같은 말은 1분 안에
 *  두 번 넣지 않는다(서버 LIV_REPEAT_MS). 실패는 서버 말 그대로 보여 준다. */
export function connectStarter(): HTMLElement {
  const out = el('div', { class: 'cn-start-out' });
  const btn = el('button', { class: 'btn btn-primary', type: 'button', text: '연결 도와줘' }) as HTMLButtonElement;
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = '확인하고 있습니다…';
    try {
      const r = await openConnectSession();
      if (r.ai) { location.hash = r.href; return; }
      out.innerHTML = ownAiStepsHtml();
      wireOwnAiSteps(out);
    } catch (e: any) {
      toast('연결을 도와줄 AI 대화를 열지 못했습니다. ' + ((e && e.message) || e), true);
    } finally {
      //  #4940 — 이름표는 어느 갈래든 여기서 되돌린다. 세션으로 넘어가도 이 화면은 탭에 남아(셸이 탭을 쥔다), 성공 갈래만 안 되돌리면
      //   돌아왔을 때 «확인하고 있어요…» 가 그대로 남아 멈춘 것처럼 보였다(실측 2026-10-23).
      btn.disabled = false; btn.textContent = '연결 도와줘';
    }
  };
  return el('section', { class: 'cn-start' },
    el('p', { class: 'v2-desc', say: '[연결 도와줘]를 누르면 AI가 앱마다 무엇이 준비됐는지 확인하고, 연결을 단계별로 도와드립니다.' }),
    btn, out);
}

// ══ 코드와 데이터 (#/connect/_git · #/connect/_db) — #2556 ══════════════════════
//  관리탭 [데이터 연결] 묶음이 없어지고 그 넷이 흩어진 자리다: 아웃바운드 둘은 노션·클릭업 **앱 상세**로,
//  레포·DB 는 여기로. 앱이 아니므로 앱 목록에 섞지 않고 그 아래 별도 묶음에서 들어온다.
//  ⚠ 화면만 옮겼다 — 목록·폼·저장은 관리탭이 쓰던 패널(reposPanel · dbSourceEditor) **그대로**다. 두 자리에서
//   같은 행을 고치므로 어느 쪽에서 고쳐도 반영된다(관리탭 쪽은 클래식 화면에 남아 있다).
//  ⚠ 주소에 밑줄을 붙인 이유 — 이 자리는 `#/connect/<앱키>`(앱 상세)와 같은 깊이다. 언젠가 'git' 이라는
//   커넥터가 생겨도 이 화면을 가리지 않게 앱 키가 될 수 없는 모양으로 둔다.

/** 관리 데이터 1회 조회 + 패널이 보는 권한 상태 준비 — 관리탭을 한 번도 안 거쳐도 버튼이 살아 있게(renderAdmin 과 같은 값). */
async function adminData(): Promise<any> {
  const data = await loadAdmin();
  state.admin.canEdit = !!data.canEdit;
  state.admin.canRuntime = !!data.canRuntime;
  state.admin.canContext = hasScope('context');
  return data;
}

/** git 열쇠 한 줄 — 누르면 자격 관리 창이 뜬다(내 것 · 게이트웨이 것, 창은 한 벌). */
function keyRow(title: string, note: string, scope: 'me' | 'gateway'): HTMLElement {
  return el('button', { class: 'cn-row cn-row-btn', type: 'button', onclick: () => openGitCredentialManager(scope) },
    el('span', { class: 'cn-git-ic', 'aria-hidden': 'true' }, icon('key')),
    el('div', { class: 'cn-row-main' }, el('div', { class: 't', text: title }), el('div', { class: 'm', text: note })),
    el('span', { class: 'cn-row-go', 'aria-hidden': 'true', glyph: '›' }));
}

/** 이 묶음 안의 소제목 — 앱 상세의 번호 매긴 머리(sectHead)와 달리 순서가 아니라 그냥 칸이다. */
function dataSect(title: string, note: string, body: Node): HTMLElement {
  return el('section', { class: 'cn-sect' },
    el('div', { class: 'cn-gh' }, el('b', { text: title }), el('span', { class: 'h', text: note })), body);
}

/**
 * (#6539 · 원준 2026-12-17 «우리 저장소도 다른 Git 저장소가 아니라 깃허브 아래로») 코드 저장소 두 칸 — 등록된 저장소 · git 인증.
 *  목록은 저장소가 있는 곳(codeHost)의 것만이다(reposAt — 첫 화면 줄별 숫자와 같은 잣대). 깃허브 · 깃랩 앱 상세와 «다른 Git 저장소» 상세가 이 한 벌을 쓴다.
 *  목록과 열쇠는 한 일의 두 반쪽이다 — 저장소를 등록해도 열쇠가 없으면 못 받아오고, 열쇠만 있으면 받아올 것이 없다.
 */
function codeRepoSects(codeHost: string): { nodes: HTMLElement[]; load: () => Promise<void> } {
  const panel = el('div', {});
  const nodes = [
    dataSect('등록된 저장소', '여기 등록한 저장소로 도메인맵을 만들고, 프로젝트에서 코드 작업을 할 때 내려받습니다', panel),
    dataSect('git 인증', '저장소에서 코드를 받아오고 올릴 때 쓰는 인증 정보입니다',
      el('div', {},
        keyRow('내 인증', 'GitHub·GitLab 저장소를 내 이름으로 받아오고 올릴 때 씁니다', 'me'),
        //  게이트웨이 열쇠 — 서버가 공유 클론을 받아올 때 쓰는 것이라 사람의 열쇠와 다른 물건이다. 관리자만.
        ...(hasScope('admin') ? [keyRow('서버 인증', '라이블리 서버가 저장소의 코드를 받아오고 최신으로 맞출 때 씁니다', 'gateway')] : []))),
  ];
  const load = async (): Promise<void> => {
    panel.replaceChildren(skeleton('저장소를 불러오는 중'));
    let data: any;
    try { data = await adminData(); }
    catch (e) { panel.replaceChildren(errorNote(e, '저장소를 불러오지 못했습니다')); return; }
    markEmbedded(panel);
    await reposPanel(panel, data, { host: codeHost });
  };
  return { nodes, load };
}

/** (#5999) 상세의 연결을 AI 세션에 맡기는 길 — 연결 화면이 건넨다(데스크톱 앱 · 연결된 AI 가 있을 때만). label 은 맡길 줄의 이름. */
export interface ConnectAiHook { connect(): void; label: string }

/** codeHost — 코드 저장소 상세(_git)를 연 줄의 곳(codePaneHost). 없으면 «다른 Git 저장소». */
export async function renderConnectData(host: HTMLElement, page: string, opts: { ai?: ConnectAiHook | null; codeHost?: string | null } = {}): Promise<void> {
  const git = page === '_git';
  const codeHost = opts.codeHost || 'other';
  const body = el('div', {});
  //  (#5999) 맡길 길이 있으면 머리 아래에 한 줄 — 아래의 직접 등록 칸은 그대로 둔다(세션이 막혔을 때 · 손으로 고칠 때).
  const aiBar = opts.ai ? el('div', { class: 'cn-aibar' },
    el('div', { class: 'cn-aibar-t' },
      el('b', { text: 'AI가 대신 연결합니다' }),
      el('span', { text: git
        ? '저장소가 있는 서비스에 로그인만 해 주시면, 인증 키를 만들어 등록하고 받아올 저장소를 찾아 둡니다.'
        : '데이터베이스가 있는 서비스에 로그인하면, AI가 주소를 찾아 등록하고 조회되는지 확인합니다. 비밀번호는 보안 입력칸에 한 번만 입력합니다.' })),
    el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: '연결', onclick: () => opts.ai!.connect() })) : null;
  host.replaceChildren(el('div', { class: 'v2-wide v2-connect-app' },
    backLink(),
    el('div', { class: 'cn-head' },
      assetTile(git ? 'repo' : 'db'),
      el('div', { class: 'cn-head-tt' },
        el('h1', { class: 'v2-title', text: git ? codePaneTitle(codeHost) : '데이터베이스' }),
        el('p', { class: 'v2-desc', style: 'margin-top:4px', text: git
          ? (codeHost === 'other'
            ? 'GitHub와 GitLab 밖의 서버에 있는 저장소를 주소로 등록합니다. 코드를 받아오고 올릴 때 쓰는 인증 정보도 여기에서 관리합니다.'
            : '등록한 저장소와, 코드를 받아오고 올릴 때 쓰는 인증 정보를 관리합니다.')
          : 'AI가 조회할 수 있는 데이터베이스를 등록하고, 어느 테이블까지 어떻게 보여줄지 정합니다.' }))),
    aiBar,
    body));

  if (git) {
    const sects = codeRepoSects(codeHost);
    body.replaceChildren(...sects.nodes);
    await sects.load();
    return;
  }
  //  DB 쪽은 칸 제목을 덧대지 않는다 — 패널이 이미 «등록된 DB 소스»·«DB 접속 안전범위» 두 카드로 나뉘어 있어,
  //   그 위에 또 소제목을 얹으면 같은 말이 두 줄 겹친다(실측 2026-09-03).
  const panel = el('div', {});
  body.replaceChildren(panel);
  if (!hasScope('admin')) {
    panel.replaceChildren(el('p', { class: 'v2-empty', text: '워크스페이스 관리자만 데이터베이스를 등록하고 고칠 수 있습니다.' }));
    return;
  }
  panel.replaceChildren(skeleton('데이터베이스를 불러오는 중'));
  let data: any;
  try { data = await adminData(); }
  catch (e) { panel.replaceChildren(errorNote(e, '데이터베이스 목록을 불러오지 못했습니다')); return; }
  markEmbedded(panel);
  dbSourceEditor(panel, data);
}


// ══ 앱 상세 (#/connect/<key>) — #2243 안 B «설정 패널» ═══════════════════════════════
//  **모든 앱이 같은 틀**이다 — 앱마다 바뀌는 건 칸 안의 명사(페이지·대화·저장소·파일)와 어댑터뿐. 연결은 **둘**:
//   · 내 계정으로 직접 사용(= MCP) — AI 가 내 계정으로 그 앱에 들어가 다룬다. 내가 요청할 때만 · 복사 없음 · 나만.
//     쓰기는 **이 연결의 성질**이지 세 번째 연결이 아니다(카드 안 상자).
//   · 자료 가져오기(= 수집기) — 내가 고른 것만 라이블리가 미리 읽어 자료함으로 가져온다. 주기적 · 워크스페이스 함께.
//  이름 근거: 원준 2026-08-30 — «읽기/쓰기/모으기가 감이 안 온다 · 실제로 연결하는 건 수집과 MCP 둘». 흩어져 있던
//   이름 11개(수집기·자료 가져오기·모아 두기·가져오기 / 외부 앱 연결·AI 도구·외부 서비스·바로 쓰기…)를 이 둘로 모았다.
//   ⚠ 비유로 짓지 않는다(같은 날 지시) — 기능을 그대로 쓴 말만.
//  이름 둘은 임시다(원준님 검토 중, 2026-08-28) — 바꾸면 여기 문구와 상세 «연결 두 가지» 줄을 같이.
//  종전의 «연결 안 됨 + 워크스페이스 2곳에서 모으는 중» 모순(#2202 B1)은 문패의 두 상태 한 줄로 푼다.
type CollectState = (text: string, on: boolean) => void;
const SCOPE_NOUN: Record<string, string> = {
  notion: '페이지', linear: '이슈', slack: '대화', google: 'Drive 파일과 캘린더 일정', github: '저장소', gitlab: '프로젝트',
  clickup: '작업', figma: '파일', prometheus: '지표', 'claude-headless': '분류·크론 실행', outlook: '메일과 일정', onedrive: '파일', dropbox: '파일', zotero: '라이브러리',
};
const COLLECT_UNIT: Record<string, string> = { slack: '대화', notion: '페이지', google: '문서', figma: '파일의 코멘트', clickup: '작업', github: '저장소의 이슈·PR 대화', gitlab: '프로젝트의 이슈·MR 대화', linear: '이슈', outlook: '메일', onedrive: '문서', dropbox: '문서', zotero: '논문의 주석·노트' };
//  #4233: 이 화면의 그림도 lib/icon-paths.ts 한 벌에 있다(이름에 cn- 이 붙는다). 모양은 그대로다.

/**
 * 목적격 조사 — 앞 글자 받침으로 «을/를». 화면에 «저장소을(를)» 같은 자리가 남으면 사람이 «기계가 쓴 글»로 읽는다.
 * 한글이 아니면(영문 앱 이름 등) «를». 순수라 테스트가 표를 돈다.
 */
export function eulReul(word: string): string {
  const c = (word || '').charCodeAt((word || '').length - 1);
  if (!(c >= 0xAC00 && c <= 0xD7A3)) return '를';
  return (c - 0xAC00) % 28 ? '을' : '를';
}
const icon = (k: string): SVGElement => sv('svg', { class: 'v2-ic', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: iconPath('cn-' + k) })) as SVGElement;

/** 설정 줄 — «라벨 | 값 | 동작». 값은 문자열(uiText)이나 노드. */
// ══ #2243 3차 «다듬은 안 B» — 상세 화면 부품 ═══════════════════════════════════════════════
//  종전 상세는 두 패널이 같은 모양이라 «뭐가 다른지»를 배울 단서가 없었고, 그 뒤 읽기·쓰기·모으기 세 줄로 갔더니
//  연결이 셋으로 보였다(실제로는 둘). 이제 화면은 세 부분이다: ① 연결 두 가지 ② 가져올 자료 정하기
//  (무엇을·얼마나 자주·언제부터·어디서) ③ 보는 사람. 제목은 질문이 아니라 서술문(원준 2026-08-30).

/** 서술형 섹션 머리 — «① AI가 내 GitHub 계정으로 하는 일». 오른쪽에 전체/해제 같은 동작을 달 수 있다. */
function sectHead(n: string, title: string, sub = '', acts: HTMLElement[] = []): HTMLElement {
  return el('div', { class: 'cn-sect-h' },
    el('span', { class: 'cn-sect-n', 'aria-hidden': 'true', text: n }),
    el('h3', { class: 'cn-sect-t', text: title }),
    ...(sub ? [el('span', { class: 'cn-sect-s', text: sub })] : []),
    ...(acts.length ? [el('span', { class: 'cn-sect-a' }, ...acts)] : []));
}

export interface ActRow {
  /** 연결은 둘뿐이다 — 내 계정으로 직접 사용(MCP) · 자료 가져오기(수집). 쓰기는 앞엣것의 성질이지 세 번째 연결이 아니다. */
  kind: 'use' | 'collect';
  verb: string;             // «읽기» · «쓰기 — 내 이름으로 GitHub에 남습니다»
  detail: Node[];           // 그 줄이 실제로 무엇을 하는지(굵은 조각 포함)
  on: boolean;
  pill: { text: string; cls: string; ic?: string };
  sw?: HTMLInputElement;    // 없으면 스위치 자리를 비운다(상태만 보여 주는 줄)
  sub?: HTMLElement;        // 쓰기의 «쓰기 전에 물어보기» 같은 딸린 줄
}

/** «하는 일» 한 줄. 쓰기만 색이 다르다 — 이 화면에서 유일하게 되돌릴 수 없는 것이라서. */
function actRow(a: ActRow): HTMLElement {
  return el('div', { class: 'cn-act cn-act-' + a.kind + (a.on ? ' on' : ' off') + (a.kind === 'collect' ? ' collect' : '') },
    el('span', { class: 'cn-act-ic', 'aria-hidden': 'true' }, icon(a.kind === 'use' ? 'zap' : 'box')),
    el('span', { class: 'cn-act-tx' },
      el('span', { class: 'cn-act-v', text: a.verb }),
      el('span', { class: 'cn-act-m' }, ...a.detail),
      ...(a.sub ? [a.sub] : [])),
    el('span', { class: 'cn-act-rt' },
      ...(a.sw ? [a.sw] : []),
      el('span', { class: 'cn-pill ' + a.pill.cls }, ...(a.pill.ic ? [icon(a.pill.ic)] : []), el('span', { text: a.pill.text }))));
}

/** 개인화 설정 한 줄 — 왼쪽에 «무엇을» 같은 이름과 한 줄 설명, 오른쪽에 컨트롤. */
function setRow(label: string, note: string, body: Node[], hint = ''): HTMLElement {
  return el('div', { class: 'cn-set' },
    el('span', { class: 'cn-set-lb' }, el('b', { text: label }), ...(note ? [el('i', { text: note })] : [])),
    el('span', { class: 'cn-set-bd' }, ...body, ...(hint ? [el('span', { class: 'cn-set-hint', say: hint })] : [])));
}

/** 세그먼트 — 주기·기간처럼 «하나만 고르는» 값. 값은 opts 의 id. */
function segment(opts: Array<{ id: string; label: string }>, cur: string, onPick: (id: string) => void): HTMLElement {
  const wrap = el('div', { class: 'cn-seg', role: 'radiogroup' });
  const btns: HTMLButtonElement[] = [];
  for (const o of opts) {
    const b = el('button', {
      type: 'button', class: o.id === cur ? 'on' : '', role: 'radio',
      'aria-checked': o.id === cur ? 'true' : 'false', text: o.label,
      onclick: () => { for (const x of btns) { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', on ? 'true' : 'false'); } onPick(o.id); },
    }) as HTMLButtonElement;
    btns.push(b); wrap.appendChild(b);
  }
  return wrap;
}

/** 종류 칩 — 여러 개 고르는 값(이슈 대화·PR 리뷰 대화…). 체크박스를 품어 키보드로도 켜진다. */
function chipSet(opts: Array<{ id: string; label: string }>, cur: Set<string>, onChange: (picked: Set<string>) => void): HTMLElement {
  const wrap = el('div', { class: 'cn-chips' });
  for (const o of opts) {
    const cb = el('input', { type: 'checkbox' }) as HTMLInputElement;
    cb.checked = cur.has(o.id);
    const lab = el('label', { class: 'cn-chip' + (cb.checked ? ' on' : '') }, cb, el('span', { text: o.label }));
    cb.onchange = () => {
      lab.classList.toggle('on', cb.checked);
      if (cb.checked) cur.add(o.id); else cur.delete(o.id);
      onChange(cur);
    };
    wrap.appendChild(lab);
  }
  return wrap;
}

function srow(k: string, v: string | Node[], acts: HTMLElement[] = [], cls = ''): HTMLElement {
  return el('div', { class: 'cn-srow' + (cls ? ' ' + cls : '') },
    el('span', { class: 'k', text: k }),
    el('span', { class: 'v' }, ...(typeof v === 'string' ? uiText(v) : v)),
    ...acts);
}
/**
 * 자료 가져오기 얼굴 — #2243 3차로 **두 조각**이 됐다.
 *  · row      : 섹션 ① «연결 두 가지»의 «자료 가져오기» 한 줄(스위치·상태·결과)
 *  · box      : 섹션 ② «자료함에 모아 두는 것»의 본문(무엇을·얼마나 자주·언제부터·어디서)
 * 앱별 어댑터(slack·notion·google·memberToken) 넷이 전부 이걸로 만든다 — 한 자리를 고치면 넷이 같이 움직인다.
 * 종전엔 스위치·«누가 봐요»가 카드마다 따로 있어 화면에 같은 말이 세 번 나왔다.
 */
/** quiet — 지금은 켤 수 없는 얼굴(권한 · 연결 전 · 아직 없는 앱). 화면이 범위 칸을 펴 보이지 않는다. */
export interface CollectFace { box: HTMLElement; row: HTMLElement; quiet?: boolean }
function collectFace(onState: CollectState, teamSee = true, countKind = '', countSystem = ''): CollectFace & { body: HTMLElement; set: (chk: HTMLInputElement, stateText: string, notes: string[], extra: HTMLElement[], showSwitch?: boolean) => void } {
  const rowHost = el('div');
  //  ★ ② 는 어떤 앱에서도 같은 «카드 + 라벨 열» 이어야 한다(#2243 최우선 요구). 어댑터가 무엇을 넣든
  //   이 틀 안에 들어간다 — 종전엔 노션·구글이 라벨 없이 체크박스만 떨궈 ①·③ 과 딴판이었다(원준 실측 2026-08-30).
  const body = el('div', { class: 'cn-setlist' }, el('span', { class: 'cn-set-hint', text: '불러오는 중…' }));
  const box = el('div', { class: 'cn-collect-body', id: 'cn-collect' }, body);
  return {
    box, row: rowHost, body,
    set(chk, stateText, notes, extra, showSwitch = true) {
      chk.className = 'cn-sw'; chk.setAttribute('role', 'switch'); chk.setAttribute('aria-label', '자료 가져오기');
      rowHost.replaceChildren(actRow({
        kind: 'collect', verb: '자료 가져오기',
        detail: uiText(notes.join(' ')),
        on: chk.checked, sw: showSwitch ? chk : undefined,
        pill: chk.checked && teamSee
          ? { text: '워크스페이스 구성원이 함께 봅니다', cls: 'cn-pill-team', ic: 'team' }
          : { text: chk.checked ? '나만 봅니다' : '아직 꺼짐', cls: chk.checked ? 'cn-pill-me' : 'cn-pill-off', ic: chk.checked ? 'usr' : undefined },
      }));
      body.replaceChildren(...extra);
      onState(stateText, chk.checked);
      //  자료함에 실제로 몇 건 들어왔는지 — 목록 총계를 한 번 물어 줄 앞에 붙인다(본문은 안 받는다: limit=1).
      if (chk.checked && countKind) {
        //  #4211 — 같은 kind 를 두 앱이 나눠 쓰면(email = Gmail·Outlook) system 으로 좁힌다. 안 그러면 남의 앱 수를 제 것으로 말한다.
        void api(`/api/ui/sources?kind=${encodeURIComponent(countKind)}${countSystem ? `&system=${encodeURIComponent(countSystem)}` : ''}&limit=1`)
          .then((r: any) => {
            const n = Number(r?.total);
            if (!Number.isFinite(n) || n <= 0) return;
            const m = rowHost.querySelector('.cn-act-m');
            if (m) m.prepend(...uiText(`지금까지 **${n.toLocaleString('ko-KR')}건** 가져왔습니다. `));
          })
          .catch(() => { /* 숫자는 덤이다 — 없다고 줄이 비면 안 된다 */ });
      }
    },
  };
}
/** 얼굴이 없는(또는 아직 못 켜는) 앱 — 칸을 비우지 않는다. 틀이 흔들리면 앱마다 다른 화면이 된다. */
function quietCollectFace(stateText: string, note: string, onState: CollectState): CollectFace {
  onState(stateText, false);
  return {
    quiet: true,
    row: actRow({
      kind: 'collect', verb: '자료 가져오기', detail: uiText(note), on: false,
      pill: { text: stateText, cls: 'cn-pill-off' },
    }),
    //  아직 못 켠 앱 — 정할 것을 «회색으로 미리» 보여 준다. 안내문만 두 줄 떨구면 ①·③ 은 카드인데 여기만 맨 텍스트가 된다.
    box: el('div', { class: 'cn-collect-body', id: 'cn-collect' },
      el('div', { class: 'cn-setlist off' },
        el('div', { class: 'cn-set-why' }, icon('box'), el('span', { say: note })),
        ...['무엇을', '얼마나 자주', '언제부터', '어디서'].map((k) =>
          setRow(k, '', [el('span', { class: 'cn-set-hint', style: 'margin-top:0', text: '켜면 여기서 정합니다' })])))),
  };
}

/**
 * 라이블리 앱이 준비되기 전에는 AI 계정 연결만 있는 앱 → 이름. 준비되면(서버가 app 길을 주면 — connect-status 의 appWhenReady) 아웃룩처럼 일반 상세로 간다(#6921).
 *  상세는 연결할 AI 계정 카드만 그린다. 준비 전에는 로그인 표에 서지 않아(LOGIN_SERVICES whenReady) 일반 상세를 그릴 수 없다.
 *  (#6546) 드롭박스는 원드라이브와 같은 갈래다.
 */
const AI_ONLY_APPS: Readonly<Record<string, string>> = { onedrive: '원드라이브', dropbox: '드롭박스' };
const isAiOnlyApp = (key: string): boolean => Object.prototype.hasOwnProperty.call(AI_ONLY_APPS, key);
/** AI 계정 칸의 한 줄 — 연결하면 수집까지 되나. 아웃룩은 Claude 로만 모은다(#6921 — 서버가 길마다 connection_only 로 말한다). 모으는 길이 없으면 null. */
function aiCollectWord(a: ConnectAppStatus | null): string | null {
  const ai = (a?.routes ?? []).filter((r) => r.kind === 'ai');
  if (!ai.some((r) => !isChatgptRoute(r) && routeCollects(r) && r.state !== 'off')) return null;
  return 'Claude로 연결하면 내 메일을 수집할 수 있습니다.' + (ai.some((r) => isChatgptRoute(r)) ? ' ChatGPT로 연결하면 수집은 하지 않습니다.' : '');
}

//  이 앱에 대한 모든 것이 여기 있다 — 두 얼굴의 상태 · 범위 · 방식 · 해제.
export async function renderConnectApp(host: HTMLElement, key: string, opts: { ai?: ConnectAiHook | null; aiVia?: RoutesCtx['aiVia']; onChange?: () => void; loginFirst?: RoutesCtx['loginFirst']; focusCollection?: boolean } = {}): Promise<void> {
  //  먼저 읽고 나서 앱을 찾는다 — 이 키가 표에 없는 커넥터일 수 있고, 그건 서버 응답에만 있다.
  host.replaceChildren(el('div', { class: 'v2-center' }, backLink(), skeleton('연결 상태를 불러오는 중')));
  const reload = () => { opts.onChange?.(); void renderConnectApp(host, key, opts); };
  //  AI 계정 길이 연결만 하는 앱 — 아웃룩 · 원드라이브 · 드롭박스. 자료는 라이블리 앱 길로만 모은다.
  const connectionOnly = isAiOnlyApp(key) || key === 'outlook';
  const msStatus = connectionOnly ? await loadConnectStatus().catch(() => null) : null;
  const ms = connectionOnly ? routesAppFor(msStatus, key, AI_ONLY_APPS[key] ?? '아웃룩') : null;
  const aiOnly = isAiOnlyApp(key) && !ms?.routes?.some((r) => r.kind === 'app');
  // AI 연결만 있는 앱에는 자체 앱의 금고, 수집, 증류 스위치가 없다. 아웃룩은 라이블리 앱 길이 준비 중일 때만 이 갈래다.
  if (ms && (aiOnly || ms.routes?.some(r => r.kind === 'app' && r.state === 'preparing'))) {
    const parts = routeParts(ms, { reload, aiVia: opts.aiVia, loginFirst: opts.loginFirst, canManage: false,
      startAppConnect: null, openToken: null, toCollect: () => {} });
    const cards = [parts.claude?.node, parts.chatgpt?.node].filter((n): n is HTMLElement => !!n);
    host.replaceChildren(el('div', { class: 'v2-wide v2-connect-app' }, backLink(),
      el('div', { class: 'cn-head' }, svcTile(key, ms.label, !!ms.routes?.some(r => routeLinked(r))),
        el('div', { class: 'cn-head-tt' }, el('h1', { class: 'v2-title', text: ms.label }),
          el('p', { class: 'v2-desc', text: `연결할 AI 계정을 선택하세요. ${aiCollectWord(ms) ?? '라이블리에서 자료를 자동으로 수집하지 않습니다.'}` }))),
      el('section', { class: 'cn-sect cn-rt', id: 'cn-routes' }, ...(cards.length ? cards : [parts.connect]))));
    parts.claude?.load?.();
    return;
  }
  let v: SvcView;
  try { ({ v } = await load()); }
  catch (e) { host.replaceChildren(el('div', { class: 'v2-center' }, backLink(), errorNote(e, '연결 상태를 불러오지 못했습니다'))); return; }
  const svc = findSvc(v, key);
  if (!svc) { host.replaceChildren(el('div', { class: 'v2-center' }, backLink(), el('p', { class: 'v2-empty', text: '그런 앱이 없습니다.' }))); return; }

  const st = stateOf(v, svc);
  //  (#4970) 연결 길은 서버가 정한다(못 읽어도 아래 칸은 그린다).
  const connStatus = connectionOnly ? msStatus : await loadConnectStatus().catch(() => null);
  //  길 목록에 원래 없는 앱(관리자가 등록한 앱 · 내려 둔 앱)은 길 칸을 세우지 않는다 — «못 읽음» 과 다르다(routesAppFor).
  const connApp = routesAppFor(connStatus, svc.key, svc.label);
  const oc = svc.oauth ? v.oauthMap.get(svc.oauth) : null;
  const cred = svc.token ? v.credMap.get(svc.token) : null;
  const viaOAuth = !!oc?.connected;
  const viaToken = !!cred?.has_secret;
  const spec = svc.token ? CRED_KINDS.find((x: any) => x.kind === svc.token) : null;
  //  지금 이 앱을 켜는 길 — 조직이 등록한 OAuth 가 있거나 전용 창구(appConnect)가 있을 때. svc.oauth 만 보면 Slack 처럼 OAuth 가 안 열린 앱이 막다른 버튼이 된다(#2202 A1).
  const account = !!((svc.oauth && v.oauthMap.has(svc.oauth)) || (svc as any).appConnect);
  //  2026-09-12 대표 결정 — 팀 수집·쓰기 도구·아웃바운드는 «워크스페이스를 어떻게 굴릴까»라 구성원이 한다.
  //   (관리자 전용으로 남는 것은 인원 관리와 인프라뿐 — 데이터베이스·게이트웨이 열쇠는 위에서 따로 admin 을 본다.)
  const isAdmin = hasScope('memory') || hasScope('admin');
  const canCollect = connStatus?.can_collect ?? isAdmin;
  //  표에 없는 앱(관리자가 등록한 앱)은 다루는 것의 이름을 모른다 — 그때는 목적어를 빼고 말한다(«것을» 이라고 쓰지 않는다).
  const codeApp = key === 'github' || key === 'gitlab' ? key : null;
  const pickRepos = () => { if (codeApp) openRepoChoices(codeApp, reload); };
  //  (#6921) 토큰은 있는데 앱이 거절했거나 아직 확인하지 못했다 — «연결됨» 이 아니다. 거절됐으면 처음 넣을 때와 같은 창으로 새로 넣는다.
  const badToken = tokenCheckOf(cred?.meta);
  //   저장소를 고르는 창은 확인이 끝났을 때만 이어서 연다. 못 물어본 채로 열면 방금 토큰을 넣은 사람에게 «먼저 계정을 연결하세요» 라고 한다.
  const registerToken = () => openToken(svc, (v) => { reload(); if (v?.token === 'accepted') pickRepos(); }, !codeApp && isAdmin && (!viaToken || badToken === 'rejected') && !viaOAuth);
  const recheckToken = async (): Promise<void> => {
    try {
      const r: any = await api('/api/ui/me/credential/verify', { method: 'POST', body: JSON.stringify({ kind: svc.token, scope_key: cred?.scope_key || '' }) });
      toast(String(r?.message || '확인했습니다.'), r?.ok !== true);
    } catch (e: any) { toast('확인하지 못했습니다. ' + ((e && e.message) || ''), true); }
    reload();
  };
  const noun = SCOPE_NOUN[svc.key] || '';
  const nounObj = noun ? `${noun}${eulReul(noun)} ` : '';

  //  #2232 — OAuth 릴레이에서 **막 돌아온 탭**이다(main.ts 가 표식을 남긴다). 이 탭은 [허용]을 누르느라 새로 열린 탭이라
  //   사람은 «그래서 이제 뭘 하지?» 상태다(원준님 실측 2026-08-28, Slack). 원래 하던 화면으로 돌아가라고 **글로** 말한다.
  let arrivedFrom = false;
  try { arrivedFrom = sessionStorage.getItem('lively.connect.return') === key; if (arrivedFrom) sessionStorage.removeItem('lively.connect.return'); } catch (_) { arrivedFrom = false; }
  const arrived = arrivedFrom ? el('div', { class: 'cn-arrived' + (st === 'on' ? ' on' : ' off') },
    el('b', { text: st === 'on' ? `${svc.label} 연결이 끝났습니다. ` : `${svc.label} 연결을 아직 확인하지 못했습니다. ` }),
    el('span', { say: st === 'on'
      ? '처음 설정이나 다른 화면에서 시작하셨다면 이 탭을 닫고 원래 탭으로 돌아가세요. 그 화면이 자동으로 \'연결됨\'으로 바뀝니다.'
      : '이 화면의 [연결]을 다시 눌러 주세요.' })) : null;
  //  #2243 — 카탈로그에서 **내려 둔** 앱(LOGIN_SERVICES.hidden). 목록엔 없고 주소로만 들어온다 — 그 사실을 화면이 먼저 말한다.
  //   행을 지우지 않는 이유는 me-logins.ts 표 머리말에: 이미 등록한 토큰(헤드리스 크론이 그걸로 돈다)의 관리 창구를 없애면 안 된다.
  const hiddenNote = (svc as any).hidden ? el('div', { class: 'cn-arrived off' },
    el('b', { text: '이 앱은 지금 외부 앱 목록에 보이지 않습니다. ' }),
    el('span', { text: '이 주소로만 들어올 수 있습니다. 등록해 둔 토큰이 있으면 여기서 바꾸거나 해제할 수 있습니다.' })) : null;

  // ── 해제 — 두 얼굴을 한 번에. 잃는 것만 말한다(#1582). ──
  const slackCut = svc.key === 'slack' ? await slackOff() : null;   // (#6709) 슬랙은 서버가 정한 범위로 끊는다 — 내 로그인이 없어도 남은 팀 연결을 끊을 수 있다
  const disconnect = async (): Promise<void> => {
    if (slackCut && slackCut.scope !== 'none') { await cutSlack(slackCut); reload(); return; }
    if (!await confirmDialog({
      title: svc.label + ' 연결을 해제할까요?', danger: true, confirmText: '연결 해제',
      message: 'AI가 이 앱을 내 계정으로 쓰지 못하게 됩니다.',
      note: cred?.otherGithubCredential
        ? '현재 연결을 지우고 AI의 직접 사용을 끕니다. 따로 저장한 깃허브 인증 정보는 남아 있습니다.'
        : '저장해 둔 로그인 정보가 지워집니다. 다시 쓰려면 처음부터 연결해야 합니다.',
    })) { reload(); return; }
    try {
      if (viaOAuth) await api('/api/ui/me/oauth/disconnect', { method: 'POST', body: JSON.stringify({ server: svc.oauth }) });
      await removeAppCredential(svc, viaToken ? cred : null);
      toast('연결을 해제했습니다'); reload();
    } catch (e: any) { toast('연결을 해제하지 못했습니다. ' + ((e && e.message) || ''), true); reload(); }
  };

  // ══ 화면 — 세 부분(#2243 3차) ═════════════════════════════════════════════════════════
  //  ① 연결 두 가지 — 내 계정으로 직접 사용 · 자료 가져오기 (종전엔 «바로 쓰기 / 모아 두기»
  //     두 패널이 같은 모양이라 차이를 배울 단서가 없었다)
  //  ② 자료함에 모아 두는 것 — 무엇을 · 얼마나 자주 · 언제부터 · 어디서 (전부 사람이 정한다)
  //  ③ 보는 사람 — 이 화면의 진짜 차이라 표 한 줄이 아니라 비교 카드
  //  왼쪽 목차는 걷었다 — 칸이 셋이라 목차가 화면보다 길었다.

  // ── 연결 ① 「내 계정으로 직접 사용」 — 켜면 계정 로그인·토큰 창, 끄면 자격 삭제. 쓰기는 이 연결의 성질이라 이 카드 안에 있다. ──
  //  (#5999 결정 4) 연결(로그인)과 «직접 사용» 을 가른다 — 종전엔 이 스위치가 곧 연결이라 끄면 로그인 정보가 지워졌다.
  //   이제 끄면 이 사람의 도구 호출만 막힌다(서버 me_connect_tools_set). 연결을 지우는 것은 «더 보기» 의 [연결 지우기] 하나다.
  //   길 목록에 없는 앱(관리자가 붙인 커넥터)은 이 스위치가 서버에 없다 — 종전대로 스위치가 연결이다.
  const canToggleTools = !!connApp && typeof (connApp as any).tools_on === 'boolean';
  //  구성원 토큰 길로 이미 이어져 있나 — 길 칸(routeParts)과 같은 잣대(lib routeLinked). 길 칸은 아래에서 그린다(수집 줄이 먼저 있어야 한다).
  const linkedNow = !!connApp && Array.isArray(connApp.routes) && routeLinked(connApp.routes.find((r) => r.kind !== 'ai'));
  const toolsOn = !canToggleTools || (connApp as any).tools_on !== false;
  const useOn = st === 'on' && toolsOn && (viaOAuth || !badToken);
  const sw = el('input', { type: 'checkbox', class: 'cn-sw', role: 'switch', 'aria-label': '내 계정으로 직접 사용' }) as HTMLInputElement;
  sw.checked = useOn;
  if (st === 'blocked') sw.disabled = true;
  const setTools = async (on: boolean): Promise<void> => {
    sw.disabled = true;
    try {
      await api('/api/ui/me/connect/tools', { method: 'POST', body: JSON.stringify({ app: svc.key, enabled: on }) });
      toast(on ? `이제 AI가 내 ${svc.label} 계정으로 직접 일합니다` : `껐습니다. AI가 내 ${svc.label} 계정을 직접 쓰지 않습니다. 연결과 자료 가져오기는 그대로입니다.`);
    } catch (e: any) { toast('AI가 계정을 직접 쓰는 설정을 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
    reload();
  };
  sw.onchange = () => {
    if (sw.checked) {
      if (st === 'on' && badToken && !viaOAuth) { sw.checked = false; registerToken(); return; }
      if (st === 'on') { void setTools(true); return; }
      //  아직 이 앱을 직접 쓸 로그인이 없다 — 스위치는 되돌리고, 외부 동의(또는 토큰 창)로 보낸 뒤 돌아오면 다시 그린다.
      sw.checked = false;
      if (account) { sw.disabled = true; void startOAuth(svc, reload); }
      else registerToken();
    } else if (canToggleTools) { void setTools(false); }
    else { sw.checked = true; void disconnect(); }
  };
  //  #4211 — Outlook 은 어느 계정(회사/개인)으로 붙었는지가 곧 «누구 메일인지»다. 서버가 connectors[].account 로 준다.
  const acct = connectionOnly && oc?.account?.email
    ? ` · ${oc.account.email}${oc.account.type === 'work' ? '(회사 계정)' : oc.account.type === 'personal' ? '(개인 계정)' : ''}` : '';
  const howNow = viaOAuth ? '계정 로그인으로 연결했습니다' + acct : badToken === 'rejected' ? `${svc.label}에서 이 토큰을 받지 않습니다.` : badToken ? '토큰을 저장했지만 아직 확인하지 못했습니다.' : viaToken ? '토큰으로 연결했습니다' : '';
  const usedAt = badToken ? '' : viaToken && cred?.last_used_at ? `· ${relTime(cred.last_used_at)}에 마지막으로 썼습니다`
    : viaToken && cred?.updated_at ? `· ${relTime(cred.updated_at)}에 연결했습니다` : '';
  const readDetail = useOn
    ? `내가 요청할 때 AI가 내 ${svc.label} 계정으로 들어가 ${nounObj}**내 계정 권한 그대로** 다룹니다. 라이블리에는 남지 않습니다.`
    : st === 'on' && badToken && !viaOAuth
      ? (badToken === 'rejected' ? '토큰을 다시 넣으면 AI가 쓸 수 있습니다.' : '확인이 끝나면 AI가 쓸 수 있습니다.')
    : st === 'on'
      ? `껐습니다. AI가 라이블리를 거쳐 내 ${svc.label} 계정을 쓰지 않습니다. 연결과 자료 가져오기는 그대로입니다.`
    : st === 'blocked'
      ? String((svc as any).soon || '라이블리가 이 앱을 준비하고 있습니다. 준비가 끝나면 여기서 바로 켤 수 있습니다.')
      : account ? `켜고 ${svc.label} 화면에서 [허용]을 누르면 끝납니다.` : '켜면 토큰을 입력하는 창이 열립니다.';
  const readActs = el('div', { class: 'cn-act-row' });
  if (st === 'on' && (howNow || usedAt)) readActs.appendChild(el('span', { class: 'cn-act-note', style: 'flex:1 1 100%', text: howNow + usedAt }));
  if (st === 'on') {
    if (viaOAuth) readActs.appendChild(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '다시 연결', onclick: () => void startOAuth(svc, reload) }));
    if (viaToken) readActs.appendChild(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '토큰 교체', onclick: () => openToken(svc, reload) }));
    if (svc.key === 'slack') readActs.appendChild(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '대화별 허용 정하기', onclick: () => overlay('Slack 대화별 허용', slackChannelPolicyCard()) }));
    if (svc.key === 'github' && (cred as any)?.meta?.github_installation_id) readActs.appendChild(el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button', text: '연결 계정 변경', onclick: () => void startOAuth(svc, reload) }));
  } else if ((svc.key === 'outlook' || svc.key === 'onedrive') && st === 'off') {
    //  #4211 — 연결 **전에** 관리자 링크를 곁에 둔다. 회사 계정은 Microsoft 화면에서 막히고 이 화면으로 안 돌아오는 일이 많다.
    readActs.appendChild(el('div', { style: 'flex:1 1 100%' }, outlookAdminConsentBox(null, { app: svc.key })));
  } else if (spec && (spec.help || spec.docUrl) && !account) {
    readActs.appendChild(el('span', { class: 'h', style: 'margin-left:0', say: String(spec.help || '') }));
    if (spec.docUrl) readActs.appendChild(el('a', { class: 'btn btn-ghost btn-sm', href: spec.docUrl, target: '_blank', rel: 'noopener noreferrer', glyph: '발급 페이지 열기 ↗' }));
  }
  //  #4970 — 깃허브·깃랩은 개인 토큰 칸이 **늘** 있어야 한다. 깃랩은 계정 로그인 토큰으로는 자료를 못 읽고(수집은 read_api 개인 토큰),
  //   앱을 아직 등록하지 않은 셀프호스트의 깃허브는 계정 연결 길이 막혀 있다. 처음 설정의 토큰 단계가 없어진 뒤로는 이 자리가 웹의 유일한 입력칸이다.
  //   스위치는 계정 길(account)로 가므로, 토큰 길은 옆의 버튼으로 연다(svcTokenForm — 호스트·헤더 형식은 CRED_KINDS 가 정한다).
  //   (#5999) 길 목록이 있는 앱은 서버가 길 하나를 정한다 — 토큰 길이면 위 «연결» 칸이 토큰을 받는다. 여기서 두 번째 길을 내밀지 않는다.
  if (!canToggleTools && PAT_ALWAYS.has(svc.key) && svc.token && !viaToken) {
    readActs.appendChild(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '개인 토큰으로 연결', onclick: registerToken }));
  }
  //  쓰기 상자가 이 카드 «안»에 들어간다 — 연결은 하나인데 쓰기를 옆줄로 세우면 연결이 둘로 보인다(원준 2026-08-30).
  const writeBox = el('div');
  //  딸린 것(쓰기 허용 · 다시 연결 · 토큰 교체)은 접어 둔다 — 줄에는 켜고 끄는 것 하나만 보인다. 켜져 있을 때만 편다.
  //   꺼 두었으면 딸린 것도 보이지 않는다. 길 목록에 없는 앱(스위치가 곧 연결)은 종전대로 연결 단추를 보인다.
  const useMore = useOn
    ? el('details', { class: 'cn-rt-more' }, el('summary', { text: '쓰기 허용 · 연결 관리' }), el('div', { class: 'cn-act-more' }, writeBox, readActs))
    : !canToggleTools && readActs.childNodes.length ? el('div', { class: 'cn-act-more' }, readActs) : undefined;
  //  (#5999 결정 4) 아직 연결 전이면 이 줄에 스위치를 두지 않는다 — 연결은 위 «연결» 한 곳에서 한다(같은 연결을 두 군데서 시작하지 않는다).
  //   연결은 됐는데 직접 사용에 허용이 한 번 더 필요한 앱(리니어 · 노션 — 도구가 그 서비스의 다른 문으로 들어간다)은 스위치가 그 허용을 연다.
  const useSwitch = st === 'blocked' ? undefined : (!canToggleTools || st === 'on' || linkedNow) ? sw : undefined;
  const readRow = actRow({
    kind: 'use', verb: '내 계정으로 직접 사용',
    detail: uiText(useSwitch || st === 'blocked' ? readDetail : `연결하면 AI가 내 ${svc.label} 계정으로 ${nounObj}직접 다룰 수 있습니다.`),
    on: useOn, sw: useSwitch,
    pill: useOn ? { text: '나만 봅니다', cls: 'cn-pill-me', ic: 'usr' }
      : { text: st === 'blocked' ? '준비 중' : st === 'on' ? '꺼 둠' : useSwitch ? '아직 꺼짐' : '연결 전', cls: 'cn-pill-off' },
    ...(useMore ? { sub: useMore } : {}),
  });

  // ── 쓰기 — 이 연결의 «되돌릴 수 없는 부분». 세 번째 연결이 아니라 ① 안의 상자다. ──
  const paintWrite = async (): Promise<void> => {
    let tools: { tools: Array<{ name: string; title: string; write: boolean; enabled: boolean }> } | null = null;
    try { tools = await api(`/api/ui/org/${encodeURIComponent(svc.key)}/tools`); } catch (_) { tools = null; }
    const all = tools?.tools ?? [];
    const writes = all.filter((t) => t.write);
    const reads = all.filter((t) => !t.write);
    if (!writes.length) {
      //  쓰기 도구가 아예 없는 앱(GitLab·Figma·ClickUp) — 칸을 지우지 않고 사실을 말한다.
      writeBox.replaceChildren(el('span', { class: 'cn-act-note',
        text: `${svc.label}에는 쓰기 도구가 없습니다. AI는 읽기만 하고 ${svc.label}에 기록을 남기지 않습니다.` }));
      return;
    }
    const off = writes.every((t) => !t.enabled);
    const btn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: off ? '쓰기 켜기' : '쓰기 끄기' }) as HTMLButtonElement;
    btn.disabled = !isAdmin;
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await api(`/api/ui/org/${encodeURIComponent(svc.key)}/tools/write`, { method: 'POST', body: JSON.stringify({ enabled: off }) });
        toast(off ? '쓰기를 켰습니다' : `쓰기를 껐습니다. AI가 ${svc.label}에 아무것도 남기지 않습니다`);
      } catch (e: any) { toast('쓰기 설정을 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); btn.disabled = false; return; }
      await paintWrite();
    };
    writeBox.replaceChildren(el('div', { class: 'cn-write' + (off ? ' off' : '') },
      el('div', { class: 'cn-write-t' }, icon('pen'),
        el('span', { text: off ? `쓰기가 꺼져 있습니다. AI가 ${svc.label}에 아무것도 남기지 않습니다` : `내 이름으로 ${svc.label}에 남습니다` })),
      el('span', { class: 'cn-write-m' }, ...uiText(off
        ? `켜면 AI가 **내 ${svc.label} 계정**으로 ${writes.map((t) => t.title).join(' · ')}.`
        : `AI가 **내 ${svc.label} 계정**으로 ${writes.map((t) => t.title).join(' · ')}. 받는 사람에게는 내가 한 것으로 보입니다. 되돌리려면 ${svc.label}에서 직접 지워야 합니다.`)),
      el('div', { class: 'cn-write-ft' },
        el('span', { class: 'cn-write-n', text: `읽기 ${reads.length} · 쓰기 ${writes.length}` }),
        ...(off ? [] : [el('span', { class: 'cn-write-ok' }, icon('check'), el('span', { text: '쓰기 전에 내 컴퓨터에서 한 번 확인을 받습니다' }))]),
        btn),
      ...(isAdmin ? [el('span', { class: 'cn-write-m', style: 'margin-top:7px; opacity:.8',
        text: '쓰기를 켜고 끄면 워크스페이스 전체에 적용됩니다. 사람마다 따로 끌 수는 없습니다.' })] : [])));
  };
  if (useOn) void paintWrite();   // 꺼져 있으면 쓰기 칸을 그리지 않는다(조회도 하지 않는다)

  // ── 연결 ② 「자료 가져오기」 줄 + 섹션 ② 설정 — 앱별 어댑터. 없는 앱도 칸을 비우지 않는다. ──
  const distillHost = el('div');
  // 처음 그릴 때와 수집 범위가 바뀔 때 모두 다시 읽는다. 구글은 한 서비스만 추가해도 전체 스위치는 그대로다.
  let version = 0;
  const refreshDistill = (): void => {
    const current = ++version;
    void paintDistillRow(distillHost, svc.key, svc.label, isAdmin, () => current === version);
  };
  let collectionEnabled: boolean | undefined;
  const onCollect: CollectState = (_, enabled) => {
    const changed = collectionEnabled !== undefined && collectionEnabled !== enabled;
    collectionEnabled = enabled;
    if (changed) {
      opts.onChange?.();
      if (opts.focusCollection && host.isConnected) {
        void renderConnectApp(host, key, opts);
        return;
      }
      if (!enabled && svc.key === 'github' && host.isConnected) toCollect();
    }
    refreshDistill();
  };
  refreshDistill();
  const unit = COLLECT_UNIT[svc.key];
  const collectDenied = (note: string): CollectFace => quietCollectFace('권한 필요', `수집 권한이 있는 구성원이 켤 수 있습니다. ${note}`, onCollect);
  let collect: CollectFace;
  //  ⚠ 자료 가져오기를 «직접 사용» 축에 매달지 않는다 — 근거가 달라 어긋난다(#2202 실측: 수집기가 돌고 있는데 화면은 «꺼짐»).
  if (svc.key === 'slack') collect = !canCollect ? collectDenied('켜면 공개 채널이 함께 보는 자료함으로 들어옵니다.')
    : slackTeamCollectCard(onCollect);
  else if (svc.key === 'notion') collect = canCollect ? notionTeamCollectCard(onCollect)
    : collectDenied('켜면 노션에서 고른 페이지가 함께 보는 자료함으로 들어옵니다.');
  else if (svc.key === 'google') collect = canCollect ? googleTeamCollectCard(onCollect)
    : collectDenied('켜면 Drive 문서가 함께 보는 자료함으로 들어옵니다.');
  else if (svc.key === 'outlook') collect = canCollect ? memberTokenCollectCard(svc.key, onCollect)
    : collectDenied('켜면 내 메일이 함께 보는 자료함으로 들어옵니다.');
  else if (isAiOnlyApp(svc.key)) collect = canCollect ? memberTokenCollectCard(svc.key, onCollect)
    : collectDenied('켜면 내 파일의 글이 자료함으로 들어옵니다. 새로 모으는 파일은 나만 봅니다.');
  else if (svc.key === 'linear') collect = canCollect ? memberTokenCollectCard(svc.key, onCollect)
    : collectDenied('켜면 이슈·댓글·문서가 함께 보는 자료함으로 들어옵니다.');
  else if (svc.key === 'gitlab') collect = !canCollect ? collectDenied('켜면 고른 프로젝트의 이슈·MR 대화가 함께 보는 자료함으로 들어옵니다.')
    : !(cred && cred.has_secret) ? quietCollectFace('꺼짐', 'GitLab은 개인 액세스 토큰(read_api)으로 자료를 읽습니다. 위 [연결]에서 토큰을 입력하면 여기서 켤 수 있습니다.', onCollect)
    : memberTokenCollectCard(svc.key, onCollect);
  else if (svc.key === 'figma' || svc.key === 'clickup' || svc.key === 'github') collect = !canCollect ? collectDenied(`켜면 ${svc.label}의 ${unit}${eulReul(unit) === '을' ? '이' : '가'} 함께 보는 자료함으로 들어옵니다.`)
    : st !== 'on' ? quietCollectFace('꺼짐', svc.key === 'github' ? '위 [연결]을 먼저 하면 여기서 켤 수 있습니다. 연결할 때 고른 저장소의 자료를 가져옵니다.' : '위 [연결]에서 토큰을 입력하면 여기서 켤 수 있습니다. 내 토큰으로 자료를 읽습니다.', onCollect)
    : memberTokenCollectCard(svc.key, onCollect);
  //  Zotero — 수집기가 사람마다 하나다(내 라이브러리). 켤 수 있는 사람은 다른 토큰 앱과 같다(서버 org_zotero_collect_set 의 scope).
  else if (svc.key === 'zotero') collect = !canCollect ? collectDenied('켜면 내 라이브러리의 논문과 주석·노트가 자료함으로 들어옵니다.')
    : st !== 'on'
    ? quietCollectFace('꺼짐', '위 [연결]에서 API 키를 입력하면 여기서 켤 수 있습니다. 내 키로 내 라이브러리를 읽습니다.', onCollect)
    : memberTokenCollectCard(svc.key, onCollect);
  else collect = quietCollectFace('아직 없습니다',
    `${svc.label}에는 아직 자료 가져오기가 없습니다. 아래 [내 계정으로 직접 사용]을 켜면 AI가 필요할 때마다 ${nounObj}읽습니다.`, onCollect);

  // ── ③ 보는 사람 ──
  const whos = el('div', { class: 'cn-whos' },
    el('div', { class: 'cn-who' },
      el('div', { class: 'cn-who-t' }, icon('usr'), el('span', { text: '내 계정으로 직접 사용 (나만)' })),
      el('span', { class: 'cn-who-s', text: `내 ${svc.label} 계정으로 바로 읽고, 읽은 내용은 라이블리에 저장하지 않습니다. 그래서 다른 사람은 볼 수 없습니다.` })),
    el('div', { class: 'cn-who team' },
      el('div', { class: 'cn-who-t' }, icon('team'), el('span', { text: '가져온 자료 (워크스페이스 구성원이 함께 사용)' })),
      el('span', { class: 'cn-who-s', text: '자료함에 저장된 자료는 이 워크스페이스 구성원의 AI가 함께 찾아봅니다. 가져올 자료는 위에서 고르세요.' })));

  // ── 내보내기(#2556) — 이 앱 **으로** 우리 것을 보내는 자리 ──
  //  종전엔 관리탭 [데이터 연결]에 «위키 아웃바운드»·«프로젝트 아웃바운드»라는 별개 화면으로 있었다. 그런데 그 둘은
  //  각각 «노션 이야기»·«클릭업 이야기»다 — 같은 앱을 두 화면에서 설명하면 노션을 보러 온 사람이 자기 노션 설정의
  //  절반을 못 찾는다. 그래서 그 앱 상세의 칸 하나로 들어왔다. 앞의 두 연결과 **반대 방향**이고, 켜고 끄는 것이
  //  워크스페이스 전체에 걸리는 설정이라 구성원 권한(memory)에서 보인다(2026-09-12 — 종전 admin 전용).
  const outbound = isAdmin && (svc.key === 'notion' || svc.key === 'clickup') ? el('div', {}) : null;
  if (outbound) {
    outbound.replaceChildren(skeleton('내보내기 설정을 불러오는 중'));
    void adminData().then((data) => {
      markEmbedded(outbound);
      if (svc.key === 'notion') void feedTargetsEditor(outbound, data); else void projectOutboundEditor(outbound, data);
    }).catch((e) => outbound.replaceChildren(errorNote(e, '내보내기 설정을 불러오지 못했습니다')));
  }

  // ── 슬랙에서 앱 부르기(#1782 슬랙 다리 → 공통 다리의 slack_socket) — 관리자에게만. 다리마다 연결 상태 한 줄(만들고 고치는 것은 도구 org_bridge_set). ──
  const bridgeBox = isAdmin && svc.key === 'slack' ? el('div', {}) : null;
  if (bridgeBox) void paintSlackBridges(bridgeBox);

  // ── 연결 지우기 — 잃는 것만 말한다(#1582) ──
  const cutNote = st !== 'on' && slackCut ? slackOffNote(slackCut) : null;
  const gone = cutNote ? el('div', { class: 'cn-gone' }, icon('x'), el('span', { class: 'm', text: cutNote })) : st === 'on' || (slackCut && slackCut.scope !== 'none') ? el('div', { class: 'cn-gone' }, icon('x'),
    el('span', { class: 'm', text: slackCut && slackCut.scope !== 'none' ? slackOffDetail(slackCut) : '연결을 지우면 직접 사용도 자료 가져오기도 함께 멈추고, 이미 가져온 자료는 자료함에 남습니다.' }),
    el('button', { class: 'btn btn-ghost btn-sm cn-dz-btn', type: 'button', text: svc.label + ' 연결 지우기', onclick: () => void disconnect() })) : null;

  //  ★ #4970 — 맨 위 «연결하는 길»: 이 앱을 잇는 길을 권하는 순서대로(서버 org_connect_status). 권하는 길이 지금 할 일 하나를 먼저 보인다.
  //   라이블리 앱 길의 [연결]은 그 자리에서 시작할 수 있는 앱(슬랙·깃허브 — 계정 허용 한 번)만 바로 열고, 나머지(노션 페이지 고르기 ·
  //   구글 서비스 고르기 · 리니어·아웃룩 켜기)는 그 앱만의 단추가 있는 아래 «자료 가져오기» 칸으로 보낸다(같은 연결을 두 벌로 만들지 않는다).
  const toCollect = (): void => {
    const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!collect.quiet) scopeBox.open = true;
    collectSection.focus({ preventScroll: true });
    collectSection.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
    collect.row.classList.add('cn-flash');
    setTimeout(() => collect.row.classList.remove('cn-flash'), 1800);
  };
  //  연결 상태를 못 읽었어도 길 칸은 선다(다시 불러오기 단추) — 아래 칸들이 «위 «연결» 을 봐 주세요» 라고 가리키는 자리가 늘 있게.
  //  (#5999 결정 4) [연결]은 어느 앱에서나 그 자리에서 시작한다 — 슬랙·깃허브는 계정 허용으로 바로, 나머지 라이블리 앱(노션 페이지 고르기 ·
  //   구글 · 리니어 · 아웃룩)은 «자료 가져오기» 스위치가 곧 그 앱의 연결 시작이라 그 스위치를 대신 누른다(연결을 두 벌로 만들지 않는다).
  const collectSwitch = (): HTMLInputElement | null => collect.row.querySelector('input[type="checkbox"]:not([disabled])');
  const startAppConnect: (() => void) | null = (connectionOnly && ms?.app_ready) || (account && (svc.key === 'slack' || svc.key === 'github'))
    ? () => { void startOAuth(svc, reload); }
    : () => { const c = collectSwitch(); if (c && !c.checked) c.click(); else toCollect(); };
  const parts = connApp ? routeParts(connApp, {
    startAppConnect, toCollect, openToken: svc.token ? registerToken : null, recheckToken: svc.token ? recheckToken : null, reload, canManage: isAdmin,
    aiConnect: !connectionOnly && opts.ai ? () => opts.ai!.connect() : null,
    aiVia: opts.aiVia ?? null,   // (#5999) ChatGPT 길의 [ChatGPT 로 연결] — 이미 이어진 앱의 상세에도 온다(opts.ai 와 따로)
    loginFirst: opts.loginFirst ?? null,
  }) : null;
  //  모을 범위 — 줄 아래에 접어 둔다. 범위를 정해야 시작하는 상태면 펴 둔다.
  const needScope = !!connApp && rowView(connApp).collectionOff === true;
  const scopeBox = el('details', { class: 'cn-rt-more', id: 'cn-collect-sect', ...(needScope ? { open: 'open' } : {}) },
    el('summary', { text: '무엇을 · 얼마나 자주 가져올지' }), collect.box) as HTMLDetailsElement;
  if (collect.quiet) scopeBox.hidden = true;   // 지금 켤 수 없는 줄 — 빈 범위 칸을 펴 보이지 않는다
  const collectSection = el('section', { class: 'cn-sect', id: 'cn-tool', tabindex: '-1', 'aria-label': '수집 설정' },
    sectHead(parts?.connect ? '2' : '1', needScope ? '수집 설정' : '켜고 끄기',
      needScope && !collect.quiet ? '가져올 범위를 확인한 뒤 수집을 켜세요.' : ''),
    ...(codeApp && viaToken ? [el('div', { class: 'rc-entry' },
      el('div', {}, el('strong', { text: '저장소' }), el('p', { class: 'rc-note', text: '자료를 가져올 곳과 코드 작업에 쓸 곳을 따로 고를 수 있습니다.' })),
      el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: '저장소 선택', onclick: pickRepos }))] : []),
    el('div', { class: 'cn-actlist' }, collect.row, scopeBox, distillHost, readRow)) as HTMLElement;
  const moreKids: HTMLElement[] = [];
  if (!connectionOnly && parts?.claude) moreKids.push(el('div', { class: 'cn-more-part' }, el('b', { class: 'cn-more-h', text: '내 Claude 계정으로 모으기' }), parts.claude.node));
  //  (#5999) ChatGPT 길 — 모으는 길이 열린 앱(지메일 · 슬랙)만 «모으기» 라 하고, 나머지는 «연결하기» 다(칸 안의 «준비 중» 한 줄이 말한다).
  if (!connectionOnly && parts?.chatgpt) {
    const gptRoute = connApp?.routes?.find((r) => isChatgptRoute(r) && routeCollects(r));
    moreKids.push(el('div', { class: 'cn-more-part', id: 'cn-chatgpt' },
      el('b', { class: 'cn-more-h', text: gptRoute ? `내 ChatGPT 계정으로 ${chatgptWhat(gptRoute, svc.label)} 모으기` : '내 ChatGPT 계정에 연결하기' }), parts.chatgpt.node));
  }
  moreKids.push(el('div', { class: 'cn-more-part' }, el('b', { class: 'cn-more-h', text: '누가 보나요' }), whos));
  if (outbound) moreKids.push(el('div', { class: 'cn-more-part', id: 'cn-out' }, el('b', { class: 'cn-more-h', text: svc.key === 'notion' ? '우리 지식을 노션으로 내보내기' : '우리 프로젝트를 ClickUp으로 내보내기' }), outbound));
  if (bridgeBox) moreKids.push(el('div', { class: 'cn-more-part', id: 'cn-bridge' }, el('b', { class: 'cn-more-h', text: '슬랙에서 앱 부르기' }), bridgeBox));
  if (parts?.admin) moreKids.push(parts.admin);
  if (gone) moreKids.push(gone);
  const more = el('details', { class: 'cn-rt-more cn-more', id: 'cn-who' }, el('summary', { text: '더 보기' }), ...moreKids) as HTMLDetailsElement;
  //  접힌 칸은 펼 때 불러온다 — Claude 길의 구성원·모으는 곳 조회를 아무도 안 보는 칸 때문에 매번 부르지 않게.
  let moreLoaded = false;
  more.addEventListener('toggle', () => {
    if (!more.open || moreLoaded) return;
    moreLoaded = true;
    parts?.claude?.load?.();
    parts?.chatgpt?.load?.();
  });
  //  (#5999) 내가 꺼 둔 길이 있으면 «더 보기» 를 펴 둔다 — 그 사실과 [다시 켜기] 가 접힌 칸 안에 숨으면, 끈 사람이 왜 안 모이는지 찾지 못한다.
  if (connApp && Array.isArray(connApp.routes) && connApp.routes.some((r) => memberOffRoute(r))) more.open = true;

  //  (#6539) 깃허브 · 깃랩 상세에는 그 곳에 등록된 저장소와 git 인증을 둔다 — 종전엔 모든 저장소가 «다른 Git 저장소» 상세에 있었다.
  const repoSects = codeApp ? codeRepoSects(codeApp) : null;
  if (codeApp === 'github' && viaToken && host.isConnected) {
    const here = new URL(location.href);
    if (here.searchParams.get('github') === 'ok') {
      here.searchParams.delete('github');
      history.replaceState(history.state, '', here.href);
      pickRepos();
    }
  }
  host.replaceChildren(el('div', { class: 'v2-wide v2-connect-app' },
    backLink(),
    ...(hiddenNote ? [hiddenNote] : []),
    ...(arrived ? [arrived] : []),
    el('div', { class: 'cn-head' }, svcTile(svc.key, svc.label, st === 'on'),
      el('div', { class: 'cn-head-tt' }, el('h1', { class: 'v2-title', text: svc.label }),
        el('p', { class: 'v2-desc', style: 'margin-top:4px', say: String((svc as any).blurb || '') }))),
    //  ══ (#5999 결정 4) 화면은 둘이다 — ① 연결(한 번) ② 켜고 끄기. 나머지는 «더 보기» 에 접는다 ══
    //   종전엔 «연결하는 길» · «연결 두 가지» · «가져올 자료 정하기» · «보는 사람» 넷이 늘 펼쳐져, 처음 온 사람이 무엇부터 할지 찾아야 했다.
    ...(parts?.connect ? [el('section', { class: 'cn-sect cn-rt', id: 'cn-routes' }, sectHead('1', '연결', '한 번만 하면 됩니다'), parts.connect)] : []),
    ...(connectionOnly && parts?.claude ? [el('section', { class: 'cn-sect cn-rt' },
      el('h2', { class: 'cn-more-h', text: 'AI 계정으로 연결' }),
      el('p', { class: 'cn-help', text: aiCollectWord(ms) ?? 'AI 계정에 연결해도 자동 수집은 시작되지 않습니다.' }),
      parts.claude.node, parts.chatgpt?.node ?? null)] : []),
    collectSection,
    ...(repoSects ? repoSects.nodes : []),
    more));
  if (repoSects) void repoSects.load();
  if (connectionOnly) parts?.claude?.load?.();   // 이 칸은 «더 보기» 에 접혀 있지 않다
  if (opts.focusCollection && !collect.quiet && host.isConnected) toCollect();
}

// 서버 importDraft와 같은 키다. 구글은 서비스마다 독립이고 이슈 앱 세 곳은 규칙 하나를 쓴다.
type AppDistiller = { key: string; verb?: string; note?: string };
const issueRules = [{ key: 'issue-threads', note: '깃허브 · 깃랩 · 리니어가 함께 쓰는 규칙입니다.' }];
const APP_DISTILLER: Readonly<Record<string, AppDistiller[]>> = {
  github: issueRules, gitlab: issueRules, linear: issueRules,
  figma: [{ key: 'figma-comments' }], zotero: [{ key: 'zotero-papers' }],
  slack: [{ key: 'slack-threads' }], outlook: [{ key: 'outlook-threads' }], onedrive: [{ key: 'onedrive-documents' }], dropbox: [{ key: 'dropbox-documents' }],
  notion: [{ key: 'notion-documents', note: 'AI로 모은 노션 자료만 정리합니다. 직접 연결한 페이지는 바로 지식에 들어갑니다.' }],
  google: [{ key: 'gmail-threads', verb: '지메일을 지식으로 정리' },
    { key: 'gdrive-documents', verb: '드라이브 문서를 지식으로 정리' }, { key: 'gcalendar-events', verb: '캘린더 일정을 지식으로 정리' }],
};

async function paintDistillRow(host: HTMLElement, app: string, label: string, canManage: boolean, current: () => boolean): Promise<void> {
  const specs = APP_DISTILLER[app];
  if (!specs) return;
  let rules, appOff = false;
  try { const r = await api('/api/ui/org/distillers'); rules = r.distillers; appOff = r.app_off === true; } catch { return; }
  if (!current() || !Array.isArray(rules)) return;
  const rows: HTMLElement[] = [];
  for (const spec of specs) {
    const d = rules.find(x => x?.key === spec.key);
    if (!d) continue;
    const on = d.enabled === true;
    const verb = spec.verb ?? '지식으로 정리';
    const sw = el('input', { type: 'checkbox', class: 'cn-sw', role: 'switch', 'aria-label': verb }) as HTMLInputElement;
    sw.checked = on;
    sw.disabled = !canManage;
    sw.onchange = async () => {
      sw.disabled = true;
      try {
        const result = await api('/api/ui/org/distillers', { method: 'POST', body: JSON.stringify({ key: spec.key, enabled: sw.checked }) });
        if (sw.checked && appOff) toast('규칙을 켰습니다. 증류 앱이 꺼져 있습니다. 증류 앱을 켜면 정리를 시작합니다.');
        else if (sw.checked && result?.job_plan?.uncovered) toast('규칙을 켰지만 실행 예약이 없습니다. [수집 · 증류]에서 예약을 확인해 주세요.');
        else toast(sw.checked ? '워크스페이스의 정리 규칙을 켰습니다' : '이 정리 규칙만 껐습니다. 자료는 계속 가져옵니다.');
      } catch (e: any) { sw.checked = on; toast('규칙을 켜거나 끄지 못했습니다. ' + (e?.message || ''), true); }
      sw.disabled = !canManage;
      await paintDistillRow(host, app, label, canManage, current);
    };
    rows.push(actRow({
      kind: 'collect', verb,
      detail: uiText((spec.note ? spec.note + ' ' : (spec.verb ? '' : label + '에서 가져온 자료에 적용합니다. ')) +
        '워크스페이스 전체에 적용되는 규칙입니다.' + (on && appOff ? ' 증류 앱이 꺼져 있어 지금은 정리하지 않습니다.' : '') + (canManage ? '' : ' 관리 권한이 있어야 바꿀 수 있습니다.')),
      on, sw,
      pill: on && appOff ? { text: '앱 꺼짐', cls: 'cn-pill-off' } : on ? { text: '켜짐', cls: 'cn-pill-team', ic: 'team' } : { text: '꺼짐', cls: 'cn-pill-off' },
    }));
  }
  host.replaceChildren(...rows);
}

// ── 자료 가져오기(#1881) — 슬랙 수집을 토글 하나로. 상태·토글·비공개 채널 안내를 한 카드에. ──
/**
 * 슬랙 다리 상태(공통 다리 중 받는 방식이 slack_socket 인 것) — 다리마다 «무엇을 어디로 넘기나 · 지금 붙어 있나 · 받고 넘기고 거른 수 · 마지막 오류» 한 줄.
 *  만들고 고치는 칸은 두지 않는다(금고 칸 참조 · 채널 id 를 고르는 일이라 AI 에게 맡긴다 — 도구 org_bridge_set · 순서는 org_bridges 의 setup.slack_socket).
 */
async function paintSlackBridges(box: HTMLElement): Promise<void> {
  box.replaceChildren(skeleton('슬랙 다리를 불러오는 중'));
  let r: any;
  try { r = await api('/api/ui/org/bridges'); }
  catch (e) { box.replaceChildren(errorNote(e, '슬랙 다리를 불러오지 못했습니다')); return; }
  const list: any[] = (Array.isArray(r?.bridges) ? r.bridges : []).filter((b: any) => b.transport === 'slack_socket');
  if (!list.length) {
    box.replaceChildren(el('span', { class: 'cn-act-note',
      text: '아직 봇 연결이 없습니다. 봇 연결을 만들면 고른 채널의 글, 봇 태그, 버튼을 앱이 받아 같은 스레드에 답합니다. AI에게 "슬랙 봇 연결 만들어 줘"라고 하면 순서대로 안내합니다.' }));
    return;
  }
  box.replaceChildren(...list.map((b) => {
    const st = b.status || {};
    if (!b.app_id && (b.events || []).join() === 'link_shared') return linkCardRow(b, () => void paintSlackBridges(box));
    const now = !b.enabled ? '꺼져 있습니다' : st.connected ? '슬랙에 연결됨' : st.state === 'error' ? '연결하지 못했습니다' : st.state === 'waiting' ? '연결이 끊겨 다시 연결하는 중입니다' : '연결하는 중입니다';
    const last = st.last_event_at ? ` 마지막 이벤트는 ${relTime(st.last_event_at)}에 받았습니다.` : '';
    const counts = `받은 것 ${st.received ?? 0} · 넘긴 것 ${st.forwarded ?? 0} · 거른 것 ${st.filtered ?? 0}${st.failed ? ` · 넘기지 못한 것 ${st.failed}` : ''}`;
    const where = Array.isArray(b.places) && b.places.length ? `채널 ${b.places.length}곳` : '봇이 들어간 모든 채널';
    return el('div', { class: 'cn-act-row' },
      el('span', { class: 'cn-act-note', style: 'flex:1 1 100%',
        text: `${b.id}: ${where}의 ${(b.events || []).join(' · ')}를 ${(b.agent_routes || []).length ? `에이전트 경로 ${(b.agent_routes || []).length}개(${[...new Set((b.agent_routes || []).map((x: { agent_key?: string }) => x.agent_key))].join(' · ')})${b.agent_only ? '로만' : '와'} ` : ''}${b.agent_only ? '' : `앱 ${b.app_id}(${b.route})로 `}넘깁니다. 지금 ${now}.${last}` }),
      el('span', { class: 'cn-act-note', style: 'flex:1 1 100%; opacity:.8', text: counts }),
      ...(st.last_error ? [el('span', { class: 'cn-act-note', style: 'flex:1 1 100%', text: `마지막 오류: ${st.last_error}` })] : []));
  }));
}

/** 라이블리 링크에 카드만 다는 다리 — 넘기는 곳이 없어 다른 다리와 말이 다르고, 고를 것이 «켜기 · 끄기» 하나라 여기서 바꾼다. */
function linkCardRow(b: any, repaint: () => void): HTMLElement {
  const st = b.status || {};
  const now = !b.enabled ? '꺼져 있습니다' : st.connected ? '링크에 미리보기를 붙이고 있습니다' : st.state === 'error' ? '슬랙에 연결하지 못했습니다' : '슬랙에 연결하는 중입니다';
  const where = Array.isArray(b.places) && b.places.length ? `고른 채널 ${b.places.length}곳에서` : '모든 채널에서(다른 회사와 함께 쓰는 채널은 빼고)';
  const sw = el('input', { type: 'checkbox', class: 'cn-sw', role: 'switch', 'aria-label': '링크 미리보기 카드' }) as HTMLInputElement;
  sw.checked = !!b.enabled;
  sw.onchange = async () => {
    sw.disabled = true;
    try {
      await api('/api/ui/org/bridge', { method: 'POST', body: JSON.stringify({ id: b.id, enabled: sw.checked }) });
      toast(sw.checked ? '링크 미리보기를 켰습니다' : '링크 미리보기를 껐습니다. 이미 보낸 미리보기는 남습니다');
    } catch (e: any) { toast('링크 미리보기 설정을 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
    repaint();
  };
  return el('div', { class: 'cn-act-row' },
    el('label', { class: 'cn-toggle' }, sw, el('span', { text: ' 링크 미리보기 카드' })),
    el('span', { class: 'cn-act-note', style: 'flex:1 1 100%',
      text: `슬랙에 올린 라이블리 링크에 제목과 첫 문단을 보여 줍니다. ${where} 모두에게 공개된 것만 보여 줍니다. 그 채널의 슬랙 게스트와 라이블리에 가입하지 않은 사람도 볼 수 있습니다. 지금 ${now}.` }),
    el('span', { class: 'cn-act-note', style: 'flex:1 1 100%; opacity:.8', text: `카드를 단 글 ${st.forwarded ?? 0} · 달지 않은 글 ${st.filtered ?? 0}` }),
    ...(st.last_error ? [el('span', { class: 'cn-act-note', style: 'flex:1 1 100%', text: `마지막 오류: ${st.last_error}` })] : []));
}

function slackTeamCollectCard(onState: CollectState): CollectFace {
  const panel = collectFace(onState, true, 'slack');
  const body = panel.body;
  const paint = async (): Promise<void> => {
    let s: any;
    try { s = await api('/api/ui/org/slack/collect'); }
    catch (e) { body.replaceChildren(errorNote(e, '수집 상태를 불러오지 못했습니다')); return; }
    const chk = el('input', { type: 'checkbox' }) as HTMLInputElement;
    chk.checked = !!(s.search && s.search.enabled);
    //  아직 아무도 안 켰고 내 Slack 연결도 없다 → 켤 수 없다고 카드가 직접 말한다(빈 스위치를 켜 봐야 서버가 거절한다).
    const noCred = !chk.checked && s.me_connected === false;
    if (noCred) chk.disabled = true;
    const notes: string[] = [];
    if (noCred) {
      notes.push('위 [연결]을 먼저 해 주세요. 내 Slack 연결로 공개 채널을 읽습니다.');
    } else if (s.search && s.search.enabled) {
      const last = s.last_run?.finished_at || s.last_run?.started_at;
      notes.push(`**${everyLabel(s.sync_interval_sec)}마다** 저절로 미리 읽어 자료함에 둡니다.`
        + (last ? ` ${relTime(last)}에 마지막으로 읽었습니다.` : ' 첫 수집을 기다리는 중입니다.')
        + (s.search.member ? ` ${s.search.member} 님의 연결로 가져오고 있습니다.` : '')
        + (s.search.member_connected === false ? ' 그 연결이 끊겼습니다. 껐다 켜면 내 연결로 바뀝니다.' : ''));
    } else {
      notes.push('켜면 내 Slack 연결로 공개 채널을 읽어 옵니다. 팀원 모두의 AI가 그 자료를 찾아볼 수 있습니다.');
    }
    if (!noCred) notes.push(s.bot && s.bot.available
      ? (s.bot.enabled ? '비공개 채널도 가져오려면 그 채널에서 `/invite @Lively`를 입력하세요. Lively를 초대한 채널만 읽습니다.'
                       : '켜면 비공개 채널도 함께 가져옵니다. 그 채널에서 `/invite @Lively`로 초대한 곳만 가져옵니다.')
      : '비공개 채널도 가져오려면 Lively 봇이 필요합니다. [다시 연결]을 누르면 봇이 함께 설치됩니다.');

    chk.onchange = async () => {
      chk.disabled = true;
      try {
        await api('/api/ui/org/slack/collect', { method: 'POST', body: JSON.stringify({ enabled: chk.checked }) });
        toast(chk.checked ? '자료 가져오기를 켰습니다. 첫 수집은 잠시 뒤 시작됩니다' : '자료 가져오기를 껐습니다');
      } catch (e: any) { toast('자료 가져오기 설정을 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
      await paint();
    };
    //  #2243 — 채널도 여기서 고른다. 종전엔 관리탭 수집기 설정에만 있었고, 검색 모드(개인 연결)에는 포함 지정 자체가 없었다.
    const scopeNode = (): HTMLElement => scopeChooser('slack', { channels: String(s.channels ?? '') }, true, async (sc) => {
      try {
        await api('/api/ui/org/slack/collect', { method: 'POST', body: JSON.stringify({ enabled: true, channels: sc.channels ?? '' }) });
        toast(String(sc.channels ?? '').trim() ? '가져올 채널을 저장했습니다' : '전체 공개 채널을 가져옵니다');
      } catch (e: any) { toast('가져올 채널을 저장하지 못했습니다. ' + ((e && e.message) || ''), true); }
      await paint();
    });
    const chanExtra = collectSettings({
      key: 'slack',
      //  봇이 켜져 있으면 수집기가 둘이다 — 번호를 주지 않아 두 수집기가 함께 보이는 목록을 연다.
      s: { ...s, scope: { channels: s.channels }, collector_id: s.search?.collector_id ?? null, enabled: !!s.search?.enabled, two: !!s.bot?.enabled },
      scopeNode: () => setRow('어디서', '가져올 대화', [scopeNode()]),
      since: String(s.backfill_since ?? ''),
      save: async (patch) => {
        try {
          await api('/api/ui/org/slack/collect', { method: 'POST', body: JSON.stringify({ enabled: !!s.search?.enabled, ...patch }) });
          toast('저장했습니다');
        } catch (e: any) { toast('저장하지 못했습니다. ' + ((e && e.message) || ''), true); }
        await paint();
      },
    });
    panel.set(chk, chk.checked ? '켜짐' : '꺼짐', notes, chanExtra);
  };
  void paint();
  return { box: panel.box, row: panel.row };
}

// ── 모아 두기(#2247 피그마·ClickUp) — 토큰형 앱의 공통 카드. 서버는 org_<app>_collect(_set) 한 쌍(member-collect.ts 팩토리).
//  피그마는 범위(파일 링크/팀 id)가 없으면 서버가 needs_scope 로 켜 주지 않는다 — 그래서 이 카드에 범위 칸이 있다.
const MEMBER_COLLECT_TEXT: Record<string, { desc: string; on: string; off: string; where: string }> = {
  figma: { desc: '내가 고른 파일의 코멘트만 라이블리가 미리 읽어 자료함으로 가져옵니다. 워크스페이스가 함께 봅니다.',
    on: '고른 파일의 코멘트를 가져오고 있습니다.', off: '켜면 내 Figma 토큰으로 고른 파일의 코멘트를 읽어 옵니다.', where: '가져온 자료는 워크스페이스 구성원이 함께 검색합니다' },
  clickup: { desc: '내 ClickUp 워크스페이스의 작업과 댓글을 라이블리 프로젝트로 가져옵니다. 자료함에는 저장하지 않습니다.',
    on: '작업·댓글을 프로젝트 탭으로 가져오고 있습니다.', off: '켜면 내 ClickUp 토큰으로 워크스페이스의 작업·댓글을 프로젝트 탭으로 가져옵니다.', where: '프로젝트 탭에서 워크스페이스 구성원이 함께 봅니다' },
  linear: { desc: '워크스페이스의 이슈·댓글과 문서를 라이블리가 미리 읽어 자료함으로 가져옵니다. 팀으로 좁힐 수 있습니다. 워크스페이스가 함께 봅니다.',
    on: '이슈·댓글·문서를 가져오고 있습니다.', off: '켜면 Linear 화면이 열립니다. [허용]을 누르면 연결과 가져오기가 함께 켜집니다.', where: '가져온 자료는 워크스페이스 구성원이 함께 검색합니다' },
  //  #4211 — Outlook 은 Linear 처럼 토글이 곧 연결이다(자격이 없으면 Microsoft 동의 화면이 열린다).
  outlook: { desc: '내 메일(받은·보낸 편지함 등)을 라이블리가 미리 읽어 자료함으로 가져옵니다. 지운 편지함·정크·임시 보관함은 뺍니다. 워크스페이스가 함께 봅니다.',
    on: '내 메일을 가져오고 있습니다.', off: '켜면 Microsoft 화면이 열립니다. [허용]을 누르면 연결과 가져오기가 함께 켜집니다.', where: '가져온 자료는 워크스페이스 구성원이 함께 검색합니다' },
  //  #6921 — 파일 앱. 아웃룩처럼 토글이 곧 연결이고, 새로 모으는 파일은 나만 본다.
  onedrive: { desc: '내 원드라이브의 문서를 라이블리가 미리 읽어 자료함으로 가져옵니다. 바뀐 파일은 다시 읽고 지운 파일은 자료함에서도 지웁니다.',
    on: '내 원드라이브의 문서를 가져오고 있습니다.', off: '켜면 Microsoft 화면이 열립니다. [허용]을 누르면 연결과 가져오기가 함께 켜집니다.', where: '새로 가져온 파일은 나만 봅니다. 자료 공개범위를 쓰지 않는 워크스페이스에서는 구성원이 함께 봅니다' },
  dropbox: { desc: '내 드롭박스의 문서를 라이블리가 미리 읽어 자료함으로 가져옵니다. 바뀐 파일은 다시 읽고 지운 파일은 자료함에서도 지웁니다.',
    on: '내 드롭박스의 문서를 가져오고 있습니다.', off: '켜면 드롭박스 화면이 열립니다. [허용]을 누르면 연결과 가져오기가 함께 켜집니다.', where: '새로 가져온 파일은 나만 봅니다. 자료 공개범위를 쓰지 않는 워크스페이스에서는 구성원이 함께 봅니다' },
  gitlab: { desc: '내가 고른 프로젝트의 이슈·MR 대화와 릴리스 노트만 라이블리가 미리 읽어 자료함으로 가져옵니다. 워크스페이스가 함께 봅니다.',
    on: '고른 프로젝트의 이슈·MR 대화를 가져오고 있습니다.', off: '켜면 내 GitLab 개인 토큰으로 고른 프로젝트의 이슈·MR 대화를 읽어 옵니다.', where: '가져온 자료는 워크스페이스 구성원이 함께 검색합니다' },
  //  Zotero — 수집기가 사람마다 하나다. 개인 라이브러리는 «자료 공개범위» 가 켜진 워크스페이스에서만 나만 본다(꺼져 있으면 함께) — 사실 그대로 말한다.
  zotero: { desc: '내 라이브러리의 논문마다 서지·초록과 내가 단 하이라이트·코멘트·노트를 한 자료로 묶어 자료함으로 가져옵니다. 주석·노트가 있는 논문만 지식으로 정리됩니다.',
    on: '논문과 주석·노트를 가져오고 있습니다.', off: '켜면 내 Zotero 키로 내 라이브러리(개인·그룹)를 읽어 옵니다. 내 수집기라 다른 사람의 수집은 그대로입니다.',
    where: '그룹 라이브러리는 함께 · 개인 라이브러리는 자료 공개범위를 켜면 나만 봅니다' },
  github: { desc: '내가 고른 저장소의 이슈·PR 대화와 릴리스 노트만 라이블리가 미리 읽어 자료함으로 가져옵니다. 워크스페이스가 함께 봅니다.',
    on: '고른 저장소의 이슈·PR 대화를 가져오고 있습니다.', off: '아래에서 가져올 저장소를 정한 뒤 수집을 켜세요.', where: '가져온 자료는 워크스페이스 구성원이 함께 검색합니다' },
};
/**
 * 라이블리 소유 OAuth 앱이 있어야 켜지는 앱(#2247 Linear · #4211 Outlook) — 앱이 없으면(app_ready=false) 스위치를 막는다.
 *  앱 등록은 이 칸이 아니라 위 «연결하는 길» 의 앱 등록 칸에서 한다(#4970 — 앱마다 흩어진 등록 칸을 한 벌로 모았다).
 */
const NEEDS_APP: ReadonlySet<string> = new Set(['linear', 'outlook', 'onedrive', 'dropbox']);
/** 범위 칸 — 앱마다 «무엇을 적는가»만 다르다. parse 가 입력 문자열을 서버 scope 로 바꾼다. */
const SCOPE_FIELD: Record<string, { ph: string; keys: string[]; parse: (t: string) => Record<string, string>; missing: string; note: string }> = {
  figma: { ph: '피그마 파일 링크. 여러 개면 띄어 쓰세요. 팀 전체를 가져오려면 팀 ID를 입력하세요', keys: ['file_keys', 'team_ids'], parse: (t) => figmaScopeOf(t) as Record<string, string>,
    missing: '파일 링크나 팀 ID를 하나 이상 입력하세요.', note: '가져올 파일을 아직 정하지 않았습니다. 아래에 파일 링크나 팀 ID를 입력하고 켜 주세요. 피그마에서는 목록을 불러올 수 없어 링크로 정합니다.' },
  linear: { ph: '팀 키 (예: ENG PRD). 비우면 워크스페이스 전체를 가져옵니다', keys: ['teams'], parse: (t): Record<string, string> => ({ teams: t.trim() }),
    missing: '', note: '' },
  onedrive: { ph: '폴더 경로 (예: /기획/2026). 여러 개면 쉼표로 나누세요. 비우면 전체를 가져옵니다', keys: ['folders'], parse: (t): Record<string, string> => ({ folders: t.trim() }), missing: '', note: '' },
  dropbox: { ph: '폴더 경로 (예: /기획/2026). 여러 개면 쉼표로 나누세요. 비우면 전체를 가져옵니다', keys: ['folders'], parse: (t): Record<string, string> => ({ folders: t.trim() }), missing: '', note: '' },
  gitlab: { ph: 'group/project. 여러 개면 띄어 쓰세요. GitLab 주소를 그대로 붙여넣어도 됩니다', keys: ['projects'], parse: (t): Record<string, string> => (t.trim() ? { projects: t.trim() } : {}),
    missing: '프로젝트 경로를 하나 이상 입력하세요. 예: group/project', note: '가져올 프로젝트를 아직 정하지 않았습니다. 아래에 프로젝트 경로(group/project)를 입력하고 켜 주세요.' },
  zotero: { ph: 'users/<id>, groups/<id> 또는 컬렉션 key(8자). 비우면 이 키로 읽을 수 있는 라이브러리를 모두 가져옵니다', keys: ['libraries', 'collections'], parse: (t) => zoteroScopeOf(t) as Record<string, string>,
    missing: '', note: '' },
  github: { ph: 'owner/repo. 여러 개면 띄어 쓰세요. GitHub 주소를 그대로 붙여넣어도 됩니다', keys: ['repos'], parse: (t): Record<string, string> => (t.trim() ? { repos: t.trim() } : {}),
    missing: '저장소를 하나 이상 입력하세요. 예: owner/repo', note: '가져올 저장소를 아직 정하지 않았습니다. 아래에 저장소(owner/repo)를 입력하고 켜 주세요. [계정으로 연결]에서 저장소를 골랐다면 켤 때 그 저장소가 기본값으로 들어갑니다.' },
};
/** Zotero 범위 입력 → 서버 scope. 8자 영숫자(또는 collections/<8자> 주소)는 컬렉션, 나머지는 라이브러리(users/<id> · groups/<id> · 그룹 주소). */
export function zoteroScopeOf(text: string): { libraries?: string; collections?: string } {
  const toks = String(text || '').split(/\s+/).map((x) => x.trim()).filter(Boolean);
  const isCol = (x: string): boolean => /collections\/[A-Z0-9]{8}/i.test(x) || /^[A-Z0-9]{8}$/i.test(x);
  const cols = toks.filter(isCol), libs = toks.filter((x) => !isCol(x));
  const out: { libraries?: string; collections?: string } = {};
  if (libs.length) out.libraries = libs.join(' ');
  if (cols.length) out.collections = cols.join(' ');
  return out;
}
/** 피그마 범위 입력 → 서버 scope. 숫자만인 토막은 팀 id, 나머지는 파일 링크(키). */
export function figmaScopeOf(text: string): { file_keys?: string; team_ids?: string } {
  const toks = String(text || '').split(/\s+/).map((x) => x.trim()).filter(Boolean);
  const teams = toks.filter((x) => /^\d{5,}$/.test(x)), files = toks.filter((x) => !/^\d{5,}$/.test(x));
  const out: { file_keys?: string; team_ids?: string } = {};
  if (files.length) out.file_keys = files.join(' ');
  if (teams.length) out.team_ids = teams.join(' ');
  return out;
}
/**
 * 범위 고르기(#2243) — **외부 앱에 들어가지 않고** 우리 화면에서 토글로 고른다.
 *
 *  왜: 범위의 최소 단위(저장소·프로젝트·팀·파일·리스트·채널)를 동의 화면에서 고르게 해 주는 앱은 셋뿐이라
 *   (노션·GitHub·ClickUp OAuth), 나머지는 사용자가 `owner/repo`·팀 키를 **외워서 손으로 쳐야** 했다
 *   (조사: collector-scope-personalization-per-app-2243). 그 사람의 자격으로 목록을 받아 체크박스로 준다.
 *  ⚠ 목록을 못 만드는 경우가 **정상적으로 존재한다**(피그마는 팀 id 없이 열거 불가 — 상류 제약).
 *   그때는 에러가 아니라 종전 텍스트 칸으로 떨어진다. 목록이 없다고 범위를 못 정하면 그게 막다른 길이다.
 */
function scopeChooser(app: string, cur: Record<string, string>, enabled: boolean,
  save: (scope: Record<string, string>) => Promise<void>): HTMLElement {
  const host = el('div', { class: 'cn-pick' }, srow('범위', '고를 수 있는 목록을 불러오는 중…', [], 'note'));
  const vals = (v: unknown): string[] => String(v ?? '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const startingGitHub = app === 'github' && !enabled;
  const allRepos = '이 연결로 볼 수 있는 저장소 전체를 가져옵니다. 비공개 저장소도 포함됩니다.';
  const saveLabel = (all: boolean): string => enabled ? '범위 저장' : !startingGitHub ? '이 범위로 켜기'
    : all ? '전체 저장소 수집 켜기' : '이 범위로 수집 켜기';
  const saveScope = async (scope: Record<string, string>, button: HTMLButtonElement): Promise<void> => {
    button.disabled = true;
    try { await save(scope); } finally { button.disabled = false; }
  };
  void (async () => {
    let o: any = null;
    try { o = await api(`/api/ui/org/${app}/collect/options`); } catch (_) { o = null; }
    host.replaceChildren();
    const SF = SCOPE_FIELD[app];
    const options = (Array.isArray(o?.options) ? o.options : []) as Array<{ id: string; label: string; hint?: string }>;
    const listed = new Set(options.map((opt) => opt.id));
    const savedRepoMissing = app === 'github' && vals(cur.repos).some((repo) => !listed.has(repo));
    //  ── 목록을 못 만들었다 → 이유를 말하고 텍스트 칸으로(그 앱에 칸이 있으면).
    if (o?.freeform || !options.length || savedRepoMissing) {
      if (o && o.note) host.append(srow('', String(o.note), [], 'note'));
      else if (savedRepoMissing) host.append(srow('', '목록에 없는 저장소가 있습니다. 저장해 둔 범위를 아래에서 확인하세요.', [], 'note'));
      if (!SF) return;
      const inp = el('input', { type: 'text', class: 'cn-scope-in', value: SF.keys.map((k) => cur[k]).filter(Boolean).join(' '), placeholder: SF.ph }) as HTMLInputElement;
      const btn = el('button', { class: 'btn btn-sm', type: 'button', text: saveLabel(!inp.value.trim()), onclick: async () => {
        const raw = inp.value.trim();
        const sc = startingGitHub ? { repos: raw } : SF.parse(raw);
        if (SF.missing && !Object.keys(sc).length) { toast(SF.missing, true); inp.focus(); return; }
        await saveScope(sc, btn);
      } }) as HTMLButtonElement;
      host.append(el('div', { class: 'cn-scope-row' }, inp, btn));
      if (startingGitHub) {
        inp.setAttribute('aria-label', '가져올 저장소');
        const note = el('span', { class: 'cn-set-hint' });
        const update = (): void => {
          const all = !inp.value.trim();
          btn.textContent = saveLabel(all);
          note.textContent = all ? allRepos : '';
          note.hidden = !all;
        };
        inp.addEventListener('input', update);
        host.append(note);
        update();
      }
      return;
    }
    //  ── 토글 목록.
    const chosen = new Set(vals(cur[o.key]));
    const rows: Array<{ id: string; box: HTMLInputElement; row: HTMLElement; text: string }> = [];
    const list = el('div', { class: 'cn-pick-list' });
    const count = el('span', { class: 'cn-pick-n' });
    const picked = (): string[] => rows.filter((r) => r.box.checked).map((r) => r.id);
    const summary = (): string => {
      const n = picked().length;
      if (n > 0) return `${n}개 선택됨`;
      if (startingGitHub && o.emptyMeansAll) return allRepos;
      return o.emptyMeansAll ? `아무것도 안 고르면 전체 ${o.unit}${eulReul(o.unit)} 가져옵니다` : `가져올 ${o.unit}${eulReul(o.unit)} 하나는 골라 주세요`;
    };
    const update = (): void => {
      count.textContent = summary();
      save1.textContent = saveLabel(picked().length === 0 && o.emptyMeansAll);
    };
    for (const opt of options) {
      const box = el('input', { type: 'checkbox' }) as HTMLInputElement;
      box.checked = chosen.has(opt.id);
      box.onchange = update;
      const row = el('label', { class: 'cn-pick-row' }, box, el('span', { class: 't', text: opt.label }),
        opt.hint ? el('span', { class: 'h', text: opt.hint }) : null);
      rows.push({ id: opt.id, box, row, text: (opt.label + ' ' + (opt.hint ?? '')).toLowerCase() });
      list.append(row);
    }
    count.textContent = summary();
    const bar: HTMLElement[] = [];
    //  많으면 찾기 칸 — 저장소·채널은 수백 개가 되기도 한다.
    if (rows.length > 8) {
      const q = el('input', { type: 'search', class: 'cn-pick-q', placeholder: `${o.unit} 이름으로 찾기`,
        oninput: () => { const t = q.value.trim().toLowerCase(); for (const r of rows) r.row.style.display = !t || r.text.includes(t) ? '' : 'none'; } }) as HTMLInputElement;
      bar.push(q);
    }
    const save1 = el('button', { class: 'btn btn-sm', type: 'button', text: saveLabel(picked().length === 0 && o.emptyMeansAll), onclick: async () => {
      const sel = picked();
      if (!sel.length && !o.emptyMeansAll) { toast(`가져올 ${o.unit}${eulReul(o.unit)} 하나는 골라 주세요`, true); return; }
      await saveScope({ [o.key]: sel.join(' ') }, save1);
    } }) as HTMLButtonElement;
    host.append(
      el('div', { class: 'cn-pick-hd' }, ...bar, count,
        el('button', { class: 'btn-text', type: 'button', text: '전체', onclick: () => { for (const r of rows) if (r.row.style.display !== 'none') r.box.checked = true; update(); } }),
        el('button', { class: 'btn-text', type: 'button', text: '해제', onclick: () => { for (const r of rows) r.box.checked = false; update(); } })),
      list,
      el('div', { class: 'cn-pick-ft' }, save1));
  })();
  return host;
}

// ══ 섹션 ② «자료함에 모아 두는 것» — 무엇을 · 얼마나 자주 · 언제부터 · 어디서 (#2243 3차) ═══════════
//  원준 2026-08-30: «저 30분이라는 숫자와 상세 설정들도 사용자가 개인화할 수 있도록 하고싶은데 그런 UI가 없음».
//  서버는 원래 수집기별로 갖고 있었다(org_collector.sync_interval_sec → 크론 collector-<id>) — 막혀 있던 건
//  멤버 창구뿐이라 이번에 뚫었다. 종류(include_*)·언제부터(backfill_since)도 커넥터가 이미 읽는 config 키다.

/** «언제부터» 를 지원하는 앱(커넥터가 backfill_since 를 since 하한으로 쓴다). */
const HAS_BACKFILL = new Set(['github', 'gitlab', 'linear', 'slack', 'outlook']);
/** 자료함에 들어가는 kind — src/v6/mirror/mirror-source.ts 의 sourceKindOf 와 같은 표. ClickUp 은 프로젝트 미러라 없다. */
export const COLLECT_KIND_OF: Record<string, string> = {
  github: 'github_issue', gitlab: 'gitlab_issue', linear: 'linear_issue', figma: 'figma_comment', slack: 'slack', notion: 'notion_doc',
  outlook: 'email', onedrive: 'onedrive_file', dropbox: 'dropbox_file', zotero: 'zotero_item',
};
/** kind 를 다른 앱과 나눠 쓰는 앱의 system(#4211 — email 은 Gmail·Outlook 이 같이 쓴다). 자료 수를 셀 때 좁힌다. */
const COLLECT_SYSTEM_OF: Record<string, string> = { outlook: 'outlook' };

/** 저장된 날짜 → 세그먼트 id(가장 가까운 눈금). 비어 있으면 «전부». */
export function sinceBucket(iso: string): string {
  const t = Date.parse(String(iso || '').length === 10 ? iso + 'T00:00:00Z' : iso);
  if (!Number.isFinite(t)) return '';
  const days = Math.round((Date.now() - t) / 86400000);
  let best = SINCE_OPTS[0];
  for (const o of SINCE_OPTS) { if (!o.id) continue; if (Math.abs(Number(o.id) - days) < Math.abs(Number(best.id) - days)) best = o; }
  return best.id;
}
const everyLabel = (sec: number | null): string => intervalName(sec || 1800);
const collectorLink = (key: string, id?: number | null) =>
  el('a', { class: 'btn-text', href: collectorSettingsHref(key, id), text: '수집기 설정' });

interface SettingsCtx {
  key: string;
  /** 서버 상태(scope·sync_interval_sec·backfill_since·collector_id·enabled). */
  s: any;
  /** 바꾼 값을 저장한다 — 앱마다 창구가 달라(slack 은 최상위 키) 카드가 넘긴다. */
  save: (patch: Record<string, unknown>) => Promise<void>;
  /** 범위 칸(어디서). 켜기 전에만 그린다 — 목록을 받아 오는 칸이다. */
  scopeNode: () => HTMLElement;
  /** 지금 저장된 «언제부터»(YYYY-MM-DD 또는 ''). */
  since: string;
}

/** 종류를 고를 수 없는 앱이 가져오는 것. */
const whatText = (key: string): string => key === 'figma' ? '고른 파일의 코멘트를 가져옵니다. 이 앱은 가져올 종류를 따로 고를 수 없습니다.'
  : key === 'outlook' ? '메일 본문과 보낸 사람, 받는 사람을 가져옵니다. 지운 편지함, 정크, 임시 보관함은 가져오지 않습니다.'
  : isAiOnlyApp(key) ? '글 파일과 Word, Excel, PowerPoint, 한글 문서의 글을 가져옵니다. PDF와 그림은 이름과 주소만 가져옵니다.'
  : key === 'clickup' ? '작업, 댓글, 시간 기록을 함께 가져옵니다. 이 앱은 가져올 종류를 따로 고를 수 없습니다.'
  : '대화와 올린 파일의 제목을 가져옵니다. 이 앱은 가져올 종류를 따로 고를 수 없습니다.';
const NO_SINCE = '처음에는 내가 볼 수 있는 것을 모두 가져오고, 그 뒤로는 바뀐 것만 가져옵니다. 시작 시점은 정할 수 없습니다.';
/** 켜 둔 수집의 지금 값(#6933). 고치는 곳은 컴퍼니 브레인의 수집기 설정 하나다. */
function collectSummary(c: SettingsCtx): HTMLElement[] {
  const say = (text: string): HTMLElement => el('span', { class: 'cn-set-hint', style: 'margin-top:0', text });
  const K = COLLECT_KINDS[c.key];
  const picked = Object.entries(c.s.scope ?? {}).filter(([k]) => SUMMARY_SCOPE.has(k)).flatMap(([, v]) => String(v ?? '').split(/[\s,]+/)).filter(Boolean);
  //  저장소 · 프로젝트 · 팀 · 채널은 이름이 곧 값이다. 나머지는 번호라 수만 적는다.
  const named = ['github', 'gitlab', 'linear', 'slack'].includes(c.key);
  const where = c.key === 'outlook' ? '연결한 내 메일함 전체입니다.' : !picked.length ? '전체'
    : named ? picked.slice(0, 3).join(', ') + (picked.length > 3 ? ` 외 ${picked.length - 3}개` : '') : picked.length + '개';
  return [
    setRow('무엇을', '', [say(K ? [K.always, ...K.opts.filter((o) => kindOn(o, c.s.scope)).map((o) => o.label)].join(', ') : whatText(c.key))]),
    setRow('얼마나 자주', '', [say(everyLabel(c.s.sync_interval_sec) + '마다')]),
    setRow('언제부터', '', [say(HAS_BACKFILL.has(c.key) ? (c.since ? c.since + '부터' : '전부') : NO_SINCE)]),
    setRow('어디서', '', [say(where)]),
    setRow('바꾸기', '', [collectorLink(c.key, c.s.two ? null : c.s.collector_id)]),
  ];
}
/** 고른 범위가 들어 있는 설정 키. */
const SUMMARY_SCOPE = new Set(['channels', 'repos', 'projects', 'teams', 'file_keys', 'team_ids', 'include_list_ids', 'libraries', 'collections']);

/** 켜기 전에 고르는 네 줄 — 앱이 못 하는 줄은 지우지 않고 사실을 말한다(틀이 흔들리면 앱마다 다른 화면이 된다). 켠 뒤에는 지금 값만 보인다. */
function collectSettings(c: SettingsCtx): HTMLElement[] {
  if (c.s.enabled && c.s.collector_id) return collectSummary(c);
  const rows: HTMLElement[] = [];

  // ① 무엇을
  const K = COLLECT_KINDS[c.key];
  if (K) {
    const cur = new Set(K.opts.filter((o) => kindOn(o, c.s.scope)).map((o) => o.id));
    rows.push(setRow('무엇을', '고른 종류만 가져옵니다', [
      el('div', { class: 'cn-chips' },
        el('span', { class: 'cn-chip on', style: 'cursor:default; opacity:.75' }, el('span', { text: K.always + ' (늘 모음)' })),
        chipSet([...K.opts], cur, (picked) => {
          const patch: Record<string, string> = {};
          for (const o of K.opts) patch[o.id] = picked.has(o.id) ? 'on' : 'off';
          void c.save({ scope: patch });
        })),
    ]));
  } else {
    rows.push(setRow('무엇을', '', [el('span', { class: 'cn-set-hint', style: 'margin-top:0',
      text: whatText(c.key) })]));
  }

  // ② 얼마나 자주
  const cur = String(c.s.sync_interval_sec ?? 1800);
  const perDay = Math.round(86400 / Number(cur || 1800));
  rows.push(setRow('얼마나 자주', '다시 읽는 주기', [
    collectorPeriod(Number(cur), (seconds) => { void c.save({ sync_interval_sec: seconds }); }),
    ...(c.s.collector_id ? [collectorLink(c.key, c.s.collector_id)] : []),
  ], `자주 읽을수록 최신이지만 그 앱의 사용량을 더 씁니다. 지금 설정이면 하루 ${perDay}번 읽습니다.`));

  // ③ 언제부터
  if (HAS_BACKFILL.has(c.key)) {
    const b = sinceBucket(c.since);
    rows.push(setRow('언제부터', '처음 읽을 때 거슬러 올라갈 범위', [
      segment(SINCE_OPTS, b, (id) => { void c.save({ backfill_since: sinceValue(id) }); }),
      ...(c.s.collector_id ? [el('div', { style: 'margin-top:9px' },
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '지금 전부 다시 읽기', onclick: async (ev: Event) => {
          const b2 = ev.currentTarget as HTMLButtonElement; b2.disabled = true;
          try { await api(`/api/ui/org/collectors/${c.s.collector_id}/sync`, { method: 'POST', body: JSON.stringify({ full: true }) }); toast('처음부터 다시 읽기 시작했습니다'); }
          catch (e: any) { toast('다시 읽기를 시작하지 못했습니다. ' + ((e && e.message) || ''), true); b2.disabled = false; }
        } }))] : []),
    ], '이미 모은 것은 그대로 둡니다. 범위를 넓혔으면 [지금 전부 다시 읽기]를 눌러야 과거가 들어옵니다.'));
  } else if (c.key === 'zotero' && c.s.collector_id) {
    //  Zotero 는 바뀐 논문만 따라간다 — 종류·라이브러리·컬렉션을 바꿔도 이미 모은 논문은 그대로라, 다시 읽기를 여기 둔다.
    rows.push(setRow('다시 읽기', '바꾼 설정을 이미 모은 논문에도', [
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '지금 전부 다시 읽기', onclick: async (ev: Event) => {
        const b2 = ev.currentTarget as HTMLButtonElement; b2.disabled = true;
        try { await api(`/api/ui/org/collectors/${c.s.collector_id}/sync`, { method: 'POST', body: JSON.stringify({ full: true }) }); toast('처음부터 다시 읽기 시작했습니다'); }
        catch (e: any) { toast('다시 읽기를 시작하지 못했습니다. ' + ((e && e.message) || ''), true); b2.disabled = false; }
      } })], '처음에는 내 라이브러리 전체를 가져오고, 그 뒤로는 바뀐 논문만 가져옵니다. 가져올 종류나 범위를 바꿨으면 눌러 주세요.'));
  } else {
    rows.push(setRow('언제부터', '', [el('span', { class: 'cn-set-hint', style: 'margin-top:0',
      text: NO_SINCE })]));
  }

  // ④ 어디서
  rows.push(c.scopeNode());
  //  Zotero — 라이브러리 안에서 컬렉션으로 한 번 더 좁힌다(개인 라이브러리엔 연구와 무관한 자료가 섞이기 쉽다). 목록 고르기와 별개 칸이다.
  if (c.key === 'zotero') {
    const inp = el('input', { type: 'text', class: 'cn-scope-in', value: String(c.s.scope?.collections ?? ''),
      placeholder: '컬렉션 key(8자). 웹 라이브러리에서 컬렉션을 열면 주소의 collections/ 뒤에 있습니다' }) as HTMLInputElement;
    const btn = el('button', { class: 'btn btn-sm', type: 'button', text: '저장', onclick: () => {
      void c.save({ scope: { collections: zoteroScopeOf(inp.value).collections ?? '' } });
    } });
    rows.push(setRow('컬렉션', '이 컬렉션만(하위 포함)', [el('div', { class: 'cn-scope-row' }, inp, btn)],
      '컬렉션을 입력하면 그 컬렉션만 가져옵니다. 다른 라이브러리 전체를 함께 가져오려면 위에서 그 라이브러리를 고르세요.'));
  }
  return rows;
}

function memberTokenCollectCard(key: string, onState: CollectState): CollectFace {
  const T = MEMBER_COLLECT_TEXT[key];
  const panel = collectFace(onState, T.where !== '나만 봅니다', COLLECT_KIND_OF[key] ?? '', COLLECT_SYSTEM_OF[key] ?? '');
  const body = panel.body;
  const post = async (bodyObj: any): Promise<any> => api(`/api/ui/org/${key}/collect`, { method: 'POST', body: JSON.stringify(bodyObj) });
  const paint = async (): Promise<void> => {
    let s: any;
    try { s = await api(`/api/ui/org/${key}/collect`); }
    catch (e) { body.replaceChildren(errorNote(e, '수집 상태를 불러오지 못했습니다')); return; }
    const chk = el('input', { type: 'checkbox' }) as HTMLInputElement;
    chk.checked = !!s.enabled;
    const notes: string[] = [];
    if (s.enabled) {
      const last = s.last_run?.finished_at || s.last_run?.started_at;
      notes.push(`**${everyLabel(s.sync_interval_sec)}마다** 저절로 미리 읽어 자료함에 둡니다.`
        + (last ? ` ${relTime(last)}에 마지막으로 읽었습니다.` : ' 첫 수집을 기다리는 중입니다.')
        + (s.member ? ` ${s.member} 님의 연결로 가져오고 있습니다.` : '')
        + (s.member_connected !== false ? '' : s.me_token_check ? ' 지금은 그 토큰을 쓸 수 없어 멈춰 있습니다. 토큰을 다시 넣으면 이어서 가져옵니다.' : ' 그 토큰을 쓸 수 없습니다. 껐다 켜면 내 토큰으로 바뀝니다.'));
    } else notes.push(T.off);
    //  #2243 — 범위는 목록에서 토글로 고른다(못 만들면 텍스트 칸으로 떨어진다).
    //  #4211 Outlook 은 고를 범위가 없다(내 메일함 하나) — 목록을 물을 창구도 없으니 사실만 말한다.
    const scopeNode = (): HTMLElement => key === 'outlook' ? el('span', { class: 'cn-set-hint', style: 'margin-top:0', text: '연결한 내 메일함 전체입니다. 지운 편지함, 정크, 임시 보관함은 가져오지 않습니다.' })
      : scopeChooser(key, (s.scope ?? {}) as Record<string, string>, !!s.enabled, async (sc) => {
      try {
        const r: any = await post({ enabled: true, scope: sc });
        if (!r?.ok) { toast('가져올 범위를 저장하지 못했습니다. ' + (r?.message || ''), true); return; }
        toast(s.enabled ? '범위를 저장했습니다' : '자료 가져오기를 켰습니다. 첫 수집은 잠시 뒤 시작됩니다');
      } catch (e: any) { toast('가져올 범위를 저장하지 못했습니다. ' + ((e && e.message) || ''), true); return; }
      await paint();
    });
    //  #2243 3차 — «무엇을·얼마나 자주·언제부터» 는 켜기와 무관하게 저장된다(꺼져 있어도 미리 정해 둘 수 있다).
    const extra: HTMLElement[] = collectSettings({
      key, s, scopeNode: () => setRow('어디서', key === 'outlook' ? '가져올 메일' : SCOPE_NOUN[key] ? `가져올 ${SCOPE_NOUN[key]}` : '', [scopeNode()]),
      since: String(s.scope?.backfill_since ?? ''),
      save: async (patch) => {
        try {
          const r: any = await post({ enabled: !!s.enabled, ...patch });
          if (r && r.ok) toast('저장했습니다');
          else toast('저장하지 못했습니다. ' + ((r && r.message) || ''), true);
        } catch (e: any) { toast('저장하지 못했습니다. ' + ((e && e.message) || ''), true); }
        await paint();
      },
    });
    const SF = SCOPE_FIELD[key];
    if (s.needs_scope && SF && SF.note) notes.push(SF.note);
    //  #2247 Linear · #4211 Outlook — 라이블리 소유 OAuth 앱이 아직 등록되지 않았으면(app_ready=false) 스위치를 막고 그 사실을 말한다.
    //   (#4970) 등록 값은 위 «연결하는 길» 의 앱 등록 칸이 금고(조직 슬롯 <kind>/oauth:client)로 바로 넣는다 — 채팅·문서에 붙여넣을 일이 없다.
    const REG = NEEDS_APP.has(key);
    //  #4211 — 매니지드는 앱을 CP 가 쥔다(준비는 라이블리의 일). 준비 전이면 그 사실만 말한다.
    //   «켜면 … 화면이 열려요»(T.off)는 지운다 — 준비 전엔 열리지 않으니 두 문장이 서로를 부정한다(jsdom 실측).
    //  (#4970) 셀프호스트의 앱 등록은 위 «연결하는 길» 의 앱 등록 칸 한 곳에서 한다 — 여기엔 그리로 가라는 말만 남긴다.
    if (REG && s.app_ready === false) notes.splice(0, notes.length, s.managed === true
      ? `${({ outlook: 'Outlook', linear: 'Linear' } as Record<string, string>)[key] ?? AI_ONLY_APPS[key]} 연결은 라이블리가 준비하고 있습니다. 준비가 끝나면 여기서 바로 켤 수 있습니다.`
      : '앱을 먼저 등록해야 합니다. 위 [연결]의 앱 등록 칸에서 할 수 있습니다.');
    //  #4211 — Outlook 관리자 허용 링크는 ① «내 계정으로 직접 사용» 줄에 **한 번만** 둔다(연결은 하나라 안내도 하나 —
    //   두 칸에 같은 상자를 두면 화면에 같은 말이 두 번 선다. jsdom 실측으로 잡았다).
    //  #2247 Linear — 토글이 곧 연결. 자격이 없으면 서버가 동의 URL 을 준다: 새 탭으로 열고, 돌아온 것(me_connected)이 보이면 다시 켠다.
    const consentThen = async (r: any): Promise<boolean> => {
      if (!(r && r.needs_connect && r.authorization_url)) return false;
      window.open(r.authorization_url, '_blank', 'noopener');
      toast(T.desc.split(' ')[0] === '워크스페이스의' ? 'Linear 화면에서 [허용]을 누르세요. 돌아오면 자동으로 켜집니다' : '새 탭에서 [허용]을 누르세요. 돌아오면 자동으로 켜집니다');
      const until = Date.now() + 4 * 60 * 1000;
      const tick = async (): Promise<void> => {
        if (Date.now() > until) { await paint(); return; }
        let st: any = null;
        try { st = await api('/api/ui/org/' + key + '/collect'); } catch (_) { /* 다음 tick */ }
        if (st && st.me_connected) {
          try { const r2: any = await post({ enabled: true }); if (r2 && r2.ok) toast('자료 가져오기를 켰습니다. 첫 수집은 잠시 뒤 시작됩니다'); } catch (_) { /* 화면이 상태를 보여준다 */ }
          await paint(); return;
        }
        setTimeout(() => { void tick(); }, 3000);
      };
      setTimeout(() => { void tick(); }, 3000);
      return true;
    };
    chk.onchange = async () => {
      chk.disabled = true;
      try {
        const r: any = await post({ enabled: chk.checked });
        if (r && r.ok) toast(chk.checked ? '자료 가져오기를 켰습니다. 첫 수집은 잠시 뒤 시작됩니다' : '자료 가져오기를 껐습니다');
        else if (await consentThen(r)) { /* 동의 창을 열었다 — 폴링이 켠다 */ }
        else { toast('자료 가져오기 설정을 바꾸지 못했습니다. ' + ((r && r.message) || ''), true); }
      } catch (e: any) { toast('자료 가져오기 설정을 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
      await paint();
    };
    if (REG && s.app_ready === false) chk.disabled = true;   // 앱이 없으면 켤 수 없다 — 등록 칸이 먼저
    // 깃허브 수집은 고른 범위를 보내는 버튼으로 켠다. 켜진 수집은 스위치로 끌 수 있다.
    panel.set(chk, chk.checked ? '켜짐' : (REG && s.app_ready === false ? (s.managed === true ? '준비 중' : '앱 등록 필요') : (s.needs_scope && SF ? '범위 필요' : '꺼짐')), notes, extra, key !== 'github' || chk.checked);
  };
  void paint();
  return { box: panel.box, row: panel.row };
}

// ── 자료 가져오기(#1881 노션) — 토글이 곧 연결: 켜면 노션 화면이 열리고 거기서 고른 페이지가 수집 범위가 된다.
//  슬랙 카드와 달리 개인 연결 상태를 보지 않는다 — 조직 슬롯(공개 통합 토큰)이 따로 있고, 이 카드가 그 전부를 다룬다.
function notionTeamCollectCard(onState: CollectState): CollectFace {
  const panel = collectFace(onState);
  const body = panel.body;
  const openConsent = (url: string, after: () => void): void => {
    window.open(url, '_blank', 'noopener');
    toast(`${NOTION_PICK_TIP} 다 고르고 [액세스 허용]을 누르면 이 화면이 갱신됩니다`);
    window.addEventListener('focus', () => after(), { once: true });
  };
  const paint = async (): Promise<void> => {
    let s: any;
    try { s = await api('/api/ui/org/notion/collect'); }
    catch (e) { body.replaceChildren(errorNote(e, '수집 상태를 불러오지 못했습니다')); return; }
    const wsAll = (s && s.workspaces) || [];
    const wsName = (w: any): string => (w && (w.name || w.id)) || '';
    const on = wsAll.filter((w: any) => w.enabled);
    const chk = el('input', { type: 'checkbox' }) as HTMLInputElement;
    chk.checked = !!(s && s.enabled);
    if (!(s && s.ready) && !wsAll.length) chk.disabled = true; // 시작할 길이 없다 — 눌러도 안 되는 토글을 내밀지 않는다
    const notes: string[] = [];
    if (s && s.enabled) {
      notes.push(on.length > 1
        ? `노션 워크스페이스 ${on.length}곳에서 가져오고 있습니다. 각 워크스페이스에서 고른 페이지와 그 하위 페이지만 읽습니다.`
        : `'${wsName(on[0] || wsAll[0])}' 워크스페이스에서 가져오고 있습니다. 노션에서 고른 페이지와 그 하위 페이지만 읽습니다.`);
      //  #1968 — 첫 수집이 끝나면 모은 페이지 수로 말한다. 끝나기 전엔 수를 말하지 않는다(그때의 0 은 «0개»가 아니다).
      const n = notionCollectedPages(s);
      if (n !== null) notes.push(`${notionCollectedLine(n)} ${n > 0 ? '빠진 페이지는 아래 [페이지 더 고르기]로 보태면 됩니다.' : '아래 [페이지 더 고르기]로 모을 페이지를 골라 주세요.'}`);
      else if (on.some((w: any) => !w.first_sync_done)) notes.push('첫 수집이 끝나면 모은 페이지 수가 여기 보입니다.');
    }
    else if (wsAll.length) notes.push(wsAll.length > 1
      ? `노션 워크스페이스 ${wsAll.length}곳이 연결돼 있습니다. 켜면 바로 가져오기 시작합니다.`
      : '연결돼 있습니다. 켜면 바로 가져오기 시작합니다.');
    else if (s && s.ready) notes.push(`켜면 노션 화면이 열립니다. ${NOTION_PICK_TIP} 토큰이나 설정은 입력하지 않아도 됩니다.`);
    //  (#4970) 셀프호스트의 노션 통합 등록은 위 «연결하는 길» 의 앱 등록 칸 한 곳에서 한다(종전 이 자리의 «통합 값 저장» 칸을 그리로 모았다).
    else notes.push('노션 연결 준비가 끝나지 않았습니다. 위 [연결]에서 남은 단계를 확인하세요.');
    const extra: HTMLElement[] = [];
    //  (#4991) 워크스페이스 하나의 연결을 걷는다 — 조직 칸을 지우고 그 수집을 멈춘다. 끄기(토글)와 달리 연결 자체가 사라진다.
    const disconnectWs = async (w: any): Promise<void> => {
      if (!await confirmDialog({
        title: `'${wsName(w)}' 연결을 끊을까요?`, danger: true, confirmText: '연결 끊기',
        message: '라이블리에 저장된 이 노션 워크스페이스의 연결을 지우고, 이 워크스페이스에서 가져오던 것을 멈춥니다.',
        lines: [
          '이미 가져온 자료는 자료함에 남습니다.',
          '같은 워크스페이스를 다시 연결하고 켜면 멈춘 다음부터 이어서 가져옵니다.',
          '노션 쪽에 남은 이 연결(통합)은 노션에서 지울 수 있습니다.',
        ],
      })) return;
      try {
        await api('/api/ui/org/notion/workspace/disconnect', { method: 'POST', body: JSON.stringify({ workspace_id: w.id }) });
        toast(`'${wsName(w)}' 연결을 끊었습니다. 이미 가져온 자료는 남아 있습니다`);
      } catch (e: any) { toast('연결을 끊지 못했습니다. ' + ((e && e.message) || ''), true); }
      await paint();
    };
    if (wsAll.length) {
      // 워크스페이스마다 한 줄 — 둘 이상이면 따로 켜고 끈다(하나가 실패해도 나머지는 돈다 — 수집기가 워크스페이스당 하나, #1881 N7).
      //  (#4991) 줄마다 [연결 끊기] — 하나뿐이어도 선다(켜고 끄기는 위 대표 토글이 한다).
      extra.push(el('div', { class: 'cn-ws-list' }, ...wsAll.map((w: any) => {
        //  #1968 — 첫 수집이 끝난 워크스페이스는 모은 페이지 수를 이름 옆에 붙인다(어느 곳에서 빠졌는지 보이게).
        const counted = w.first_sync_done && typeof w.pages === 'number' ? ` · 페이지 ${w.pages.toLocaleString('ko-KR')}개` : '';
        let lead: HTMLElement;
        if (wsAll.length > 1) {
          const c = el('input', { type: 'checkbox' }) as HTMLInputElement;
          c.checked = !!w.enabled;
          c.onchange = async () => {
            c.disabled = true;
            try {
              await api('/api/ui/org/notion/collect', { method: 'POST', body: JSON.stringify({ enabled: c.checked, workspace_id: w.id }) });
              toast(c.checked ? `'${wsName(w)}' 모으기를 켰습니다` : `'${wsName(w)}' 모으기를 껐습니다`);
            } catch (e: any) { toast('모으기 설정을 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
            await paint();
          };
          lead = el('label', { class: 'cn-toggle' }, c, el('span', { text: ' ' + wsName(w) + counted }));
        } else lead = el('span', { class: 'cn-toggle', text: wsName(w) + counted });
        return el('div', { class: 'cn-ws-row' }, lead,
          el('button', { class: 'btn btn-ghost btn-sm cn-dz-btn', type: 'button', text: '연결 끊기', 'aria-label': `'${wsName(w)}' 연결 끊기`, onclick: () => void disconnectWs(w) }));
      })));
    }
    if (wsAll.length) {
      extra.push(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: wsAll.length > 1 ? '페이지 더 고르기 · 워크스페이스 추가' : '페이지 더 고르기 · 다른 워크스페이스 추가',
        onclick: async () => {
          try {
            const r: any = await api('/api/ui/org/notion/collect/connect', { method: 'POST' });
            if (r && r.authorization_url) openConsent(r.authorization_url, () => void paint());
            else toast('노션 화면을 열지 못했습니다', true);
          } catch (e: any) { toast('노션 화면을 열지 못했습니다. ' + ((e && e.message) || ''), true); }
        } }));
      //  #1968 — 다시 고르러 가는 버튼 바로 아래에 같은 안내를 둔다(노션 화면엔 전체 선택이 없다).
      extra.push(el('span', { class: 'cn-set-hint', text: NOTION_PICK_TIP }));
    }
    chk.onchange = async () => {
      chk.disabled = true;
      try {
        const r: any = await api('/api/ui/org/notion/collect', { method: 'POST', body: JSON.stringify({ enabled: chk.checked }) });
        if (r && r.needs_connect && r.authorization_url) {
          // 동의가 먼저다 — 노션에서 페이지를 고르고 돌아오면 다시 켜서 수집기를 만든다(멱등).
          openConsent(r.authorization_url, () => {
            void api('/api/ui/org/notion/collect', { method: 'POST', body: JSON.stringify({ enabled: true }) })
              .then((rr: any) => { if (rr && rr.ok) toast('자료 가져오기를 켰습니다. 첫 수집은 잠시 뒤 시작됩니다'); })
              .catch(() => { /* 동의 전에 돌아옴 — 화면 갱신만 */ })
              .finally(() => void paint());
          });
        } else if (r && r.ok) {
          toast(chk.checked ? '자료 가져오기를 켰습니다. 첫 수집은 잠시 뒤 시작됩니다' : '자료 가져오기를 껐습니다');
        }
      } catch (e: any) { toast('자료 가져오기 설정을 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
      await paint();
    };
    //  #2243 — 노션의 범위는 «노션 동의 화면에서 고른 페이지»다. 그래도 칸 이름은 다른 앱과 같아야 한다.
    panel.set(chk, (s && s.enabled) ? (on.length > 1 ? `켜짐 · ${on.length}곳` : '켜짐') : '꺼짐', notes, [
      setRow('무엇을', '고른 페이지와 그 하위', [el('span', { class: 'cn-set-hint', style: 'margin-top:0',
        text: '노션은 가져올 종류를 따로 고를 수 없습니다. 고른 페이지 아래의 문서를 모두 가져옵니다.' })]),
      setRow('얼마나 자주', '다시 읽는 주기', [el('span', { class: 'cn-set-hint', style: 'margin-top:0',
        text: s.enabled ? '수집기 설정에서 바꿀 수 있습니다.' : '기본 주기로 가져옵니다. 켠 뒤에 수집기 설정에서 바꿀 수 있습니다.' })]),
      setRow('어디서', '가져올 워크스페이스와 페이지', extra),
      ...(s.enabled ? [collectorLink('notion', s.collector_id)] : []),
    ]);
  };
  void paint();
  return { box: panel.box, row: panel.row };
}

// ── 자료 가져오기 · 구글(#1881 G5) ─────────────────────────────────────────────
//  슬랙·노션 카드와 같은 뼈대인데 축이 하나 더 있다: **어떤 서비스를 모을지**.
//  그게 취향 문제가 아니라 돈 문제라서다 — Gmail 은 구글 '제한범위'라 앱 심사(CASA, 연 수백~수천 달러)나
//  미검증 100명 한도를 끌고 오고, 드라이브는 그렇지 않다. 그 100 은 프로젝트 수명 누적이고 되돌릴 수 없어서,
//  안 쓰는 Gmail 을 기본으로 켜 두면 구성원 한 명이 연결할 때마다 한 칸씩 영구히 사라진다.
//  → 기본은 드라이브만. Gmail 은 사람이 명시적으로 고르고, 그 대가를 화면이 먼저 말한다.
//  (근거·수치: 지식 google-single-connect-design-1881 §9)
function googleTeamCollectCard(onState: CollectState): CollectFace {
  const panel = collectFace(onState);
  const body = panel.body;
  const openConsent = (url: string, after: () => void): void => {
    window.open(url, '_blank', 'noopener');
    toast('구글 화면에서 [허용]을 누르세요. 돌아오면 이 화면이 바뀝니다');
    window.addEventListener('focus', () => after(), { once: true });
  };
  const paint = async (): Promise<void> => {
    let s: any;
    try { s = await api('/api/ui/org/google/collect'); }
    catch (e) { body.replaceChildren(errorNote(e, '수집 상태를 불러오지 못했습니다')); return; }
    const cols: any[] = (s && s.collectors) || [];
    const of = (k: string) => cols.find((c) => c.service === k) || {};
    const drive = of('drive'), gmail = of('gmail');
    const cal = of('calendar');
    const connected = !!(s && s.connected);
    const anyOn = !!(drive.enabled || gmail.enabled || cal.enabled);

    // 서비스 선택 — 체크박스가 곧 요청 scope 다(안 고른 건 동의도 안 받는다 = 최소 권한).
    // Gmail 을 팔지 않는 게이트웨이(옛 판·판매 목록 밖)는 서버가 offered:false 로 알려 준다. 칸을 아예 내밀지 않되,
    //  **이미 켜 둔 조직에는 상태만 보여 준다**(칸이 사라지면 "왜 아직 메일이 모이지?" 를 아무도 설명 못 한다).
    //  #4211 — 지금 판은 Gmail 도 판다(2026-09-22). 이 갈래는 옛 게이트웨이·되돌림을 위해 남긴다.
    const gmailOffered = gmail.offered !== false;
    const gmailLegacy = !gmailOffered && !!gmail.enabled;
    const dChk = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const gChk = el('input', { type: 'checkbox' }) as HTMLInputElement;
    dChk.checked = drive.enabled !== false && (drive.enabled || !anyOn); // 기본 드라이브만
    gChk.checked = !!gmail.enabled;
    const calOffered = cal.offered !== false;
    const cChk = el('input', { type: 'checkbox' }) as HTMLInputElement;
    cChk.checked = !!cal.enabled;
    const picked = (): string[] => [
      ...(dChk.checked ? ['drive'] : []),
      ...(gmailOffered && gChk.checked ? ['gmail'] : []),
      ...(calOffered && cChk.checked ? ['calendar'] : []),
    ];

    const chk = el('input', { type: 'checkbox' }) as HTMLInputElement;
    chk.checked = anyOn;
    if (!(s && s.ready) && !connected) chk.disabled = true; // 시작할 길이 없다 — 눌러도 안 되는 토글을 내밀지 않는다

    const notes: string[] = [];
    if (anyOn) {
      const on = [drive.enabled ? 'Google Drive' : '', gmail.enabled ? 'Gmail' : '', cal.enabled ? '캘린더' : ''].filter(Boolean).join(' · ');
      notes.push(`${on}에서 가져오고 있습니다. 켠 사람(${(s.connected && s.connected.kind) ? '내' : '내'})의 구글 연결을 씁니다.`);
    } else if (connected) notes.push('연결돼 있습니다. 가져올 서비스를 고르고 켜면 바로 시작합니다.');
    else if (s && s.ready) notes.push('켜면 구글 화면이 열립니다. [허용]을 누르면 바로 시작합니다.');
    else notes.push('구글 연결 준비가 끝나지 않았습니다. 아래에 구글 OAuth 클라이언트 값 두 개를 입력하면 켤 수 있습니다.');

    // ★ 비용 고지 — Gmail 을 고른 순간(또는 이미 켜진 순간) 무슨 대가가 붙는지 먼저 말한다.
    // ★ 여기서 거짓말을 하지 않는 것이 중요하다. Gmail 을 뺐다고 심사·한도가 0이 되는 게 아니다 —
    //  팀 문서를 통째로 읽는 범위(drive.readonly)도 구글은 민감하게 본다. 100명은 되돌릴 수 없으므로
    //  "제한 없음"으로 읽히면 그 오해의 대가를 나중에 치른다.
    const costLine = (): string =>
      gmailLegacy
        ? 'Gmail은 구글 심사를 준비하고 있어 지금 새로 켤 수 없습니다. 이미 켜 두셨기 때문에 계속 가져옵니다.'
        : '구글 심사가 끝날 때까지는 회사 전체에서 100명까지만 연결할 수 있고, 연결한 수는 줄일 수 없습니다. 연결할 때 "확인되지 않은 앱" 경고가 나오면 [고급], [이동]을 차례로 누르세요.';
    const cost = el('p', { class: 'cn-help' }, ...uiText(costLine()));
    const repaintCost = () => cost.replaceChildren(...uiText(costLine()));
    dChk.onchange = repaintCost; gChk.onchange = repaintCost; cChk.onchange = repaintCost;

    const svcRow = el('div', { class: 'cn-sec-form' },
      el('label', { class: 'cn-toggle' }, dChk, el('span', { text: ' Google Drive 문서' })),
      ...(calOffered ? [el('label', { class: 'cn-toggle' }, cChk,
        el('span', { text: ' 캘린더 일정' }))] : []),
      ...(gmailOffered ? [el('label', { class: 'cn-toggle' }, gChk, el('span', { text: ' Gmail 메일' }))]
        : gmailLegacy ? [el('p', { class: 'cn-help' }, ...uiText('· Gmail 메일 (예전에 켠 그대로 가져오는 중)'))]
        : []));

    const extra: HTMLElement[] = [];
    // 동의는 했는데 그 서비스 범위가 빠진 경우 — 켜 봐야 상류가 거부하므로 먼저 범위를 넓히게 한다.
    const missing = [
      !drive.scope_ok && dChk.checked ? 'Google Drive' : '',
      gmailOffered && !gmail.scope_ok && gChk.checked ? 'Gmail' : '',
      calOffered && !cal.scope_ok && cChk.checked ? '캘린더' : '',
    ].filter(Boolean);
    if (connected && missing.length) {
      extra.push(el('p', { class: 'cn-help' }, ...uiText(
        `${missing.join(' · ')} 권한은 아직 허용하지 않았습니다. [권한 넓히기]를 눌러 허용하면 바로 시작합니다.`)));
    }
    if (connected) {
      // ★ 이미 가진 범위만 골라 놓고 누르면 구글 화면을 한 바퀴 돌고도 **아무것도 안 바뀐다** —
      //  그런데 화면상으론 "허용 완료"라서 사람은 됐다고 믿는다(2026-08-27 실측: 두 번 돌았는데 캘린더가
      //  안 열렸다. 캘린더 칸이 '아직 안 받았으니' 꺼진 채 시작하는데, 그걸 켜지 않고 버튼만 눌렀다).
      //  넓힐 게 없으면 구글로 보내지 말고, 무엇을 체크해야 하는지 말한다.
      const granted = (svc: string): boolean =>
        svc === 'drive' ? !!drive.scope_ok : svc === 'gmail' ? !!gmail.scope_ok : !!cal.scope_ok;
      const widenTargets = (): string[] => picked().filter((svc) => !granted(svc));
      extra.push(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '권한 넓히기',
        onclick: async () => {
          const add = widenTargets();
          if (add.length === 0) {
            const rest = [!drive.scope_ok ? 'Google Drive 문서' : '', gmailOffered && !gmail.scope_ok ? 'Gmail 메일' : '',
              calOffered && !cal.scope_ok ? '캘린더 일정' : '']
              .filter(Boolean).join(' · ');
            toast(rest ? `위에서 ${rest}${eulReul(rest)} 고른 뒤 눌러 주세요. 지금은 추가할 권한이 없습니다` : '이미 모두 허용했습니다', true);
            return;
          }
          try {
            const r: any = await api('/api/ui/org/google/collect/connect', { method: 'POST', body: JSON.stringify({ services: picked() }) });
            if (r && r.authorization_url) openConsent(r.authorization_url, () => void paint());
            else toast('구글 화면을 열지 못했습니다', true);
          } catch (e: any) { toast('구글 화면을 열지 못했습니다. ' + ((e && e.message) || ''), true); }
        } }));
    }
    //  (#4970) 클라이언트 등록은 위 «연결하는 길» 의 앱 등록 칸 한 곳에서 한다(종전 이 자리의 «클라이언트 값 저장» 칸을 그리로 모았다).
    //   ready 만 본다 — 조직에 클라이언트가 없는데 나는 예전 방식으로 연결돼 있어도 그 사실을 말해야 한다(2026-08-26 dev 실측).
    if (!(s && s.ready)) extra.push(el('p', { class: 'cn-help', say: '구글 연결 준비가 끝나지 않았습니다. 위 [연결]에서 남은 단계를 확인하세요.' }));

    chk.onchange = async () => {
      chk.disabled = true;
      const services = picked();
      if (chk.checked && services.length === 0) { toast('모을 서비스를 하나 이상 골라 주세요', true); chk.checked = false; chk.disabled = false; return; }
      try {
        const r: any = await api('/api/ui/org/google/collect', { method: 'POST', body: JSON.stringify({ enabled: chk.checked, services }) });
        if (r && r.needs_connect && r.authorization_url) {
          // 동의가 먼저다 — 구글에서 허용하고 돌아오면 다시 켜서 수집기를 만든다(멱등).
          openConsent(r.authorization_url, () => {
            void api('/api/ui/org/google/collect', { method: 'POST', body: JSON.stringify({ enabled: true, services }) })
              .then((rr: any) => { if (rr && rr.ok) toast('자료 가져오기를 켰습니다. 첫 수집은 잠시 뒤 시작됩니다'); })
              .catch(() => { /* 동의 전에 돌아옴 — 화면 갱신만 */ })
              .finally(() => void paint());
          });
        } else if (r && r.ok) {
          const skipped = (r.skipped || []) as Array<{ service: string; reason: string }>;
          if (skipped.length) toast(`${skipped.map((x) => x.service === 'gmail' ? 'Gmail' : x.service === 'calendar' ? '캘린더' : 'Google Drive').join(' · ')} 권한은 아직 허용하지 않아 켜지 못했습니다. [권한 넓히기]를 눌러 주세요`, true);
          else toast(chk.checked ? '자료 가져오기를 켰습니다. 첫 수집은 잠시 뒤 시작됩니다' : '자료 가져오기를 껐습니다');
        }
      } catch (e: any) { toast('자료 가져오기 설정을 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
      await paint();
    };
    panel.set(chk, anyOn ? '켜짐' : '꺼짐', notes, [
      setRow('무엇을', '가져올 구글 서비스', [svcRow, cost]),
      setRow('얼마나 자주', '다시 읽는 주기', [el('span', { class: 'cn-set-hint', style: 'margin-top:0',
        text: anyOn ? '수집기 설정에서 바꿀 수 있습니다.' : '기본 주기로 가져옵니다. 켠 뒤에 수집기 설정에서 바꿀 수 있습니다.' })]),
      ...(extra.length ? [setRow('어디서', '가져올 범위', extra)] : []),
      ...(anyOn ? [collectorLink('google')] : []),
    ]);
  };
  void paint();
  return { box: panel.box, row: panel.row };
}

function backLink(): HTMLElement {
  return el('a', { class: 'cn-back', href: '#/connect' }, el('span', { 'aria-hidden': 'true', glyph: '←' }), el('span', { text: '가져오기' }));
}

// ── 연결 동작 — me-logins 와 같은 경로다(엔드포인트·복귀 감지 모두). ──
//  OAuth 는 새 탭 동의 → **창 포커스 한 번**으로 복귀를 안다(타이머 폴링 없음): 이 탭으로 돌아온 순간이
//  곧 '동의가 끝났거나 그만뒀다'는 시점이라 그때 한 번만 다시 읽으면 충분하다.
async function startOAuth(svc: Svc, reload: () => void): Promise<void> {
  try {
    //  #1881 G5 — GitHub 은 MCP 서버 행이 없어 공용 창구(/me/oauth/connect)를 못 탄다. 전용 op 가 설치+인가를
    //   한 번에 여는 URL 을 준다(그 화면의 저장소 선택이 곧 접근 범위 선언이다).
    const ep = (svc as any).appConnect ? '/api/ui/org/github/connect' : '/api/ui/me/oauth/connect';
    const r: any = await api(ep, { method: 'POST', body: JSON.stringify((svc as any).appConnect ? { choose_repos: true } : { server: svc.oauth }) });
    const url = r && (r.authorization_url || r.url); // 서버는 authorization_url 을 준다(me-logins 와 동일) — r.url 만 보던 v2 는 늘 실패했다(#1881)
    if (r && r.authorized) { toast('이미 연결돼 있습니다'); reload(); return; }
    if (url) {
      window.open(url, '_blank', 'noopener');
      toast('새 탭에서 ' + svc.label + ' 로그인을 마치면 이 화면이 자동으로 갱신됩니다');
      window.addEventListener('focus', async () => {
        reload();
        if (svc.key !== 'github' || !location.hash.startsWith('#/connect/github')) return;
        const state = await api('/api/ui/org/github/collect').catch(() => null);
        if (state?.me_connected && !document.querySelector('.rc-picker') && location.hash.startsWith('#/connect/github')) {
          openRepoChoices('github', reload);
        }
      }, { once: true });
    } else { toast('연결 주소를 받지 못했습니다', true); }
  } catch (e: any) { toast('연결을 시작하지 못했습니다. ' + ((e && e.message) || ''), true); }
}

function openToken(svc: Svc, reload: (verified?: any) => void, initialImport = false): void {
  const body = el('div', { style: 'min-width:460px; max-width:560px' });
  const back = overlay(svc.label + ' 토큰 등록', body);
  document.body.append(back);
  body.replaceChildren(svcTokenForm(String(svc.token), (v?: any) => { back.remove(); reload(v); }, initialImport));
}
