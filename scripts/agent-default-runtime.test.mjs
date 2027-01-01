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
  const until = async (ok, what) => {
    for (let i = 0; i < 100; i++) { const v = ok(); if (v) return v; await wait(20); }
    throw new Error('오지 않는 상태: ' + what);
  };
  const root = document.createElement('main');
  root.style.width = '358px';
  document.body.append(root);
  root.append(UI.defaultAgentManager());
  const button = text => [...root.querySelectorAll('button')].find(b => b.textContent.trim() === text);
  const pick = () => root.querySelector('select'), choose = value => { pick().value = value; pick().dispatchEvent(new Event('change', { bubbles: true })); };
  const dialog = () => document.querySelector('.ov-confirm');
  click(root, '열기');
  await until(pick, '담당 목록');
  check(pick().value === 'liv' && button('저장').disabled, '지금 담당이 골라져 있고 바꾸기 전에는 저장할 수 없다');

  choose('survey');
  check(!button('저장').disabled, '다른 에이전트를 고르면 저장할 수 있다');
  click(root, '저장');
  await until(dialog, '확인 창');
  const said = dialog().textContent;
  check(/새 대화와 메신저 요청/.test(said) && /이미 연 대화는 지금 담당이 계속 맡습니다/.test(said) && /Claude Code·Codex 대화는 다시 열 때 새 담당이 문답을 이어받습니다/.test(said) &&
    /터미널에서 직접 연 대화는 다음 요청부터/.test(said) && /요청할 수 없는 구성원은 담당 없이/.test(said), '바뀌는 것과 그대로인 것을 저장 전에 알린다: ' + said);
  click(dialog(), '취소');
  await until(() => !dialog() && !pick().disabled, '취소');
  check(writes.length === 0 && pick().value === 'survey', '취소하면 저장하지 않는다');

  refuse = 409;
  click(root, '저장');
  click(await until(dialog, '확인 창'), '저장');
  await until(() => /바뀌었습니다/.test(root.querySelector('[role="status"]')?.textContent || ''), '거절한 까닭');
  check(writes.at(-1).agent === 'survey' && writes.at(-1).was === 'liv', '보고 있던 담당을 함께 보낸다');

  refuse = 0;
  await until(() => pick() && !pick().disabled, '다시 고를 수 있음');
  if (pick().value !== 'survey') choose('survey');
  click(root, '저장');
  click(await until(dialog, '확인 창'), '저장');
  await until(() => now.agent === 'survey' && pick()?.value === 'survey' && button('저장').disabled, '저장');
  check(root.scrollWidth <= root.clientWidth + 1, '좁은 화면에서 넘치지 않는다');
}, styles);
