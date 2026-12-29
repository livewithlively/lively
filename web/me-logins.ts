// me-logins.ts — [내 설정 ▸ 외부 서비스 관리] 패널: 서비스 로그인 · 슬랙 대화별 열람/발송 정책 · 레포 접근
//  (#1313 R38, admin.ts 에서 verbatim 분리 / #1597 서비스 로그인 UI 전면 재설계).
//  토큰 입력 폼(svcTokenForm)과 git 자격 오버레이는 자격 금고(admin-credentials.ts) 소유를 그대로 받아 쓴다 —
//   CRED_KINDS 스펙 표를 여기서 다시 만들지 않는다(단일 거처).
//
// ── #1597 재설계 — 무엇을 왜 버렸나 ────────────────────────────────────────────────
//  구조: [서비스 탭] + [＋ 서비스 연결] 탭. 두 자리의 경계가 **연결 여부가 아니라 '조직이 그 서비스를
//   OAuth 로 등록해 뒀는가'** 였다. 그래서 아직 연결 안 한 Notion·Linear·Slack 은 탭에 있고, 역시 연결
//   안 한 GitHub·Figma 는 [＋] 뒤에 숨는 — 사용자가 설명할 수 없는 분할이 생겼다(사용자 지적).
//  또 탭은 한 번에 하나만 보여줘서 "지금 뭐가 켜져 있나"를 답하려면 탭을 전부 눌러 봐야 했다. 이 화면에서
//   사람이 하는 질문은 사실상 그거 하나다.
//  그래서 경계를 **연결됨 / 연결할 수 있음** 으로 다시 긋고, 둘 다 한 화면에 편다. [＋ 서비스 연결] 은
//   가리키는 대상이 없어져(연결 가능한 서비스가 이미 다 보인다) 사라진다.
//  아이콘은 이모지 대신 서비스별 브랜드 마크를 직접 그린다(svc-icons.ts) — 대시보드 알림 타일과 같은 형태 언어.
import { api, busy, cardHead, el, errorNote, relTime, toast, uiText } from './core.js';
import { confirmDialog, overlay, skeleton } from './ui-primitives.js';
import { sectionHead } from './admin-widgets.js';
import { openGitCredentialManager, svcTokenForm } from './admin-credentials.js';
import { TOKEN_CHECK_WORD, tokenCheckOf } from './lib/connect-routes-view.js';
import { svcTile } from './svc-icons.js';
import { catalogSoon } from './lib/connect-shared.js';

// ── 지원 서비스 표 ──
//  blurb — '무엇을 허용하는 것인지'를 그대로 말한다(#1085). '나로서 …해요' 는 무슨 일이 벌어지는지 모호했다.
//  oauth = 조직이 등록해 둔 OAuth 커넥터(프록시 MCP 서버) 이름 · token = 내가 직접 붙여넣는 자격 종류.
//  appConnect — MCP 서버 행이 아니라 **전용 연결 창구**를 쓰는 앱(#1881 G5 GitHub). oauth 필드를 쓸 수 없는 이유:
//   svc.oauth 는 org_mcp_server 이름을 가리키는데 GitHub 은 그 행이 없다(도구 면을 REST 로 내렸다). 그래서
//   selfServe 판정도 oauthMap 으로는 못 하고, 연결 시작도 /api/ui/me/oauth/connect 가 아니라 전용 op 를 부른다.
//  short — 목록 카드에 싣는 «무엇을 해 주는지» 한 줄(#2243). blurb 는 상세용이라 길고, 대괄호 버튼 표기까지 들어 있어 카드엔 못 싣는다.
//  soon — 카탈로그가 «아직 준비 중»이라고 말하는 앱(이유 한 줄). 켤 길이 있어도 목록은 준비 중으로 내민다. 지금은 비어 있고,
//   환경이 아직 못 연 OAuth 앱(종전 blockedOAuth)이 사용자 눈엔 같은 «준비 중»이라 목록(#/connect)이 둘을 한 묶음으로 보여 준다.
//  hidden — 카탈로그에서 **내려 둔** 앱(이유 한 줄). 목록·요약칩·내 설정 패널 어디에도 안 세운다(#2243, 원준 2026-08-31
//   "프로메테우스랑 클로드 헤드리스 실행 빼줘"). soon 과 다른 점: soon 은 «준비 중»으로 **보이고**, hidden 은 **안 보인다**.
//   ⚠ 행을 지우지 않고 표식만 두는 이유 — 자격 종류(CRED_KINDS)·로고·상세 화면은 그대로라, 이미 토큰을 등록해 둔 사람은
//    주소(#/connect/<key>)로 들어가 교체·해제할 수 있다(헤드리스 크론이 그 토큰으로 돈다 — 관리 창구를 없애면 안 된다).
//  soonUntilReady — soon 을 **서버가 준비됐다고 말할 때까지만** 건다(#4211). 커넥터 줄의 ready=true 면 soon 을 걷는다.
//   종전엔 구글의 «준비 중» 이 여기 박혀 있어서, 게이트웨이에 릴레이·클라이언트가 갖춰져도 **코드를 다시 배포해야** 열렸다.
const LOGIN_SERVICES: Array<{ key: string; label: string; icon: string; oauth?: string; token?: string; appConnect?: string; blurb: string; short?: string; soon?: string; soonUntilReady?: boolean; whenReady?: true; hidden?: string }> = [
  { key: 'notion', label: 'Notion', icon: '📔', short: '문서를 읽고 작성합니다.', oauth: 'notion', blurb: 'AI가 내 Notion 계정에 로그인해서 직접 문서를 읽고 작성할 수 있습니다.' },
  { key: 'linear', label: 'Linear', icon: '📐', short: '이슈를 보고 만듭니다.', oauth: 'linear', blurb: 'AI가 내 Linear 계정에 로그인해서 직접 이슈를 보고 만들 수 있습니다.' },
  { key: 'slack', label: 'Slack', icon: '💬', short: '메시지를 검색하고 보냅니다.', oauth: 'slack', token: 'slack_user_token', blurb: 'AI가 내 Slack 계정에 로그인해서 직접 메시지를 검색하고 보낼 수 있습니다.' },
  // #1881 G2 — 드라이브·Gmail·캘린더 세 줄이던 것을 **한 줄**로. 구글은 한 동의 화면에서 여러 API 범위를 함께
  //  받으므로 나눌 이유가 없었다(세 줄은 곧 [연결] 3번이었다). 서버가 내려주는 커넥터도 server='google' 한 줄이다.
  //  #2243 — 구글은 «준비 중»으로 내린다(원준 2026-08-31). 매니지드에는 CP 릴레이가 없어 고객이 켤 수 없고,
  //   dev·셀프호스팅에서만 켜지는 반쪽이었다. 이미 연결해 둔 사람은 partition 이 connected 로 먼저 잡으므로
  //   «연결됨» 그대로 보인다 — 쓰던 것을 뺏지 않으면서 새로 권하지도 않는 자리다.
  //  #4211 — «준비 중» 은 이제 서버가 정한다(soonUntilReady). 매니지드에 구글 릴레이·데이터 클라이언트가 들어가면
  //   코드 배포 없이 열린다. Gmail 도 다시 판다(윤상민 2026-09-22 «일단 100명한도로 gmail 붙이자»).
  { key: 'google', label: 'Google', icon: '🔷', short: 'Drive 파일·Gmail 메일·캘린더 일정을 읽습니다.', oauth: 'google',
    soon: '구글 연결을 준비하고 있습니다. 준비가 끝나면 여기서 바로 켤 수 있습니다.', soonUntilReady: true,
    blurb: 'AI가 내 Google 계정에 로그인해서 직접 Drive 파일·Gmail 메일·캘린더 일정을 읽을 수 있습니다.' },
  //  #4211 — Outlook(Microsoft 365 회사 계정 · outlook.com 개인 계정). 서버 커넥터 이름은 'microsoft'(인증 축 — 구글의 'google' 과 같은 규약),
  //   카드 이름은 사람이 아는 앱 이름 Outlook. 앱이 준비 안 된 게이트웨이에선 서버가 그 줄을 안 내려 «준비 중»으로 선다(blockedOAuth).
  { key: 'outlook', label: 'Outlook', icon: '📧', short: '메일을 검색해 읽고 일정을 봅니다.', oauth: 'microsoft',
    blurb: 'AI가 내 Outlook 계정(Microsoft 365 · outlook.com)으로 직접 메일을 검색해 읽고 캘린더 일정을 볼 수 있습니다. 보내거나 지우지는 않습니다. 회사 계정은 회사 관리자가 한 번 허용해야 연결됩니다.' },
  //  #6921 — 파일 앱. 라이블리 앱이 준비된 곳에서만 줄이 선다(whenReady) — 준비 전에는 AI 계정으로 잇는 길뿐이라 여기서 켤 것이 없다.
  { key: 'onedrive', label: '원드라이브', icon: '☁️', short: '파일을 찾아 읽습니다.', oauth: 'onedrive-app', whenReady: true,
    blurb: 'AI가 내 원드라이브에서 파일을 찾아 읽을 수 있습니다. 바꾸거나 지우지는 않습니다. 회사 계정은 회사 관리자가 한 번 허용해야 연결될 수 있습니다.' },
  { key: 'dropbox', label: '드롭박스', icon: '📦', short: '파일을 찾아 읽습니다.', oauth: 'dropbox-app', whenReady: true,
    blurb: 'AI가 내 드롭박스에서 파일을 찾아 읽을 수 있습니다. 바꾸거나 지우지는 않습니다.' },
  { key: 'github', label: 'GitHub', icon: '🐙', short: '이슈·PR·커밋을 읽고, 이슈를 만들거나 댓글을 답니다.', token: 'github_pat', appConnect: 'github', blurb: 'AI가 내 GitHub 계정으로 이슈, PR, 커밋을 읽고, 이슈를 만들거나 댓글을 답니다. [계정으로 연결]에서 고른 저장소는 코드도 가져올 수 있습니다. 토큰을 따로 만들 필요가 없습니다.' },
  { key: 'gitlab', label: 'GitLab', icon: '🦊', short: '이슈·MR·파이프라인·위키를 다룹니다.', oauth: 'gitlab', token: 'gitlab_pat', blurb: 'AI가 내 GitLab 계정으로 이슈, MR, 파이프라인, 위키를 다룹니다. [연결]은 AI 도구용 권한만 받습니다. 저장소의 코드로 작업하려면 GitLab 정책에 따라 따로 설정해야 합니다.' },
  { key: 'clickup', label: 'ClickUp', icon: '🗂️', short: '작업을 확인합니다.', token: 'clickup_token', blurb: 'AI가 내 ClickUp 계정에 로그인해서 직접 작업을 확인할 수 있습니다.' },
  { key: 'figma', label: 'Figma', icon: '🎨', short: '디자인 파일과 코멘트를 읽습니다.', token: 'figma_token', blurb: 'AI가 내 Figma 계정으로 디자인 파일과 코멘트를 직접 읽습니다.' },
  { key: 'zotero', label: 'Zotero', icon: '📚', short: '논문과 내가 단 하이라이트·노트를 읽습니다.', token: 'zotero_token', blurb: 'AI가 내 Zotero 라이브러리에서 논문을 찾고, 그 논문에 단 하이라이트·코멘트·노트를 직접 읽을 수 있습니다. 쓰거나 지우지는 않습니다.' },
  { key: 'prometheus', label: 'Prometheus', icon: '📊', short: '지표를 조회합니다.', token: 'prometheus_bearer', hidden: '일반 사용자에게 내밀 앱이 아니다 — 목록에서 내려 둠(#2243)', blurb: 'AI가 내 Prometheus 계정에 로그인해서 직접 지표를 조회할 수 있습니다.' },
  { key: 'claude-headless', label: 'Claude (헤드리스 실행)', icon: '🤖', short: '헤드리스 분류·크론이 내 Claude 계정으로 실행됩니다.', token: 'claude_setup_token', hidden: '운영자용 자격이라 외부 앱 목록에 내밀지 않는다(#2243)', blurb: '자동으로 실행되는 분류와 에이전트 작업에 내 Claude 계정을 씁니다. 터미널에서 `claude setup-token`으로 발급한 토큰을 등록하세요. 구독 사용량에서 차감됩니다.' },
];

// ── 화면 상태 — 한 번 불러서 두 구역(연결됨/연결 가능)이 같은 사실을 본다 ──
interface SvcView {
  oauthMap: Map<string, any>;
  credMap: Map<string, any>;
  connected: any[];       // 지금 AI 가 쓸 수 있는 서비스
  available: any[];       // 내가 지금 바로 켤 수 있는 서비스
  blockedOAuth: any[];    // 관리자가 조직에 등록해야만 켤 수 있는 서비스(내 힘으로 안 되는 것) — 새 셸 목록은 이걸 «준비 중»으로 보여 준다(#2243)
  soon: any[];            // 카탈로그가 «준비 중»이라고 말한 서비스(LOGIN_SERVICES.soon) — 켤 길이 있어도 내밀지 않는다
  soonConnected: Set<string>;  // 그중 **이미 연결해 둔** 것의 key — 준비 중이라고 해서 쓰던 연결을 없는 척하지 않는다
  all: any[];             // 위 셋 전부 — 상세 화면(#/connect/<key>)이 키로 되찾을 때 쓴다
  /** #1675 ③ 헤드리스 자격의 마지막 실패(있으면). `{ at, label, task_id }`. */
  //  헤드리스 자격이 마지막으로 **실패**한 기록(서버 me/credentials). 이 파일은 더는 그리지 않는다 —
  //   그리는 자리는 [내 AI 계정](me-ai.ts headlessAuthWarn)이다. 필드는 남긴다: 이 뷰가 서버 응답을
  //   그대로 담는 자리이고, 지우면 partition 을 쓰는 다음 화면이 그 신호가 있는 줄도 모르게 된다.
  authFailure?: { at: string | null; label: string; task_id: number } | null;
}

/** 표에 없는 커넥터를 화면에 세울 최소 정보로 감싼다 — 관리자가 방금 등록한 앱이 여기로 들어온다. */
function svcFromConnector(server: string, c: any): any {
  //  이름: 커넥터 이름이 곧 사람이 아는 이름인 경우가 많다('notion' → 'Notion'). 아니면 관리자가 note 에 쓴다.
  const label = String(server || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()).trim() || server;
  const used = Array.isArray(c && c.used_by) && c.used_by.length ? ` (${c.used_by.join(', ')})` : '';
  return {
    key: server, label, icon: '',
    oauth: server,
    blurb: String((c && c.note) || `관리자가 조직에 등록한 앱입니다. 연결하면 AI가 내 ${label} 계정으로 직접 일할 수 있습니다.`) + used,
    dynamic: true,   // 표에 없던 것 — 로고가 없어 이름 첫 글자 타일로 그려진다
  };
}

function partition(oauth: any, creds: any): SvcView {
  const oauthMap = new Map<string, any>((oauth.connectors || []).map((c: any) => [c.server, c]));
  const credMap = new Map<string, any>((creds.credentials || []).filter((c: any) => c.kind !== 'aws_role_arn').map((c: any) => [c.kind, c]));
  // 같은 종류에 예전 호스트 토큰이 남아 있어도 실제로 선택한 앱 연결을 표시하고 해제한다.
  const github = (creds.credentials || []).filter((c: any) => c.kind === 'github_pat' && c.has_secret);
  if (github.length) {
    const active = github.find((c: any) => !c.scope_key && c.meta?.github_installation_id) ||
    github.find((c: any) => c.scope_key?.toLowerCase() === 'github.com') ||
    github.find((c: any) => !c.scope_key) || github[0];
    credMap.set('github_pat', { ...active, otherGithubCredential: github.length > 1 });
  }
  const oauthOn = (s: any) => !!(s.oauth && oauthMap.get(s.oauth)?.connected);
  const tokenOn = (s: any) => !!(s.token && credMap.get(s.token)?.has_secret);
  // 내 힘으로 켤 수 있나 — OAuth 는 조직 등록이 선행돼야 하고, 토큰형은 내가 붙여넣으면 그만이다.
  //  appConnect 는 조직 등록(oauthMap)이 아니라 앱 자격 유무가 관문이라 여기서는 '켤 수 있음'으로 둔다 —
  //   실제로 못 켜면 연결 시작이 409 와 함께 관리자가 할 일을 알려 준다(막다른 버튼으로 두지 않는다).
  const selfServe = (s: any) => !!((s.oauth && oauthMap.has(s.oauth)) || s.token || s.appConnect);
  //  #4211 — soonUntilReady 인 앱은 서버가 ready=true 라고 말하면 준비 중이 아니다. ready 를 **모르면**(옛 게이트웨이) 표 그대로 둔다.
  const isSoon = (s: any) => catalogSoon(s, s.oauth ? oauthMap.get(s.oauth) : null);
  const connected: any[] = [], available: any[] = [], blockedOAuth: any[] = [], soon: any[] = [];
  for (const s of LOGIN_SERVICES) {
    if (s.whenReady && !oauthMap.has(s.oauth!)) continue;
    if (s.hidden) continue;   // 내려 둔 앱 — 연결돼 있어도 세지 않는다(요약칩 «연결됨»에도 안 들어간다). 상세는 주소로만.
    //  #2243 — 준비 중은 **연결 여부보다 앞선다**. 목록의 뜻이 «라이블리가 이걸 내밀고 있나» 이기 때문이다.
    //   종전엔 connected 가 먼저라, 이미 연결해 둔 사람에겐 준비 중 표시가 영영 안 보였다(구글 실측 2026-08-31).
    //   ⚠ 그렇다고 «연결 안 됨»이 되는 건 아니다 — 카드가 연결 사실을 그대로 말하고(아래 soonConnected),
    //   상세의 판정(stateOf)은 목록 배치가 아니라 **자격 원본**을 보므로 켜져 있으면 켜진 화면 그대로다.
    if (isSoon(s)) soon.push(s);
    else if (oauthOn(s) || tokenOn(s)) connected.push(s);
    else if (selfServe(s)) available.push(s);
    else blockedOAuth.push(s);   // OAuth 전용인데 조직 미등록 → 카드로 내밀면 눌러도 안 되는 버튼이 된다
  }
  // ── 표에 없는 커넥터도 흘려보내지 않는다(원준 2026-08-21) ────────────────────────────
  //  종전엔 이 반복문이 LOGIN_SERVICES 만 돌아서, **관리자가 새 MCP 서버를 등록해도 이 화면엔 안 떴다** —
  //  코드를 고쳐 표에 한 줄 넣어야 보였다. "내가 연결한 앱·안 한 앱을 하나하나 본다"는 이 화면의 약속과
  //  어긋난다. 그래서 서버가 내려준 커넥터 중 표가 못 덮는 것을 그대로 세운다(로고만 없을 뿐 연결은 된다).
  const covered = new Set(LOGIN_SERVICES.map((s) => s.oauth).filter(Boolean) as string[]);
  for (const [server, c] of oauthMap) {
    if (covered.has(server)) continue;
    const svc = svcFromConnector(server, c);
    (c && c.connected ? connected : available).push(svc);
  }
  // #1675 ③ — 헤드리스 자격이 마지막으로 **실패**한 기록(서버가 org_task 에서 뽑아 준다). 없으면 null.
  const authFailure = creds.headless_auth_failure ?? null;
  //  준비 중인데 **이미 연결해 둔** 앱 — 화면이 «쓰던 것은 그대로 돕니다»를 말할 근거(뺏지 않는다).
  const soonConnected = new Set(soon.filter((s) => oauthOn(s) || tokenOn(s)).map((s) => s.key));
  return { oauthMap, credMap, connected, available, blockedOAuth, soon, soonConnected, authFailure, all: [...connected, ...available, ...soon, ...blockedOAuth] };
}

// ── 화면 그리기 ──
//  host 하나를 통째로 다시 그린다(상태가 서버에 있고 화면엔 없어서, 부분 갱신할 게 없다).
async function renderServices(host: any) {
  // ⚠ 여기서 host.isConnected 로 '이미 화면을 떠났나'를 거르면 안 된다 — 관리탭 셸은 detach 된 detail 노드에
  //  **먼저 그린 다음** 붙인다(admin-shell.ts). 그래서 최초 렌더 시점의 host 는 항상 미부착이고, 그걸 거르면
  //  화면이 통째로 비어 버린다(실측). OAuth 복귀 focus 훅이 뒤늦게 부르는 경우는 {once:true} 라 1회뿐이고,
  //  미부착 노드에 그리는 건 무해하다 — 막을 값이 못 된다.
  busy(host, el('div', { class: 'card' }, skeleton('연결 상태를 불러오는 중')));
  let creds: any = { credentials: [] }, oauth: any = { connectors: [] };
  try {
    creds = await api('/api/ui/me/credentials');
    oauth = await api('/api/ui/me/oauth/connectors').catch(() => ({ connectors: [] }));
  } catch (e: any) { host.replaceChildren(errorNote(e, '내 로그인을 불러오지 못했습니다')); return; }

  const v = partition(oauth, creds);
  const reload = () => renderServices(host);
  host.replaceChildren(connectedCard(v, reload), availableCard(v, reload));
}

// ── 구역 1 · 연결된 서비스 ──
function connectedCard(v: SvcView, reload: () => void) {
  const refresh = el('button', { type: 'button', class: 'btn-text', text: '새로고침', onclick: reload });
  const card = el('div', { class: 'card' },
    cardHead('연결된 서비스',
      'AI가 지금 내 계정으로 쓸 수 있는 서비스입니다. 연결은 나에게만 적용되고, 토큰 값은 저장한 뒤 다시 볼 수 없습니다.',
      v.connected.length ? el('span', { class: 'head-badge', text: String(v.connected.length) }) : null,
      refresh));
  if (!v.connected.length) {
    card.append(el('div', { class: 'svc-empty' },
      el('span', { class: 'svc-empty-t', text: '아직 연결한 서비스가 없습니다.' }),
      el('span', { class: 'svc-empty-s' }, ...uiText('아래 [연결할 수 있는 서비스]에서 하나를 고르면 AI가 그 계정으로 일할 수 있습니다.'))));
    return card;
  }
  card.append(el('div', { class: 'svc-conn-list' }, ...v.connected.map((s) => connectedRow(s, v, reload))));
  return card;
}

function connectedRow(svc: any, v: SvcView, reload: () => void) {
  const oc = svc.oauth ? v.oauthMap.get(svc.oauth) : null;
  const cred = svc.token ? v.credMap.get(svc.token) : null;
  const viaOAuth = !!oc?.connected;
  const viaToken = !!cred?.has_secret;
  const bad = viaOAuth ? null : tokenCheckOf(cred?.meta);   // (#6921) 저장돼 있어도 앱이 거절했거나 아직 확인하지 못한 토큰은 «연결됨» 이 아니다
  const box = el('div', { class: 'svc-conn' });
  const expand = el('div');   // 슬랙 대화 정책이 열리는 자리(닫혀 있으면 비어 있다)

  const acts: any[] = [];
  // 슬랙은 '연결했다 = 내 대화가 통째로 열렸다' 라서, 연결 다음에 할 일이 하나 더 있다(#1226). 그게 첫 동작.
  if (svc.key === 'slack') {
    const toggle = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '대화별 허용' });
    toggle.onclick = () => {
      if (expand.firstChild) { expand.replaceChildren(); toggle.textContent = '대화별 허용'; return; }
      expand.replaceChildren(el('div', { class: 'svc-expand' }, slackChannelPolicyCard()));
      toggle.textContent = '대화별 허용 닫기';
    };
    acts.push(toggle);
  }
  if (viaOAuth) {
    acts.push(el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '다시 연결', onclick: () => void startOAuth(svc, reload) }));
  }
  if (viaToken) {
    acts.push(el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '토큰 교체', onclick: () => openTokenForm(svc, reload) }));
  }
  acts.push(el('button', {
    type: 'button', class: 'btn-text btn-text-danger', text: '연결 해제',
    onclick: async () => {
      if (!await confirmDialog({
        title: svc.label + ' 연결을 해제할까요?', danger: true, confirmText: '연결 해제',
        message: 'AI가 이 서비스를 내 계정으로 쓰지 못하게 됩니다.',
        note: cred?.otherGithubCredential
          ? '현재 연결을 지우고 AI의 직접 사용을 끕니다. 따로 저장한 깃허브 인증 정보는 남아 있습니다.'
          : '저장해 둔 로그인 정보가 지워집니다. 다시 쓰려면 처음부터 연결해야 합니다.',
      })) return;
      try {
        if (viaOAuth) await api('/api/ui/me/oauth/disconnect', { method: 'POST', body: JSON.stringify({ server: svc.oauth }) });
        if (cred?.otherGithubCredential) await api('/api/ui/me/connect/tools', {
          method: 'POST', body: JSON.stringify({ app: svc.key, enabled: false }),
        });
        if (viaToken) await api('/api/ui/me/credential/delete', { method: 'POST', body: JSON.stringify({ kind: svc.token, scope_key: cred.scope_key || '' }) });
        toast('연결을 해제했습니다'); reload();
      } catch (e: any) { toast('연결을 해제하지 못했습니다. ' + ((e && e.message) || ''), true); }
    },
  }));

  // 메타 — 토큰형만 시각이 남는다(OAuth 커넥터 목록은 연결 여부만 알려준다). 없으면 아예 안 쓴다.
  const metaBits: string[] = [];
  if (viaToken && cred?.scope_key) metaBits.push(cred.scope_key);
  if (viaToken && cred?.last_used_at) metaBits.push('마지막 사용 ' + relTime(cred.last_used_at));
  else if (viaToken && cred?.updated_at) metaBits.push('연결 ' + relTime(cred.updated_at));

  // ⓘ #1675 의 «헤드리스 인증 실패» 배지가 여기 있었다 — **2026-09-03 에 [내 AI 계정]으로 옮겼다**
  //  (me-ai.ts headlessAuthWarn). 옮긴 게 아니라 **되살린 것**이다: 배지는 이 함수가 그리는 «연결된
  //  서비스» 행에 붙어 있었는데, #2243 이 claude-headless 를 LOGIN_SERVICES.hidden 으로 내렸고 아래
  //  partition 이 hidden 을 네 버킷 전부에서 건너뛴다 → 행이 안 만들어지니 **배지도 아무 데도 안 떴다**
  //  (주소로 여는 apps/builtin/connect/ui/detail.ts 상세에도 없었다). 죽은 코드를 남겨 두면 다음 사람이 «있다» 고 읽는다.
  //  ⚠ 그래서 이 파일에 그 배지를 되돌리지 마라 — 앱 목록에서 내린 앱은 여기서 그릴 자리가 없다.
  //   신호(me/credentials 의 headless_auth_failure)는 그대로 한 곳이고, 그리는 자리만 저쪽이다.

  box.append(
    el('div', { class: 'svc-conn-row' },
      svcTile(svc.key, svc.label, true),
      el('div', { class: 'svc-conn-main' },
        el('div', { class: 'svc-conn-nm' },
          el('span', { text: svc.label }),
          el('span', { class: 'svc-state', ...(bad ? { style: 'color:var(--warn-text)' } : {}), text: bad ? TOKEN_CHECK_WORD[bad].word : '연결됨' }),
          metaBits.length ? el('span', { class: 'svc-meta', text: metaBits.join(' · ') }) : null),
        el('div', { class: 'svc-conn-blurb' }, ...uiText(svc.blurb))),
      el('div', { class: 'svc-conn-acts' }, ...acts)),
    expand);
  return box;
}

// ── 구역 2 · 연결할 수 있는 서비스 ──
//  카드 전체가 [연결] 버튼이다 — 카드 안에 또 버튼을 넣으면 어디를 눌러야 하는지 두 번 판단하게 된다.
//  primary 버튼을 12개 늘어놓지 않는 이유도 같다(디자인시스템: 한 화면 동일 우선순위 primary 는 1개).
//  진짜 확정(토큰 저장·OAuth 동의)은 그 다음 단계에서 일어나고, primary 는 거기에 있다.
function availableCard(v: SvcView, reload: () => void) {
  const card = el('div', { class: 'card' },
    cardHead('연결할 수 있는 서비스',
      '아직 연결하지 않은 서비스입니다. 카드를 누르면 바로 연결을 시작합니다. Google과 Notion처럼 계정으로 로그인하는 서비스는 새 탭이 열리고, 나머지는 토큰을 붙여넣습니다.',
      v.available.length ? el('span', { class: 'head-badge', text: String(v.available.length) }) : null));
  if (!v.available.length) {
    card.append(el('div', { class: 'svc-empty' },
      el('span', { class: 'svc-empty-t', text: '연결할 수 있는 서비스를 모두 연결했습니다.' }),
      el('span', { class: 'svc-empty-s' }, ...uiText('새 서비스는 관리자가 조직에 등록하면 여기에 나타납니다.'))));
  } else {
    card.append(el('div', { class: 'svc-grid' }, ...v.available.map((s) => availableCardItem(s, reload))));
  }
  // 내 힘으로 못 켜는 것 — 목록에서 빼되, 왜 안 보이는지는 말해 준다(안 그러면 '왜 Gmail 이 없지?' 가 남는다).
  if (v.blockedOAuth.length) {
    card.append(el('p', { class: 'admin-hint', style: 'margin:12px 0 0' }, ...uiText(
      '관리자가 조직에 먼저 등록해야 하는 서비스는 목록에 없습니다. '
      + v.blockedOAuth.map((s) => s.label).join(' · ') + '. 필요하면 관리자에게 요청하세요.')));
  }
  return card;
}

function availableCardItem(svc: any, reload: () => void) {
  const viaOAuth = !!svc.oauth;
  const btn = el('button', { type: 'button', class: 'svc-card' },
    el('span', { class: 'svc-card-top' }, svcTile(svc.key, svc.label, false), el('span', { class: 'svc-card-nm', text: svc.label })),
    el('span', { class: 'svc-card-blurb' }, ...uiText(svc.blurb)),
    el('span', { class: 'svc-card-cta', text: viaOAuth ? '계정으로 연결' : '토큰으로 연결' }));
  btn.onclick = () => { if (viaOAuth) void startOAuth(svc, reload); else openTokenForm(svc, reload); };
  return btn;
}

// ── 연결 동작 ──
//  OAuth — 새 탭에서 동의를 받고 온다. 돌아왔는지는 타이머로 캐묻지 않고 **창 포커스 한 번**으로 안다:
//   사용자가 이 탭으로 돌아오는 순간이 곧 '동의 끝났거나 그만뒀다' 는 시점이라, 그때 한 번만 다시 읽으면 된다.
async function startOAuth(svc: any, reload: () => void) {
  try {
    const r = await api('/api/ui/me/oauth/connect', { method: 'POST', body: JSON.stringify({ server: svc.oauth }) });
    if (r.authorized) { toast('이미 연결되어 있습니다'); reload(); return; }
    window.open(r.authorization_url, '_blank', 'noopener');
    toast('새 탭에서 로그인하고 동의하세요. 이 화면으로 돌아오면 자동으로 반영됩니다');
    window.addEventListener('focus', () => reload(), { once: true });
  } catch (e: any) { toast('연결을 시작하지 못했습니다. ' + ((e && e.message) || ''), true); }
}

// 토큰 — 모달로 받는다. 인라인으로 펼치면 그리드가 밀려 다른 카드 위치가 흔들린다.
function openTokenForm(svc: any, reload: () => void) {
  const host = el('div', { class: 'svc-form-host', style: 'min-width:min(460px, 78vw)' });
  const back = overlay(svc.label + ' 연결', host);
  host.append(svcTokenForm(svc.token, () => { back.remove(); reload(); }));
}

// ── [Slack] 대화별 열람·발송 허용(#1226 · 기본값 재설계 #1262) ──
//  체크를 끄면 그 대화는 AI 의 슬랙 호출에서 걸러진다(게이트웨이가 요청을 막고 응답에서 지운다).
//  #1262: **기본값이 대화 종류로 갈린다** — 공개 채널은 열려 있고, 비공개·그룹DM·DM 은 닫혀 있다.
//   그래서 화면이 '지금 켜져 있나' 만 보여주면 부족하다. 왜 그 상태인지(기본값인지 내가 바꾼 건지)를 같이
//   보여줘야 하고, **규칙 자체를 화면에서 설명해야 한다** — 이건 슬랙 기능이 아니라 우리가 만든 동작이라,
//   설명이 없으면 사람은 "왜 AI 가 이 채널을 못 읽지?" 를 알아낼 방법이 아예 없다.
const CH_TYPE_LABEL: Record<string, string> = { public: '공개', private: '비공개', group_dm: '그룹 DM', dm: 'DM', unknown: '목록 밖' };

// 규칙 설명 — 기술 용어 없이. '무엇이 기본인지 · 왜 그런지 · 새로 생기는 대화는 어떻게 되는지' 세 가지를 답한다.
function channelRuleExplainer() {
  const rule = (icon: string, title: string, body: string) => el('div', { style: 'display:flex; gap:9px; align-items:flex-start; padding:7px 0' },
    el('span', { style: 'font-size:15px; line-height:1.35', text: icon }),
    el('span', { style: 'display:flex; flex-direction:column; gap:1px' },
      el('span', { class: 'mini-title', text: title }),
      el('span', { class: 'mini-meta' }, ...uiText(body))));
  return el('div', { style: 'margin:0 0 12px' },
    el('p', { class: 'admin-hint', style: 'margin:0 0 4px' }, ...uiText(
      '슬랙에서는 특정 채널만 빼고 허용할 수 없습니다. 한 번 연결하면 내가 볼 수 있는 대화를 모두 읽을 수 있습니다. '
      + '그래서 라이블리가 대신 걸러 줍니다. 아무것도 설정하지 않아도 아래 규칙이 자동으로 적용됩니다.')),
    rule('🌐', '공개 채널: 처음부터 읽을 수 있습니다',
      'AI 가 읽고 보낼 수 있습니다. 워크스페이스 사람이면 누구나 볼 수 있는 대화라 기본을 열어 둡니다. 보여주고 싶지 않으면 체크를 끄세요.'),
    rule('🔒', '비공개 채널, 그룹 DM, 1:1 DM: 켜기 전에는 읽을 수 없습니다',
      'AI 가 읽지도, 보내지도 못합니다. 필요한 대화만 직접 체크를 켜서 여세요.'),
    el('p', { class: 'admin-hint', style: 'margin:6px 0 0' }, ...uiText(
      '나중에 새로 만들거나 초대받은 대화에도 같은 규칙을 적용합니다. 비공개 대화는 내가 직접 켜기 전까지 읽을 수 없습니다. '
      + '연결만 해 두고 잊어버려도 사적인 대화가 새지 않습니다.')));
}

function slackChannelPolicyCard() {
  const listBox = el('div', { class: 'svc-list' });
  const summary = el('p', { class: 'admin-hint', style: 'margin:0 0 10px' }, ...uiText('불러오는 중…'));
  const search = el('input', { type: 'search', placeholder: '채널 이름으로 찾기', style: 'max-width:260px' });
  const notice = el('div');
  let all: any[] = [];

  const label = (c: any) => (c.type === 'dm' || c.type === 'group_dm' ? c.name : '#' + String(c.name || '').replace(/^#/, ''));
  const isDefault = (c: any) => c.allow_read === c.default_read && c.allow_write === c.default_write;
  let connected = true;
  const paint = () => {
    // '목록이 비었다'를 '전부 허용'이라고 말하면 거짓 안심이 된다 — 연결이 없어서 못 읽은 것과 구분한다.
    if (!connected) { summary.replaceChildren(...uiText('슬랙 연결을 확인하지 못했습니다. 위에서 [연결]을 마치면 내가 속한 대화가 여기에 나옵니다.')); return; }
    if (!all.length) { summary.replaceChildren(...uiText('내가 속한 대화를 찾지 못했습니다. 슬랙에서 채널에 참여한 뒤 [새로고침]하세요.')); return; }
    // 사람이 알고 싶은 건 '몇 개가 AI 에게 열려 있나' 다. 닫힌 개수는 그 나머지로 자연히 읽힌다.
    const open = all.filter((c) => c.allow_read).length;
    const closed = all.length - open;
    summary.replaceChildren(...uiText(
      `대화 ${all.length}개 중 AI 가 읽을 수 있는 건 ${open}개입니다`
      + (closed ? `. 나머지 ${closed}개는 읽을 수 없습니다.` : '.')));
  };
  const rowOf = (c: any) => {
    const mk = (checked: boolean) => { const b = el('input', { type: 'checkbox' }); b.checked = checked; return b; };
    const readChk = mk(c.allow_read), writeChk = mk(c.allow_write);
    const badges = el('span', { style: 'display:inline-flex; gap:4px; align-items:center' });
    const resetWrap = el('span');
    const paintRow = () => {
      badges.replaceChildren(
        el('span', { class: 'pill', text: CH_TYPE_LABEL[c.type] || c.type }),
        // 기본값 그대로면 굳이 배지를 달지 않는다(대부분이 그 상태라 시끄럽기만 하다).
        ...(isDefault(c) ? [] : [el('span', { class: 'pill', text: '직접 설정' })]));
      resetWrap.replaceChildren(...(isDefault(c) ? [] : [el('button', {
        class: 'btn-text', text: '기본값으로',
        onclick: () => { readChk.checked = c.default_read; writeChk.checked = c.default_write; void save(); },
      })]));
    };
    const save = async () => {
      readChk.disabled = writeChk.disabled = true;
      try {
        await api('/api/ui/me/channel-policy', { method: 'POST', body: JSON.stringify({
          system: 'slack', channel_id: c.id, channel_name: c.name,
          // 대화 종류 — 서버가 '기본값과 같아졌는지'를 판정하고, 집행 때 쓸 종류 캐시도 이 값으로 채운다.
          channel_type: c.type,
          // DM 은 상대 user_id 도 보낸다 — 슬랙이 DM 을 U… 로도 열어서, 이게 없으면 그 경로로 차단이 뚫린다.
          ...(c.peer_id ? { peer_id: c.peer_id } : {}),
          allow_read: readChk.checked, allow_write: writeChk.checked }) });
        c.allow_read = readChk.checked; c.allow_write = writeChk.checked;
        paintRow(); paint();
      } catch (e: any) {
        readChk.checked = c.allow_read; writeChk.checked = c.allow_write;   // 저장 실패 = 화면도 되돌린다(거짓 안심 방지)
        toast('저장하지 못했습니다. ' + ((e && e.message) || ''), true);
      }
      readChk.disabled = writeChk.disabled = false;
    };
    readChk.addEventListener('change', () => void save());
    writeChk.addEventListener('change', () => void save());
    const box = (chk: any, text: string) => el('label', { style: 'display:inline-flex; align-items:center; gap:5px; font-size:12.5px; color:var(--ink-sub); cursor:pointer' }, chk, el('span', { text }));
    paintRow();
    return el('div', { class: 'svc-item' },
      el('span', { class: 'svc-item-main' },
        el('span', { class: 'mini-title' }, el('span', { text: label(c) }), badges),
        c.from_policy ? el('span', { class: 'mini-meta' }, ...uiText('지금 내 대화 목록에 없습니다. 나갔거나 볼 권한이 없는 대화이며, 설정만 남아 있습니다.')) : null),
      el('span', { class: 'svc-item-actions' }, resetWrap, box(readChk, '열람'), box(writeChk, '발송')));
  };
  const draw = () => {
    const q = String(search.value || '').trim().toLowerCase();
    const rows = all.filter((c) => !q || String(c.name || '').toLowerCase().includes(q) || String(c.id).toLowerCase().includes(q));
    listBox.replaceChildren(...(rows.length ? rows.map(rowOf) : [el('p', { class: 'admin-hint', style: 'margin:0' }, ...uiText('찾는 대화가 없습니다.'))]));
  };
  search.addEventListener('input', draw);

  const load = async () => {
    let d: any;
    try { d = await api('/api/ui/me/slack/channels'); }
    catch (e: any) { summary.replaceChildren(); listBox.replaceChildren(errorNote(e, '대화 목록을 불러오지 못했습니다')); return; }
    all = d.channels || [];
    connected = d.connected !== false;
    const notes: any[] = [];
    // 목록을 못 받은 경우에도 이미 저장된 설정은 보여 준다 — 그래야 잘못 걸어 둔 차단을 풀 수 있다.
    if (d.error) notes.push(el('p', { class: 'admin-hint', style: 'margin:0 0 8px' }, ...uiText('슬랙에서 대화 목록을 받지 못했습니다(' + d.error + '). 아래는 이미 저장해 둔 설정입니다.')));
    if (d.warning) notes.push(el('p', { class: 'admin-hint', style: 'margin:0 0 8px' }, ...uiText(d.warning)));
    notice.replaceChildren(...notes);
    paint(); draw();
  };
  void load();

  // 카드가 아니라 '연결된 슬랙 행에 딸린 상세' 다 — 카드 안 카드를 만들지 않는다(디자인시스템 금지 §9).
  return el('div', {},
    cardHead('대화별 열람 · 발송 허용', 'AI 가 내 슬랙에서 무엇을 읽고 어디로 보낼 수 있는지 대화 단위로 정합니다. 여기서 끄면 게이트웨이가 AI 의 슬랙 요청에서 그 대화를 걸러냅니다.'),
    channelRuleExplainer(),
    notice, summary,
    el('div', { class: 'admin-actions', style: 'margin:0 0 10px' }, search, el('button', { class: 'btn-text', text: '새로고침', onclick: () => void load() })),
    el('div', { style: 'max-height:420px; overflow:auto' }, listBox));
}

// ── [내 설정 ▸ 외부 서비스 관리] — member_secret vault + OAuth 연결 + git 인증 ──
async function myLoginsSection(detail) {
  // 제목은 카드 밖에 고정하고, 서비스 카드 두 장만 안쪽 host 가 다시 그린다.
  const svcHost = el('div', { class: 'admin-stack' });
  const gitCard = el('div', { class: 'card' },
    cardHead('리포지토리 접근', '코드 저장소(GitHub·GitLab)에서 클론·푸시할 때 쓰는 SSH 키·토큰입니다. 코드 작업을 하지 않으면 설정하지 않아도 됩니다.', el('span', { class: 'head-badge head-badge-aud', text: '개발자용' })),
    el('div', { class: 'admin-actions' },
      el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'git 인증 관리', onclick: () => openGitCredentialManager('me') })));
  detail.replaceChildren(
    sectionHead('외부 서비스 관리', 'AI가 내 계정으로 외부 서비스를 직접 쓸 수 있게 연결하고, 연결한 뒤 어디까지 허용할지 정합니다. 여기 설정은 나에게만 적용됩니다. 자료를 워크스페이스가 함께 보는 자료함으로 가져오는 것은 가져오기 화면의 자료 가져오기가 따로 합니다.'),
    el('div', { class: 'admin-stack' }, svcHost, gitCard));
  await renderServices(svcHost);
}

export {
  CH_TYPE_LABEL,
  LOGIN_SERVICES,
  channelRuleExplainer,
  myLoginsSection,
  partition,          // #1719 새 셸 [외부 앱 연결](apps/builtin/connect/ui/detail.ts)이 **같은 판정**을 쓴다 — 표도 술어도 두 벌이 되면 어긋난다
  renderServices,     // 클래식 셸 [외부 서비스 관리]의 본체. 새 셸은 #/connect 가 그 자리다(2026-09-03 내 프로필 창 탭 제거)
  slackChannelPolicyCard,
};
export type { SvcView };
