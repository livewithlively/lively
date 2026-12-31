#!/usr/bin/env node
// #6933 실제 세션 메뉴와 대화창을 연다. 서버 응답만 시험에서 바꾸며 보관·복원·담당 요청을 따로 센다.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const chrome = findChrome();
if (!chrome) {
  console.log('skip  크롬이 없어 세션 담당 전환 검증 미실행 (CHROME_BIN)');
  process.exit(0);
}
const bundle = buildSync({
  stdin: { resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'ts', contents: [
    "export { sessionMenu } from './web/v2/ctx-shell.ts'",
    "export { mountSessionChat, reopenForAgent } from './web/session-chat.ts'",
    "export { takeUnsentDraft } from './web/v2/quick-session.ts'",
    "export { state } from './web/core.ts'",
  ].join('\n') },
  bundle: true, write: false, format: 'iife', globalName: 'SA', target: 'es2022',
  define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;

async function run() {
  let checks = 0;
  const check = (ok, message) => { if (!ok) throw new Error(message); checks++; };
  const until = async (ready, why) => {
    for (let i = 0; i < 80; i++) {
      if (ready()) return;
      await new Promise(end => setTimeout(end, 20));
    }
    throw new Error(why);
  };
  const host = document.getElementById('host');
  const id = 'box-owner';
  const target = { id, live: true, alive: true, owned: true, node: null, stateKey: 'idle', label: '대화',
    projectId: null, projectName: '', raw: { owner: 'owner', harness: 'claude', claudeSessionId: 'talk-1' } };
  const unspoken = { ...target, raw: { owner: 'owner', harness: 'claude' } };
  const past = { ...target, alive: false, stateKey: 'restorable', raw: { ...target.raw, restorable: true } };
  const menu = s => SA.sessionMenu(s, id, host).rows.find(row => row.label === '세션 담당');
  const panel = () => document.querySelector('[role="dialog"][aria-label="세션 담당"]');
  const button = name => [...(panel()?.querySelectorAll('button') || [])].find(b => b.textContent === name);
  const close = () => panel().querySelector('[aria-label="닫기"]').click();
  const show = async s => {
    menu(s).run();
    await until(() => panel()?.textContent.includes('현재 담당') || panel()?.textContent.includes('새 담당'), '담당 창이 열리지 않음');
  };
  const agents = [{ key: 'liv', name: '리브', default: true }, { key: 'writer', name: '작성 담당' }];
  let fixed = null, previous = null, pending = false, canUndo = true, archived = false, usable = true;
  let busy = false, failRestore = false, already = false, failSave = false, app, scope = '', lost = null;
  const archives = [], restores = [], changes = [], prompts = [], delivered = [], routes = [];
  const reply = (value, status = 200) => new Response(JSON.stringify(value), { status });
  SA.state.me = { userId: 'owner', scopes: [], agent_record: true };
  window.fetch = async (input, opts = {}) => {
    const { pathname, searchParams } = new URL(input, location.href);
    if (pathname === '/api/ui/session-agents') return reply({ agents: usable ? agents : [agents[0]] });
    if (pathname === '/api/ui/session-agent') return reply({
      session: id, default: !fixed, agent: { key: fixed || 'liv' }, usable, archived,
      handoff_pending: pending, can_restore_agent: canUndo, previous_agent: previous, context_md: '비공개 안내문', app,
    });
    if (pathname.startsWith('/api/ui/session-agent/')) {
      const data = JSON.parse(opts.body);
      changes.push([pathname, data]);
      if (failSave) return reply({ code: 'agent_busy', error: '내부 오류' }, 409);
      if (lost) return reply(lost, 409);
      if (scope) return reply({ code: 'handoff_scope', error: scope }, 409);
      previous = fixed;
      fixed = data.agent || null;
      pending = !pending;
      usable = true;
      return reply({ session: id, handoff_pending: pending, ...(fixed ? { attached: true, agent: { key: fixed } } : { detached: true }) });
    }
    if (pathname === '/api/ui/terminal/sessions/' + id && opts.method === 'DELETE') {
      archives.push(Object.fromEntries(searchParams));
      if (busy) return reply({ code: 'agent_busy', error: '내부 오류' }, 409);
      archived = true;
      return reply({ ok: true });
    }
    if (pathname.endsWith('/restore')) {
      restores.push([pathname, JSON.parse(opts.body)]);
      if (failRestore) return reply({ error: '내부 오류' }, 409);
      if (lost) return reply(lost, 409);
      if (scope) return reply({ code: 'handoff_scope', error: scope }, 409);
      if (already) return reply({ ok: true, already: true, id });
      pending = archived = false;
      return reply({ session: { id }, resumed: 'precise' });
    }
    if (pathname.endsWith('/prompt')) {
      const { text } = JSON.parse(opts.body);
      prompts.push(text);
      if (pending) return reply({ error: '담당 변경 대기 중', stopped: archived, canRevive: archived }, 409);
      delivered.push(text);
      return reply({ outbox_id: 19 });
    }
    if (pathname.endsWith('/transcript')) return new Response('');
    if (pathname.endsWith('/outbox')) return reply({ items: [] });
    return reply({});
  };
  check(!!menu(past) && !menu({ ...past, live: false }) && !menu({ ...past, trashedAt: 'now' }) &&
    !menu({ ...past, raw: { ...past.raw, owner: 'other' } }), '소유자가 보관한 대화에서만 담당을 확인');
  archived = true;
  await show(past);
  check(!panel().querySelector('select') && !button('되돌리기') && !button('다시 열기'), '전환 중이 아닌 보관본은 읽기 전용');
  close();
  archived = false;
  const chat = SA.mountSessionChat(host, target, { terminalSrc: () => null, onResumed: next => routes.push(next) });
  const field = host.querySelector('textarea');
  const draft = '   아직 보내지 않은 글\n  ';
  field.value = draft;
  field.dispatchEvent(new Event('input'));
  await show(target);
  const pick = panel().querySelector('select');
  pick.value = 'writer';
  pick.dispatchEvent(new Event('change', { bubbles: true }));
  failSave = true;
  button('저장').click();
  await until(() => panel()?.textContent.includes('진행 중인 요청'), '저장 중 진행 중인 요청 안내');
  check(!pending && !archives.length && !panel().textContent.includes('내부 오류'), '진행 중인 요청을 그대로 둠');
  failSave = false;
  // 넘길 문답을 찾아갈 수 없는 대화는 닫기 전에 까닭과 할 일을 알리고 그대로 둔다.
  lost = { code: 'handoff_history', error: '말을 주고받았는지 확인할 수 없어 담당을 바꾸지 못했습니다. 새 세션에서 담당을 골라 주세요.' };
  button('저장').click();
  await until(() => panel()?.textContent.includes(lost.error), '저장하기 전에 막은 까닭');
  check(!pending && !archives.length && !button('다시 불러오기') && panel().querySelector('select').value === 'writer', '대화를 닫지 않고 고른 담당을 그대로 둠');
  lost = null;
  // 저장하면 곧바로 다시 연다. 그 사이 요청이 시작된 화면이면 멈추지 않고, 남은 두 길(다시 열기 · 되돌리기)을 보인다.
  chat.update({ ...target, stateKey: 'busy' });
  button('저장').click();
  await until(() => button('다시 열기') && !button('다시 열기').disabled && panel().textContent.includes('진행 중인 요청'),
    '저장한 뒤 바로 열다가 진행 중인 요청을 만남');
  check(pending && !archives.length && !restores.length && !!button('되돌리기') &&
    !panel().querySelector('select') && panel().querySelector('.st-svb').hidden, '진행 중인 대화는 멈추지 않고 재개와 복구만 제시');
  const act = async (name, condition, why) => {
    const b = button(name);
    b.click();
    b.click();
    await until(() => !b.isConnected && condition(), why);
  };
  await act('다시 열기', () => panel()?.textContent.includes('진행 중인 요청'), '화면에서 확인한 진행 중인 요청');
  check(!archives.length && !restores.length, '진행 중에는 보관을 요청하지 않음');
  chat.update(target);
  busy = true;
  await act('다시 열기', () => panel()?.textContent.includes('진행 중인 요청'), '서버가 확인한 진행 중인 요청');
  check(archives.length === 1 && !restores.length && archives[0].handoff === '1' &&
    archives[0].agent === 'writer' && archives[0].reclaim === '1', '선택한 담당이 아직 대기 중인 경우에만 한 번 보관 요청');
  busy = false;
  failRestore = true;
  await act('다시 열기', () => !!button('되돌리기'), '복원 실패 후 원래 담당');
  check(archives.length === 2 && restores.length === 1 && archived && !routes.length &&
    !panel().textContent.includes('내부 오류') && field.value === draft, '보관 뒤 재개 실패 시 입력 보존');
  close();
  usable = false;
  await show(past);
  check(!button('다시 열기') && !!button('되돌리기') && !panel().textContent.includes('비공개 안내문'), '새 담당이 멈추어도 이전 담당으로 복귀 가능');
  // 그 사이 초대나 프로젝트가 바뀌어 막혔으면 무엇을 되돌려야 하는지 서버가 적은 그대로 보인다.
  scope = '초대받은 민지 님이 이전 대화 원본을 새로 보게 됩니다. 초대를 취소한 뒤 되돌리세요.';
  await act('되돌리기', () => panel()?.textContent.includes(scope), '되돌리기를 막은 까닭');
  check(pending && fixed === 'writer' && !!button('되돌리기'), '초대를 취소한 뒤 다시 되돌릴 수 있음');
  scope = '';
  await act('되돌리기', () => !panel(), '기본 담당으로 복귀');
  check(!fixed && changes.at(-1)[0].endsWith('/detach') && !('agent' in changes.at(-1)[1]), '이전 배정이 없으면 기본값을 따름');
  pending = true; previous = 'writer'; canUndo = false;
  await show(past);
  check(!button('되돌리기') && !panel().textContent.includes('작성 담당'), '복귀 권한이 없으면 이전 담당을 노출하지 않음');
  close();
  canUndo = true;
  await show(past);
  await act('되돌리기', () => !panel(), '직접 지정했던 담당으로 복귀');
  check(changes.at(-1)[0].endsWith('/attach') && changes.at(-1)[1].agent === 'writer', '직전 담당만 다시 지정');
  pending = true; previous = null;
  await show(past);
  pending = false;
  await act('다시 열기', () => panel()?.textContent.includes('다시 확인'), '다른 창에서 이미 변경됨');
  check(restores.length === 1 && archives.length === 2, '이미 바뀐 대화를 다시 멈추지 않음');
  close();
  pending = true; failRestore = false; already = true;
  await show(past);
  await act('다시 열기', () => panel()?.textContent.includes('확인하지 못했습니다'), '옛 실행이 남아 있는 경우');
  check(!routes.length && !prompts.length && !!button('되돌리기'), '이미 실행 중이라는 응답을 새 담당으로 재개한 것으로 보지 않음');
  already = false;
  scope = '담당을 고른 뒤 초대, 프로젝트, 공개 설정 가운데 하나가 바뀌었습니다. 이전 담당으로 되돌리거나 바뀐 설정을 되돌린 뒤 다시 여세요.';
  await act('다시 열기', () => panel()?.textContent.includes(scope), '다시 열기를 막은 까닭');
  restores.pop();
  scope = '';
  // 넘길 문답을 확인하지 못해 막혔을 때도 까닭과 할 일을 그대로 보이고, 되돌릴 수 있다.
  for (const code of ['handoff_history', 'no_handoff_dialogue']) {
    lost = { code, error: '넘길 문답을 확인할 수 없습니다. 새 세션에서 담당을 골라 주세요. ' + code };
    await act('다시 열기', () => panel()?.textContent.includes(lost.error), '넘길 문답을 확인하지 못한 까닭');
    check(!!button('되돌리기') && !!button('다시 열기') && !routes.length, '막힌 뒤에도 되돌리거나 다시 열 수 있음');
    restores.pop();
  }
  lost = null;
  await act('다시 열기', () => !panel(), '보관한 대화 다시 열기');
  check(archives.length === 2 && restores.length === 3 && restores.at(-1)[0].endsWith('/' + id + '/restore') &&
    routes.join(',') === id && !prompts.length, '보관을 반복하지 않고 같은 대화를 한 번만 열며 초안을 보내지 않음');
  chat.destroy();
  host.replaceChildren();
  const next = SA.mountSessionChat(host, target, { terminalSrc: () => 'about:blank', draft: SA.takeUnsentDraft(id) });
  check(next.viewMode() === 'chat' && host.querySelector('textarea').value === draft &&
    !host.textContent.includes('보내지 못한 글'), '새로 연 화면에서 쓰던 글과 공백을 그대로 보여 주며 전송 실패로 알리지 않음');
  next.destroy();
  pending = true; fixed = null; previous = 'writer';
  await show(target);
  await act('다시 열기', () => !panel(), '목록에서 대화 다시 열기');
  check(archives.length === 3 && archives.at(-1).agent === 'liv' && restores.length === 4 &&
    location.hash === '#/s/' + id, '기본값을 따를 때도 실제 담당 키를 보내고 같은 대화를 엶');
  // 목록은 이전 실행이 살아 있다고 표시하지만 서버는 담당을 바꿀 때의 실제 보관 상태를 안다.
  host.replaceChildren();
  const stale = SA.mountSessionChat(host, target, { terminalSrc: () => null });
  const input = host.querySelector('textarea');
  const text = '다시 연 뒤 첫 요청';
  input.value = text;
  input.dispatchEvent(new Event('input'));
  pending = true;
  input.closest('form').requestSubmit();
  await until(() => prompts.length === 1 && input.value === text && host.textContent.includes('담당 변경 대기 중'),
    '아직 보관하지 않은 대화에 쓴 글을 돌려줌');
  check(restores.length === 4 && !delivered.length, '일반 충돌은 다시 열지 않고 첫 요청을 입력칸에 남김');
  archived = true;
  input.closest('form').requestSubmit();
  await until(() => delivered.length, '보관했지만 목록 반영이 늦은 대화에서 첫 요청을 전달');
  check(restores.length === 5 && archives.length === 3 && delivered.length === 1 &&
    delivered[0] === text && !input.value, '복원이 가능한 충돌만 다시 열고 사용자가 보낸 첫 요청을 한 번 전달');
  // 이어 열 대화가 있으면 그 대화에서 마지막에 쓰던 모델과 추론 강도로 연다. fresh를 주면 세션을 만들 때의 값으로 돌아간다.
  check(restores.every(([, body]) => !('fresh' in body)), '대화창과 목록 어디에서 다시 열어도 바꿔 쓰던 모델을 되돌리지 않음');
  stale.destroy();
  // 막힐 까닭이 없으면 저장 한 번으로 새 담당의 대화까지 열린다. 보관과 복원은 한 번씩이고 단추를 더 누르지 않는다.
  host.replaceChildren();
  pending = archived = already = false; fixed = previous = null;
  const before = { archives: archives.length, restores: restores.length, changes: changes.length, routes: routes.length };
  const last = SA.mountSessionChat(host, unspoken, { terminalSrc: () => null, onResumed: next => routes.push(next) });
  await show(unspoken);
  const choose = panel().querySelector('select');
  choose.value = 'writer';
  choose.dispatchEvent(new Event('change', { bubbles: true }));
  check(panel().textContent.includes('저장하면 이 대화를 새 담당으로 다시 엽니다'), '저장하기 전에 대화를 다시 연다고 알림');
  button('저장').click();
  await until(() => !panel(), '저장 한 번으로 새 담당의 대화가 열림');
  check(fixed === 'writer' && !pending && changes.length === before.changes + 1 && archives.length === before.archives + 1 &&
    archives.at(-1).agent === 'writer' && restores.length === before.restores + 1 && routes.length === before.routes + 1 &&
    delivered.length === 1, '담당 저장·보관·복원을 한 번씩 하고 지난 요청을 다시 보내지 않음');
  check(restores.at(-1)[1].fresh === true, '이어 열 대화가 없을 때만 새 대화로 열어 달라고 함');
  // 담당은 그대로 두고 대화 설정만 바꿨을 때도 같은 화면에서 다시 연다. 쓰던 글은 남고 담당을 요청에 싣지 않는다.
  const count = { archives: archives.length, restores: restores.length, changes: changes.length };
  const writing = host.querySelector('textarea');
  writing.value = '설정을 바꾸는 동안 쓰던 글';
  writing.dispatchEvent(new Event('input'));
  archived = false;
  await SA.reopenForAgent(target, { archived: false }, () => { throw new Error('열린 대화를 두고 새로 열었습니다.'); });
  const sent = archives.at(-1);
  check(archives.length === count.archives + 1 && restores.length === count.restores + 1 && changes.length === count.changes &&
    sent.restart === '1' && sent.reclaim === '1' && !('handoff' in sent) && !('agent' in sent) &&
    writing.value === '설정을 바꾸는 동안 쓰던 글', '설정만 적용할 때는 담당을 건드리지 않고 한 번 보관하고 한 번 복원');
  last.destroy();
  // 앱이 연 대화에도 담당과 앱을 함께 보여 준다. 도구와 담당은 이 대화에서 바꾸지 않는다.
  fixed = null; app = { id: 'crm', title: '고객 관리' };
  const saved = changes.length;
  await show({ ...target, raw: { ...target.raw, app_id: 'crm' } });
  const shown = panel().textContent;
  check(/현재 담당\s*리브/.test(shown) && shown.includes('고객 관리') && shown.includes('이 앱의 도구만 쓰는 대화') && button('앱 속성'),
    '앱 대화의 담당과 앱을 함께 표시');
  check(!panel().querySelector('select') && panel().textContent.includes('바꿀 수 없음') &&
    !panel().textContent.includes('비공개 안내문') && changes.length === saved, '열린 앱 대화의 담당은 바꾸지 않음');
  close();
  archived = true;
  await show({ ...past, raw: { ...past.raw, app_id: 'crm' } });
  check(/현재 담당\s*리브/.test(panel().textContent) && panel().textContent.includes('고객 관리') && button('앱 속성') &&
    !panel().querySelector('select') && !button('다시 열기'), '끝난 앱 대화에도 담당과 앱을 함께 표시');
  close();
  return { checks };
}

const html = '<!doctype html><meta charset=utf-8><div id="host"></div><pre id="out">PENDING</pre><script>' +
  bundle.replaceAll('</script', '<\\/script') + '\n(' + run.toString() + ')().catch(e => ({error:e.stack})).then(v => document.querySelector("#out").textContent=JSON.stringify(v)+"ENDRESULT");</script>';
for (const width of [1440, 390]) {
  const out = readOut(await dumpDom(chrome, { html, serve: true, timeoutMs: 90_000, prefix: 'agent-handoff-', args: ['--window-size=' + width + ',960'] }));
  assert(out.text, out.out?.slice(0, 1200));
  const result = JSON.parse(out.text);
  assert(!result.error, result.error);
  console.log(width, '세션 담당 전환', result.checks, '건 통과');
}
