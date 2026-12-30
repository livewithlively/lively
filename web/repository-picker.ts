import { api, closeOverlay, el, toast } from './core.js';
import { overlay } from './ui-primitives.js';
import { choices, type CodeApp, type Collection, type Listing } from './lib/repository-choice.js';
import { inactiveApps } from './v2/app-properties.js';

const labels = { github: '깃허브', gitlab: '깃랩' };
const button = (text: string, onclick: () => void) => el('button', { type: 'button', class: 'btn btn-sm', text, onclick });
const note = (text: string) => el('p', { class: 'rc-note', text });
const post = (url: string, data: object) => api(url, { method: 'POST', body: JSON.stringify(data) });

// 개발 도구는 설치 전에는 화면, 설치 후에는 설치 앱으로 나온다. 구판처럼 상태를 모르면 기존 권한 검사를 따른다.
export async function repositoryNotice(): Promise<string | null> {
  const app = (await inactiveApps().catch(() => [])).find(a => a.id === 'previews');
  switch (app?.status) {
    case 'uninstalled': return '개발 도구 앱을 설치하면 코드 작업용 저장소를 등록할 수 있어요.';
    case 'disabled': return '개발 도구 앱을 켜면 코드 작업용 저장소를 등록할 수 있어요.';
    case 'stopped': return '개발 도구 앱이 중지되어 코드 작업용 저장소를 등록할 수 없어요.';
    case 'failed': return '개발 도구 앱이 시작되지 않아 코드 작업용 저장소를 등록할 수 없어요.';
    default: return null;
  }
}

// 워크스페이스와 가져오기 양쪽에서 같은 목록을 쓴다. 계정 인증과 저장소 등록은 따로 유지한다.
export function openRepoChoices(app: CodeApp | null, reload: () => void, manual?: () => void) {
  const body = el('div', { class: 'rc-body' });
  const back = overlay(app ? labels[app] + ' 저장소 선택' : '저장소 추가', body);
  back.classList.add('rc-picker');
  if (manual) {
    const direct = button('주소 직접 입력', () => { closeOverlay(back); manual(); });
    direct.className = 'btn-text';
    back.querySelector('.ov-box').append(direct);
  }
  if (app) void load(app);
  else body.append(note('계정을 골라 저장소를 확인하세요. 이미 연결했다면 다시 로그인할 필요가 없어요.'),
    el('div', { class: 'rc-actions' }, ...(['github', 'gitlab'] as const).map(k => button(labels[k], () => void load(k)))));

  async function load(provider: CodeApp) {
    const base = '/api/ui/org/' + provider + '/collect';
    const retry = button('다시 불러오기', () => void load(provider));
    const detail = el('a', { class: 'btn btn-sm', href: '#/connect/' + provider, text: labels[provider] + ' 연결하기',
      onclick: () => closeOverlay(back) });
    body.replaceChildren(note(labels[provider] + ' 저장소를 불러오고 있어요.'));
    try {
      const state = await api(base).catch(e => {
        if (e.status !== 403) throw e;
        return null;
      }) as Collection | null;
      if (state && !state.me_connected) {
        //  (#6921) 토큰을 넣은 사람에게 «먼저 연결하세요» 라고 하지 않는다. 앱이 거절했는지, 아직 못 물어봤는지를 말한다.
        const check = state.me_token_check?.state;
        if (check) detail.textContent = labels[provider] + (check === 'rejected' ? ' 토큰 다시 넣기' : ' 연결 상태 보기');
        body.replaceChildren(note(check === 'rejected' ? labels[provider] + '에서 이 토큰을 받지 않아요. 토큰을 다시 넣으면 저장소를 고를 수 있어요.'
          : check ? '토큰을 저장했지만 아직 확인하지 못했어요. 확인이 끝나면 저장소를 고를 수 있어요.'
          : '먼저 ' + labels[provider] + ' 계정을 연결하세요. 연결 후 저장소별로 용도를 고를 수 있어요.'), detail);
        return;
      }
      const notice = await repositoryNotice();
      if (!state && notice) { body.replaceChildren(note(notice), retry); return; }
      const list = await (state ? api(base + '/options') :
        post('/api/ui/repos/discover', { connected_app: provider })) as Listing & { can_register: boolean; can_collect: boolean };
      if (!list.host || !list.options?.length) {
        body.replaceChildren(note(list.note || '이 계정에서 볼 수 있는 저장소가 없어요.'), retry, detail);
        return;
      }
      const registered = list.can_register && !notice ? await api('/api/ui/repos').catch(() => null) : null;
      if (!back.isConnected) return;
      const canCode = list.can_register && registered?.can_register === true &&
        !registered.domainmapError && Array.isArray(registered.domainmapRepos);
      const plan = choices(provider, list, state ?? { enabled: false, me_connected: true, scope: {} }, registered?.domainmapRepos || []);
      const canCollect = !!state && list.can_collect && !(list.truncated && plan.all);
      const summary = el('span', { class: 'rc-count', 'aria-live': 'polite' });
      const errors = el('div', { role: 'alert', class: 'rc-error' });
      const save = button('선택 저장', () => void persist()) as HTMLButtonElement;
      save.classList.add('btn-primary');
      const search = el('input', { type: 'search', placeholder: '저장소 찾기', class: 'cn-scope-in', 'aria-label': '저장소 찾기' });
      const table = el('div', { class: 'rc-list' });
      const update = () => {
        const n = plan.rows.filter(r => r.code).length;
        const m = plan.rows.filter(r => r.collect).length + plan.hidden.length;
        const msg = plan.change()?.enabled === false ? '수집 중지' : plan.all && !plan.change() ? '전체 수집' : `수집 ${m}개`;
        summary.textContent = !state ? `새로 등록 ${n}개` : canCode ? `${msg} · 새로 등록 ${n}개` : msg;
        save.disabled = !n && !plan.change();
      };
      const paint = () => {
        const q = search.value.trim().toLowerCase();
        const shown = plan.rows.filter(r => r.path.toLowerCase().includes(q));
        table.replaceChildren(el('div', { class: 'rc-row rc-head' }, el('span', { text: list.host }),
          el('span', { text: '자료 수집' }), el('span', { text: '코드 작업' })));
        for (const r of shown) {
          const check = (key: 'collect' | 'code', allowed: boolean) => {
            const input = el('input', { type: 'checkbox', 'aria-label': r.path + (key === 'code' ? ' 코드 작업' : ' 자료 수집') }) as HTMLInputElement;
            input.checked = r[key];
            input.disabled = !allowed;
            input.onchange = () => { r[key] = input.checked; update(); };
            return el('label', {}, input);
          };
          const alias = r.name !== r.path.split('/').pop() ? '등록 이름 ' + r.name : '';
          const desc = [r.hint, alias].filter(Boolean).join(' · ');
          table.append(el('div', { class: 'rc-row' }, el('div', {}, el('span', { text: r.path }),
            desc ? el('small', { text: desc }) : null), check('collect', canCollect),
            r.registered ? el('small', { text: '등록됨' }) : check('code', canCode)));
        }
        if (!shown.length) table.append(note('일치하는 저장소가 없어요.'));
        update();
      };
      search.oninput = paint;
      body.replaceChildren(note('자료 수집을 켜면 이슈와 코드 검토 대화를 가져오고 기본 증류 업무를 준비해요.'),
        note('코드 작업용으로 등록하면 비공개 저장소도 이름과 주소가 팀에 보여요. 코드를 내려받으려면 저장소 접근 권한이 필요해요.'),
        ...(!canCode ? [note(notice || (list.can_register ? '기존 등록 목록을 읽지 못해 코드 등록을 잠시 껐어요.' : '코드를 등록하려면 워크스페이스의 코드 쓰기 권한이 필요해요.'))] : []),
        ...(!list.can_collect ? [note('수집 설정을 바꿀 권한이 없어요.')] : []),
        ...(list.truncated ? [note('저장소가 많아 일부만 표시해요. 현재 전체 수집 중이면 여기에서 수집을 변경할 수 없어요.')] : []),
        ...(plan.hidden.length ? [note(`목록에 없는 기존 수집 대상 ${plan.hidden.length}개는 그대로 유지해요.`)] : []),
        ...(plan.rows.length > 6 ? [search] : []), table, errors, el('div', { class: 'rc-actions' }, summary, save));
      paint();

      async function persist() {
        if (save.disabled || body.inert) return;
        const change = plan.change();
        const pending = plan.rows.filter(r => r.code && !r.registered);
        body.inert = true;
        save.textContent = '저장 중';
        const failed: string[] = [];
        const messages: string[] = [];
        try {
          if (change && canCollect) {
            try {
              const response = await post(base, change);
              if (!response?.ok || change.enabled !== response.enabled) throw new Error();
              plan.saved();
              messages.push(change.enabled ? '수집 범위를 저장했어요.' : '수집을 중지했어요.');
              if (response.distiller?.error) messages.push('기본 증류 업무를 준비하지 못했어요.');
              else if (response.distiller?.enabled === false) messages.push('기존 증류 업무는 꺼진 상태로 유지했어요.');
            } catch { failed.push('자료 수집'); }
          }
          let added = 0;
          for (const r of canCode ? pending : []) {
            try {
              const result = await post('/api/ui/domainmap/repo/create', { name: r.name, git_url: r.url, default_branch: r.branch });
              if (!result?.id) throw new Error();
              r.registered = true;
              r.code = false;
              added++;
            } catch { failed.push(r.path); }
          }
          if (added) messages.push(`저장소 ${added}개를 등록했어요.`);
          if (messages.length) { toast(messages.join(' ')); reload(); }
          if (!failed.length) { closeOverlay(back); return; }
          errors.replaceChildren(note(`저장하지 못한 항목은 ${failed.join(', ')}입니다. 선택 저장을 누르면 이 항목만 다시 시도해요.`), retry);
          paint();
        } finally { save.textContent = '선택 저장'; body.inert = false; }
      }
    } catch { body.replaceChildren(note('계정과 저장소를 확인하지 못했어요. 연결과 권한을 확인해 주세요.'), retry); }
  }
}
