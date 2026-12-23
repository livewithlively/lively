// 증류의 화면 입구(#6744). 맥락 관리의 「증류기 설정」 탭(web/context.ts)이 web/app-ui.ts 로 부른다. 탭 줄과 실시간 현황 · 수집기 · 자동 실행 기록은 코어의 화면이다.
import { el } from '@lively/ui';
import { isDistillerDetailPath } from '@lively/shell';
import type { AppUi, MountApp } from '../../../../web/app-ui.js';
import { distillerPage, distillersPanel, leaveDistillerPage } from './distillers.js';
import { ingestPolicyPanel } from './ingest-policy.js';
import { confirmDistillRun } from './run-check.js';
import './distill.css';

/** 목록 화면의 두 자리 — 증류기, AI가 쓴 지식 확인. 함께 그리고, 실패는 자기 자리에서 말한다. */
function panel(draw: (host: HTMLElement) => Promise<void>): HTMLElement {
  const host = el('div', { class: 'ctx-stacked' });
  draw(host).catch((e) => host.replaceChildren(el('div', { class: 'card' }, el('p', { class: 'admin-hint', text: '불러오지 못했습니다 — ' + (e as Error).message }))));
  return host;
}

export const mount: MountApp = (root, { shell }) => {
  const [, sub, key] = (shell?.route() ?? location.hash).replace(/^#\//, '').split('?')[0].split('/');
  if (isDistillerDetailPath(sub, key)) {
    void distillerPage(root, key);
    return leaveDistillerPage;
  }
  root.replaceChildren(panel(distillersPanel), panel(ingestPolicyPanel));
  return () => { /* 목록은 걸어 두는 것이 없다 */ };
};

export const functions: AppUi['functions'] = { confirmDistillRun };
