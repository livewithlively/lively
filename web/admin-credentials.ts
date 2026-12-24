// admin-credentials.ts — 자격(커넥터 로그인) 금고 UI + git 자격 오버레이 (#1313 R38, admin.ts 에서 verbatim 분리).
//  ⭐ CRED_KINDS — 자격 종류 스펙 표의 **단일 거처**다. 관리자 폼(credVaultCard·toolForm 인증칸)과 개인 폼
//   (me-logins.ts 의 서비스 탭 → svcTokenForm)이 같은 표를 본다. 표가 두 벌이 되면 한쪽에만 종류가 늘어
//   조용히 어긋난다 — 그래서 여기 한 곳에만 둔다.
//  소비자 import 문을 지키려고 admin.ts 가 아래 전부를 그대로 재수출한다.
import { api, busy, cardHead, el, errorNote, memberCombo, secretInput, secretRow, toast, uiText } from './core.js';
import { startTokenImport, tokenImports } from './lib/import-collection.js';
import { copyButton, field, overlay, skeleton } from './ui-primitives.js';
import { sectionHead } from './admin-widgets.js';
import { ctxPath } from './lib/ctx-names.js';   // #4233 앱 · 탭 이름은 한 곳에서
import { serviceSeatAdminCard } from './lib/ai-service-seat.js';   // #5081 앱 AI 공용 시트

// git 자격 관리 오버레이(#540) — 레포 클론·세션 git 용 SSH/HTTPS 자격. scope='me'(본인 자가등록) | 'gateway'(조직 머신계정·admin).
//  SSH 는 박스가 키페어를 만들고 **공개키만** 보여준다(사용자가 GitHub 에 등록 — 개인키는 박스 밖으로 안 나감). HTTPS 는 토큰 저장.
//  provision 클론은 요청 멤버 자격(없으면 gateway)을 주입, 세션 안 git 은 SSH 키를 멤버 홈에서, HTTPS 토큰을 서버에서 쓸 때마다 받는다(#6807).
function openGitCredentialManager(scope: 'me' | 'gateway') {
  const isGw = scope === 'gateway';
  const base = isGw ? '/api/ui/org/git-credential' : '/api/ui/me/git-credential';
  const body = el('div', { style: 'min-width:520px; max-width:640px;' });
  const back = overlay(isGw ? '게이트웨이 git 계정' : 'git 인증 (레포 접근)', body);
  document.body.append(back);

  const reload = async () => {
    busy(body, skeleton('불러오는 중'));
    try { render(await api(base)); }
    catch (e: any) { body.replaceChildren(el('p', { class: 'gate-error', text: (e && e.message) || '불러오기 실패' })); }
  };

  const credRow = (c: any) => {
    const head = el('div', { style: 'display:flex; gap:8px; align-items:center; flex-wrap:wrap;' },
      el('span', { class: 'pill pill-ok', text: String(c.kind || '').toUpperCase() }),
      el('span', { class: 'mini-meta' }, ...uiText(c.host)),
      c.kind === 'ssh' && c.ssh_public_key ? copyButton(() => c.ssh_public_key, '공개키 복사') : null,
      el('button', {
        class: 'btn btn-ghost btn-sm', text: '삭제',
        onclick: async () => {
          if (!confirm(`${c.host} (${c.kind}) 자격을 삭제할까요?`)) return;
          try { await api(base + '/delete', { method: 'POST', body: JSON.stringify({ host: c.host }) }); toast('삭제됨'); reload(); }
          catch (e: any) { toast((e && e.message) || '삭제 실패', true); }
        },
      }));
    const box = el('div', { class: 'card', style: 'padding:10px 12px; margin:6px 0;' }, head);
    if (c.kind === 'ssh' && c.ssh_public_key) {
      box.append(el('pre', { class: 'admin-preview', style: 'white-space:pre-wrap; word-break:break-all; margin:8px 0 0; font-size:11.5px;', text: c.ssh_public_key }));
      box.append(el('p', { class: 'admin-hint', style: 'margin:6px 0 0' }, ...uiText('이 공개키를 호스트에 등록하세요 — GitHub: 레포 Settings ▸ Deploy keys · GitLab: 레포 Settings ▸ Repository ▸ Deploy keys(또는 계정 ▸ SSH keys). 셀프호스팅 GitLab 도 동일.')));
    }
    return box;
  };

  const render = (data: any) => {
    const rows: any[] = [];
    rows.push(el('p', { class: 'admin-hint', style: 'margin:0 0 10px', text: isGw
      ? '조직 머신 git 계정입니다. 프로젝트 provision 클론에서 요청한 구성원 자격이 없을 때 이 자격으로 클론합니다 — private 레포면 여기(또는 각 구성원)에 자격이 있어야 클론됩니다.'
      : '내 git 자격입니다. private 레포 클론과 세션(shell·Claude) 안 git 에 이 자격이 쓰입니다. SSH 는 박스가 키를 만들고 공개키만 호스트(GitHub·GitLab·셀프호스팅)에 등록하면 됩니다(개인키는 박스 밖으로 안 나갑니다).' }));
    if (!data.encryption_ready) rows.push(el('p', { class: 'gate-error', style: 'margin:0 0 10px', text: '⚠ 서버에 CONNECTOR_SECRET_KEY 가 설정되지 않아 자격을 저장할 수 없습니다 — 관리자에게 게이트웨이 env(CONNECTOR_SECRET_KEY) 설정을 요청하세요.' }));

    const creds = (data.credentials || []) as any[];
    if (creds.length) rows.push(...creds.map(credRow));
    else rows.push(el('p', { class: 'admin-hint' }, ...uiText('등록된 자격이 없습니다.')));

    // ── 새 자격 추가 ──
    rows.push(el('div', { style: 'border-top:1px solid var(--line); margin:14px 0 10px;' }));
    const hostIn = el('input', { type: 'text', value: 'github.com', placeholder: 'github.com' });
    const kindSel = { v: 'ssh' as 'ssh' | 'https' };
    const sshBox = el('div', {}, el('p', { class: 'admin-hint', style: 'margin:0' }, ...uiText('박스가 ed25519 키페어를 생성합니다. 생성 후 공개키를 호스트(GitHub·GitLab 등)에 Deploy key 로 등록하세요.')));
    const userIn = el('input', { type: 'text', placeholder: '사용자명(선택 — GitHub PAT 는 비워도 됨, GitLab 은 보통 계정명/oauth2)' });
    // 깃 PAT 은 이 사이트 계정의 비밀번호가 아니다 — type=password 로 두면 [사용자명]+[토큰] 쌍이 로그인 폼으로
    //  보여서 크롬이 사용자명칸에 저장된 이메일을 채우고 저장까지 제안한다(#1250). 텍스트칸+CSS 가림으로.
    const tokenIn = secretInput({ placeholder: 'HTTPS 토큰 / PAT' });
    const httpsBox = el('div', { style: 'display:none' }, field('사용자명(선택)', userIn), field('토큰', secretRow(tokenIn)));
    const kindChips = el('div', { class: 'chips' },
      ...(['ssh', 'https'] as const).map((k) => {
        const chip = el('button', { type: 'button', class: 'chip' + (kindSel.v === k ? ' on' : ''), text: k === 'ssh' ? 'SSH 키 (박스 생성)' : 'HTTPS 토큰' });
        chip.onclick = () => {
          kindSel.v = k;
          Array.from(kindChips.children).forEach((c: any, i) => c.classList.toggle('on', (['ssh', 'https'] as const)[i] === k));
          sshBox.style.display = k === 'ssh' ? '' : 'none';
          httpsBox.style.display = k === 'https' ? '' : 'none';
          submit.textContent = k === 'ssh' ? 'SSH 키 생성' : '토큰 저장';
        };
        return chip;
      }));
    const submit = el('button', { class: 'btn btn-primary', text: 'SSH 키 생성' });
    const status = el('span', { class: 'admin-status' });
    submit.addEventListener('click', async () => {
      if (!data.encryption_ready) { toast('CONNECTOR_SECRET_KEY 미설정 — 저장할 수 없습니다', true); return; }
      const host = hostIn.value.trim() || 'github.com';
      const payload: any = { kind: kindSel.v, host };
      if (kindSel.v === 'https') {
        if (!tokenIn.value.trim()) { toast('토큰을 입력하세요', true); return; }
        payload.token = tokenIn.value; if (userIn.value.trim()) payload.username = userIn.value.trim();
      }
      (submit as any).disabled = true; status.textContent = kindSel.v === 'ssh' ? '키 생성 중…' : '저장 중…';
      try {
        await api(base, { method: 'POST', body: JSON.stringify(payload) });
        toast(kindSel.v === 'ssh' ? 'SSH 키 생성됨 — 아래 공개키를 호스트에 Deploy key 로 등록하세요' : '토큰 저장됨');
        reload();
      } catch (e: any) { status.textContent = ''; (submit as any).disabled = false; toast((e && e.message) || '실패', true); }
    });
    rows.push(el('div', { class: 'card', style: 'padding:12px;' },
      el('div', { class: 'field-label', style: 'margin-bottom:8px', text: '새 자격 추가' }),
      kindChips, field('호스트', el('div', {}, hostIn, el('p', { class: 'admin-hint', style: 'margin:4px 0 0' }, ...uiText('GitHub·GitLab·셀프호스팅(예: git.example.com) 모두 지원 — 레포 호스트를 정확히 입력. HTTPS 가 막힌 호스트는 SSH 로 등록하세요.')))), sshBox, httpsBox,
      el('div', { class: 'admin-actions', style: 'margin-top:10px' }, submit, status)));

    body.replaceChildren(...rows);
  };
  reload();
}

// ── 자격(커넥터 로그인) vault UI(#746 P1) — 능동 커넥터가 쓰는 per-user 토큰. 텍스트 최소화·드롭다운 위주. ──
//  kind 는 드롭다운(친숙한 라벨), kind 별 필요한 필드만 노출, 헤더 형식은 프리셋(고급 토글 없이 숨김). '내 자격'은 전원,
//  '통합 자격'·AWS 역할은 admin. secret 은 password 입력이고 목록엔 등록됨(✓)만 보인다(값 비노출).
//  #1881 F9 — steps·scopes 축: 한 문단짜리 help 는 컴맹이 눈으로 따라가지 못한다(발급 화면을 옮겨다니며 읽어야 한다).
//   steps 가 있으면 번호 카드로 그리고, scopes 가 있으면 **켜야 할 항목을 칩 목록 + 한 번에 복사**로 낸다.
//   토큰 발급 화면에서 체크박스를 하나 빠뜨리는 것이 이 경로의 대표 실패였다(2026-08-26 실측: 팀 열거 403).
const CRED_KINDS: Array<{ kind: string; label: string; secretLabel: string; secretPh?: string; scope?: string; scopePh?: string; meta?: Record<string, string>; help?: string; docUrl?: string; memberOnly?: boolean;
  steps?: string[]; scopes?: Array<{ name: string; why: string }>;
  /** 비밀 아닌 부속 칸 하나(meta[key]) — 예: Anthropic 워크스페이스 id. 값이 있으면 meta 에 실려 저장된다. */
  metaField?: { key: string; label: string; placeholder?: string; help?: string } }> = [
  { kind: 'gitlab_pat', label: 'GitLab 개인 토큰(PAT)', secretLabel: 'GitLab 토큰', secretPh: 'glpat-…', scope: 'GitLab 호스트', scopePh: 'git.example.com', docUrl: 'https://gitlab.com/-/user_settings/personal_access_tokens', meta: { auth_header: 'PRIVATE-TOKEN', token_prefix: '' }, help: 'GitLab ▸ 우측상단 프로필 ▸ Preferences ▸ Access Tokens 에서 발급(read_api·read_repository). 여러 GitLab 서버를 쓰면 호스트로 구분하세요. 레포(git) 관리의 [목록에서 선택] 드롭다운도 이 토큰으로 조회합니다 — git 전송을 SSH 로 하더라도 이 토큰만 있으면 목록을 불러올 수 있습니다.' },
  { kind: 'github_pat', label: 'GitHub 토큰(PAT)', secretLabel: 'GitHub 토큰', secretPh: 'ghp_… / github_pat_…', scope: 'GitHub 호스트', scopePh: 'github.com', docUrl: 'https://github.com/settings/tokens', meta: { auth_header: 'Authorization', token_prefix: 'Bearer ' }, help: 'GitHub ▸ Settings ▸ Developer settings ▸ Personal access tokens 에서 발급(classic=repo / fine-grained=Metadata read). 레포(git) 관리의 [목록에서 선택] 드롭다운이 이 토큰으로 조회합니다 — git 전송을 SSH(deploy key)로 하더라도 이 토큰만 있으면 목록을 불러올 수 있습니다.' },
  { kind: 'slack_user_token', label: 'Slack 사용자 토큰(xoxp)', secretLabel: 'xoxp- 토큰', secretPh: 'xoxp-…', help: '메시지 검색(search.messages)은 봇 토큰이 안 되고 사용자 토큰(xoxp)이 필요합니다. 내가 초대된 채널만 검색됩니다.', docUrl: 'https://api.slack.com/apps' },
  // notion_token·google_oauth_refresh 제거(#746) — 이 서비스는 OAuth 커넥터(관리탭 MCP 서버)로 연결. 정적 토큰 슬롯은 중복·미사용(죽은 옵션)이었음.
  { kind: 'clickup_token', label: 'ClickUp 토큰', secretLabel: 'ClickUp 토큰', secretPh: 'pk_…', meta: { token_prefix: '' }, help: 'ClickUp ▸ Settings ▸ Apps 에서 개인 API 토큰(pk_…) 발급.', docUrl: 'https://app.clickup.com/settings/apps' },
  { kind: 'prometheus_bearer', label: 'Prometheus Bearer 토큰', secretLabel: 'Bearer 토큰' },
  { kind: 'figma_token', label: 'Figma 토큰', secretLabel: 'Figma 토큰', secretPh: 'figd_…', meta: { auth_header: 'X-Figma-Token', token_prefix: '' },
    help: '디자인 파일의 코멘트를 읽습니다 — 결정·피드백이 대개 거기 쌓입니다. 아래 순서대로 하시면 2분입니다.',
    docUrl: 'https://www.figma.com/settings',
    steps: [
      'Figma 를 열고 오른쪽 위 **내 프로필 ▸ Settings**',
      '왼쪽 메뉴에서 **Security** 탭',
      '**Personal access tokens** 에서 [Generate new token]',
      '**허용범위(scopes)를 아래 목록대로 켭니다** — 이 단계를 빠뜨리면 저장은 되는데 나중에 수집이 실패합니다',
      '만들어진 `figd_…` 를 복사해 아래 칸에 붙여넣고 [저장] — 저장하면 바로 연결을 확인해 드립니다',
    ],
    scopes: [
      { name: 'file_comments:read', why: '코멘트 읽기 — 이게 핵심입니다' },
      { name: 'file_content:read', why: '코멘트가 가리키는 화면' },
      { name: 'file_metadata:read', why: '파일 이름(어느 화면 이야기인지)' },
      { name: 'current_user:read', why: '연결된 계정 확인' },
      { name: 'folders:read', why: '팀 전체를 한 번에 모을 때 — 파일 링크만 넣을 거면 없어도 됩니다' },
    ] },
  //  Zotero — 개인 API 키. 키 화면의 칸은 «허용범위» 이름이 아니라 체크박스 문구라 scopes 칩 대신 그 문구 그대로를 순서에 적는다.
  //   설정 메뉴 이름은 계정마다 «Feeds/API»·«Security» 로 달라 보여(2025 포럼 실측) 메뉴 대신 주소로 보낸다.
  { kind: 'zotero_token', label: 'Zotero API 키', secretLabel: 'Zotero API 키', secretPh: '24자 영숫자', meta: { auth_header: 'Zotero-API-Key', token_prefix: '' },
    help: '논문마다 서지와 내가 단 하이라이트·코멘트·노트를 읽습니다. 아래 순서대로 하시면 2분입니다.',
    docUrl: 'https://www.zotero.org/settings/keys/new',
    steps: [
      '위 [발급 페이지 열기]로 **zotero.org 키 만들기** 화면을 엽니다(로그인 필요)',
      'Personal Library 에서 **Allow library access** 와 **Allow notes access** 를 켭니다 — 노트 권한은 따로라, 빠뜨리면 노트가 안 옵니다',
      '연구실 그룹도 모으려면 Default Group Permissions 를 **Read Only** 로 — 쓰기 권한은 켜지 않습니다(라이블리는 읽기만 합니다)',
      '[Save Key] 를 누르면 나오는 키를 복사해 아래 칸에 붙여넣고 [저장] — 키는 이때 한 번만 보입니다',
    ] },
  // #4488 앱 v2-9 — 앱 AI 실행(/_lively/ai/runs)의 워크스페이스 기본 실행 계정. owner=gateway(조직 통합)로만 저장한다 — 코어 ai-runs/live.ts 의 ANTHROPIC_KEY_KIND.
  //  구성원 개인 오버라이드 자리는 없다(앱 AI 실행은 «워크스페이스 API 키 또는 본인 구독» 둘뿐 · 설계 §12 ④).
  { kind: 'anthropic_api_key', label: 'Anthropic API 키(앱 AI 실행)', secretLabel: 'API 키', secretPh: 'sk-ant-…',
    docUrl: 'https://console.anthropic.com/settings/keys',
    metaField: { key: 'workspace_id', label: 'Anthropic 워크스페이스 ID(선택)', placeholder: 'wrkspc_…',
      help: '워크스페이스에 묶이지 않은 키(조직 단위 · 계정 연동 키)는 Anthropic 이 요청마다 쓸 워크스페이스를 요구합니다 — 콘솔 Settings ▸ Workspaces 에서 그 워크스페이스의 ID 를 복사해 넣으세요. 워크스페이스 안에서 만든 키면 비워 둡니다.' },
    help: '앱이 보내는 AI 작업의 워크스페이스 기본 실행 계정입니다. 등록하면 앱 서버·자동화·누구의 요청이든 이 키로 돕니다(앱당 하루 토큰 상한 안에서). 없으면 사람 본인의 Claude 구독으로만 돕니다. Claude 구독(Pro·Max)과 별개 계정이라 콘솔에서 선불 크레딧을 따로 충전해야 호출됩니다.',
    steps: [
      'console.anthropic.com 에 로그인(없으면 가입 — 조직 하나를 만듭니다)',
      '**Settings ▸ Billing** 에서 결제 수단과 선불 크레딧을 넣습니다 — 크레딧이 없으면 키가 있어도 호출이 거절됩니다',
      '**Settings ▸ API Keys ▸ [Create Key]** — 이름은 «lively 앱 AI 실행» 정도',
      '만들어진 `sk-ant-…` 는 그 화면에서 한 번만 보입니다 — 바로 아래 칸에 붙여넣고 [저장]',
    ] },
  // #6183 자동 소환 v2 의 결정모델 읽는 방식(reader=decision) — Microsoft Decision-1.1 · OpenAI luna 를 OpenRouter Decisions 로 부른다.
  //  owner=gateway(조직 통합)로만 읽는다(v6/recall-v2-reader.ts DECISION_KEY_KIND) — 구성원 개인 칸에 넣어도 쓰이지 않는다.
  { kind: 'openrouter_api_key', label: 'OpenRouter API 키(자동 소환 결정모델)', secretLabel: 'API 키', secretPh: 'sk-or-v1-…',
    docUrl: 'https://openrouter.ai/settings/keys',
    help: '자동 소환 v2 의 읽는 모델을 «결정모델»(org_recall_v2_set reader=decision)로 둘 때 쓰는 워크스페이스 키입니다. 요청마다 직전 대화 끝부분 · 요청 · 후보 지식의 일부가 OpenRouter 를 거쳐 Microsoft(Azure) · OpenAI 로 가고, 데이터를 학습 · 보관하는 공급자로는 보내지 않게 요청합니다. 요청당 약 $0.002 입니다.',
    steps: [
      'openrouter.ai 에 로그인 ▸ **Credits** 에서 선불 크레딧을 넣습니다 — 잔액이 없으면 호출이 거절되고 자동 소환은 Haiku 로 돌아갑니다',
      '**Settings ▸ Privacy** 에서 학습 · 프롬프트 기록이 꺼져 있는지 확인합니다',
      '**Keys ▸ [New key]** — 이름은 «lively 자동 소환» 정도, 월 한도(Credit limit)를 걸어 둡니다',
      '만들어진 `sk-or-v1-…` 는 그 화면에서 한 번만 보입니다 — 바로 아래 칸에 붙여넣고 [저장]',
    ] },
  // #6183 결정모델 예산 — OpenRouter 잔액(GET /v1/credits)은 일반 키로는 안 읽힌다(403). 이 키는 잔액을 읽는 데만 쓴다(v6/recall-v2-budget.ts).
  { kind: 'openrouter_management_key', label: 'OpenRouter 관리 키(결정모델 잔액 보기)', secretLabel: '관리 키', secretPh: 'sk-or-v1-…',
    docUrl: 'https://openrouter.ai/settings/management-keys',
    help: '자동 소환 결정모델의 OpenRouter 잔액을 읽는 데만 씁니다 — 잔액이 바닥나기 전에 알리려면 필요합니다(없으면 키의 월 한도만 봅니다). 관리 키는 키를 만들고 지울 수 있는 계정 권한이라, 다른 곳에 쓰지 않습니다.',
    steps: [
      'openrouter.ai 에 로그인 ▸ **Settings ▸ Management keys ▸ [Create]** — 이름은 «lively 잔액 보기» 정도',
      '만들어진 `sk-or-v1-…` 는 그 화면에서 한 번만 보입니다 — 바로 아래 칸에 붙여넣고 [저장]',
    ] },
  // #1101(b)/#1299 — 헤드리스 claude -p(위탁) 실행 인증. task-scheduler 가 requester 의 member_secret(kind=claude_setup_token)을 CLAUDE_CODE_OAUTH_TOKEN 으로 리스한다. member 전용(격리 박스엔 공유 폴백 없음 — #1014) → 조직 자격 폼에선 숨긴다(memberOnly).
  //  ⚠ kind 는 member-secret-store 의 KIND_RE(소문자·숫자·_)를 지켜야 한다 — 하이픈이면 저장 단계에서 거부된다(#1299 초판 결함).
  { kind: 'claude_setup_token', label: 'Claude 헤드리스 토큰(setup-token)', secretLabel: 'setup-token', help: '터미널에서 `claude setup-token` 을 실행해 나온 토큰을 붙여넣으세요(클로드에 로그인된 상태에서 발급). 헤드리스 분류·에이전트 크론(claude -p)이 이 토큰으로 내 Claude 계정으로 인증·실행됩니다(구독 크레딧 과금). 내 세션·에이전트 실행에만 쓰이고 타 구성원에게 노출되지 않습니다.', memberOnly: true },
  // #4012 T2 — codex 는 무인 토큰이 따로 없어 ChatGPT 로그인 파일(auth.json) 통째가 자격이다. 중앙 맥락 잡(증류·분류·관리)이
  //  이 파일로 내 ChatGPT 계정으로 돈다. 판 안에서 토큰이 갱신되면 저장본이 새것으로 바뀐다(같은 계정일 때만).
  { kind: 'codex_auth_json', label: 'Codex 헤드리스 로그인(auth.json)', secretLabel: 'auth.json 내용', secretPh: '{"tokens":{…},"last_refresh":"…"}', memberOnly: true,
    help: '중앙에서 도는 맥락 잡(증류·점검)이 이 파일로 내 ChatGPT 계정으로 codex 를 실행합니다(구독 과금). 판 안에서 토큰이 갱신되면 여기 저장된 값도 새것으로 바뀝니다.',
    steps: [
      '내 PC 터미널에서 **중앙용으로 따로** 로그인합니다: `mkdir -p ~/.codex-central && CODEX_HOME=~/.codex-central codex login` (Windows PowerShell: `mkdir $HOME\\.codex-central; $env:CODEX_HOME="$HOME\\.codex-central"; codex login`) — 평소 쓰는 로그인과 나눠야 한쪽의 토큰 갱신이 다른 쪽을 끊지 않습니다',
      '`cat ~/.codex-central/auth.json` 으로 나온 내용을 **통째로** 복사합니다(PowerShell: `Get-Content $HOME\\.codex-central\\auth.json`)',
      '아래 칸에 붙여넣고 [저장] — 저장하면 어느 ChatGPT 계정인지 바로 알려 드립니다',
    ] },
];
const AWS_REGIONS = ['ap-northeast-2', 'ap-northeast-1', 'us-east-1', 'us-west-2', 'eu-west-1', 'eu-central-1', 'ap-southeast-1'];

// 커넥터 현황(#746 imp#4·#5) — 기본 카탈로그 각 커넥터의 등록/설정 상태 개관(관리자 온보딩 지도).
function catalogStatusCard(catalog: any[], servers: any[]) {
  const byName = new Map((servers || []).map((s: any) => [s.name, s]));
  const rows: any[] = [cardHead('기본 제공 도구 서버 상태', '기본 제공되는 외부 도구 서버(MCP) 프리셋의 현재 상태입니다. ' + ctxPath('sources') + '(자료 가져오기)과는 별개 항목입니다. 추가·발행은 [AI 도구 ▸ 외부 도구 서버]에서 하고, 구성원은 각자 [연결]에서 자기 계정을 연결합니다.')];
  for (const c of (catalog || [])) {
    const s = byName.get(c.name);
    let chip: any; let hint = '';
    if (s && s.enabled !== false) { chip = el('span', { class: 'pill pill-ok', text: '✓ 등록됨' }); hint = c.dcr ? '구성원이 [연결]을 마치면 사용할 수 있습니다.' : 'OAuth client 시딩 확인 후 [연결]'; }
    else if (c.dcr) { chip = el('span', { class: 'pill', text: '+ 추가 가능(자동)' }); hint = 'MCP 서버 ▸ 프리셋에서 추가(DCR — client 불필요)'; }
    else { chip = el('span', { class: 'pill', style: 'background:var(--warn-bg-2);color:var(--warn-deep)', text: '⚙ 설정 필요' }); hint = 'OAuth client 를 만들어 사전 등록한 뒤 프리셋으로 추가하세요.'; }
    rows.push(el('div', { class: 'card', style: 'padding:9px 12px;margin:6px 0;display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
      el('span', { style: 'font-weight:650;min-width:150px', text: c.label }),
      chip,
      el('span', { class: 'mini-meta' }, ...uiText(hint))));
  }
  if (!(catalog || []).length) rows.push(el('p', { class: 'admin-hint' }, ...uiText('프리셋을 불러오지 못했습니다.')));
  // 외부 도구 서버(MCP) 기본 프리셋 현황 — org_connector(외부 자료 수집)와 무관하다(#837 에서 엔드포인트도 개명).
  return el('div', { class: 'admin-section', style: 'margin-top:18px' }, el('h3', { class: 'admin-subhead', text: '외부 도구 서버 현황 (기본 프리셋)' }), ...rows);
}

// ── [서비스 로그인] — 조직 자격만(#837). ──
//  개인 vault('내 자격' + OAuth 연결)는 **조직 관리가 아니라 개인 설정**이라 [내 프로필] 모달로 옮겼다.
//  그것 때문에 이 섹션이 권한 게이트 없이 전 구성원에게 열려 있었고(ADMIN_ONLY 밖), 조직 관리 화면에
//  개인 설정이 섞여 있었다. 이제 섹션은 admin 전용이고, 안에 조직 자격·AWS 역할·프리셋 현황만 남는다.
async function credentialsEditor(detail) {
  busy(detail, el('div', { class: 'card' }, skeleton('자격을 불러오는 중')));
  let mine: any = { encryption_ready: true };
  let org: any = { credentials: [] };
  let awsRoles: any = { credentials: [] };
  let catalog: any = { catalog: [] };
  let mcpServers: any = { servers: [] };
  try {
    mine = await api('/api/ui/me/credentials');   // 암호화 키 준비 여부(encryption_ready)만 본다
    org = await api('/api/ui/org/credentials');
    // aws_role_arn 은 전 owner(통합 기본 + 구성원 오버라이드) 개관이 필요 → by-kind 조회
    awsRoles = await api('/api/ui/org/credentials?kind=aws_role_arn').catch(() => ({ credentials: [] }));
    // 외부 도구 서버(MCP) 프리셋 — '외부 자료 수집'(org_connector 미러)과 무관하다.
    catalog = await api('/api/ui/org/mcp-server-presets').catch(() => ({ catalog: [] }));
    mcpServers = await api('/api/ui/org/mcp-servers').catch(() => ({ servers: [] }));
  } catch (e: any) { detail.replaceChildren(el('div', { class: 'card' }, errorNote(e, '자격을 불러오지 못했습니다'))); return; }

  const encReady = mine.encryption_ready !== false;
  const cards: any[] = [
    sectionHead('서비스 로그인 (조직)', 'AI가 외부 서비스를 조직 공용 계정으로 쓸 수 있게 미리 로그인해 둡니다. 개인 계정으로 쓰게 하려면 각자 [외부 서비스 관리]에서 넣습니다.'),
    encReady ? null : el('p', { class: 'gate-error', text: '⚠ 서버에 암호화 키(CONNECTOR_SECRET_KEY)가 없어 자격을 저장할 수 없습니다 — 관리자에게 요청하세요.' }),
    catalogStatusCard(catalog.catalog || [], mcpServers.servers || []),
    credVaultCard('org', '통합 자격', '개인 로그인이 없는 구성원이 조회(비-PII read)할 때 공용으로 쓰는 로그인입니다. 쓰기·외부 발신·민감정보 접근에는 쓰이지 않습니다 — 이 작업들에는 개인 로그인이 필요합니다.', (org.credentials || []).filter((c: any) => c.kind !== 'aws_role_arn'), encReady, () => credentialsEditor(detail)),
    awsRoleCard(awsRoles.credentials || [], () => credentialsEditor(detail)),
    //  #5081 앱 AI 공용 시트 — 워크스페이스 Anthropic API 키(통합 자격)와 같은 «앱 AI 실행 계정» 자리라 그 옆에 둔다.
    serviceSeatAdminCard(),
  ];
  detail.replaceChildren(...cards.filter(Boolean));   // encReady 면 위 항목이 null → 'null' 텍스트 렌더 방지(#req)
}

// 특정 종류(kind) 토큰 입력 폼 — CRED_KINDS 스펙 사용. reload 에는 연결 확인의 답을 함께 넘긴다(확인하지 못했으면 비어 있다).
//  to 를 주면 내 자격이 아니라 그 자리에 저장한다(에이전트의 계정 #6818) — path 로 보내고 path/verify 로 확인한다. 어느 칸인지(scope_key) 정해져 있어 호스트를 묻지 않고, 표에 없는 종류도 값만 받는다.
function svcTokenForm(kind: string, reload: (verified?: any) => void, initialImport = false, to?: { path: string; scope_key: string }) {
  const spec: (typeof CRED_KINDS)[number] | undefined = CRED_KINDS.find((x) => x.kind === kind) ?? (to ? { kind, label: kind, secretLabel: '토큰' } : undefined);
  if (!spec) return el('div', {});
  const plan = initialImport ? tokenImports[kind] : undefined;
  const enable = el('input', { type: 'checkbox' }) as HTMLInputElement;
  enable.checked = !!plan;
  const file = el('input', { type: 'text', placeholder: '피그마 파일 링크 또는 키' }) as HTMLInputElement;
  enable.onchange = () => { file.disabled = !enable.checked; };
  const importBox = plan ? el('div', { style: 'margin-top:10px' },
    el('label', {}, enable, ' 연결 확인 후 바로 가져오기'),
    el('p', { class: 'admin-hint', text: plan.detail }),
    plan.app === 'figma' ? field('가져올 파일 한 개(선택)', file) : null) : null;
  const scopeIn = el('input', { type: 'text', placeholder: spec.scopePh || '' });
  const secretIn = secretInput({ placeholder: spec.secretPh || '토큰 값 붙여넣기' });   // 계정 비번 아님 — #1250
  const submit = el('button', { class: 'btn btn-primary btn-sm', text: '저장' });
  const status = el('span', { class: 'admin-status' });
  // 저장 직후 연결 확인 결과가 앉는 자리 — 성공/실패를 **문장으로** 말한다(#1881 F9).
  const verdict = el('div', { style: 'display:none;margin-top:10px;padding:10px 12px;border-radius:8px;font-size:13px;line-height:1.5' });
  const showVerdict = (ok: boolean | null, msg: string) => {
    verdict.style.display = 'block';
    // 색은 의미만 싣는다 — 성공(초록)·실패(빨강)·건너뜀(중립). 토큰 자체는 절대 표시하지 않는다.
    const tone = ok === true ? ['#0f5132', '#d1e7dd'] : ok === false ? ['#842029', '#f8d7da'] : ['#41464b', '#e9ecef'];
    verdict.style.color = tone[0]; verdict.style.background = tone[1];
    verdict.replaceChildren(el('span', { text: (ok === true ? '✓ ' : ok === false ? '✕ ' : 'ⓘ ') }), ...uiText(msg));
  };

  submit.addEventListener('click', async () => {
    if (!secretIn.value.trim()) { toast('토큰을 입력하세요', true); return; }
    const payload: any = { kind: spec.kind, secret: secretIn.value };
    if (to) payload.scope_key = to.scope_key;
    else if (spec.scope && scopeIn.value.trim()) payload.scope_key = scopeIn.value.trim();
    if (spec.meta) payload.meta = spec.meta;
    const start = enable.checked && plan;
    const fileInput = file.value.trim();
    (submit as any).disabled = true; status.textContent = '저장 중…'; verdict.style.display = 'none';
    try {
      await api(to?.path ?? '/api/ui/me/credential', { method: 'POST', body: JSON.stringify(payload) });
      toast('저장됨');
      // 저장은 끝났다 — 확인은 덤이다. 확인이 실패해도 저장을 되돌리지 않는다(사용자가 다시 시도할 수 있어야 한다).
      status.textContent = '연결 확인 중…';
      let verified;
      try {
        const r: any = await api(to ? `${to.path}/verify` : '/api/ui/me/credential/verify', {
          method: 'POST',
          body: JSON.stringify({ kind: spec.kind, scope_key: payload.scope_key || '' }),
        });
        verified = r;
        if (r && r.supported !== false) showVerdict(r.ok, String(r.message || ''));
      } catch { /* 이미 저장한 토큰은 유지한다. */ }
      if (start) {
        status.textContent = '가져오기 설정 중…';
        try { toast(await startTokenImport(api, start.app, verified, payload.scope_key || '', fileInput)); }
        catch { toast('토큰은 저장했어요. 앱 상세에서 수집 상태를 확인해 주세요.', true); }
      }
      status.textContent = '';
      reload(verified);
    }
    catch (e: any) { status.textContent = ''; (submit as any).disabled = false; toast((e && e.message) || '저장 실패', true); }
  });

  // ── 발급 절차 — 번호 카드. 한 문단으로 적으면 화면을 옮겨다니며 읽어야 해서 따라가지지 않는다. ──
  const stepsBlock = spec.steps && spec.steps.length
    ? el('ol', { style: 'margin:8px 0 0;padding-left:20px;display:flex;flex-direction:column;gap:6px;font-size:13px;line-height:1.55' },
        ...spec.steps.map((stx) => el('li', {}, ...uiText(stx))))
    : null;

  // ── 켜야 할 허용범위 — 칩 + 한 번에 복사. 체크박스 하나 빠뜨리는 것이 이 경로의 대표 실패다. ──
  let scopesBlock: any = null;
  if (spec.scopes && spec.scopes.length) {
    const all = spec.scopes.map((x) => x.name).join(' ');
    const copyBtn = el('button', { class: 'btn btn-sm', type: 'button', text: '허용범위 전체 복사' });
    copyBtn.addEventListener('click', () => {
      void navigator.clipboard?.writeText(all).then(() => toast('복사했어요 — Figma 발급 화면에서 하나씩 켜 주세요'), () => toast('복사하지 못했습니다', true));
    });
    scopesBlock = el('div', { style: 'margin-top:10px;padding:10px 12px;border:1px solid var(--line,#e3e5e8);border-radius:8px' },
      el('div', { style: 'font-weight:600;font-size:13px;margin-bottom:6px', text: '켜야 할 허용범위' }),
      el('ul', { style: 'margin:0;padding-left:0;list-style:none;display:flex;flex-direction:column;gap:5px;font-size:12.5px' },
        ...spec.scopes.map((sc) => el('li', { style: 'display:flex;gap:8px;align-items:baseline;flex-wrap:wrap' },
          el('code', { style: 'font-size:12px;padding:1px 6px;border-radius:4px;background:var(--chip,#f1f3f5)', text: sc.name }),
          el('span', { class: 'admin-hint', style: 'margin:0', text: sc.why })))),
      el('div', { style: 'margin-top:8px' }, copyBtn));
  }

  return el('div', { class: 'card', style: 'padding:14px' },
    spec.help ? el('p', { class: 'admin-hint', style: 'margin:0 0 2px' }, ...uiText(spec.help)) : null,
    stepsBlock,
    spec.docUrl ? el('a', { class: 'btn btn-sm', href: spec.docUrl, target: '_blank', rel: 'noopener', style: 'display:inline-block;margin:10px 0 0', text: (spec.label || '토큰') + ' 발급 페이지 열기 ↗' }) : null,
    scopesBlock,
    el('div', { style: 'margin-top:12px' },
      spec.scope && !to ? field(spec.scope + '(선택)', scopeIn) : null,
      field(spec.secretLabel, secretRow(secretIn))),
    importBox,
    el('div', { class: 'admin-actions', style: 'margin-top:10px' }, submit, status),
    verdict);
}

// 자격 목록 + 추가 폼 카드(me 또는 org). aws_role_arn 은 별도(awsRoleCard).
function credVaultCard(owner: 'me' | 'org', title: string, intro: string, creds: any[], encReady: boolean, reload: () => void) {
  const base = owner === 'me' ? '/api/ui/me/credential' : '/api/ui/org/credential';
  const kindLabel = (k: string) => (CRED_KINDS.find((x) => x.kind === k)?.label || k);
  const rows: any[] = [cardHead(title, intro)];

  // 등록된 자격 — 균일 보더 행(svc-item). 칩 + scope_key + 삭제(값 비노출).
  if (creds.length) {
    const list = el('div', { class: 'svc-list' });
    for (const c of creds) {
      list.append(el('div', { class: 'svc-item' },
        el('span', { class: 'pill pill-ok', text: kindLabel(c.kind) }),
        c.scope_key ? el('span', { class: 'mini-meta' }, ...uiText(c.scope_key)) : null,
        el('span', { class: 'mini-meta', text: c.has_secret ? '토큰 등록됨 ✓' : '토큰 없음' }),
        el('span', { class: 'svc-item-actions' }, el('button', { class: 'btn btn-ghost btn-sm', text: '삭제', onclick: async () => {
          if (!confirm(`${kindLabel(c.kind)}${c.scope_key ? ' (' + c.scope_key + ')' : ''} 자격을 삭제할까요?`)) return;
          try { await api(base + '/delete', { method: 'POST', body: JSON.stringify({ kind: c.kind, scope_key: c.scope_key || '' }) }); toast('삭제됨'); reload(); }
          catch (e: any) { toast((e && e.message) || '삭제 실패', true); }
        } }))));
    }
    rows.push(list);
  } else rows.push(el('p', { class: 'admin-hint', style: 'margin:0' }, ...uiText('등록된 자격이 없습니다.')));

  // ── 추가 폼 — kind 드롭다운 → 필요한 필드만 노출 ──
  const kindSel = el('select', {}, ...CRED_KINDS.filter((k) => owner === 'me' || !k.memberOnly).map((k) => el('option', { value: k.kind, text: k.label })));
  const scopeIn = el('input', { type: 'text', placeholder: '' });
  const scopeField = field('대상 구분(선택)', scopeIn);
  const secretIn = secretInput({ placeholder: '' });          // 계정 비번 아님 — #1250
  const secretField = field('토큰', secretRow(secretIn));
  const metaIn = el('input', { type: 'text', placeholder: '' });
  const metaField = field('부속 정보(선택)', metaIn);
  const metaHelp = el('p', { class: 'admin-hint', style: 'margin:2px 0 0' });
  const helpP = el('p', { class: 'admin-hint', style: 'margin:2px 0 0' });
  const docLink = el('a', { class: 'admin-hint', target: '_blank', rel: 'noopener', style: 'display:none;margin:4px 0 0' });
  const submit = el('button', { class: 'btn btn-primary', text: '저장' });
  const status = el('span', { class: 'admin-status' });

  const syncKind = () => {
    const spec = CRED_KINDS.find((x) => x.kind === kindSel.value)!;
    scopeField.style.display = spec.scope ? '' : 'none';
    (scopeField.querySelector('.field-label') as HTMLElement).textContent = (spec.scope || '대상 구분') + '(선택)';
    scopeIn.placeholder = spec.scopePh || '';
    (secretField.querySelector('.field-label') as HTMLElement).textContent = spec.secretLabel;
    secretIn.placeholder = spec.secretPh || '토큰 값 붙여넣기';
    helpP.textContent = spec.help || '';
    helpP.style.display = spec.help ? '' : 'none';
    metaField.style.display = spec.metaField ? '' : 'none';
    (metaField.querySelector('.field-label') as HTMLElement).textContent = spec.metaField?.label || '부속 정보(선택)';
    metaIn.placeholder = spec.metaField?.placeholder || '';
    metaHelp.textContent = spec.metaField?.help || '';
    metaHelp.style.display = spec.metaField?.help ? '' : 'none';
    if (spec.docUrl) { docLink.setAttribute('href', spec.docUrl); (docLink as any).textContent = '토큰 발급 페이지 열기 ↗'; docLink.style.display = ''; } else { docLink.style.display = 'none'; }
  };
  kindSel.addEventListener('change', syncKind); syncKind();

  submit.addEventListener('click', async () => {
    if (!encReady) { toast('암호화 키 미설정 — 저장 불가', true); return; }
    if (!secretIn.value.trim()) { toast('토큰을 입력하세요', true); return; }
    const spec = CRED_KINDS.find((x) => x.kind === kindSel.value)!;
    const payload: any = { kind: spec.kind, secret: secretIn.value };
    if (spec.scope && scopeIn.value.trim()) payload.scope_key = scopeIn.value.trim();
    if (spec.meta) payload.meta = spec.meta; // 헤더 형식 프리셋(사용자가 신경 안 써도 됨)
    if (spec.metaField && metaIn.value.trim()) payload.meta = { ...(payload.meta || {}), [spec.metaField.key]: metaIn.value.trim() };
    (submit as any).disabled = true; status.textContent = '저장 중…';
    try { await api(base, { method: 'POST', body: JSON.stringify(payload) }); toast('저장됨'); reload(); }
    catch (e: any) { status.textContent = ''; (submit as any).disabled = false; toast((e && e.message) || '저장 실패', true); }
  });

  rows.push(el('div', { class: 'card', style: 'padding:12px; margin-top:10px;' },
    cardHead('새 자격 추가'),
    field('서비스', kindSel), scopeField, secretField, metaField, metaHelp, helpP, docLink,
    el('div', { class: 'admin-actions', style: 'margin-top:10px' }, submit, status)));

  return el('div', { class: 'admin-section', style: 'margin-top:18px' }, el('h3', { class: 'admin-subhead', text: title }), ...rows);
}

// AWS 역할 카드(통합 자격의 특수형 — secret 없이 role ARN·리전·service). 게이트웨이가 이 역할을 각 구성원 이름으로 가정해 15분 단기자격 발급.
//  owner=gateway → 전원 기본(readonly 권장), owner=member:<id> → 그 구성원 오버라이드(write 포함 가능). #746 P1 오버라이드 체인.
function awsRoleCard(creds: any[], reload: () => void) {
  const ownerLabel = (o: string) => (o && o.startsWith('member:') ? '구성원 ' + o.slice(7) : '전원 기본');
  const ownerMember = (o: string) => (o && o.startsWith('member:') ? o.slice(7) : ''); // '' = 조직 통합
  const rows: any[] = [cardHead('AWS 역할', 'AWS 는 토큰 대신 "역할(role)"을 등록합니다. 게이트웨이가 이 역할을 각 구성원 이름으로 가정(assume)해 15분 동안 유효한 단기 자격을 발급합니다 — 장기 키를 저장하지 않으므로 유출 위험이 없고, 누가 무엇을 했는지 AWS CloudTrail 에 기록됩니다. "전원 기본"은 조회(readonly) 역할로 두고, 쓰기가 필요한 구성원만 개별 오버라이드하세요. (역할·신뢰관계는 AWS 관리자가 먼저 만들어야 합니다.)')];
  // owner 정렬: 전원 기본(gateway) 먼저, 그 다음 구성원 오버라이드.
  const sorted = [...creds].sort((a, b) => (ownerMember(a.owner) ? 1 : 0) - (ownerMember(b.owner) ? 1 : 0) || String(a.owner).localeCompare(String(b.owner)));
  for (const c of sorted) {
    const m = c.meta || {};
    const mem = ownerMember(c.owner);
    rows.push(el('div', { class: 'card', style: 'padding:9px 12px; margin:6px 0; display:flex; gap:10px; align-items:center; flex-wrap:wrap;' },
      el('span', { class: mem ? 'pill' : 'pill pill-ok', text: mem ? '오버라이드' : '전원 기본' }),
      el('span', { class: 'mini-meta', text: ownerLabel(c.owner) }),
      c.scope_key ? el('span', { class: 'mini-meta' }, ...uiText(c.scope_key)) : null,
      el('span', { class: 'mini-meta', text: (m.role_arn || '(role_arn 미설정)') + (m.region ? ' · ' + m.region : '') + (m.service ? ' · ' + m.service : '') }),
      el('button', { class: 'btn btn-ghost btn-sm', style: 'margin-left:auto', text: '삭제', onclick: async () => {
        if (!confirm(ownerLabel(c.owner) + ' AWS 역할 자격을 삭제할까요?')) return;
        const body: any = { kind: 'aws_role_arn', scope_key: c.scope_key || '' };
        if (mem) body.member = mem;
        try { await api('/api/ui/org/credential/delete', { method: 'POST', body: JSON.stringify(body) }); toast('삭제됨'); reload(); }
        catch (e: any) { toast((e && e.message) || '삭제 실패', true); }
      } })));
  }
  if (!creds.length) rows.push(el('p', { class: 'admin-hint' }, ...uiText('등록된 AWS 역할이 없습니다.')));

  // ── 추가/오버라이드 폼 ──
  const targetSel = el('select', {},
    el('option', { value: '', text: '전원 기본 (조직 통합 · readonly 권장)' }),
    el('option', { value: 'member', text: '특정 구성원 오버라이드' })) as HTMLSelectElement;
  const member = memberCombo({ placeholder: '이름으로 찾아 고르기' });
  const memberField = field('대상 구성원', member.el);
  const arnIn = el('input', { type: 'text', placeholder: 'arn:aws:iam::123456789012:role/lively-readonly' });
  const regionSel = el('select', {}, ...AWS_REGIONS.map((r) => el('option', { value: r, text: r })));
  const serviceIn = el('input', { type: 'text', placeholder: 'execute-api (기본) — aws-mcp 엔드포인트 서명 대상' });
  const extIn = el('input', { type: 'text', placeholder: '역할 신뢰관계가 ExternalId 를 요구할 때만' });
  const scopeIn = el('input', { type: 'text', placeholder: '여러 역할을 등록할 때 구별할 이름' });
  const submit = el('button', { class: 'btn btn-primary', text: '저장' });
  const status = el('span', { class: 'admin-status' });

  const syncTarget = () => { memberField.style.display = targetSel.value === 'member' ? '' : 'none'; };
  targetSel.addEventListener('change', syncTarget); syncTarget();

  submit.addEventListener('click', async () => {
    if (!arnIn.value.trim()) { toast('역할 ARN 을 입력하세요', true); return; }
    const isOverride = targetSel.value === 'member';
    if (isOverride && !member.value()) { toast('오버라이드할 구성원을 선택하세요', true); return; }
    const meta: any = { role_arn: arnIn.value.trim(), region: regionSel.value };
    if (serviceIn.value.trim()) meta.service = serviceIn.value.trim();
    if (extIn.value.trim()) meta.external_id = extIn.value.trim();
    const body: any = { kind: 'aws_role_arn', scope_key: scopeIn.value.trim() || '', meta };
    if (isOverride) body.member = member.value();
    (submit as any).disabled = true; status.textContent = '저장 중…';
    try {
      await api('/api/ui/org/credential', { method: 'POST', body: JSON.stringify(body) });
      toast('저장됨'); reload();
    } catch (e: any) { status.textContent = ''; (submit as any).disabled = false; toast((e && e.message) || '저장 실패', true); }
  });
  rows.push(el('div', { class: 'card', style: 'padding:12px; margin-top:10px;' },
    cardHead('AWS 역할 등록 · 오버라이드'),
    field('적용 대상', targetSel), memberField,
    field('역할 ARN (role ARN)', arnIn), field('리전 (region)', regionSel),
    field('서명 서비스 (선택 · 기본 execute-api)', serviceIn), field('ExternalId (선택)', extIn), field('구분 이름 (선택)', scopeIn),
    el('div', { class: 'admin-actions', style: 'margin-top:10px' }, submit, status)));

  return el('div', { class: 'admin-section', style: 'margin-top:18px' }, el('h3', { class: 'admin-subhead', text: 'AWS 역할 (단기 자격)' }), ...rows);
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
