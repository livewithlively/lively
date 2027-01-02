// 웍스의 기본 담당 — 담당을 정하지 않은 새 대화와 메신저 요청을 맡는다. 관리자가 고른다(#7056).
import { api } from '@lively/shell';
import { confirmDialog, el, replaceKids, toast } from '@lively/ui';
import { lab, sel } from './atoms.js';
import { button, panel } from './memory.js';

type Choice = { agent: string | null; agents: { key: string; name: string; everyone: boolean }[] };

/** 바꾸면 무엇이 달라지나 — 확인 창의 글. */
export const changeText = (next: Choice['agents'][number]): string =>
  `담당을 정하지 않은 새 대화와 메신저 요청을 «${next.name}»에게 맡깁니다. 이미 연 대화는 지금 담당이 계속 맡습니다. 이 가운데 Claude Code·Codex 대화는 다시 열 때 새 담당이 문답을 이어받습니다. 읽기 전용이나 비공개로 연 대화는 이어받지 않습니다. 터미널에서 직접 연 대화는 다음 요청부터 새 담당이 맡습니다.`
    + (next.everyone ? '' : ` «${next.name}»에게 요청할 수 없는 구성원은 담당 없이 대화합니다.`);

export const defaultAgentManager = (): HTMLElement => panel('기본 담당', async (host, lock) => {
  const path = '/api/ui/record/default-agent';
  const show = (data: Choice): void => {
    const options = data.agents.map(a => ({ label: a.name, value: a.key }));
    const known = data.agents.some(a => a.key === data.agent);
    if (!known) options.unshift({ value: '', label: '선택하세요' });
    const pick = sel(options, known ? data.agent! : '', '기본 담당'), save = button('저장', true);
    const status = el('div', { role: 'status', class: 'ag-mute' });
    save.disabled = true;
    pick.onchange = () => { save.disabled = !pick.value || pick.value === data.agent; status.textContent = ''; };
    save.onclick = async () => {
      const next = data.agents.find(a => a.key === pick.value)!;
      const busy = (on: boolean): void => { pick.disabled = save.disabled = on; lock(on); };
      busy(true);
      try {
        if (!await confirmDialog({ title: '기본 담당을 바꿀까요?', message: changeText(next), confirmText: '저장', cancelText: '취소' })) return;
        show(await api(path, { method: 'POST', body: JSON.stringify({ agent: next.key, was: data.agent }) }));
        toast('기본 담당을 바꿨습니다.');
      } catch (error) {
        const code = (error as { status?: number }).status;
        status.textContent = code === 409 ? '기본 담당이 바뀌었습니다. 닫은 뒤 다시 열어 주세요.'
          : code === 403 ? '설정을 바꿀 권한이 없습니다.' : '저장하지 못했습니다. 다시 시도하세요.';
      } finally { busy(false); }
    };
    replaceKids(host, el('div', { class: 'ag-f-row' }, lab('기본 담당', pick)), status, el('div', { class: 'ag-duty-actions' }, save));
  };
  show(await api(path, { cache: 'no-store' }));
});
