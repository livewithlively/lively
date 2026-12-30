#!/usr/bin/env node
// 에이전트에게 설치 앱 도구를 맡기는 관리 화면. 로그인한 사람의 앱 동의 창은 열지 않는다.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { LIVELY_NAMES } from './app-ui-load.mjs';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const chrome = findChrome();
if (!chrome) {
  console.log('skip  크롬이 없어 설치 앱 허용 시험 미실행 (CHROME_BIN)');
  process.exit(0);
}
const root = fileURLToPath(new URL('../', import.meta.url));
const script = buildSync({
  stdin: { resolveDir: root, loader: 'ts', contents: [
    "export { appToolsTile } from './apps/builtin/agent-record/ui/app-tools.ts'",
    "export { state } from './web/core.ts'",
  ].join('\n') },
  alias: LIVELY_NAMES, loader: { '.css': 'empty' }, bundle: true, write: false, format: 'iife',
  globalName: 'AT', target: 'es2022', define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;

async function run() {
  const checks = [], writes = [], reads = [];
  const check = (pass, msg) => { if (!pass) throw new Error(msg); checks.push(msg); };
  const host = document.querySelector('#host');
  const wait = () => new Promise(resolve => setTimeout(resolve, 30));
  const click = async (text, scope = host) => {
    const action = [...scope.querySelectorAll('button')].find(b => b.textContent === text && !b.closest('[hidden]'));
    if (!action || action.disabled) throw new Error('누를 수 없는 단추 ' + text);
    action.click();
    await wait();
  };
  const dialog = () => [...document.querySelectorAll('.ov-confirm')].at(-1);
  const app = { id: 'reports', title: '보고서', available: true, allowed: false, release: 'released-v1',
    permissions: { scopes: ['scope-a'], tools: ['example_tool'] },
    tools: [{ name: 'report_read', title: '보고서 읽기', write: false }, { name: 'report_post', title: '<i>보내기</i>', write: true }] };
  let status = 200, revision = 'one', conflict = false, editable = true;
  const apps = [app];
  const path = '/api/ui/record/agents/demo/app-tools';
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts) => {
    const target = new URL(url, location.href).pathname;
    if (opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      writes.push([target, body]);
      if (conflict) {
        app.release = 'released-v2';
        app.allowed = false;
        app.stale = true;
        revision = 'three';
        return json({ error: '비공개 진단 정보' }, 409);
      }
      app.allowed = body.allow;
      if (app.builtin) app.inherited = body.inherit === true;
      app.stale = false;
      revision = 'two';
      return json({ ok: true });
    }
    reads.push(target);
    return status === 200 ? json({ agent: 'demo', revision, editable, apps }) : json({ error: '비공개 진단 정보' }, status);
  };
  const mount = async () => {
    host.replaceChildren();
    const node = AT.appToolsTile('demo', '정리 담당');
    if (node) host.append(node);
    await wait();
  };
  AT.state.me = { userId: 'viewer', scopes: [] };
  await mount();
  check(!host.textContent && !reads.length, '일반 사용자에게 숨기며 관리자 전용 목록 요청도 하지 않음');
  AT.state.me.scopes.push('admin');
  for (const code of [403, 404]) {
    status = code;
    await mount();
    check(!host.querySelector('button') && !host.textContent.includes('비공개'), code + ' 응답 때 목록과 오류 본문은 표시하지 않음');
  }
  status = 200;
  await mount();
  check(reads.every(route => route === path) && !writes.length && host.textContent.includes('설치 앱의 도구'),
    '대상 에이전트만 조회하며 관리자의 앱 동의를 요청하지 않음');
  await click('권한 확인');
  check(['scope-a','example_tool','report_read','쓰기','<i>보내기</i>'].every(s => host.textContent.includes(s)) &&
    !host.querySelector('i'), '허용 전 권한과 앱의 도구를 확인하며 제목은 글자로만 표시');
  await click('허용');
  check(dialog().textContent.includes('보고서') && dialog().textContent.includes('정리 담당'), '확인 창에 대상 앱과 담당을 함께 표시');
  await click('취소', dialog());
  check(!writes.length, '중간에 취소한 동의는 기록하지 않음');
  await click('허용');
  await click('허용', dialog());
  const [target, body] = writes[0];
  check(writes.length === 1 && target === path && body.app === 'reports' && body.allow && body.release === 'released-v1' &&
    body.revision === 'one' && body.reason && host.textContent.includes('허용됨'), '허용은 직접 검토한 버전과 현재 에이전트에게만 적용');
  await click('권한 확인');
  conflict = true;
  await click('거두기');
  await click('거두기', dialog());
  check(writes.length === 2 && !writes[1][1].allow && host.textContent.includes('다시 확인') &&
    !host.textContent.includes('비공개'), '판이 바뀌면 새 정보를 읽되 자동 재시도하지 않음');
  conflict = false;
  await click('권한 확인');
  check(host.textContent.includes('다시 허용') && host.textContent.includes('거두기'), '새 판의 허용과 종전 허용 회수 모두 제공');
  await click('다시 허용');
  await click('다시 허용', dialog());
  check(writes[2][1].allow && writes[2][1].release === 'released-v2' && writes[2][1].revision === 'three',
    '다시 허용한 경우 변경된 버전만 전달');
  app.allowed = false;
  app.stale = true;
  app.available = false;
  await mount();
  await click('권한 확인');
  check(!host.textContent.includes('다시 허용') && !host.textContent.includes('scope-a') &&
    !host.textContent.includes('report_read') && host.textContent.includes('거두기'), '사용할 수 없는 앱은 도구 목록과 권한을 숨기고 회수만 제공');
  await click('거두기');
  await click('거두기', dialog());
  check(!writes[3][1].allow && !app.stale, '다시 허용하지 않고 이전 동의를 거둠');
  app.available = true;
  editable = false;
  await mount();
  await click('권한 확인');
  check(![...host.querySelectorAll('button')].some(b => ['허용','거두기'].includes(b.textContent)), '읽기만 가능한 경우 허용 단추를 숨김');
  apps.push({ ...app, id: 'monthly' });
  await mount();
  check(host.textContent.includes('보고서 (reports)') && host.textContent.includes('보고서 (monthly)'),
    '설치 앱 이름이 같으면 권한을 바꾸기 전부터 앱을 구분할 수 있음');
  editable = true;
  Object.assign(app, { builtin: true, allowed: true, inherited: true, selected_tools: ['report_read'],
    assets: [{ kind: 'skill', id: 'memo', title: '정리하기' }], selected_assets: ['skill:memo'], reason: '담당 설정을 따릅니다.' });
  await mount();
  await click('권한 확인');
  const by = label => host.querySelector('[aria-label="' + label + '"]');
  const mode = (value) => {
    const picker = by('보고서 (reports) 사용 범위');
    picker.value = value;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  };
  check(by('보고서 (reports) 사용 범위')?.value === 'inherit' && host.textContent.includes('담당 설정을 따릅니다.'), '기본 앱의 상속 상태와 근거');
  mode('pick');
  check(by('도구 · report_read').checked && !by('도구 · report_post').checked && by('스킬 · 정리하기').checked, '기본 앱의 실제 선택 복원');
  by('스킬 · 정리하기').click();
  await click('저장');
  await click('저장', dialog());
  const subset = writes.at(-1)[1];
  check(subset.allow === true && subset.tools.join() === 'report_read' && subset.assets.length === 0, '선택한 도구와 모두 제외한 스킬을 구분');
  app.inherited = false;
  await mount();
  await click('권한 확인');
  mode('inherit');
  await click('저장'); await click('저장', dialog());
  const inherited = writes.at(-1)[1];
  check(inherited.allow === false && inherited.inherit && !Object.hasOwn(inherited, 'tools'), '상위 설정을 따르도록 복원');
  await click('권한 확인');
  mode('exclude');
  await click('저장'); await click('저장', dialog());
  const off = writes.at(-1)[1];
  check(off.allow === false && !off.inherit && !off.tools, '앱 단위 제외');
  app.disabled = true;
  await mount();
  await click('권한 확인');
  check(!by('보고서 (reports) 사용 범위') && !host.textContent.includes('report_read'), '비활성화된 기본 앱에서 선택을 허용하지 않음');
  return checks.length;
}
const html = '<!doctype html><meta charset=utf-8><div id="host"></div><pre id="out">PENDING</pre><script>' +
  script.replaceAll('</script', '<\\/script') + '\n(' + run.toString() + ')().catch(e => ({error:e.stack})).then(v => document.querySelector("#out").textContent=JSON.stringify(v)+"ENDRESULT");</script>';
const out = readOut(await dumpDom(chrome, { html, serve: true, timeoutMs: 90_000, prefix: 'agent-app-tools-', args: ['--window-size=390,844'] }));
assert(out.text, out.out);
const result = JSON.parse(out.text);
assert(!result.error, result.error);
console.log('설치 앱 도구 허용', result, '건 통과');
