// 전체 설정과 수집·증류가 여는 같은 편집창. 조직 문서나 훅 스위치를 이 설정에 복사하지 않는다.
import { api, el } from './core.js';
import { guideSimulation } from './run-origin-preview.js';
import { area, button, dialog, draft, group, loading, mayLeave, notice, row, select, type Opt } from './settings-ui.js';

const endpoint = '/api/ui/run-settings';
const staleMessage = '다른 변경이 먼저 저장됐습니다. 작성한 글을 복사한 뒤 다시 불러오세요.';
const translatedMessage = '화면에서 번역한 문구가 들어 있습니다. 영어 보기를 끄고 원문을 확인해 주세요.';
const purposes: Opt[] = [
  ['conversation', '일반 대화'], ['slack', '슬랙 대화'], ['schedule', '정기 실행'], ['manual', '직접 실행'],
  ['event', '사건 발생'], ['delegate', '위탁'], ['app', '앱 요청'], ['collect', '자료 수집'],
];
interface Texts { common: string; purposes: Record<string, string> }
interface Settings extends Texts { revision: string; editable: boolean }

function read(data: Settings): Settings {
  if (!data || typeof data.revision !== 'string' || typeof data.common !== 'string' || !data.purposes ||
    typeof data.purposes !== 'object' || Array.isArray(data.purposes) || Object.values(data.purposes).some(v => typeof v !== 'string')) {
    throw new Error('실행 안내문을 읽을 수 없습니다.');
  }
  return { revision: data.revision, editable: data.editable === true, common: data.common, purposes: data.purposes };
}

export function openRunSettings(): void {
  const controller = new AbortController();
  const win = dialog({ title: '실행 안내문', kind: 'side', closed: () => controller.abort() });
  const openedAt = location.hash;
  window.addEventListener('hashchange', () => {
    if (location.hash !== openedAt) mayLeave(win.root, win.close);
  }, { signal: controller.signal });
  let selected = purposes[0][0];
  const show = (data: Settings): void => {
    const host = el('div', {}) as HTMLElement;
    const alert = el('div', { role: 'alert' });
    const reload = (): void => mayLeave(win.root, () => void load());
    const edit = draft<Texts>(host, { common: data.common, purposes: data.purposes }, {
      async save(patch) {
        if (!data.editable) return false;
        const controls = host.querySelectorAll<HTMLTextAreaElement | HTMLSelectElement>('textarea,select');
        controls.forEach(c => { c.disabled = true; });
        try {
          const next = read(await api(endpoint, {
            method: 'POST', body: JSON.stringify({ revision: data.revision, ...patch }),
          }));
          if (!controller.signal.aborted) show(next);
          return true;
        } catch (error) {
          if (!controller.signal.aborted) {
            const code = error?.status;
            const translated = error?.guard === 'screen-lang';
            const message = translated ? translatedMessage
              : code === 409 ? staleMessage
              : code === 403 ? '실행 안내문을 저장할 권한이 없습니다.'
              : code === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
              : '실행 안내문을 저장하지 못했습니다. 다시 저장하세요.';
            alert.replaceChildren(notice('bad', message), ...(code === 409 && !translated ? [button('다시 불러오기', reload)] : []));
          }
          return false;
        } finally { controls.forEach(c => { c.disabled = false; }); }
      },
      redraw() { if (!controller.signal.aborted && host.isConnected) show(data); },
    });
    const common = area(edit.cur.common, common => edit.set({ common }), { label: '공통 안내문', rows: 6 });
    const purpose = area(edit.cur.purposes[selected] || '', value => {
      const next = { ...edit.cur.purposes, [selected]: value };
      if (!value && !Object.hasOwn(data.purposes, selected)) delete next[selected];
      edit.set({ purposes: next });
    }, { label: '목적별 안내문', rows: 6 });
    common.readOnly = purpose.readOnly = !data.editable;
    const picker = select(purposes, selected, value => {
      selected = value;
      purpose.value = edit.cur.purposes[selected] || '';
    }, { label: '실행 목적' });
    const preview = async (): Promise<void> => {
      const purpose = selected;
      const name = purposes.find(([key]) => key === purpose)?.[1] || '';
      const request = new AbortController();
      const sheet = dialog({ title: name + ' 안내문 미리보기', kind: 'side',
        body: loading('안내문을 불러오는 중'), closed: () => request.abort() });
      window.addEventListener('hashchange', () => {
        if (location.hash !== openedAt) sheet.close();
      }, { signal: request.signal });
      // 저장하지 않은 다른 목적의 초안은 보내지 않는다. 빈 문구와 중복은 실제 실행과 같은 규칙으로 걸러진다.
      const patch = { revision: data.revision, common: edit.cur.common, purposes: { [purpose]: edit.cur.purposes[purpose] ?? '' } };
      try {
        const result = await api(endpoint + '/preview', {
          method: 'POST', body: JSON.stringify({ purpose, patch }), signal: request.signal,
        });
        if (request.signal.aborted) return;
        if (result?.purpose !== purpose || result.revision !== data.revision || !Array.isArray(result.parts) ||
          !result.parts.every(part => typeof part?.body === 'string')) throw new Error('안내문 미리보기 응답을 확인해 주세요.');
        const text = result.parts.map(part => part.body.trim()).join('\n\n');
        const field = area(text, () => {}, { label: '안내문 미리보기', rows: 14 });
        field.readOnly = true;
        const excluded = Array.isArray(result.excluded) ? result.excluded.flatMap(part => {
          if (typeof part?.id !== 'string' || !['empty', 'duplicate'].includes(part.reason)) return [];
          return [row(part.id, null, part.reason === 'duplicate' ? '중복' : '내용 없음')];
        }) : [];
        sheet.body.replaceChildren(group('', null, row('', { wide: true }, field))!);
        if (excluded.length) sheet.body.append(group('제외한 문구', null, ...excluded)!);
        const simulation = guideSimulation(purpose, patch, request.signal);
        if (simulation) sheet.body.append(simulation);
      } catch (error) {
        if (request.signal.aborted) return;
        const code = error?.status;
        const message = error?.guard === 'screen-lang' ? translatedMessage
          : code === 409 ? staleMessage
          : code === 400 && (patch.common.length > 4000 || patch.purposes[purpose].length > 600)
            ? '공통 안내문은 4,000자, 목적별 안내문은 600자까지 입력해 주세요.'
          : code === 400 ? '공통 안내문과 목적별 안내문에 사용할 수 없는 문자가 있는지 확인해 주세요.'
          : code === 403 ? '실행 안내문을 볼 권한이 없습니다.'
          : code === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
          : '미리보기를 불러오지 못했습니다. 창을 닫고 다시 시도하세요.';
        sheet.body.replaceChildren(notice('bad', message));
      }
    };
    host.append(
      group('공통 안내문', null, row('', { wide: true }, common))!,
      group('목적별 안내문', null, row('실행 목적', null, picker), row('', { wide: true }, purpose),
        row('공통·목적별 안내문', null, button('미리보기', () => { void preview(); })))!,
      alert,
    );
    win.body.replaceChildren(host);
  };
  const load = async (): Promise<void> => {
    win.body.replaceChildren(loading('실행 안내문을 불러오는 중'));
    try {
      const data = read(await api(endpoint, { signal: controller.signal, cache: 'no-store' }));
      if (!controller.signal.aborted) show(data);
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error?.status;
      const message = code === 403 ? '실행 안내문을 볼 권한이 없습니다.'
        : code === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
        : code === 404 ? '이 버전에서는 실행 안내문을 볼 수 없습니다.'
        : '실행 안내문을 불러오지 못했습니다. 다시 시도하세요.';
      win.body.replaceChildren(notice('bad', message));
      if (![401, 403, 404].includes(code)) win.body.append(button('다시 시도', load));
    }
  };
  void load();
}
