// admin-credentials.ts — 자격(커넥터 로그인) 금고 UI + git 자격 창 (#1313 R38 · 화면은 #6702).
//  ⭐ CRED_KINDS — 자격 종류 스펙 표의 **단일 거처**다. 관리자 폼(credVaultCard·도구 창의 로그인 칸)과 개인 폼
//   (me-logins.ts 의 서비스 탭 → svcTokenForm)이 같은 표를 본다. 표가 두 벌이 되면 한쪽에만 종류가 늘어
//   조용히 어긋난다 — 그래서 여기 한 곳에만 둔다.
//  소비자 import 문을 지키려고 admin.ts 가 아래 전부를 그대로 재수출한다.
import { api, el, memberCombo, secretInput, secretRow, state, toast, uiText } from './core.js';
import { startTokenImport, tokenImports } from './lib/import-collection.js';
import { sectionHead } from './admin-widgets.js';
import { ask, button, copy, dialog, failed, group, input, item, loading, mono, none, notice, paint, row, segment, select, status, tag, toggle, value, type Kid } from './settings-ui.js';

// git 자격 창(#540) — 레포 클론·세션 git 용 SSH/HTTPS 자격. scope='me'(본인 자가등록) | 'gateway'(조직 머신계정·admin).
//  SSH 는 서버가 키페어를 만들고 **공개키만** 보여준다(사용자가 GitHub 에 등록 — 개인키는 서버 밖으로 안 나감). HTTPS 는 토큰 저장.
//  provision 클론은 요청 멤버 자격(없으면 gateway)을 주입, 세션 안 git 은 SSH 키를 멤버 홈에서, HTTPS 토큰을 서버에서 쓸 때마다 받는다(#6807).
function openGitCredentialManager(scope: 'me' | 'gateway') {
  const gw = scope === 'gateway', base = gw ? '/api/ui/org/git-credential' : '/api/ui/me/git-credential';
  const host = el('div', {}, loading()) as HTMLElement;
  const cur = { kind: 'ssh' as 'ssh' | 'https', host: 'github.com', user: '', token: '' };
  let got: any = null, bad: unknown = null;
  const load = async (): Promise<void> => {
    try { got = await api(base); bad = null; } catch (e) { bad = e; }
    draw();
  };
  const drop = async (c: any): Promise<void> => {
    if (!await ask({ title: `${c.host} 로그인을 삭제할까요?`, body: '이 로그인으로 받던 저장소를 더 받아 올 수 없게 됩니다.', yes: '삭제', danger: true })) return;
    await api(base + '/delete', { method: 'POST', body: JSON.stringify({ host: c.host }) });
    toast('삭제했습니다.'); await load();
  };
  const save = async (): Promise<void> => {
    const https = cur.kind === 'https', payload: any = { kind: cur.kind, host: cur.host.trim() || 'github.com' };
    if (https) {
      if (!cur.token.trim()) { toast('토큰을 붙여 넣어 주세요.', true); return; }
      payload.token = cur.token; if (cur.user.trim()) payload.username = cur.user.trim();
    }
    await api(base, { method: 'POST', body: JSON.stringify(payload) });
    cur.token = ''; toast(https ? '토큰을 저장했습니다.' : 'SSH 키를 만들었습니다. 위의 공개 키를 Git 서버에 등록해 주세요.'); await load();
  };
  const draw = (): void => {
    if (bad) { paint(host, failed(bad, 'Git 로그인을 불러오지 못했습니다', () => void load())); return; }
    const creds = (got.credentials || []) as any[], ready = !!got.encryption_ready;
    paint(host,
      ready ? null : notice('bad', NO_KEY),
      group('등록한 로그인', null, creds.length ? creds.map((c) => {
        const pub = c.kind === 'ssh' && c.ssh_public_key, acts = [pub ? copy(c.ssh_public_key, '공개 키 복사') : null, button('삭제', () => drop(c), '', { label: c.host + ' 삭제' })];
        return pub ? row(c.host, { wide: true, right: acts, help: '이 공개 키를 Git 서버에 등록합니다. GitHub는 저장소 Settings의 Deploy keys, GitLab은 저장소 Settings의 Repository에 있는 Deploy keys나 계정의 SSH keys에 넣습니다.' }, mono(c.ssh_public_key)) : row(c.host, { sub: c.kind === 'ssh' ? 'SSH 키' : 'HTTPS 토큰' }, acts);
      }) : none()),
      group('로그인 추가', { foot: [el('span', { style: 'flex:1' }), button(cur.kind === 'ssh' ? 'SSH 키 만들기' : '저장', save, 'primary', { disabled: !ready })] },
        row('방식', { help: 'SSH 키는 서버가 만들고 공개 키만 보여 줍니다. 개인 키는 서버 밖으로 나가지 않습니다.' }, segment([['ssh', 'SSH 키'], ['https', 'HTTPS 토큰']], cur.kind, (v) => { cur.kind = v as 'ssh' | 'https'; draw(); })),
        row('서버 주소', { help: 'GitHub, GitLab, 회사가 직접 운영하는 Git 서버를 쓸 수 있습니다. HTTPS가 막힌 서버는 SSH 키로 등록합니다.' }, input(cur.host, (v) => { cur.host = v; }, { placeholder: 'github.com' })),
        cur.kind === 'https' ? [row('사용자 이름', { help: 'GitHub 토큰은 비워도 됩니다. GitLab은 보통 계정 이름을 적습니다.' }, input(cur.user, (v) => { cur.user = v; }, { placeholder: '선택' })),
          row('토큰', null, secret(cur.token, (v) => { cur.token = v; }))] : null));
  };
  dialog({ title: gw ? '서버가 쓰는 Git 로그인' : '내 Git 로그인', body: host,
    help: gw ? '저장소를 받을 때 요청한 구성원의 로그인이 없으면 이 로그인을 씁니다.' : '비공개 저장소를 받을 때와 세션 안에서 Git을 쓸 때 이 로그인을 씁니다.' });
  void load();
}

// ── 자격(커넥터 로그인) 금고(#746 P1) — 능동 커넥터가 쓰는 per-user 토큰. ──
//  종류마다 필요한 칸만 보이고, 헤더 형식은 표가 갖는다. 목록에는 등록됐다는 것만 보인다(값 비노출).
//  #1881 F9 — steps·scopes 축: 발급 화면을 옮겨 다니며 읽어야 해서 순서와 켜야 할 권한을 나눠 적는다.
//   토큰 발급 화면에서 체크박스를 하나 빠뜨리는 것이 이 경로의 대표 실패였다(2026-08-26 실측: 팀 열거 403).
interface CredKind { kind: string; label: string; /** 공용 로그인일 때 쓰는 곳. */ use?: string; secretLabel: string; secretPh?: string; scope?: string; scopePh?: string; meta?: Record<string, string>; help?: string; docUrl?: string; memberOnly?: boolean;
  steps?: string[]; scopes?: Array<{ name: string; why: string }>;
  /** 비밀 아닌 부속 칸 하나(meta[key]) — 예: Anthropic 워크스페이스 id. 값이 있으면 meta 에 실려 저장된다. */
  metaField?: { key: string; label: string; placeholder?: string; help?: string } }
const CRED_KINDS: CredKind[] = [
  { kind: 'gitlab_pat', label: 'GitLab 개인 토큰', secretLabel: 'GitLab 토큰', secretPh: 'glpat-', scope: 'GitLab 서버 주소', scopePh: 'git.example.com', docUrl: 'https://gitlab.com/-/user_settings/personal_access_tokens', meta: { auth_header: 'PRIVATE-TOKEN', token_prefix: '' },
    help: 'GitLab 프로필의 Preferences, Access Tokens에서 만들고 read_api와 read_repository를 켭니다. GitLab 서버를 여러 개 쓰면 서버 주소로 나눠 적습니다. 저장소를 SSH로 받더라도 저장소 목록은 이 토큰으로 불러옵니다.' },
  { kind: 'github_pat', label: 'GitHub 토큰', secretLabel: 'GitHub 토큰', secretPh: 'ghp_ 또는 github_pat_', scope: 'GitHub 서버 주소', scopePh: 'github.com', docUrl: 'https://github.com/settings/tokens', meta: { auth_header: 'Authorization', token_prefix: 'Bearer ' },
    help: 'GitHub의 Settings, Developer settings, Personal access tokens에서 만듭니다. classic은 repo, fine-grained는 Metadata read를 켭니다. 저장소를 SSH로 받더라도 저장소 목록은 이 토큰으로 불러옵니다.' },
  { kind: 'slack_user_token', label: 'Slack 사용자 토큰', secretLabel: 'Slack 토큰', secretPh: 'xoxp-', help: '메시지 검색에는 봇 토큰이 아니라 xoxp로 시작하는 사용자 토큰이 필요합니다. 토큰 주인이 들어가 있는 채널만 검색됩니다.', docUrl: 'https://api.slack.com/apps' },
  // notion_token·google_oauth_refresh 제거(#746) — 이 서비스는 OAuth 커넥터(관리탭 MCP 서버)로 연결. 정적 토큰 슬롯은 중복·미사용(죽은 옵션)이었음.
  { kind: 'clickup_token', label: 'ClickUp 토큰', secretLabel: 'ClickUp 토큰', secretPh: 'pk_', meta: { token_prefix: '' }, help: 'ClickUp의 Settings, Apps에서 만드는 개인 API 토큰입니다.', docUrl: 'https://app.clickup.com/settings/apps' },
  { kind: 'prometheus_bearer', label: 'Prometheus 토큰', secretLabel: 'Bearer 토큰' },
  { kind: 'figma_token', label: 'Figma 토큰', secretLabel: 'Figma 토큰', secretPh: 'figd_', meta: { auth_header: 'X-Figma-Token', token_prefix: '' },
    help: '디자인 파일의 코멘트를 읽습니다.',
    docUrl: 'https://www.figma.com/settings',
    steps: [
      'Figma 오른쪽 위의 내 프로필에서 **Settings**를 엽니다.',
      '왼쪽 메뉴에서 **Security**를 엽니다.',
      '**Personal access tokens**에서 [Generate new token]을 누릅니다.',
      '**file_comments:read, file_content:read, file_metadata:read, current_user:read, folders:read**를 켭니다. 빠뜨리면 저장은 되지만 나중에 수집이 실패합니다.',
      'figd_로 시작하는 토큰을 복사해 토큰 칸에 붙여 넣고 저장합니다.',
    ],
    scopes: [
      { name: 'file_comments:read', why: '코멘트를 읽는 데 꼭 필요합니다' },
      { name: 'file_content:read', why: '코멘트가 가리키는 화면' },
      { name: 'file_metadata:read', why: '파일 이름' },
      { name: 'current_user:read', why: '연결된 계정 확인' },
      { name: 'folders:read', why: '팀 전체를 한 번에 모을 때만 필요합니다' },
    ] },
  //  Zotero — 개인 API 키. 키 화면의 칸은 «허용범위» 이름이 아니라 체크박스 문구라 scopes 대신 그 문구 그대로를 순서에 적는다.
  //   설정 메뉴 이름은 계정마다 «Feeds/API»·«Security» 로 달라 보여(2025 포럼 실측) 메뉴 대신 주소로 보낸다.
  { kind: 'zotero_token', label: 'Zotero API 키', secretLabel: 'Zotero API 키', secretPh: '24자 영숫자', meta: { auth_header: 'Zotero-API-Key', token_prefix: '' },
    help: '논문의 서지와 내가 단 하이라이트, 코멘트, 노트를 읽습니다.',
    docUrl: 'https://www.zotero.org/settings/keys/new',
    steps: [
      '[발급 페이지 열기]로 zotero.org의 키 만들기 화면을 엽니다.',
      'Personal Library에서 **Allow library access**와 **Allow notes access**를 켭니다. 노트 권한은 따로라서 빠뜨리면 노트가 들어오지 않습니다.',
      '연구실 그룹도 모으려면 Default Group Permissions를 **Read Only**로 둡니다. 쓰기 권한은 켜지 않습니다.',
      '[Save Key]를 누르면 나오는 키를 복사해 키 칸에 붙여 넣고 저장합니다. 키는 이때 한 번만 보입니다.',
    ] },
  // #4488 앱 v2-9 — 앱 AI 실행(/_lively/ai/runs)의 워크스페이스 기본 실행 계정. owner=gateway(조직 통합)로만 저장한다 — 코어 ai-runs/live.ts 의 ANTHROPIC_KEY_KIND.
  //  구성원 개인 오버라이드 자리는 없다(앱 AI 실행은 «워크스페이스 API 키 또는 본인 구독» 둘뿐 · 설계 §12 ④).
  { kind: 'anthropic_api_key', label: 'Anthropic API 키', use: '앱의 AI 실행', secretLabel: 'API 키', secretPh: 'sk-ant-',
    docUrl: 'https://console.anthropic.com/settings/keys',
    metaField: { key: 'workspace_id', label: 'Anthropic 작업 공간 번호', placeholder: 'wrkspc_',
      help: '작업 공간 안에서 만든 키면 비워 둡니다. 조직 단위 키나 계정 연동 키는 콘솔의 Settings, Workspaces에서 번호를 복사해 넣어야 합니다.' },
    help: '앱이 AI를 쓸 때의 기본 계정입니다. 앱마다 정한 하루 사용량 안에서 모든 요청을 이 키로 처리합니다. 없으면 요청한 사람의 Claude 구독으로만 실행합니다. Claude 구독과 다른 계정이라 콘솔에서 크레딧을 따로 충전해야 합니다.',
    steps: [
      'console.anthropic.com에 로그인합니다. 계정이 없으면 가입하면서 조직을 만듭니다.',
      '**Settings, Billing**에서 결제 수단과 선불 크레딧을 넣습니다. 크레딧이 없으면 키가 있어도 요청이 거절됩니다.',
      '**Settings, API Keys**에서 [Create Key]를 누릅니다.',
      'sk-ant-로 시작하는 키를 복사해 키 칸에 붙여 넣고 저장합니다. 키는 이때 한 번만 보입니다.',
    ] },
  // #6183 자동 소환 v2 의 결정모델 읽는 방식(reader=decision) — Microsoft Decision-1.1 · OpenAI luna 를 OpenRouter Decisions 로 부른다.
  //  owner=gateway(조직 통합)로만 읽는다(v6/recall-v2-reader.ts DECISION_KEY_KIND) — 구성원 개인 칸에 넣어도 쓰이지 않는다.
  { kind: 'openrouter_api_key', label: 'OpenRouter API 키', use: '지식 고르기', secretLabel: 'API 키', secretPh: 'sk-or-v1-',
    docUrl: 'https://openrouter.ai/settings/keys',
    help: 'AI에게 줄 지식을 고르는 모델을 OpenRouter로 쓸 때 필요합니다. 요청할 때마다 직전 대화의 끝부분, 요청, 후보 지식의 일부가 OpenRouter를 거쳐 Microsoft(Azure)와 OpenAI로 갑니다. 데이터를 학습하거나 보관하는 회사로는 보내지 않게 요청합니다. 요청마다 약 $0.002가 듭니다.',
    steps: [
      'openrouter.ai에 로그인하고 **Credits**에서 선불 크레딧을 넣습니다. 잔액이 없으면 요청이 거절되고 Haiku가 대신 지식을 고릅니다.',
      '**Settings, Privacy**에서 학습과 프롬프트 기록이 꺼져 있는지 확인합니다.',
      '**Keys**에서 [New key]를 누르고 월 한도(Credit limit)를 정합니다.',
      'sk-or-v1-로 시작하는 키를 복사해 키 칸에 붙여 넣고 저장합니다. 키는 이때 한 번만 보입니다.',
    ] },
  // #6183 결정모델 예산 — OpenRouter 잔액(GET /v1/credits)은 일반 키로는 안 읽힌다(403). 이 키는 잔액을 읽는 데만 쓴다(v6/recall-v2-budget.ts).
  { kind: 'openrouter_management_key', label: 'OpenRouter 관리 키', use: '잔액 보기', secretLabel: '관리 키', secretPh: 'sk-or-v1-',
    docUrl: 'https://openrouter.ai/settings/management-keys',
    help: 'OpenRouter 잔액이 바닥나기 전에 알리는 데만 씁니다. 없으면 키의 월 한도만 봅니다. 관리 키는 다른 키를 만들고 지울 수 있는 권한이므로 다른 곳에 쓰지 않습니다.',
    steps: [
      'openrouter.ai에 로그인하고 **Settings, Management keys**에서 [Create]를 누릅니다.',
      'sk-or-v1-로 시작하는 키를 복사해 키 칸에 붙여 넣고 저장합니다. 키는 이때 한 번만 보입니다.',
    ] },
  // #1101(b)/#1299 — 헤드리스 claude -p(위탁) 실행 인증. task-scheduler 가 requester 의 member_secret(kind=claude_setup_token)을 CLAUDE_CODE_OAUTH_TOKEN 으로 리스한다. member 전용(격리 박스엔 공유 폴백 없음 — #1014) → 조직 자격 폼에선 숨긴다(memberOnly).
  //  ⚠ kind 는 member-secret-store 의 KIND_RE(소문자·숫자·_)를 지켜야 한다 — 하이픈이면 저장 단계에서 거부된다(#1299 초판 결함).
  { kind: 'claude_setup_token', label: 'Claude 자동 실행 토큰', secretLabel: 'Claude 토큰', secretPh: 'sk-ant-oat', help: 'Claude에 로그인한 컴퓨터의 터미널에서 claude setup-token을 실행하면 나오는 토큰입니다. 사람 없이 실행되는 내 작업이 이 토큰으로 내 Claude 계정을 씁니다. 사용량은 내 구독에서 나가고, 다른 구성원에게는 보이지 않습니다.', memberOnly: true },
  // #4012 T2 — codex 는 무인 토큰이 따로 없어 ChatGPT 로그인 파일(auth.json) 통째가 자격이다. 중앙 맥락 잡(증류·분류·관리)이
  //  이 파일로 내 ChatGPT 계정으로 돈다. 판 안에서 토큰이 갱신되면 저장본이 새것으로 바뀐다(같은 계정일 때만).
  { kind: 'codex_auth_json', label: 'Codex 로그인 파일', secretLabel: 'auth.json 내용', secretPh: '{"tokens":{', memberOnly: true,
    help: '중앙 컴퓨터에서 자료를 정리하는 작업이 이 파일로 내 ChatGPT 계정을 씁니다. 사용량은 내 구독에서 나갑니다. 로그인이 갱신되면 저장된 내용도 새것으로 바뀝니다.',
    steps: [
      '내 컴퓨터의 터미널에서 따로 로그인합니다. 평소 쓰는 로그인과 나눠야 한쪽이 갱신될 때 다른 쪽이 끊기지 않습니다. macOS와 Linux는 mkdir -p ~/.codex-central && CODEX_HOME=~/.codex-central codex login 을, Windows PowerShell은 mkdir $HOME\\.codex-central; $env:CODEX_HOME="$HOME\\.codex-central"; codex login 을 실행합니다.',
      '로그인 파일을 엽니다. macOS와 Linux는 cat ~/.codex-central/auth.json 을, Windows PowerShell은 Get-Content $HOME\\.codex-central\\auth.json 을 실행합니다.',
      '나온 내용을 모두 복사해 아래 칸에 붙여 넣고 저장합니다. 저장하면 어느 ChatGPT 계정인지 알려 줍니다.',
    ] },
];
const AWS_REGIONS = ['ap-northeast-2', 'ap-northeast-1', 'us-east-1', 'us-west-2', 'eu-west-1', 'eu-central-1', 'ap-southeast-1'];
const specOf = (kind: string): CredKind | undefined => CRED_KINDS.find((x) => x.kind === kind);

/** 비밀값 칸. 이 사이트 계정의 비밀번호가 아니라서 type=password 를 쓰지 않는다(#1250). 저장된 값은 받아오지도 보이지도 않는다. */
export function secret(cur: string, type: (v: string) => void, placeholder = '토큰 붙여넣기', label?: string): HTMLElement {
  const i = secretInput({ class: 'st-ip', placeholder, 'aria-label': label });
  i.value = cur;
  i.addEventListener('input', () => type(i.value));
  const r = secretRow(i);
  r.classList.add('st-x-tool-sec');
  return r;
}
const link = (text: string, href: string): HTMLElement => el('a', { class: 'st-lk', href, target: '_blank', rel: 'noopener', text });
export const stepsList = (steps: readonly string[], line: (s: string) => any[] = uiText): HTMLElement =>
  el('ol', { class: 'st-x-tool-ol' }, ...steps.map((s) => el('li', {}, ...line(String(s)))));
const NO_KEY = '서버에 암호화 키가 없어 로그인을 저장할 수 없습니다. 서버의 환경변수 CONNECTOR_SECRET_KEY를 먼저 정해야 합니다.';

// ── 미리 준비된 외부 도구 서버 — 목록과 등록 상태(#746). [외부 도구 서버]의 [서버 추가] 창이 쓴다. ──
//  org_connector(자료 가져오기)와는 무관하다(#837).
/** 서비스 쪽에서 앱을 만드는 페이지를 연다. 슬랙은 이름 · 권한 · 돌아올 주소가 채워진 링크를 서버가 만든다(#1881). */
export async function openAppPage(c: any): Promise<void> {
  const url = c.name === 'slack' ? (await api('/api/ui/org/slack/app-manifest'))?.create_url : c.guide?.url;
  if (!url) throw new Error('앱을 만드는 페이지 주소를 받지 못했습니다.');
  window.open(url, '_blank', 'noopener');
}
/** 앱(OAuth 클라이언트)을 사람이 미리 만들어야 하는 서버인가. 나머지는 저절로 등록되거나 각자 컴퓨터에서 붙는다. */
export const needsApp = (c: any): boolean => !c.dcr && c.mode !== 'client';
function catalogStatusCard(catalog: any[], servers: any[], open?: (c: any, s: any) => void, ...more: Kid[]) {
  const byName = new Map((servers || []).map((s: any) => [s.name, s]));
  return group('', null, (catalog || []).map((c) => {
    const s = byName.get(c.name);
    return item({ name: c.label, sub: s ? '' : needsApp(c) ? '앱을 먼저 만들어야 합니다' : c.mode === 'client' ? '각자 컴퓨터에서 직접 연결합니다' : '',
      right: s ? status(s.enabled === false ? '꺼짐' : '등록됨', s.enabled === false ? '' : 'ok') : needsApp(c) && (c.name === 'slack' || c.guide?.url) ? button('앱 만들기', () => openAppPage(c), '', { label: c.label + ' 앱 만들기' }) : null,
      open: open ? () => open(c, s) : undefined });
  }), ...more);
}

// ── [공용 로그인] — 조직 자격만(#837). ──
//  개인 vault('내 자격' + OAuth 연결)는 조직 관리가 아니라 개인 설정이라 [내 프로필] 에 있다. 여기는 조직 자격과 AWS 역할뿐이다.
//  미리 준비된 외부 도구 서버의 등록 상태는 [외부 도구 서버]의 [서버 추가] 창이 보인다(#6702).
async function credentialsEditor(detail, again = false) {
  if (!again) paint(detail, sectionHead('공용 로그인', ''), loading());
  let mine: any, org: any, aws: any;
  try {
    [mine, org, aws] = await Promise.all([
      api('/api/ui/me/credentials'),   // 암호화 키 준비 여부(encryption_ready)만 본다
      api('/api/ui/org/credentials'),
      // aws_role_arn 은 전 owner(모두 + 구성원마다) 개관이 필요해 종류로 조회한다
      api('/api/ui/org/credentials?kind=aws_role_arn').catch((e) => ({ credentials: [], error: e })),
    ]);
  } catch (e) { paint(detail, sectionHead('공용 로그인', ''), failed(e, '공용 로그인을 불러오지 못했습니다', () => void credentialsEditor(detail))); return; }
  const ready = mine.encryption_ready !== false, redo = () => void credentialsEditor(detail, true);
  paint(detail, sectionHead('공용 로그인', ''),
    ready ? null : notice('bad', NO_KEY),
    credVaultCard('org', '팀이 함께 쓰는 로그인', '개인 로그인이 없는 구성원이 조회할 때 대신 씁니다. 바꾸기, 보내기, 민감한 정보 조회에는 쓰지 않습니다.', (org.credentials || []).filter((c: any) => c.kind !== 'aws_role_arn'), ready, redo),
    aws.error ? failed(aws.error, 'AWS 역할을 불러오지 못했습니다', redo) : awsRoleCard(aws.credentials || [], redo));
}

// 특정 종류(kind) 토큰 입력 폼 — CRED_KINDS 스펙 사용. [외부 앱 연결]과 [나] 창이 자기 창 안에 붙인다. reload 에는 연결 확인의 답을 함께 넘긴다(확인하지 못했으면 비어 있다).
//  to 를 주면 내 자격이 아니라 그 자리에 저장한다(에이전트의 계정 #6818). path 로 보내고 path/verify 로 확인한다. 어느 칸인지(scope_key) 정해져 있어 호스트를 묻지 않고, 표에 없는 종류도 값만 받는다.
function svcTokenForm(kind: string, reload: (verified?: any) => void, initialImport = false, to?: { path: string; scope_key: string }) {
  const spec: (typeof CRED_KINDS)[number] | undefined = specOf(kind) ?? (to ? { kind, label: kind, secretLabel: '토큰' } : undefined);
  if (!spec) return el('div', {});
  const plan = initialImport ? tokenImports[kind] : undefined;
  const cur = { key: '', secret: '', file: '', start: !!plan };
  const now = value('', 'mut'), box = el('div', {}) as HTMLElement;
  const save = async (): Promise<void> => {
    if (!cur.secret.trim()) { toast('토큰을 붙여 넣어 주세요.', true); return; }
    const payload: any = { kind: spec.kind, secret: cur.secret };
    if (to) payload.scope_key = to.scope_key;
    else if (spec.scope && cur.key.trim()) payload.scope_key = cur.key.trim();
    if (spec.meta) payload.meta = spec.meta;
    try {
      now.textContent = '저장 중';
      const saved: any = await api(to?.path ?? '/api/ui/me/credential', { method: 'POST', body: JSON.stringify(payload) });
      // 저장은 끝났다 — 확인은 덤이다. 확인이 실패해도 저장을 되돌리지 않는다(사용자가 다시 시도할 수 있어야 한다).
      now.textContent = '연결 확인 중';
      let verified: any;
      //  (#6921) 저장할 때 서버가 이미 물어봤다. 방금 닿지 못했으면 곧바로 또 묻지 않는다(닿지 않는 회사 서버면 그만큼 더 기다리게 된다).
      const first = saved?.credential?.meta?.token_check;
      if (!to && first?.state === 'unchecked') verified = { supported: true, ok: null, message: first.message };
      else try { verified = await api(to ? `${to.path}/verify` : '/api/ui/me/credential/verify', { method: 'POST', body: JSON.stringify({ kind: spec.kind, scope_key: payload.scope_key || '' }) }); } catch { /* 이미 저장한 토큰은 유지한다. */ }
      //  부른 쪽이 창을 닫으므로 확인 결과는 알림으로 말한다. 토큰 자체는 절대 표시하지 않는다(#1881 F9).
      //  에이전트의 계정(to)은 부른 쪽이 확인 결과를 말한다. 여기서도 말하면 같은 알림이 두 번 뜬다.
      const said = !to && verified && verified.supported !== false ? String(verified.message || '') : '';
      //  (#6921) 앱이 거절한 토큰에 «저장했습니다» 를 앞세우지 않는다 — 연결된 줄 알고 넘어간다.
      const rejected = !to && verified?.token === 'rejected';
      toast(rejected ? said : said ? '저장했습니다. ' + said : '저장했습니다.', !!said && verified.ok === false);
      if (cur.start && plan && !rejected) {
        now.textContent = '가져오기 준비 중';
        try { toast(await startTokenImport(api, plan.app, verified, payload.scope_key || '', cur.file.trim())); }
        catch { toast('토큰은 저장했습니다. 앱 상세에서 수집 상태를 확인해 주세요.', true); }
      }
      reload(verified);
    } finally { now.textContent = ''; }
  };
  const draw = () => paint(box,
    spec.help ? el('div', { class: 'st-gp' }, value(uiText(spec.help))) : null,
    spec.steps?.length ? el('div', { class: 'st-gp' }, stepsList(spec.steps)) : null,
    // 켜야 할 권한 — 이름과 까닭, 한 번에 복사. 하나를 빠뜨리는 것이 이 경로의 대표 실패다(#1881 F9).
    spec.scopes?.length ? group('켜야 할 권한', { right: copy(spec.scopes.map((x) => x.name).join(' '), '모두 복사') }, spec.scopes.map((x) => row(mono(x.name), { sub: x.why }))) : null,
    group('', null,
      spec.scope && !to ? row(spec.scope, null, input(cur.key, (v) => { cur.key = v; }, { placeholder: spec.scopePh || '선택' })) : null,
      row(spec.secretLabel, null, secret(cur.secret, (v) => { cur.secret = v; }, spec.secretPh))),
    plan ? group('', null,
      row('연결을 확인한 뒤 바로 가져오기', { sub: plan.detail }, toggle(cur.start, (v) => { cur.start = v; draw(); })),
      plan.app === 'figma' ? row('가져올 파일', null, input(cur.file, (v) => { cur.file = v; }, { placeholder: '피그마 파일 링크', disabled: !cur.start })) : null) : null,
    el('div', { class: 'st-act' }, now, spec.docUrl ? link('발급 페이지 열기', spec.docUrl) : null, button('저장', save, 'primary')));
  draw();
  return box;
}

//  손으로 등록하는 종류(CRED_KINDS)가 아닌 것 — 연결 화면과 앱 설정이 넣은 로그인. 목록에서 내부 이름 대신 이 이름을 보인다.
const OTHER_KINDS: Record<string, string> = {
  slack_bot: 'Slack 봇 토큰', slack_bridge_bot: 'Slack 대화 봇 토큰', slack_bridge_app: 'Slack 대화 앱 토큰', slack_signing: 'Slack 서명 시크릿', slack_oauth: 'Slack 로그인 앱',
  github_app: 'GitHub 앱', github_app_install: 'GitHub 앱 설치', gitlab_oauth: 'GitLab 로그인 앱', google_oauth: 'Google 로그인 앱', microsoft_oauth: 'Microsoft 로그인 앱', onedrive_oauth: '원드라이브 로그인', dropbox_oauth: '드롭박스 로그인 앱',
  notion_public: 'Notion 앱', notion_oauth: 'Notion 로그인 앱', linear_app: 'Linear 앱', linear_oauth: 'Linear 로그인 앱',
  nas_ftp: 'NAS 로그인', nas_ftp_server: 'NAS 서버', alert_webhook: '경보 보낼 주소', db_source_password: 'DB 비밀번호', lively_workspace: '연결한 워크스페이스',
};
const nameOfKind = (k: string): string => specOf(k)?.label || OTHER_KINDS[k] || k;
// 로그인 목록 묶음(me 또는 org). aws_role_arn 은 별도(awsRoleCard).
function credVaultCard(owner: 'me' | 'org', title: string, intro: string, creds: any[], encReady: boolean, reload: () => void) {
  const base = owner === 'me' ? '/api/ui/me/credential' : '/api/ui/org/credential', nameOf = nameOfKind;
  const drop = async (c: any): Promise<void> => {
    if (!await ask({ title: `${nameOf(c.kind)}${c.scope_key ? ' (' + c.scope_key + ')' : ''} 로그인을 삭제할까요?`, body: '이 로그인을 쓰던 기능이 멈춥니다.', yes: '삭제', danger: true })) return;
    await api(base + '/delete', { method: 'POST', body: JSON.stringify({ kind: c.kind, scope_key: c.scope_key || '' }) });
    toast('삭제했습니다.'); reload();
  };
  return group(title, { help: intro || null, right: button('추가', () => addCred(base, CRED_KINDS.filter((k) => owner === 'me' || !k.memberOnly), reload), '', { disabled: !encReady }) },
    creds.length ? creds.map((c) => row(nameOf(c.kind), { sub: c.scope_key === 'oauth:client' ? '클라이언트 ID와 시크릿' : c.scope_key || specOf(c.kind)?.use }, status(c.has_secret ? '등록됨' : '토큰 없음', c.has_secret ? 'ok' : 'warn'), button('삭제', () => drop(c), '', { label: nameOf(c.kind) + ' 삭제' }))) : none());
}
function addCred(base: string, kinds: CredKind[], reload: () => void): void {
  const cur = { kind: kinds[0].kind, key: '', meta: '', secret: '' }, host = el('div', {}) as HTMLElement, off = { disabled: true };
  const set = (p: Partial<typeof cur>): void => { Object.assign(cur, p); off.disabled = !cur.secret.trim(); add.disabled = off.disabled; };
  const doc = el('span', { style: 'margin-right:auto' });
  const save = async (): Promise<void> => {
    const spec = specOf(cur.kind)!;
    const payload: any = { kind: spec.kind, secret: cur.secret };
    if (spec.scope && cur.key.trim()) payload.scope_key = cur.key.trim();
    if (spec.meta) payload.meta = spec.meta;   // 헤더 형식(사용자가 신경 쓰지 않아도 된다)
    if (spec.metaField && cur.meta.trim()) payload.meta = { ...(payload.meta || {}), [spec.metaField.key]: cur.meta.trim() };
    await api(base, { method: 'POST', body: JSON.stringify(payload) });
    cur.secret = ''; toast('저장했습니다.'); w.close(); reload();
  };
  const add = button('저장', save, 'primary', off);
  const draw = (): void => {
    const spec = specOf(cur.kind)!;
    doc.replaceChildren(...(spec.docUrl ? [link('발급 페이지 열기', spec.docUrl)] : []));
    paint(host, group('', null,
      //  종류를 바꾸면 앞 종류에 넣던 값은 지운다. 다른 서비스의 토큰이 그대로 저장되지 않게.
      row('서비스', null, select(kinds.map((k) => [k.kind, k.label] as const), cur.kind, (v) => { set({ kind: v, key: '', meta: '', secret: '' }); draw(); })),
      spec.use ? row('쓰는 곳', null, value(spec.use)) : null,
      spec.scope ? row(spec.scope, null, input(cur.key, (v) => set({ key: v }), { placeholder: spec.scopePh || '선택' })) : null,
      spec.metaField ? row(spec.metaField.label, { help: spec.metaField.help }, input(cur.meta, (v) => set({ meta: v }), { placeholder: spec.metaField.placeholder })) : null,
      row(spec.secretLabel, { help: spec.help || spec.steps ? [spec.help ? el('p', {}, ...uiText(spec.help)) : null, spec.steps ? stepsList(spec.steps) : null] : null }, secret(cur.secret, (v) => set({ secret: v }), spec.secretPh))));
  };
  const w = dialog({ title: '공용 로그인 추가', kind: 'small', body: host, foot: (close) => [doc, button('취소', close), add] });
  draw();
}

// AWS 역할(공용 로그인의 특수형 — 비밀값 없이 role ARN·리전·service). 게이트웨이가 이 역할을 각 구성원 이름으로 가정해 15분 단기자격 발급.
//  owner=gateway → 모두(readonly 권장), owner=member:<id> → 그 구성원만(write 포함 가능). #746 P1 오버라이드 체인.
function awsRoleCard(creds: any[], reload: () => void) {
  const memberOf = (o: string) => (o && o.startsWith('member:') ? o.slice(7) : '');   // '' = 모두
  const who = (o: string) => { const id = memberOf(o); return id ? String((state.admin?.data?.members || []).find((m: any) => m.id === id)?.display_name || id) : '모두'; };
  const drop = async (c: any): Promise<void> => {
    if (!await ask({ title: 'AWS 역할을 삭제할까요?', body: `${who(c.owner)}에게 적용한 역할입니다. AI가 이 역할로 AWS를 쓸 수 없게 됩니다.`, yes: '삭제', danger: true })) return;
    const body: any = { kind: 'aws_role_arn', scope_key: c.scope_key || '' };
    if (memberOf(c.owner)) body.member = memberOf(c.owner);
    await api('/api/ui/org/credential/delete', { method: 'POST', body: JSON.stringify(body) });
    toast('삭제했습니다.'); reload();
  };
  // 모두에게 적용한 것 먼저, 그 다음 구성원마다.
  const sorted = [...creds].sort((a, b) => (memberOf(a.owner) ? 1 : 0) - (memberOf(b.owner) ? 1 : 0) || String(a.owner).localeCompare(String(b.owner)));
  return group('AWS 역할', { help: 'AI가 AWS를 쓸 때 잠깐씩 빌려 쓰는 권한입니다. 한 번에 15분이고, 샌드박스의 프로필은 30분입니다. 오래 쓰는 키를 저장하지 않고, 누가 무엇을 했는지 AWS CloudTrail에 남습니다. 모두에게는 읽기만 되는 역할을 두고, 쓰기가 필요한 사람에게만 따로 지정합니다. 역할은 AWS 관리자가 먼저 만들어야 합니다.', right: button('추가', () => addAws(reload)) },
    sorted.length ? sorted.map((c) => {
      const m = c.meta || {};
      return row([who(c.owner), c.scope_key ? tag(c.scope_key) : null], { sub: mono(m.role_arn || '역할 ARN 없음') }, value([m.region, m.service].filter(Boolean).join(', '), 'mut'), button('삭제', () => drop(c), '', { label: who(c.owner) + ' AWS 역할 삭제' }));
    }) : none());
}
function addAws(reload: () => void): void {
  const cur = { one: false, arn: '', region: AWS_REGIONS[0], service: '', ext: '', key: '' }, host = el('div', {}) as HTMLElement, off = { disabled: true };
  const member = memberCombo({ placeholder: '이름으로 찾기' });
  const sync = (): void => { off.disabled = !/^arn:aws[a-z-]*:iam::/.test(cur.arn.trim()) || (cur.one && !member.value()); add.disabled = off.disabled; };
  member.el.addEventListener('change', sync);
  const set = (p: Partial<typeof cur>): void => { Object.assign(cur, p); sync(); };
  const save = async (): Promise<void> => {
    const meta: any = { role_arn: cur.arn.trim(), region: cur.region };
    if (cur.service.trim()) meta.service = cur.service.trim();
    if (cur.ext.trim()) meta.external_id = cur.ext.trim();
    const body: any = { kind: 'aws_role_arn', scope_key: cur.key.trim() || '', meta };
    if (cur.one) body.member = member.value();
    await api('/api/ui/org/credential', { method: 'POST', body: JSON.stringify(body) });
    toast('AWS 역할을 추가했습니다.'); w.close(); reload();
  };
  const add = button('추가', save, 'primary', off);
  const draw = (): void => paint(host,
    group('', null,
      row('역할 ARN', null, input(cur.arn, (v) => set({ arn: v }), { placeholder: 'arn:aws:iam::123456789012:role/readonly' })),
      row('리전', null, select(AWS_REGIONS.map((r) => [r, r] as const), cur.region, (v) => set({ region: v }))),
      row('적용 대상', null, segment([['all', '모두'], ['one', '한 사람만']], cur.one ? 'one' : 'all', (v) => { set({ one: v === 'one' }); draw(); })),
      cur.one ? row('구성원', null, member.el) : null),
    group('선택', null,
      row('서명 서비스', null, input(cur.service, (v) => set({ service: v }), { placeholder: 'execute-api' })),
      row('ExternalId', { help: '역할의 신뢰 관계가 ExternalId를 요구할 때만 적습니다.' }, input(cur.ext, (v) => set({ ext: v }))),
      row('구분 이름', { help: '역할을 여러 개 등록할 때 나눠 적습니다.' }, input(cur.key, (v) => set({ key: v })))));
  const w = dialog({ title: 'AWS 역할 추가', kind: 'small', body: host, foot: (close) => [button('취소', close), add] });
  draw();
}

export {
  AWS_REGIONS,
  CRED_KINDS,
  awsRoleCard,
  catalogStatusCard,
  credVaultCard,
  credentialsEditor,
  openGitCredentialManager,
  svcTokenForm,
};