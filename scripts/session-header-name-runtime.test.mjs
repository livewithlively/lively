// #6315: 상단은 저장 이름을 우선한다. 사이드바의 프로젝트명 생략은 유지한다.
// 엣지 표(행마다 실제 mountSessionChat 제목을 검사):
// agent/human/출처 없음 × 프로젝트명 일치, 이름 앞뒤 공백, 프로젝트명+꼬리,
// 이름 없음(undefined/null/공백/id) × 작업 제목/대화 제목/하네스/전부 없음,
// 기계 이름 × 작업 제목 유무, 목록 갱신 뒤 저장 이름 우선.
// SRC_ROOT=<수정 전 트리> 로 같은 시험을 실행하면 신고 사례가 실패해야 한다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, '..');
const chrome = findChrome();
if (!chrome) { console.log('skip — Chrome 없음: 세션 상단 이름 런타임 미실행'); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: "export { mountSessionChat } from './web/session-chat.ts'; export { sessText } from './web/v2/side.ts'; export { mergeSessions } from './web/v2/sess-merge.ts';", resolveDir: root, loader: 'ts' },
  bundle: true, format: 'iife', globalName: 'SC', write: false, platform: 'browser', target: 'es2020', logLevel: 'silent',
}).outputFiles[0].text;

async function scene() {
  const errors = [];
  window.addEventListener('error', e => errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
  window.fetch = async url => {
    const p = new URL(String(url), location.href).pathname;
    if (p.endsWith('/transcript')) return new Response('', { headers: { 'X-Log-Bytes': '0', 'X-Log-From': '0', 'X-Log-To': '0' } });
    return new Response(JSON.stringify(p.endsWith('/outbox') ? { items: [] } : {}), { headers: { 'content-type': 'application/json' } });
  };
  const SC = new Function(document.getElementById('src').textContent + '\n;return SC;')();
  const project = '올인원 노드 유지';
  const host = 'DESKTOP-H5VVTBV';
  const cases = [
    { name: 'agent 저장 이름 = 프로젝트명', label: project, source: 'agent', work: host, want: project },
    { name: 'human 저장 이름 = 프로젝트명', label: project, source: 'human', work: host, want: project },
    { name: '출처 없는 저장 이름 = 프로젝트명', label: project, work: host, want: project },
    { name: '공백을 걷은 저장 이름', label: '  ' + project + '  ', source: 'agent', work: host, want: project },
    { name: '프로젝트명+꼬리도 저장한 이름 전체', label: project + ' - 연결 복구', work: host, want: project + ' - 연결 복구' },
    { name: '프로젝트 없는 저장 이름', label: '연결 복구', projectName: '', work: host, want: '연결 복구' },
    { name: '이름 부재 → 작업 제목', work: '연결 복구 중', want: '연결 복구 중' },
    { name: 'null 이름 → 작업 제목', label: null, work: '연결 복구 중', want: '연결 복구 중' },
    { name: '공백 이름 → 작업 제목', label: '  ', work: '연결 복구 중', want: '연결 복구 중' },
    { name: 'id 이름 → 작업 제목', label: 'box-wonjoon-jang-test', work: '연결 복구 중', want: '연결 복구 중' },
    { name: '작업 제목 없음 → 대화 제목', label: 'box-test-log', logTitle: '지난 연결 작업', want: '지난 연결 작업' },
    { name: '하네스뿐인 작업 제목 → 하네스', label: 'box-test-harness', work: 'Claude Code', want: 'codex' },
    { name: '이름과 작업 제목 없음 → 하네스', want: 'codex' },
    { name: '모두 없음 → 이름 없는 세션', harness: '', want: '이름 없는 세션' },
    { name: '위탁 자동 이름 → 작업 제목', label: '위탁 #41', work: '연결 복구 중', want: '연결 복구 중' },
    { name: '위탁 자동 이름만 있으면 기존 최후 대체', label: '위탁 #41', want: '위탁 #41' },
  ];
  const results = [];
  for (const [i, c] of cases.entries()) {
    const id = 'box-header-' + i;
    const row = { id, label: c.label, logTitle: c.logTitle, projectName: c.projectName ?? project, projectId: 6314,
      live: true, alive: false, owned: true, node: null, stateKey: 'restorable', stateLabel: '중단됨',
      raw: { harness: c.harness ?? 'codex', labelSource: c.source, title: c.work, restorable: true, taskNo: 6315 } };
    const box = document.createElement('div'); document.body.append(box);
    const view = SC.mountSessionChat(box, row, { terminalSrc: () => null, onResumed: () => {} });
    const title = () => box.querySelector('.sc-title-t, .sc-title')?.textContent;
    results.push({ name: c.name, got: title(), want: c.want });
    if (i === 0) {
      results.push({ name: '사이드바는 프로젝트명 생략 유지', got: SC.sessText(row, project).main, want: host });
      view.update({ ...row, label: project + ' 새 이름', raw: { ...row.raw, title: '다른 호스트', labelSource: 'agent' } });
      results.push({ name: '목록 갱신 뒤 저장 이름 우선', got: title(), want: project + ' 새 이름' });
    }
    view.destroy(); box.remove();
  }
  // #6404: 목록은 node 객체, 화면은 정규화된 문자열을 받는다. 저장 이름은 건드리지 않는다.
  // 입력 조합 × 기대: 정확한 무명 신고/대소문자/대화 대체/프로젝트 부재/노드 부재/
  // 별칭 차이/의미 있는 pane/부분 일치/저장 이름(agent·human·출처 없음)/갱신.
  const project6404 = 'awesome design.md라는거 깃허브에서…';
  const sid6404 = 'box-wonjoon-jang-3bc0eb0e';
  const nodeId = 'desktop-h5vvtbv';
  const hostCases = [
    { name: '정확한 #6404 무명·별칭 있는 목록 객체 → 프로젝트', rawNode: { id: nodeId, name: '사무실 모니터 PC' }, want: project6404 },
    { name: '정규화된 상세 문자열·대소문자 무시 → 대화', node: nodeId, logTitle: '디자인 스킬 확인', want: '디자인 스킬 확인' },
    { name: 'raw.node 문자열·앞뒤 공백 → 대화', rawNode: '  DESKTOP-h5vvtbv  ', work: ' desktop-H5VVTBV ', logTitle: '디자인 스킬 확인', want: '디자인 스킬 확인' },
    { name: '프로젝트도 대화도 없음 → 하네스', node: nodeId, projectName: '', want: 'codex' },
    { name: '노드 정보 없음 → pane 보존', want: host },
    { name: '노드 ID가 다르면 hostname 모양도 보존', node: 'desktop-other', want: host },
    { name: '의미 있는 pane은 대화·프로젝트보다 우선', node: nodeId, work: '디자인 자료 조사', logTitle: '지난 작업', want: '디자인 자료 조사' },
    { name: '호스트 ID로 시작하는 실제 작업 제목 보존', node: nodeId, work: host + ' 연결 복구', want: host + ' 연결 복구' },
    { name: '별칭만 같은 실제 작업 제목 보존', rawNode: { id: nodeId, name: '사무실 모니터 PC' }, work: '사무실 모니터 PC', want: '사무실 모니터 PC' },
    ...['agent', 'human', null].map(source => ({ name: source + ' 저장 이름 우선', node: nodeId, label: '디자인 스킬 조사', source, logTitle: '지난 작업', want: '디자인 스킬 조사' })),
    { name: '사람이 저장한 호스트 이름도 보존', node: nodeId, label: host, source: 'human', want: host },
  ];
  for (const c of hostCases) {
    const row = { id: sid6404, label: c.label ?? sid6404, logTitle: c.logTitle,
      projectId: 6404, projectName: c.projectName ?? project6404, node: c.node ?? null,
      live: true, alive: false, owned: true, stateKey: 'restorable', stateLabel: '중단됨',
      raw: { title: c.work ?? host, node: c.rawNode, labelSource: c.source ?? null, harness: 'codex', restorable: true } };
    const box = document.createElement('div'); document.body.append(box);
    const view = SC.mountSessionChat(box, row, { terminalSrc: () => null, onResumed: () => {}, onRename: async () => {} });
    const title = () => box.querySelector('.sc-title-t, .sc-title')?.textContent;
    results.push({ name: c.name + ' (상단)', got: title(), want: c.want });
    results.push({ name: c.name + ' (사이드바·탭 공통 표시)', got: SC.sessText(row, row.projectName).main, want: c.want });
    view.update({ ...row, raw: { ...row.raw, title: '새 작업 제목' } });
    results.push({ name: c.name + ' (목록 갱신)', got: title(), want: c.label || '새 작업 제목' });
    view.destroy(); box.remove();
  }
  for (const [label, work, want] of [
    [sid6404, host, project6404],
    [undefined, host, project6404],
    [undefined, '의미 있는 pane 작업', '의미 있는 pane 작업'],
  ]) {
    const raw = { id: sid6404, label, title: work, node: { id: nodeId, name: '사무실 모니터 PC' },
      harness: 'codex', projectId: 6404, owned: true, restorable: true, labelSource: null };
    const [s] = SC.mergeSessions([raw], []);
    const box = document.createElement('div'); document.body.append(box);
    const view = SC.mountSessionChat(box, { ...s, projectName: project6404 }, { terminalSrc: () => null });
    results.push({ name: '실제 목록 병합 뒤 상단 ' + String(label) + '/' + work, got: box.querySelector('.sc-title-t, .sc-title')?.textContent, want });
    results.push({ name: '실제 목록 병합 뒤 사이드바·탭 ' + String(label) + '/' + work, got: SC.sessText(s, project6404).main, want });
    results.push({ name: '표시가 원본 저장 이름을 바꾸지 않는다', got: raw.label, want: label });
    view.destroy(); box.remove();
  }
  await new Promise(resolve => setTimeout(resolve, 50));
  document.getElementById('out').textContent = JSON.stringify({ results, errors }) + 'ENDRESULT';
}
const html = `<!doctype html><meta charset="utf-8"><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, '<\\/script')}</script>
<script>(${scene.toString()})().catch(e => { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html, serve: true, prefix: 'session-header-', virtualTimeBudget: 5000 });
const output = readOut(dom);
assert.notEqual(output.text, null, 'Chrome이 실제로 결과를 내야 한다');
const result = JSON.parse(output.text);
assert.equal(result.fatal, undefined, result.fatal);
assert.equal(result.results.length, 66, '모든 입력 행과 사이드바·갱신을 실제로 관찰해야 한다');
let failures = 0;
for (const c of result.results) {
  try { assert.equal(c.got, c.want); console.log('ok — ' + c.name); }
  catch { failures++; console.error(`FAIL — ${c.name}: expected ${JSON.stringify(c.want)}, actual ${JSON.stringify(c.got)}`); }
}
assert.deepEqual(result.errors, [], '페이지 예외가 없어야 한다');
assert.equal(failures, 0, '상단 이름 회귀');
console.log('session-header-name: 66 passed');
