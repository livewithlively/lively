#!/usr/bin/env node
// #7056. 두 설정 입구의 공통 편집창과 에이전트의 한 업무 편집을 실제 부품으로 검사한다.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { LIVELY_NAMES } from './app-ui-load.mjs';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const chrome = findChrome();
if (!chrome) {
  console.log('skip  크롬이 없어 실행 안내문과 업무 편집 검증 미실행 (CHROME_BIN)');
  process.exit(0);
}
const root = fileURLToPath(new URL('../', import.meta.url));
const bundle = buildSync({
  stdin: { resolveDir: root, loader: 'ts', contents: [
    "export { openRunSettings } from './web/run-settings.ts'",
    "export { injectionShortcuts } from './web/v2/me-auto.ts'",
    "export { setRequestGuard } from './web/lib/net.ts'",
    "export { dutyManager } from './apps/builtin/agent-record/ui/duties.ts'",
    "export { workList } from './apps/builtin/agent-record/ui/work-list.ts'",
    "export { agentCard } from './apps/builtin/distill/ui/agent-card.ts'",
    "export { leaderManager, personalMemory } from './apps/builtin/agent-record/ui/memory.ts'",
    "export { state } from './web/core.ts'",
  ].join('\n') },
  alias: LIVELY_NAMES, loader: { '.css': 'empty' }, bundle: true, write: false, format: 'iife',
  globalName: 'RS', target: 'es2022', define: { 'import.meta.url': 'location.href' }, logLevel: 'silent',
}).outputFiles[0].text;

async function run() {
  const checks = [], writes = [];
  const previews = [];
  let previewReply, history = [], historyDenied = false;
  const check = (value, reason) => { if (!value) throw new Error(reason); checks.push(reason); };
  const wait = async () => { await new Promise(resolve => setTimeout(resolve, 25)); };
  const byLabel = name => document.querySelector('[aria-label="' + name + '"]');
  const click = (label, scope = document) => {
    const button = [...scope.querySelectorAll('button')].find(b => b.textContent === label);
    if (!button || button.matches(':disabled')) throw new Error('누를 수 없는 단추 ' + label);
    button.click();
  };
  const set = (field, value) => {
    const elem = byLabel(field);
    if (!elem || elem.matches(':disabled')) throw new Error('편집할 수 없는 항목 ' + field);
    elem.value = value;
    elem.dispatchEvent(new Event(elem.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  RS.state.me = { userId: 'demo', scopes: ['admin'] };
  const texts = { revision: 'v1', editable: true, common: '공통', purposes: { slack: '슬랙', future: '보존' } };
  const duties = { agent: 'agent-a', editable: true, apply_allowed: true, revision: 'v4', duties: [
    { key: 'r1', title: '첫 업무', cron: '0 9 * * 1-5', task_md: '검토', timeout_min: 30, enabled: true, asked_by: 'other',
      execution: { model: 'private-model-v1', tools: ['knowledge_get'], hooks: ['notice'], goals: ['점검'], feedback: false } },
    { key: 'r2', title: '둘째 업무', cron: '', task_md: '보고', enabled: false },
  ] };
  const spec = { tools: ['knowledge_get', 'knowledge_search'], tool_choices: [
    { name: 'knowledge_get' }, { name: 'knowledge_search' }, { name: 'knowledge_save' },
  ] };
  let conflict = false, denied = false, invalidPreview = false;
  const rules = { agent: 'agent-a', editable: true, triggers: [], sources: [
    { app: 'bulletin', events: [{ key: 'post' }], requests: [{ key: 'report' }] },
  ] };
  const leader = { version: 1, leader: 'a', targets: null, results: 'sponsor', agents: [{ key: 'a', name: '원래 리더' }, { key: 'b', name: '다음 리더' }] };
  const memories = { entries: [{ name: 'memory:one', title: '공지 기억' }], has_more: false };
  const revisions = [];
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts) => {
    const path = new URL(url, location.href).pathname;
    if (denied) return json({ error: '비공개 이름과 지시' }, 403);
    if (opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      if (path === '/api/ui/run-settings/preview') {
        previews.push({ ...body, signal: opts.signal });
        if (previewReply) return previewReply();
        return json({ purpose: body.purpose, revision: texts.revision,
          parts: [{ body: body.patch.common }, { body: body.patch.purposes[body.purpose] }] });
      }
      writes.push({ path, body });
      if (conflict) return json({ error: '변경 감지' }, 409);
      if (path === '/api/ui/org/distillers/agent') return json({ agent: { key: body.key, name: '검토 담당' } });
      if (path === '/api/ui/run-settings') {
        Object.assign(texts, body, { revision: 'v2' });
        return json(texts);
      }
      if (path === '/api/ui/record/memory/leader') {
        Object.assign(leader, body.setting, { version: leader.version + 1 });
        return json(leader);
      }
      if (path.endsWith('/trigger/preview') || path.endsWith('/trigger')) {
        const old = rules.triggers.find(r => r.key === body.trigger);
        const spec = body.undo ? revisions[body.undo - 1] : { ...(old?.spec ?? {}), ...body.patch };
        if (path.endsWith('/preview')) return json({ decision: body.apply ? 'apply' : 'review', after: spec,
          effective: { values: { model: 'from-parent', ...spec.execution } } });
        if (!body.apply) return json({ decision: 'review', status: 'proposed' });
        revisions.push(old?.spec);
        if (old) { old.spec = spec; old.locked = !spec.enabled; old.revision++; }
        else rules.triggers.push({ key: body.trigger, spec, revision: 1, archived: false, locked: false });
        return json({ decision: 'apply', change_request_id: revisions.length });
      }
      if (path === '/api/ui/record/agents/agent-a/duty/preview') return json(invalidPreview ? {} : {
        decision: 'apply', after: { ...duties.duties[0], ...body.patch }, revision: duties.revision,
        effective: { values: { model: 'inherited', ...body.patch.execution } },
      });
      if (path === '/api/ui/record/agents/agent-a/duty') {
        if (!body.apply) return json({ decision: 'review', status: 'proposed' });
        if (body.undo === 22) duties.duties[0].task_md = '검토';
        else if (body.remove) duties.duties = duties.duties.filter(d => d.key !== body.duty);
        else {
          const found = duties.duties.find(d => d.key === body.duty);
          if (found) Object.assign(found, body.patch);
          else duties.duties.push({ key: body.duty, ...body.patch });
        }
        duties.revision = 'v5';
        return json({ decision: 'apply', revision: 'v5', status: 'applied', change_request_id: 22 });
      }
      return json({}, 404);
    }
    if (path === '/api/ui/session-runs') {
      const p = new URL(url, location.href).searchParams;
      if (historyDenied) return json({ error: '감춰야 할 원문' }, 403);
      if (p.get('source') !== 'messenger') return json({}, 400);
      return json({runs:history.slice(Number(p.get('offset')), Number(p.get('offset')) + Number(p.get('limit')))});
    }
    if (path === '/api/ui/run-settings') return json(texts);
    if (path === '/api/ui/record/agents') return json({ agents: [
      { key: 'active', name: '검토 담당', stage: 'working' },
      { key: 'old', name: '이전 담당', stage: 'retired' },
      { key: 'stopped', name: '멈춘 담당', stage: 'paused' },
    ] });
    if (path === '/api/ui/record/memory/leader') return json(leader);
    if (path.endsWith('/triggers')) return json(rules);
    if (path === '/api/ui/knowledge' && new URL(url, location.href).searchParams.get('memory_of') === 'agent-a') return json(memories);
    if (path === '/api/ui/knowledge/memory%3Aone') return json({ knowledge: { body_md: '<i>팀원 공지</i>' } });
    if (path === '/api/ui/record/agents/agent-a/duties') return json(duties);
    return json({}, 404);
  };
  const last = () => writes.at(-1);
  const win = () => byLabel('실행 안내문');
  let closes = 0;
  const shortcuts = RS.injectionShortcuts(() => { closes++; });
  document.body.append(shortcuts);
  check(!shortcuts.querySelector('textarea,input,select,[role=switch]'), '전체 설정에는 두 번째 주입 편집기가 없음');
  for (const [label, page] of [['세션 시작', 'start'], ['작업 중', 'work'], ['응답을 마칠 때', 'stop'], ['기타 이벤트', 'events']]) {
    const before = closes;
    byLabel(label + ' 열기')?.click();
    check(closes === before + 1 && location.hash === '#/context/deliver/' + page + '?from=settings', label + '은 브레인에서 열기');
  }
  byLabel('지식 소환 열기')?.click();
  check(location.hash === '#/context/recall?from=settings', '지식 소환은 브레인에서 열기');
  check(!byLabel('키트 자동 업데이트 열기'), '키트 자동 업데이트는 전체 설정의 일반에만 있음');
  RS.state.me = { agent_record: true };
  const linked = RS.injectionShortcuts(() => { closes++; });
  document.body.append(linked);
  linked.querySelector('[aria-label="실행 안내문 열기"]')?.click();
  check(location.hash === '#/agents?tab=defaults&from=settings' && !win(), '실행 안내문은 에이전트의 공통 설정에서 열기');
  linked.remove();
  RS.state.me = { agent_record: false };
  check(!writes.length, '설정 이동은 조직의 문구나 훅을 저장하지 않음');
  shortcuts.remove();
  const off = RS.injectionShortcuts(() => { closes++; });
  document.body.append(off);
  off.querySelector('[aria-label="실행 안내문 열기"]')?.click();
  off.remove();
  await wait();
  check(byLabel('공통 안내문').value === '공통' && byLabel('실행 목적').options.length === 8, '공통과 여덟 목적');
  set('공통 안내문', '수정한 공통');
  set('실행 목적', 'slack');
  check(byLabel('목적별 안내문').value === '슬랙', '목적별 원본');
  set('목적별 안내문', '수정한 슬랙');
  set('실행 목적', 'schedule');
  set('목적별 안내문', '정기');
  set('실행 목적', 'slack');
  click('미리보기', win());
  await wait();
  check(byLabel('안내문 미리보기').value === '수정한 공통\n\n수정한 슬랙' && !writes.length, '미리보기는 저장하지 않음');
  escape();
  const launch = () => byLabel('실행 전 확인');
  const choose = async purpose => {
    set('실행 목적', purpose);
    previewReply = () => json({ purpose, revision:texts.revision, parts:[{body:'공통 문구'}],
      excluded:[{id:'이번 실행 안내', reason:'duplicate',body:'숨겨야 할 문구'}] });
    click('미리보기',win());
    await wait();
    const sheet = byLabel('안내문 미리보기').closest('[role=dialog]');
    click('실행 조건 확인',sheet);
    await wait();
    return sheet;
  };
  const permitted = (purpose,extra={}) => () => json({ purpose, revision:texts.revision, text:'전달할 문장',
    decision:{ok:true,settings:[],tools:[],...extra} });
  const emptyHistory = await choose('slack');
  check(emptyHistory.textContent.includes('내가 슬랙에서 요청한 실행이 없습니다.') && !byLabel('슬랙 실행'),
    '대화가 없을 때 다른 사람의 대화나 임의 번호를 제안하지 않음');
  check(emptyHistory.textContent.includes('중복') && !emptyHistory.textContent.includes('숨겨야 할 문구'), '제외한 안내는 이름과 사유만 표시');
  escape();
  historyDenied = true;
  const deniedHistory = await choose('slack');
  check(deniedHistory.textContent.includes('권한') && !deniedHistory.textContent.includes('감춰야 할 원문'), '이력을 볼 수 없을 때 원문을 표시하지 않음');
  escape();
  historyDenied = false;
  history = Array.from({length:21},(_,i)=>({run:'r'+(i+1),source:'messenger',agent:'담당',started_at:'2026-12-30T00:00:00Z',prompt:'비공개 요청'}));
  const slack = await choose('slack');
  check(byLabel('슬랙 실행').options.length===20 && !slack.textContent.includes('비공개 요청'), '슬랙 대화의 시각과 실행 번호만 표시');
  click('더 보기',slack);
  await wait();
  set('슬랙 실행','r21');
  set('시험 문장','새 질문');
  previewReply = permitted('slack',{identity:'agent',account_pending:true});
  click('확인하기',slack);
  await wait();
  check(previews.at(-1).simulation?.slack?.run_id==='r21' && previews.at(-1).simulation?.prompt==='새 질문' &&
    previews.at(-1).patch?.purposes?.slack==='수정한 슬랙' && Object.keys(previews.at(-1).patch.purposes).length===1 &&
    launch().textContent.includes('전달할 문장') && !writes.length,'슬랙은 본인 이력과 현재 초안만 모의 실행');
  check(launch().textContent.includes('계정 확인 전'),'슬랙 계정이 확인되지 않으면 실행이 확정된 것처럼 보이지 않는다');
  escape();
  escape();
  const collect = await choose('collect');
  set('수집 계정','chatgpt');
  check(![...byLabel('수집 방식').options].some(o=>o.value==='probe') && ![...byLabel('수집할 앱').options].some(o=>o.value==='notion'),
    '계정에서 지원하지 않는 방식과 앱을 뺀다');
  set('수집 방식','listing');
  set('수집할 앱','gmail');
  previewReply = permitted('collect',{session_required:false});
  click('확인하기',collect);
  await wait();
  const direct = previews.at(-1).simulation.collect;
  check(direct.provider==='chatgpt' && direct.mode==='listing' && direct.app==='gmail' && !('scheduled' in direct) &&
    launch().textContent.includes('필요 없음') && !launch().textContent.includes('사용할 도구') && !launch().textContent.includes('전달할 문장'),
    '직접 읽기에는 전달하지 않는 문구와 도구가 나오지 않는다');
  escape();
  set('수집 방식','collect');set('수집 시점','scheduled');
  check(!byLabel('수집할 앱') && collect.textContent.includes('전체'), '정기 수집은 한 앱으로 좁힐 수 없다');
  previewReply = permitted('collect',{ok:false,message:'이 웍스의 정기 수집이 꺼져 있습니다.'});
  click('확인하기',collect);await wait();
  check(previews.at(-1).simulation.collect.scheduled===true && !('app' in previews.at(-1).simulation.collect) && launch().textContent.includes('정기 수집이 꺼져 있습니다.'),
    '정기 수집 불가 이유를 그대로 알려준다');
  escape();escape();
  const delegate = await choose('delegate');
  check([...delegate.querySelectorAll('button')].some(b=>b.innerText==='확인하기'&&b.disabled),'빈 위탁은 확인 불가');
  set('위탁할 작업','시험 요약');
  previewReply = permitted('delegate');
  click('확인하기',delegate);await wait();
  check(previews.at(-1).simulation.prompt==='시험 요약' && !writes.length, '위탁 확인은 작업을 실제로 만들지 않는다');
  escape();escape();
  set('실행 목적','slack');
  const previewText = () => byLabel('안내문 미리보기')?.value;
  const showPreview = async reply => {
    previewReply = reply;
    click('미리보기', win());
    await wait();
  };
  const parts = (...bodies) => json({ purpose: 'slack', revision: texts.revision, parts: bodies.map(body => ({ body })) });
  set('목적별 안내문', '  수정한 공통\n');
  await showPreview(() => parts('  수정한 공통\n'));
  check(previewText() === '수정한 공통' && byLabel('안내문 미리보기').readOnly, '같은 안내는 실행할 때처럼 한 번만 표시');
  check(previews[0].purpose === 'slack' && previews[0].patch.revision === 'v1' &&
    previews[0].patch.common === '수정한 공통' && JSON.stringify(previews[0].patch.purposes) === '{"slack":"수정한 슬랙"}',
    '미리보기는 원래 판과 공통 문구, 고른 목적의 초안만 전송');
  escape();
  set('공통 안내문', '  \n');
  set('목적별 안내문', '');
  await showPreview(() => parts());
  check(previewText() === '' && previews.at(-1).patch.purposes.slack === '', '공백과 끈 안내는 표시하지 않음');
  escape();
  set('공통 안내문', '가'.repeat(4000));
  set('목적별 안내문', '나'.repeat(600));
  await showPreview(() => parts('가'.repeat(4000), '나'.repeat(600)));
  check(previewText()?.length === 4602, '최대 길이의 두 문구를 잘라내지 않음');
  escape();
  for (const [field, value] of [['purpose', 'schedule'], ['revision', 'v0']]) {
    await showPreview(() => json({ purpose: 'slack', revision: texts.revision,
      parts: [{ body: '다른 안내문' }], [field]: value }));
    const sheet = byLabel('슬랙 대화 안내문 미리보기');
    check(!byLabel('안내문 미리보기') && sheet.textContent.includes('다시 시도') && !sheet.textContent.includes('다른 안내문'),
      '다른 목적이나 판의 미리보기를 보여 주지 않음 ' + field);
    escape();
  }
  const beforeGuard = previews.length;
  RS.setRequestGuard((path, method) => method === 'POST' ? '번역 원문' : null);
  await showPreview(() => parts('보내면 안 됩니다.'));
  check(previews.length === beforeGuard && byLabel('슬랙 대화 안내문 미리보기').textContent.includes('영어 보기') &&
    !byLabel('슬랙 대화 안내문 미리보기').textContent.includes('번역 원문'), '번역 보호로 미리보기 요청을 보내지 못한 이유 표시');
  escape();
  click('저장', win());
  await wait();
  check(!writes.length && win().textContent.includes('영어 보기') && !win().textContent.includes('다시 불러오기') &&
    byLabel('목적별 안내문').value.length === 600, '번역 보호 때 다시 불러오기를 요구하지 않고 편집 내용 유지');
  RS.setRequestGuard(null);
  for (const [status, expected, input = '수정한 슬랙'] of [
    [400, '600자', '나'.repeat(601)], [400, '문자', '글\0자'], [409, '다른 변경'],
    [403, '권한'], [200, '다시 시도'],
  ]) {
    set('목적별 안내문', input);
    await showPreview(() => json({ error: '숨겨야 할 원문', purpose: 'slack', revision: texts.revision }, status));
    const sheet = byLabel('슬랙 대화 안내문 미리보기');
    check(!byLabel('안내문 미리보기') && sheet.textContent.includes(expected) && !sheet.textContent.includes('숨겨야 할 원문')
      && byLabel('목적별 안내문').value === input && !writes.length, '미리보기 오류 때 초안 유지 및 원문 보호 ' + status);
    escape();
  }
  set('공통 안내문', '수정한 공통');
  set('목적별 안내문', '수정한 슬랙');
  let finish;
  await showPreview(() => new Promise(resolve => { finish = resolve; }));
  const pending = previews.at(-1);
  escape();
  check(pending.signal.aborted && !byLabel('슬랙 대화 안내문 미리보기'), '미리보기를 닫으면 요청 중단');
  await showPreview(() => parts('수정한 공통', '수정한 슬랙'));
  finish(parts('이전 응답'));
  await wait();
  check(previewText() === '수정한 공통\n\n수정한 슬랙' && !writes.length, '늦은 응답이 새 미리보기나 저장을 건드리지 않음');
  escape();
  click('저장', win());
  await wait();
  check(last().path === '/api/ui/run-settings' && last().body.revision === 'v1' && last().body.common === '수정한 공통' &&
    last().body.purposes.schedule === '정기' && last().body.purposes.future === '보존', '한 번에 저장하고 다른 문구 보존');
  set('목적별 안내문', '두 번째 수정');
  conflict = true;
  click('저장', win());
  await wait();
  check(last().body.revision === 'v2' && !Object.hasOwn(last().body, 'common') && win().textContent.includes('다른 변경이 먼저 저장') &&
    byLabel('목적별 안내문').value === '두 번째 수정', '충돌 때 최신 판과 작성 내용 유지');
  conflict = false;
  click('취소', win());
  escape();
  texts.editable = false;
  RS.openRunSettings();
  await wait();
  check(byLabel('공통 안내문').readOnly && byLabel('목적별 안내문').readOnly && !byLabel('실행 목적').disabled, '읽기 전용에서도 목적 전환');
  set('실행 목적', 'slack');
  const saved = writes.length;
  await showPreview(() => parts(texts.common, texts.purposes.slack));
  check(previewText() === texts.common + '\n\n' + texts.purposes.slack && writes.length === saved, '읽기 전용에서는 저장 없이 미리보기');
  escape();
  escape();
  RS.openRunSettings();
  await wait();
  await choose('conversation');
  location.hash = '#/agents';
  await wait();
  check(!win() && !byLabel('안내문 미리보기'), '다른 앱으로 넘어가면 읽기 전용 안내문과 미리보기가 화면을 가리지 않는다');
  const mount = async () => {
    const host = document.querySelector('#host');
    const editor = RS.dutyManager('agent-a', spec);
    host.replaceChildren(editor.root);
    await editor.open();
    await wait();
    return host;
  };
  let host = await mount();
  check(byLabel('업무 선택').options.length === 3 && byLabel('업무 이름').value === '첫 업무', '기존 업무와 새 업무');
  previewReply = permitted('schedule');
  click('정기 실행 확인',host);
  await wait();
  check(previews.at(-1).purpose==='schedule' && previews.at(-1).simulation.agent_key==='agent-a' &&
    previews.at(-1).simulation.duty==='r1' && launch().textContent.includes('전달할 문장'), '정기 확인에는 저장된 담당과 업무를 사용');
  escape();
  set('업무 내용', '검토 후 보고');
  check([...host.querySelectorAll('button')].some(b=>b.innerText==='정기 실행 확인' && b.disabled),'수정 중인 업무를 원래 일정과 혼동하지 않음');
  set('업무 변경 이유', '요청한 내용 반영');
  check(host.textContent.includes('계정을 쓰지 않습니다.'), '다른 사람 요청 변경 시 안내');
  click('미리보기', host);
  await wait();
  check(last().path.endsWith('/duty/preview') && last().body.revision === 'v4' &&
    host.textContent.includes('바로 반영') && duties.duties[0].task_md === '검토', '적용 결과 미리보기');
  set('업무 일정', '');
  click('미리보기', host);
  await wait();
  const result = [...host.querySelectorAll('[role="status"]')].map(n => n.textContent).find(t => t.includes('바로 반영')) ?? '';
  check(result.includes('정해 둔 시간 없음') && !result.includes('['), '일정이 없는 업무의 미리보기에 대괄호가 글자로 보이지 않음: ' + result);
  set('업무 일정', '0 9 * * 1-5');
  invalidPreview = true;
  click('미리보기', host);
  await wait();
  check(!host.textContent.includes('바로 반영') && !host.textContent.includes('승인 필요') &&
    host.textContent.includes('다시 시도') && byLabel('업무 내용').value === '검토 후 보고' &&
    !byLabel('업무 내용').matches(':disabled'), '판정이 없는 미리보기는 실패로 알리고 편집 내용을 유지');
  invalidPreview = false;
  click('저장', host);
  await wait();
  check(last().body.duty === 'r1' && last().body.apply === true && JSON.stringify(last().body.patch) === '{"task_md":"검토 후 보고"}', '바뀐 업무의 한 필드만 전달');
  check(byLabel('업무 내용').value === '검토 후 보고' && byLabel('실행 시간 상한(분)').value === '30', '저장 뒤 최신 목록과 상한 유지');
  set('업무 변경 이유', '원래 지시로 복구');
  click('변경 되돌리기', host);
  await wait();
  check(last().body.undo === 22 && last().body.revision === 'v5' && !last().body.patch && !last().body.remove &&
    byLabel('업무 내용').value === '검토', '승인된 변경 한 건의 번호로 복구');
  set('업무 선택', '');
  await wait();
  set('업무 이름', '새 업무');
  set('업무 내용', '사용 현황 확인');
  set('업무 일정', '0 9 * * *');
  set('업무 변경 이유', '정기 보고');
  click('저장', host);
  await wait();
  check(last().body.duty === 'r3' && last().body.patch.enabled && last().body.patch.cron === '0 9 * * *' &&
    last().body.revision === 'v5' && byLabel('업무 선택').value === 'r3', '새 업무에 기존 키를 재사용하지 않음');
  set('업무 이름', '변경한 이름');
  set('업무 변경 이유', '제목 수정');
  conflict = true;
  click('저장', host);
  await wait();
  check(host.textContent.includes('업무가 바뀌었습니다') && byLabel('업무 이름').value === '변경한 이름', '업무 충돌 때 작성 내용 유지');
  conflict = false;
  duties.apply_allowed = false;
  host = await mount();
  set('업무 변경 이유', '중지 요청');
  byLabel('업무 켜기').click();
  click('승인 요청', host);
  await wait();
  check(last().body.apply === false && last().body.patch.enabled === false && byLabel('업무 켜기').checked, '승인 대기를 반영된 상태로 표시하지 않음');
  duties.editable = false;
  host = await mount();
  check(byLabel('업무 이름').disabled && !byLabel('업무 변경 이유') && !host.textContent.includes('보관'), '읽기 전용 업무는 고칠 수 없음');
  duties.editable = duties.apply_allowed = true;
  check(byLabel('업무 모델').matches(':disabled') && byLabel('업무 도구').matches(':disabled'), '고급 실행 옵션에도 읽기 전용 적용');
  host = await mount();
  const advanced = host.querySelector('details');
  check(!advanced.open && byLabel('업무 모델').value === 'private-model-v1', '고급 실행 옵션을 접고 기존 목록 밖의 모델 유지');
  advanced.open = true;
  check(byLabel('업무 도구').value === 'pick' && byLabel('knowledge_get').checked && !byLabel('knowledge_save'), '상위 배정 밖의 도구는 고를 수 없음');
  set('업무 모델', '');
  set('추론 강도', 'high');
  byLabel('업무 읽기 전용').click();
  set('완료 기준', '보고서 올리기');
  set('업무 도구', 'default');
  set('업무 변경 이유', '업무 범위 축소');
  click('미리보기', host);
  await wait();
  const proposed = last().body.patch.execution;
  check(!('model' in proposed) && !('tools' in proposed) && proposed.effort === 'high' && proposed.readOnly &&
    proposed.hooks[0] === 'notice' && proposed.goals[0] === '점검' && proposed.feedback === false && proposed.completion === '보고서 올리기',
    '도구와 모델을 기본값으로 바꾸면서 나머지 설정 유지');
  check(host.textContent.includes('inherited') && host.textContent.includes('보고서 올리기') && host.textContent.includes('계정을 쓰지 않습니다.'),
    '서버가 계산한 실제 모델과 완료 기준, 원래 요청자 변경 안내');
  set('업무 도구', 'pick');
  check(byLabel('knowledge_get').checked, '도구를 다시 직접 고르면 미저장 선택 복원');
  byLabel('knowledge_get').click();
  click('미리보기', host);
  await wait();
  check(last().body.patch.execution.tools.length === 0, '직접 빈 목록을 고른 경우 기본값으로 바뀌지 않음');
  byLabel('knowledge_search').click();
  click('저장', host);
  await wait();
  check(duties.duties[0].execution.tools.join(',') === 'knowledge_search' && byLabel('업무 읽기 전용').checked, '도구 변경과 읽기 전용을 함께 저장');
  duties.duties[0].execution = { tools: [] };
  host = await mount();
  set('업무 도구', 'default');
  click('미리보기', host);
  await wait();
  check(last().body.patch.execution === null, '마지막 업무별 선택을 지우면 전체 기본값으로 복원');
  check(!byLabel('업무 설치 앱'), '이전 서버에는 설치 앱을 고르는 칸을 열지 않음');
  duties.app_tools = [];
  host = await mount();
  set('업무 설치 앱', 'pick');
  click('미리보기', host);
  await wait();
  check(last().body.patch.execution.apps.length === 0, '아직 허용한 앱이 없어도 이후 허용하는 앱을 업무에서 모두 제외할 수 있음');
  duties.app_tools = [
    { id: 'reports', title: '보고서', tools: [{ name: 'report_read', title: '보고서 읽기', write: false }] },
    { id: 'notes', title: '메모', tools: [{ name: 'note_write', title: '메모 남기기', write: true }] },
  ];
  duties.duties[0].execution = { tools: ['knowledge_get'], skills: ['summary'], feedback: false };
  host = await mount();
  check(byLabel('업무 설치 앱').value === 'default' && byLabel('report_read') && byLabel('note_write'),
    '앱은 에이전트에게 허용된 범위에서 시작하며 사람의 앱을 조회하지 않음');
  byLabel('업무 읽기 전용').click();
  check(byLabel('note_write').disabled && !byLabel('report_read').disabled, '읽기 전용 업무에서는 설치 앱의 쓰기 도구 선택을 막음');
  byLabel('업무 읽기 전용').click();
  check(!byLabel('note_write').disabled, '읽기 전용을 풀면 허용된 앱의 쓰기 도구를 다시 고를 수 있음');
  set('업무 설치 앱', 'pick');
  click('미리보기', host);
  await wait();
  check(last().body.patch.execution.apps.length === 0 && !byLabel('report_read') && !byLabel('note_write'),
    '직접 고른 앱이 없으면 설치 앱의 도구를 빼고 빈 목록을 보냄');
  byLabel('업무 앱 · 보고서').click();
  byLabel('report_read').click();
  click('미리보기', host);
  await wait();
  const withApp = last().body.patch.execution;
  check(withApp.apps.join() === 'reports' && withApp.tools.join() === 'knowledge_get,report_read' &&
    withApp.skills[0] === 'summary' && !withApp.feedback && !byLabel('note_write'), '허용 앱 안에서 선택한 도구만 추가하고 다른 설정 유지');
  byLabel('업무 앱 · 보고서').click();
  click('미리보기', host);
  await wait();
  check(!last().body.patch.execution.apps.length && last().body.patch.execution.tools.join() === 'knowledge_get',
    '연결에서 뺀 앱의 선택 도구는 보내지 않음');
  duties.duties[0].execution = withApp;
  host = await mount();
  check(byLabel('업무 앱 · 보고서').checked && byLabel('report_read').checked, '저장된 업무별 앱과 도구 복원');
  set('업무 설치 앱', 'default');
  click('미리보기', host);
  await wait();
  check(!('apps' in last().body.patch.execution) && last().body.patch.execution.tools.includes('report_read'),
    '앱만 기본값으로 복원해도 도구 선택은 유지');
  const openTriggers = async () => {
    host.replaceChildren(...RS.workList('agent-a', spec));
    await wait();
    const saved = [...host.querySelectorAll('.ag-btn')].find(b => b.innerText === '수정' && host.children[1].contains(b));
    (saved ?? byLabel('새 호출 규칙')).click();
    await wait();
  };
  const canEditTrigger = () => !byLabel('재시도 횟수').matches(':disabled') &&
    !byLabel('호출 규칙 변경 이유').matches(':disabled');
  await openTriggers();
  check(byLabel('앱과 호출').options.length === 2 && byLabel('실행할 업무').options.length === 3, '허용된 사건과 업무 요청에서 앱 호출을 선택');
  set('호출 설치 앱', 'pick');
  check(!!byLabel('호출 앱 · 보고서') && !byLabel('호출 앱 · 메모'), '호출이 업무에서 제외된 앱을 다시 켜지 못함');
  byLabel('호출 앱 · 보고서').click();
  set('호출 도구', 'pick');
  byLabel('report_read').click();
  click('미리보기', host);
  await wait();
  check(last().body.patch.execution.apps.join() === 'reports' && last().body.patch.execution.tools.join() === 'report_read',
    '호출을 보낸 앱과 실제 업무에서 쓰는 설치 앱을 구분');
  byLabel('report_read').click();
  set('호출 설치 앱', 'default');
  set('호출 도구', 'default');
  set('앱과 호출', '1');
  set('실행할 업무', 'r3');
  set('호출 규칙 변경 이유', '요청 받을 때 실행');
  set('대기 시간', '40');
  set('하루 실행 상한', '25');
  check([...host.querySelectorAll('button')].find(b => b.textContent === '저장').disabled, '상한을 넘는 호출은 저장하지 않음');
  set('하루 실행 상한', '24');
  click('조건 추가', host);
  set('조건 항목', 'count');
  set('조건 값의 종류', 'number');
  set('조건 값', '10');
  set('호출 도구', 'pick');
  byLabel('knowledge_search').click();
  byLabel('호출 읽기 전용').click();
  click('미리보기', host);
  await wait();
  check(last().path.endsWith('/trigger/preview') && !rules.triggers.length && last().body.patch.match.count === 10 &&
    last().body.patch.kind === 'request' && last().body.patch.duty === 'r3' && last().body.patch.delay_seconds === 40,
    '조건 자료형과 지연을 보존하고 미리보기만 수행');
  check(last().body.patch.execution.readOnly && last().body.patch.execution.tools[0] === 'knowledge_search' && host.textContent.includes('from-parent'),
    '호출에서 읽기 전용과 도구만 좁히고 업무에서 이어받은 모델을 미리보기');
  click('저장', host);
  await wait();
  check(last().path.endsWith('/trigger') && last().body.revision === 0 && last().body.trigger !== 'r3' &&
    rules.triggers.length === 1 && rules.triggers[0].spec.enabled, '호출과 업무를 서로 다른 이름으로 생성');
  check(canEditTrigger(), '저장 직후 새 입력란에서 곧바로 연속 편집');
  set('호출 규칙 변경 이유', '횟수 조정');
  set('재시도 횟수', '4');
  click('저장', host);
  await wait();
  check(last().body.revision === 1 && JSON.stringify(last().body.patch) === '{"retries":4}', '바뀐 호출 설정만 저장');
  set('호출 규칙 변경 이유', '중지');
  byLabel('호출 규칙 켜기').click();
  click('저장', host);
  await wait();
  check(last().body.revision === 2 && JSON.stringify(last().body.patch) === '{"enabled":false}', '앱 호출을 중지해도 업무는 유지');
  check(rules.triggers[0].locked && canEditTrigger() && !byLabel('호출 규칙 켜기').matches(':disabled'),
    '사람이 멈춘 규칙을 관리자가 다시 설정할 수 있음');
  set('호출 규칙 변경 이유', '원래대로');
  click('되돌리기', host);
  await wait();
  check(last().body.undo === 3 && last().body.revision === 3 && !last().body.patch && byLabel('호출 규칙 켜기').checked,
    '직전 변경 번호와 현재 판으로 복구');
  check(canEditTrigger(), '되돌리기 직후 새 입력란에서 계속 편집');
  set('호출 도구', 'default');
  byLabel('호출 읽기 전용').click();
  click('미리보기', host);
  await wait();
  check(JSON.stringify(last().body.patch.execution) === '{}', '마지막 호출 설정을 지우면 업무 설정을 이어받음');
  duties.apply_allowed = false;
  await openTriggers();
  set('재시도 횟수', '5');
  set('호출 규칙 변경 이유', '상한까지 재시도');
  click('미리보기', host);
  await wait();
  check(host.textContent.includes('승인 필요') && last().body.patch.retries === 5, '호출 미리보기에서 승인 판정과 상한값 표시');
  click('승인 요청', host);
  await wait();
  check(last().body.apply === false && !last().path.endsWith('/preview') && canEditTrigger() &&
    byLabel('재시도 횟수').value === '4', '승인 요청 뒤 현재 설정으로 계속 편집');
  duties.apply_allowed = true;
  // 저장된 켬 설정은 남지만 공개판에서 제공을 멈춘 호출은 새 규칙에 쓸 수 없다.
  const offered = rules.sources, savedRule = rules.triggers[0];
  rules.sources = [];
  rules.connections = [{ key: 'trigger:' + savedRule.key, kind: savedRule.spec.kind, label: '기존 호출',
    on: false, enabled: true, reason: '현재 공개된 앱에 발신 도구가 없어 호출을 받을 수 없습니다.' }];
  await openTriggers();
  check(byLabel('호출 규칙 선택').selectedOptions[0].textContent.includes('중지') &&
    host.textContent.includes('발신 도구') && byLabel('호출 규칙 켜기').checked &&
    byLabel('앱과 호출').value === '-1', '발신이 중지된 연결은 저장된 켬 설정과 현재 중지 사유를 구분');
  set('호출 규칙 변경 이유', '발신 기능 중단');
  byLabel('호출 규칙 켜기').click();
  click('미리보기', host);
  await wait();
  check(JSON.stringify(last().body.patch) === '{"enabled":false}', '사라진 호출을 바꾸지 않고 끄기만 가능');
  byLabel('호출 규칙 켜기').click();
  click('보관', host);
  await wait();
  const confirmArchive = [...document.querySelectorAll('button')].find(b => !host.contains(b) && b.textContent === '보관');
  if (!confirmArchive) throw new Error('중지 상태의 호출 보관 확인이 없습니다.');
  confirmArchive.click();
  await wait();
  check(last().path.endsWith('/trigger') && last().body.remove && !last().body.patch &&
    last().body.trigger === savedRule.key, '발신할 수 없는 규칙을 새 호출 선택 없이 보관');
  rules.sources = offered;
  delete rules.connections;
  // 새 규칙 작성 중 실행할 업무를 바꾼다. 앱이 같아도 도구 범위는 다르다.
  rules.triggers.length = 0;
  duties.duties[1].enabled = true;
  duties.duties[1].execution = { apps: ['reports'], tools: [] };
  duties.duties[2].execution = { apps: ['reports'], tools: ['report_read'] };
  await openTriggers();
  set('호출 도구', 'pick');
  byLabel('knowledge_get').click();
  byLabel('report_read').click();
  set('실행할 업무', 'r3');
  click('미리보기', host);
  await wait();
  check(!byLabel('knowledge_get') && byLabel('report_read').checked && last().body.patch.execution.tools.join() === 'report_read',
    '업무를 바꾸면 새 업무에서 쓸 수 있는 도구 하나만 미리보기에 전달');
  set('실행할 업무', 'r2');
  set('호출 규칙 변경 이유', '도구 없이 보고');
  click('미리보기', host);
  await wait();
  check(!byLabel('knowledge_get') && !byLabel('report_read') && last().path.endsWith('/trigger/preview') &&
    last().body.patch.duty === 'r2' && last().body.patch.execution.tools.length === 0,
    '새 업무에서 제외된 기본 도구와 설치 앱 도구를 미리보기에 보내지 않음');
  click('저장', host);
  await wait();
  check(last().path.endsWith('/trigger') && rules.triggers[0].spec.execution.tools.length === 0 && canEditTrigger(),
    '새 업무에서 고를 수 없는 도구를 저장하지 않고 빈 선택을 유지');
  rules.triggers[0].spec.duty = 'r1';
  rules.triggers[0].spec.execution = { tools: ['knowledge_get', 'report_read'] };
  await openTriggers();
  set('실행할 업무', 'r2');
  click('미리보기', host);
  await wait();
  check(last().body.patch.duty === 'r2' && last().body.patch.execution.tools.length === 0,
    '이미 쓰던 규칙을 다른 업무로 옮겨도 그 업무의 도구 범위를 지킴');
  rules.triggers[0].spec.duty = 'r2';
  rules.triggers[0].spec.execution = { tools: ['legacy_read'] };
  await openTriggers();
  byLabel('호출 읽기 전용').click();
  click('미리보기', host);
  await wait();
  check(!byLabel('legacy_read') && last().body.patch.execution.readOnly && last().body.patch.execution.tools.join() === 'legacy_read',
    '이미 저장돼 있던 목록 밖의 도구는 다른 설정을 바꿔도 유지');
  duties.duties[1].execution = { apps: ['reports'] };
  duties.duties[2].execution = { apps: ['notes'] };
  await openTriggers();
  set('실행할 업무', 'r3');
  byLabel('note_write').click();
  set('실행할 업무', 'r2');
  byLabel('호출 읽기 전용').click();
  click('미리보기', host);
  await wait();
  check(!byLabel('note_write') && last().body.patch.execution.readOnly && last().body.patch.execution.tools.join() === 'legacy_read',
    '원래 업무로 돌아오면 다른 업무에서 고른 앱의 도구만 제외');
  host.replaceChildren(RS.leaderManager());
  click('열기', host);
  await wait();
  check(byLabel('검토 리더').value === 'a' && byLabel('검토 대상').value === 'all' && byLabel('업무 결과').value === 'sponsor', '기본 리더와 검토 범위');
  const saveLeader = [...host.querySelectorAll('button')].find(b => b.textContent === '저장');
  set('업무 결과', 'targets');
  const opened = !saveLeader.disabled;
  set('업무 결과', 'sponsor');
  check(opened && saveLeader.disabled, '업무 결과의 범위만 바꿔도 저장할 수 있고, 되돌리면 저장할 것이 없다');
  set('업무 결과', 'targets');
  set('검토 리더', 'b');
  check(byLabel('업무 결과').value === 'sponsor', '다른 리더를 고르면 결과 범위를 좁은 값에서 다시 정한다');
  set('업무 결과', 'targets');
  set('검토 대상', 'pick');
  check(!byLabel('다음 리더') && byLabel('원래 리더'), '검토 대상에서 리더 본인 제외');
  byLabel('원래 리더').click();
  click('저장', host);
  await wait();
  const ask = [...document.querySelectorAll('button')].find(b => !host.contains(b) && b.textContent === '저장');
  if (!ask) throw new Error('검토 대상 변경 확인 없음');
  check(ask.closest('[role=dialog],.modal,.overlay,body').textContent.includes('검토 대상 전체의 업무 결과를 읽습니다'), '저장하기 전에 리더가 읽을 결과의 범위를 알린다');
  ask.click();
  await wait();
  check(last().body.setting.version === 1 && leader.leader === 'b' && leader.targets.join() === 'a' && leader.results === 'targets', '변경 확인 뒤 리더와 제한된 대상, 결과 범위를 저장');
  host.replaceChildren(RS.personalMemory('agent-a'));
  click('열기', host);
  await wait();
  check(host.textContent.includes('공지 기억') && !host.textContent.includes('팀원 공지'), '개인 화면은 대화 상대에 속한 제목만 먼저 읽음');
  click('읽기', host);
  await wait();
  check(host.textContent.includes('<i>팀원 공지</i>') && !host.querySelector('.ag-memory-text i'), '기억은 실행하지 않고 글자로만 표시');
  click('닫기', host);
  check(!host.textContent.includes('팀원 공지'), '창을 닫으면 본문도 제거');
  check(!RS.agentCard(null, () => {}), '에이전트 기능을 끄면 미지정 카드 숨김');
  RS.state.me.agent_record = true;
  RS.state.me.scopes = [];
  check(!RS.agentCard(null, () => {}), '일반 구성원에게 담당 지정 단추 숨김');
  RS.state.me.scopes = ['admin'];
  let redraw = 0;
  const oldAgent = { key: 'old', name: '이전 담당', stage: 'retired', member: null };
  const newCard = now => RS.agentCard(now, () => { redraw++; });
  host.replaceChildren(newCard(null));
  const count = writes.length;
  click('담당 지정', host);
  await wait();
  const dialog = () => [...document.querySelectorAll('.ov-confirm')].at(-1);
  check(!dialog().querySelector('input[value="old"]') && dialog().querySelector('input[value="stopped"]').disabled &&
    dialog().querySelector('a[href="#/agents"]') && !dialog().querySelector('input:checked'), '기존 후보와 새 담당 만들기 모두 직접 선택하며 에이전트 앱으로도 이동 가능');
  click('취소', dialog());
  await wait();
  check(writes.length === count && !redraw, '담당 목록 열기와 취소는 자동 생성·연결하지 않음');
  const propose = async () => {
    click('담당 지정', host);
    await wait();
    dialog().querySelector('[data-initial-setup]').click();
    click('이 에이전트에게 맡기기', dialog());
    await wait();
  };
  await propose();
  check(writes.length === count && dialog().textContent.includes('지식 정리 담당을 만들까요?'), '새 담당을 골라도 만들기 전에 확인함');
  click('취소', dialog());
  await wait();
  check(writes.length === count && !redraw, '새 담당 생성 확인에서 취소하면 아무 작업도 하지 않음');
  await propose();
  click('만들고 맡기기', dialog());
  await wait();
  check(writes.length === count + 1 && redraw === 1 && last().path.endsWith('/org/distillers/agent') &&
    JSON.stringify(last().body) === '{"initial_setup":true}', '관리자 확인 뒤에만 담당 최초 지정을 한 번 요청함');
  host.replaceChildren(newCard({ key: 'active', name: '기존 담당', stage: 'working' }));
  click('담당 바꾸기', host);
  await wait();
  check(!dialog().querySelector('[data-initial-setup]') && dialog().querySelector('input[value="active"]').checked,
    '이미 담당이 있으면 새 담당 만들기를 제안하지 않고 지금 담당을 유지');
  click('취소', dialog());
  await wait();
  const beforeReplacement = writes.length, beforeRedraw = redraw;
  host.replaceChildren(newCard(oldAgent));
  check(host.textContent.includes('물러남') && !host.textContent.includes('다시 일하게 하기'), '물러난 담당은 다시 켜기를 제공하지 않음');
  click('담당 변경', host);
  await wait();
  dialog().querySelector('input[value="active"]').click();
  click('이 에이전트에게 맡기기', dialog());
  await wait();
  check(writes.length === beforeReplacement + 1 && redraw === beforeRedraw + 1 && last().path.endsWith('/org/distillers/agent') &&
    JSON.stringify(last().body) === '{"key":"active"}', '후임을 선택하고 확인한 뒤 한 번만 연결');
  host.replaceChildren(newCard({ ...oldAgent, stage: 'paused' }));
  check(host.textContent.includes('다시 일하게 하기') && host.textContent.includes('담당 바꾸기'), '멈춘 담당의 기존 동작 유지');
  denied = true;
  host = await mount();
  RS.openRunSettings();
  await wait();
  check(host.textContent.includes('권한이 없습니다') && win().textContent.includes('권한이 없습니다') &&
    !host.textContent.includes('비공개 이름과 지시') && !win().textContent.includes('비공개 이름과 지시') && !byLabel('업무 내용'), '거절 때 업무와 내부 오류 숨김');
  return checks.length;
}

const html = '<!doctype html><meta charset=utf-8><div id="host"></div><pre id="out">PENDING</pre><script>' +
  bundle.replaceAll('</script', '<\\/script') + '\n(' + run.toString() + ')().catch(e => ({error:e.stack})).then(v => document.querySelector("#out").textContent=JSON.stringify(v)+"ENDRESULT");</script>';
const out = readOut(await dumpDom(chrome, { html, serve: true, timeoutMs: 90_000, prefix: 'agent-run-settings-', args: ['--window-size=390,844'] }));
assert(out.text, out.out);
const result = JSON.parse(out.text);
assert(!result.error, result.error);
console.log('안내문·업무 편집', result, '건 통과');
