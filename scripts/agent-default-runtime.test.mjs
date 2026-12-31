#!/usr/bin/env node
// 공통 설정의 «기본 담당» 칸 — 고르기 · 확인 · 저장 · 그사이 바뀐 때.
import { readFileSync } from 'node:fs';
import { checkScreen } from './product-ui-runtime.mjs';

const css = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const styles = css('../public/styles/01-base.css') + css('../apps/builtin/agent-record/ui/agents.css');

await checkScreen('웍스 기본 담당', "export * from './apps/builtin/agent-record/ui/defaults.ts'", async ({ wait, reply, check, click }) => {
  const writes = [];
  let now = { agent: 'liv', agents: [{ key: 'liv', name: '리브', everyone: true }, { key: 'survey', name: '조사 담당', everyone: false }] }, refuse = 0;
  window.fetch = async (href, options) => {
    const url = new URL(href, location.href);
    if (url.pathname !== '/api/ui/record/default-agent') return reply({});
    if (options?.method !== 'POST') return reply(now);
    const body = JSON.parse(options.body);
    writes.push(body);
    if (refuse) return reply({ error: '기본 담당이 바뀌었습니다. 다시 확인하세요.' }, refuse);
    now = { ...now, agent: body.agent };
    return reply(now);
  };
  const root = document.createElement('main');
  document.body.append(root);
  root.append(ProductUi.defaultAgentManager());
  const button = text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text);
  click(button('열기'));
  await wait(() => root.querySelector('select'));
  const pick = () => root.querySelector('select'), choose = value => { pick().value = value; pick().dispatchEvent(new Event('change', { bubbles: true })); };
  check(pick().value === 'liv' && button('저장').disabled, '지금 담당이 골라져 있고 바꾸기 전에는 저장할 수 없다');

  choose('survey');
  check(!button('저장').disabled, '다른 에이전트를 고르면 저장할 수 있다');
  click(button('저장'));
  await wait(() => document.querySelector('[role="dialog"],[role="alertdialog"]'));
  const dialog = () => document.querySelector('[role="dialog"],[role="alertdialog"]');
  check(/새 대화와 메신저 요청/.test(dialog().textContent) && /다시 열 때 바뀝니다/.test(dialog().textContent) && /요청할 수 없는 구성원은 담당 없이/.test(dialog().textContent), '바뀌는 것을 저장 전에 알린다: ' + dialog().textContent);
  click([...dialog().querySelectorAll('button')].find(b => b.textContent.trim() === '취소'));
  await wait(() => !dialog() && !pick().disabled);
  check(writes.length === 0 && pick().value === 'survey', '취소하면 저장하지 않는다');

  refuse = 409;
  click(button('저장'));
  await wait(() => dialog());
  click([...dialog().querySelectorAll('button')].find(b => b.textContent.trim() === '저장'));
  await wait(() => /바뀌었습니다/.test(root.querySelector('[role="status"]').textContent));
  check(writes.at(-1).agent === 'survey' && writes.at(-1).was === 'liv', '보고 있던 담당을 함께 보낸다');

  refuse = 0;
  click(button('저장'));
  await wait(() => dialog());
  click([...dialog().querySelectorAll('button')].find(b => b.textContent.trim() === '저장'));
  await wait(() => now.agent === 'survey' && pick().value === 'survey' && button('저장').disabled);
  check(root.scrollWidth <= root.clientWidth + 1, '좁은 화면에서 넘치지 않는다');
}, { styles });
