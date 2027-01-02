// 폴더·초대·레포를 먼저 정하는 생성 창도 대화 입력창과 같은 담당, 도구와 지시 편집기를 쓴다.
// 세션 하나에만 쓰는 선택은 웍스나 프로젝트 기본값에 저장하지 않는다.
import { el, featureOn, state, toast } from '../core.js';
import { productOn } from '../lib/product-routes.js';
import { button, dialog, loading, notice, row, select } from '../settings-ui.js';
import { sessionAgentOptions } from './session-agent.js';
import { sessionLaunchEditor, type AssetChoice } from './session-assets.js';
import type { SessionOptions } from './session-instructions.js';

export const canChooseAgent = () => featureOn('agent_record') && productOn(state.me, 'terminal');

interface Launch {
  harness: string;
  mode?: string;
  model?: string;
  effort?: string;
}

export function sessionFields(current: () => Launch, compact = false) {
  let agent = '', name = '', assets: AssetChoice | undefined, settings: SessionOptions = {};
  const title = '세션 담당과 설정';
  const opener = button(title, open, '', { label: title });
  if (compact) opener.className = 'pjv-bulk-cfg';
  const assigned = () => !!(agent || assets || settings.session_settings);
  const available = () => canChooseAgent() && !!current().harness && current().harness !== 'shell' && current().mode !== 'incognito';
  function refresh(): void {
    opener.hidden = !assigned() && !available();
    opener.textContent = name || (assigned() ? '세션 설정 변경' : compact ? '세션 담당' : title);
    opener.title = assigned() ? [name || '기본 담당', assets ? '앱과 도구 선택' : '', settings.session_settings ? '답변 방식과 메모' : ''].filter(Boolean).join(' · ') : title;
  }
  function reset() {
    agent = name = '';
    assets = undefined;
    settings = {};
    refresh();
  }
  function read() {
    if (!assigned()) return {};
    const { harness } = current();
    if (!available() || assets && assets.harness !== harness) {
      toast('실행 방식이 바뀌었습니다. 세션 담당과 설정을 다시 확인하세요.', true);
      return null;
    }
    return {
      ...(agent ? { agent_key: agent } : {}),
      ...(assets ? { session_assets: assets.values } : {}),
      ...settings,
    };
  }

  async function open() {
    const controller = new AbortController();
    let editor: ReturnType<typeof sessionLaunchEditor> | undefined;
    const win = dialog({ title, body: loading('담당을 확인하는 중'), closed: () => {
      controller.abort();
      editor?.dispose();
    } });
    const clear = button('기본값으로 변경', () => { reset(); win.close(); });
    if (!available()) {
      win.body.replaceChildren(notice('warn', '지금 선택한 실행 방식에서는 세션 담당과 설정을 지정할 수 없습니다.'), clear);
      return;
    }
    const config = current();
    let chosen = agent;
    try {
      const data = await sessionAgentOptions(controller.signal);
      if (controller.signal.aborted) return;
      if (chosen && !data.agents.some(a => a.key === chosen)) {
        win.body.replaceChildren(notice('warn', '이전에 지정한 담당에게 요청할 수 없습니다.'), clear);
        return;
      }
      const slot = el('div', {});
      const selectAgent = select(data.choices, chosen, change, { label: '담당 에이전트' });
      function change(key: string) {
        const previous = editor?.instructions() || settings;
        editor?.dispose();
        chosen = key;
        editor = sessionLaunchEditor(config.harness, key, assets, previous, undefined, (choice, options) => {
          agent = chosen;
          name = data.agents.find(a => a.key === chosen)?.name || '';
          assets = choice;
          settings = options;
        }, config);
        slot.replaceChildren(editor.view);
      }
      const apply = button('적용', () => {
        if (!editor?.save(config.mode || 'normal')) return;
        refresh();
        win.close();
      }, 'primary');
      win.body.replaceChildren(row('담당', null, selectAgent), slot,
        el('div', { class: 'st-act' }, assigned() ? clear : null,
          button('실행 전 확인', () => editor?.preview(config.mode || 'normal')), button('취소', win.close), apply));
      change(chosen);
    } catch {
      if (controller.signal.aborted) return;
      win.body.replaceChildren(notice('bad', '담당을 불러오지 못했습니다. 창을 닫고 다시 시도하세요.'));
      if (assigned()) win.body.append(clear);
    }
  }
  refresh();
  return { opener, refresh, read };
}
