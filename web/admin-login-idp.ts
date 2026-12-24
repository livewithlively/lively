// admin-login-idp.ts: 전체 설정의 로그인과 계정 화면에서 회사 로그인 탭(#1520). 구성원이 회사 계정(구글 워크스페이스 · Azure AD · Okta)으로
//  웹에 로그인하게 켜는 자리다.
//
//  왜 관리 화면인가: 종전엔 배포 .env 에만 넣을 수 있었는데, 고객 실박스가 SSM 전용이면 .env 편집이 비현실적이다
//   (secret-box.ts 머리주석의 컨벤션 확장과 같은 사정). 그래서 여기서 넣고 **재시작 없이** 먹게 한다.
//   env(OIDC_*)로 설정한 배포는 그대로 동작한다. 여기서 끄면 env 로 되돌아간다.
//
//  ⚠ 시크릿 입력칸은 type=password 가 아니라 **텍스트칸 + 가림**(markSecretInput)이다. password 는
//   «이 사이트 계정의 비밀번호» 에만 쓴다(브라우저 비밀번호 관리자가 저장을 제안하는 오작동 방지, #1250).
import { api, el, markSecretInput, toast } from './core.js';
import { sectionHead } from './admin-widgets.js';
import { ask, button, copy, draft, failed, group, input, loading, mono, notice, paint, row, status, toggle } from './settings-ui.js';

const URL_CONFIG = '/api/ui/org/runtime-config';
//  등록할 주소 둘. 로그아웃 주소는 서버가 보내는 값과 같다(auth/logout-redirect.ts).
const CALLBACK_URL = location.origin + '/api/ui/auth/oidc/callback';
const POST_LOGOUT_URL = location.origin + '/ui/';

function loginIdpEditor(detail: any, data: any) {
  const disabled = !data.canEdit, body = el('div') as HTMLElement;
  let cfg: any;
  detail.replaceChildren(sectionHead('로그인 · 회사 계정', ''), body);

  const read = async (): Promise<void> => {
    cfg = (await api(URL_CONFIG))?.config?.oidc_config;
    if (!cfg) throw new Error('관리자 권한이 필요합니다');
  };
  const load = async (): Promise<void> => {
    paint(body, loading());
    try { await read(); show(); } catch (e) { paint(body, failed(e, '회사 로그인 설정을 불러오지 못했습니다', load)); }
  };

  function show(): void {
    const d = draft(body, { enabled: !!cfg.enabled, issuer: cfg.issuer || '', client_id: cfg.client_id || '', secret: '', domains: (cfg.allowed_domains || []).join(', '), label: cfg.label || '', idp_logout: !!cfg.idp_logout }, {
      save: async (_patch, c) => {
        const payload: any = { enabled: c.enabled, issuer: c.issuer.trim(), client_id: c.client_id.trim(), allowed_domains: c.domains, label: c.label.trim() || null, idp_logout: c.idp_logout };
        //  시크릿은 **입력했을 때만** 보낸다. 빈 칸으로 저장해도 저장된 시크릿이 지워지지 않게(3상태 중 «보존»).
        if (c.secret.trim()) payload.client_secret = c.secret.trim();
        await api(URL_CONFIG, { method: 'POST', body: JSON.stringify({ oidc_config: payload }) });
        await read();
      },
      redraw: show,   // 저장하면 서버가 답한 값으로 새로 시작한다(시크릿 칸도 비운다)
    });
    const filled = (): boolean => !!(d.cur.issuer.trim() && d.cur.client_id.trim() && (cfg.client_secret_set || d.cur.secret.trim()));
    /** 값 세 개가 채워지거나 비는 순간에만 다시 그린다. 켜는 스위치가 그때 열리고 잠긴다. */
    const need = (p: Partial<typeof d.cur>): void => { const was = filled(); d.set(p); if (filled() !== was) draw(); };
    const clearSecret = async (): Promise<void> => {
      if (!await ask({ title: '시크릿을 지울까요?', body: '회사 계정 로그인이 꺼집니다. 이메일 로그인은 그대로 됩니다.', yes: '지우기', danger: true })) return;
      await api(URL_CONFIG, { method: 'POST', body: JSON.stringify({ oidc_config: { client_secret: null } }) });
      toast('시크릿을 지웠습니다.');
      await read(); show();
    };
    const draw = (): void => {
      const ok = filled(), secret = input(d.cur.secret, (v) => need({ secret: v }), { disabled, placeholder: cfg.client_secret_set ? '저장됨. 바꿀 때만 입력' : '' });
      markSecretInput(secret);
      //  지금 실제로 무엇이 쓰이는지. 저장했는데 왜 안 되는지를 이 줄이 답한다(#1601: 처리할 모듈이 없으면 설정이 멀쩡해도 안 켜진다).
      const now = cfg.source === 'db' ? null : cfg.source === 'env' ? '지금은 서버 설정으로 켜져 있습니다. 여기서 저장하면 이 화면의 값을 씁니다.'
        : !ok ? (cfg.enabled ? '빠진 값이 있어 아직 동작하지 않습니다' : '아래 값 세 개를 넣으면 켤 수 있습니다') : null;
      paint(body,
        cfg.enterprise_required ? notice('warn', '설정은 저장돼 있지만 이 서버에는 회사 계정 로그인을 처리하는 Enterprise 모듈이 없어 동작하지 않습니다. 로그인 화면에는 이메일과 비밀번호만 보입니다.') : null,
        group('', null, row('회사 계정으로 로그인', { sub: now, help: '켜도 이메일과 비밀번호로 로그인할 수 있습니다. 회사 로그인 서비스에 문제가 생겼을 때 그 방법으로 들어옵니다.' },
          !cfg.enterprise_required && (cfg.source === 'db' || cfg.source === 'env') ? status('사용 중', 'ok') : null,
          toggle(d.cur.enabled, (v) => d.set({ enabled: v }), { disabled: disabled || (!ok && !d.cur.enabled) }))),
        group('회사 로그인 서비스에 등록할 주소', null,
          row('로그인', { sub: mono(CALLBACK_URL) }, copy(CALLBACK_URL)),
          row('로그아웃', { sub: mono(POST_LOGOUT_URL) }, copy(POST_LOGOUT_URL))),
        group('회사 로그인 서비스에서 받은 값', { help: [
          el('p', { text: '구글을 쓰면 Google Cloud Console의 Google Auth Platform에서 웹 애플리케이션 클라이언트를 만들고, 위의 로그인 주소를 등록한 뒤 ID와 시크릿을 여기에 넣습니다.' }),
          el('p', { text: '구글 워크스페이스라면 Audience를 Internal로 두세요. 조직 구성원만 로그인할 수 있고 구글의 검증 절차도 없습니다.' })] },
        row('서비스 주소 (issuer)', null, input(d.cur.issuer, (v) => need({ issuer: v }), { disabled, placeholder: 'https://accounts.google.com' })),
        row('클라이언트 ID', null, input(d.cur.client_id, (v) => need({ client_id: v }), { disabled })),
        row('클라이언트 시크릿', null, cfg.client_secret_set ? button('지우기', clearSecret, 'danger', { disabled, label: '클라이언트 시크릿 지우기' }) : null, secret)),
        group('로그인 방식', null,
          row('자동 가입할 이메일 주소', { help: '이 주소의 회사 이메일로 처음 로그인하면 구성원이 됩니다. 지식과 프로젝트를 볼 수만 있습니다. 여러 개는 쉼표로 나누고, 비우면 이미 등록된 구성원만 로그인할 수 있습니다.' },
            input(d.cur.domains, (v) => d.set({ domains: v }), { disabled, placeholder: '예: lvly.io' })),
          row('로그인 단추 이름', { help: '비우면 서비스 주소에 맞춰 저절로 정합니다.' }, input(d.cur.label, (v) => d.set({ label: v }), { disabled, placeholder: 'Google 계정으로 로그인' })),
          row('로그아웃할 때 회사 계정도 로그아웃', { help: [
            el('p', { text: '같은 회사 계정으로 로그인한 다른 앱에서도 나가게 됩니다.' }),
            el('p', { text: '켜기 전에 위의 로그아웃 주소를 회사 로그인 서비스에 등록하세요. 등록하지 않으면 로그아웃할 때 오류 화면이 보입니다. 구글처럼 로그아웃 주소를 알려 주지 않는 서비스에서는 켜도 라이블리에서만 로그아웃됩니다.' })] },
          toggle(d.cur.idp_logout, (v) => d.set({ idp_logout: v }), { disabled }))));
    };
    draw();
  }
  void load();
}

export { loginIdpEditor };
