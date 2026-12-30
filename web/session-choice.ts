import { api, el } from './core.js';
import { button, loading, none, notice, row, search, value } from './settings-ui.js';

export type SelectSession = (id: string, label: string) => void;

/** 열 수 있는 세션은 서버 목록에서 받고, 선택 뒤에는 각 API가 다시 권한을 확인한다. */
export function sessionChoice(sessionId: string | null | undefined, label: string, choose: SelectSession, signal: AbortSignal) {
  const picker = el('div', {});
  let revision = 0;
  const open = async () => {
    const current = ++revision;
    if (picker.childNodes.length) { picker.replaceChildren(); return; }
    picker.replaceChildren(loading('세션 목록을 불러오는 중'));
    try {
      const result = await api('/api/ui/terminal/sessions?includeProjects=1', { signal, cache: 'no-store' });
      if (current !== revision || signal.aborted || !picker.isConnected || !picker.childNodes.length) return;
      if (!Array.isArray(result?.sessions)) throw new Error('세션 목록 확인 불가');
      const sessions = result.sessions.filter(s => typeof s?.id === 'string' && s.id && !s.trashed_at && !s.trashedAt);
      const matches = el('div', {});
      const display = (s: { label?: string; title?: string; projectName?: string }) =>
        s.label?.trim() || s.title?.trim() || s.projectName?.trim() || '제목 없는 세션';
      const draw = (word: string) => {
        const entries = sessions.filter(s => display(s).toLowerCase().includes(word.toLowerCase().trim()));
        matches.replaceChildren();
        if (!entries.length) { matches.append(none('표시할 세션이 없습니다.')); return; }
        let offset = 0;
        const append = () => {
          for (const s of entries.slice(offset, offset + 12)) {
            const name = display(s);
            matches.append(row(name, null, button('선택', () => choose(s.id, name), '', { label: name })));
          }
          offset += 12;
          if (offset < entries.length) {
            const more = button('더 보기', () => { more.remove(); append(); });
            matches.append(more);
          }
        };
        append();
      };
      const input = search('세션 이름으로 찾기', draw);
      picker.replaceChildren(row('', { wide: true }, input), ...(sessionId ? [row('세션 선택 해제', null,
        button('해제', () => choose('', '')))] : []), matches);
      draw('');
      input.focus();
    } catch (error) {
      if (current === revision && !signal.aborted && picker.isConnected) picker.replaceChildren(notice('bad', error?.status === 403
        ? '세션 목록을 볼 권한이 없습니다.' : '세션 목록을 불러오지 못했습니다.'), button('다시 시도', () => {
          picker.replaceChildren(); void open();
        }));
    }
  };
  return [
    row('현재 세션', null, value(sessionId ? label || '선택한 세션' : '선택 안 함'),
      button(sessionId ? '바꾸기' : '세션 선택', open)),
    picker,
  ];
}
