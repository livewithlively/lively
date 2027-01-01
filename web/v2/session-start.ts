// 과업과 계획에서 새 대화를 시작할 때도 홈의 담당, AI, 실행 위치, 세션 설정을 그대로 사용한다.
import { el } from '../core.js';
import { button, dialog, loading, notice } from '../settings-ui.js';
import { launchComposer } from './launch-composer.js';
import { sessionAgentOptions } from './session-agent.js';
import { openQuickSession } from './quick-session.js';
import { createRunPicker, type RunPick } from './run-picker.js';

export { canChooseAgent } from './session-fields.js';

export function pickTaskRun(title: string, name: string): Promise<RunPick | null> {
  return new Promise(resolve => {
    const picker = createRunPicker({ chooseAgent: true });
    let picked: RunPick | null = null;
    const win = dialog({ title, kind: 'mid', closed: () => {
      picker.destroy();
      resolve(picked);
    } });
    const action = button('세션 열기', async () => {
      action.disabled = true;
      picker.disable(true);
      try {
        const run = await picker.resolve();
        if (!run || !win.root.isConnected) return;
        picked = run;
        win.close();
      } finally {
        action.disabled = false;
        picker.disable(false);
      }
    }, 'primary');
    const controls = el('div', { class: 'v2-launch-bar' },
      el('div', { class: 'v2-launch-ctl' }, picker.el), el('div', { class: 'v2-launch-act' }, picker.gear));
    win.body.append(el('div', { class: 'v2-agent-start' },
      el('strong', { text: name }), controls, el('div', { class: 'st-act' }, button('취소', win.close), action)));
  });
}

export function openAgentConversation(agent: string, name: string): void {
  const controller = new AbortController();
  let composer: ReturnType<typeof launchComposer> | null = null;
  const win = dialog({ title: name + ' · 새 대화', body: loading('담당을 확인하는 중'), closed: () => {
    controller.abort();
    composer?.destroy();
  } });
  void sessionAgentOptions(controller.signal).then(options => {
    if (controller.signal.aborted) return;
    if (!options.agents.some(a => a.key === agent)) {
      win.body.replaceChildren(notice('warn', '이 담당에게 대화를 요청할 수 없습니다.'));
      return;
    }
    const host = el('div', { class: 'v2-agent-start' });
    win.body.replaceChildren(host);
    composer = launchComposer(host, {
      initialAgent: { key: agent, options },
      async open(text, opts) {
        if (controller.signal.aborted) return false;
        const created = await openQuickSession(text, opts);
        if (created) win.close();
        return created;
      },
    });
    host.append(composer.card);
    composer.settle();
  }).catch(error => {
    if (!controller.signal.aborted) win.body.replaceChildren(notice('bad', error?.status === 403
      ? '이 담당에게 대화를 요청할 권한이 없습니다.' : '대화 담당을 불러오지 못했습니다. 창을 닫고 다시 시도하세요.'));
  });
}
