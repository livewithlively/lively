// #6315/#6404/#6314 후속: 상단은 저장 이름을 우선한다. Windows 실행 노드만 pane 을 제목 후보에서 뺀다.
// 사양: .scratch/spec-windows-session-title.md 엣지 표. 행마다 실제 mountSessionChat·sessText·sessWork 관측.
// SRC_ROOT=<수정 전 트리> 로 돌리면 Windows pane 제외 행이 빨간불이어야 한다.
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { dumpDom, findChrome, readOut } from './headless-chrome.mjs';

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, '..');
const chrome = findChrome();
if (!chrome) { console.log('skip — Chrome 없음: 세션 상단 이름 런타임 미실행'); process.exit(0); }
const bundle = buildSync({
  stdin: {
    contents: [
      "export { mountSessionChat } from './web/session-chat.ts';",
      "export { sessText } from './web/v2/side.ts';",
      "export { sessDisplayName } from './web/v2/views.ts';",
      "export { mergeSessions, sessWork } from './web/v2/sess-merge.ts';",
      "export { rememberNodePlatforms, clearNodePlatforms } from './web/lib/node-platform.ts';",
    ].join(''),
    resolveDir: root, loader: 'ts',
  },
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
  SC.clearNodePlatforms();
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
      results.push({ name: '세션이 지은 이름이 프로젝트명과 같아도 호스트로 바뀌지 않는다', got: SC.sessText(row, project).main, want: project });
      view.update({ ...row, label: project + ' 새 이름', raw: { ...row.raw, title: '다른 호스트', labelSource: 'agent' } });
      results.push({ name: '목록 갱신 뒤 저장 이름 우선', got: title(), want: project + ' 새 이름' });
    }
    view.destroy(); box.remove();
  }

  const winNode = 'office-allinone';
  const macNode = 'laibeulliui-macmini';
  SC.rememberNodePlatforms([
    { id: winNode, platform: 'win32' },
    { id: 'desktop-h5vvtbv', platform: 'win32' },
    { id: macNode, platform: 'darwin' },
  ]);
  // #6404 저장 라벨 «디자인가이드 검토»로 fallback 검증 금지 — 프로젝트명·대화만 쓴다.
  const project6404 = 'awesome design.md라는거 깃허브에서…';
  const sidWin = 'box-wonjoon-jang-win-test';
  const winCases = [
    { name: 'E1 Windows·사용자지정 노드·가짜 pane → 대화', node: winNode, work: '가짜 pane 작업 이름', logTitle: '실제 첫 질문 요약', want: '실제 첫 질문 요약' },
    { name: 'E2 Windows·대화 없으면 프로젝트', node: winNode, work: host, want: project6404 },
    { name: 'E3 Windows·desktop-h5vvtbv·호스트 pane → 프로젝트', node: 'desktop-h5vvtbv', work: host, want: project6404 },
    { name: 'E4 Windows·agent 저장 이름 우선', node: winNode, label: '저장한 조사 이름', source: 'agent', work: '가짜 pane', logTitle: '지난 작업', want: '저장한 조사 이름' },
    { name: 'E5 Windows·human 저장 이름 우선', node: winNode, label: '사람이 지은 이름', source: 'human', work: host, want: '사람이 지은 이름' },
    { name: 'E6 Windows·출처 없는 저장 이름 우선', node: winNode, label: '출처 없는 이름', source: null, work: host, want: '출처 없는 이름' },
    { name: 'E7 Windows·대화·프로젝트 없음 → 하네스', node: winNode, projectName: '', work: '가짜', want: 'codex' },
    { name: 'E8 Mac·의미 있는 pane 보존', node: macNode, work: '디자인 자료 조사', logTitle: '지난 작업', want: '디자인 자료 조사' },
    { name: 'E9 Mac·호스트 ID pane 제외', node: macNode, work: 'laibeulliui-macmini', logTitle: '맥 대화', want: '맥 대화' },
    { name: 'E10 Mac·노드와 다른 hostname 모양 pane 보존', node: macNode, work: host, want: host },
    { name: 'E13 Windows·배지 platform 으로 pane 제외', rawNode: { id: winNode, name: '사무실 모니터 PC', platform: 'win32', online: true },
      work: '의미 있어 보이는 pane', logTitle: '대화 제목', want: '대화 제목' },
    { name: 'E15 platform 부재·노드id≡pane → 대화', node: 'unknown-node', work: 'unknown-node', logTitle: '대화', want: '대화' },
    { name: 'E16 Mac·로컬 호스트명 → 대화', node: macNode, work: 'Laibeulliui-Macmini.local', logTitle: '처음 한 질문', want: '처음 한 질문' },
    { name: 'E17 운영체제 미도착·노드 표시명 → 프로젝트', rawNode: { id: 'alias-6438', name: '사무실 PC' }, work: '사무실 PC', want: project6404 },
    { name: 'E18 출처와 운영체제가 오기 전에도 첫 제목 유지', node: 'alias-6438', label: project6404, work: '다른 컴퓨터명', want: project6404 },
    { name: 'E19 세션 번호로 시작하는 첫 지시', node: 'alias-6438', source: 'rule', label: 'box-abc 세션 로그 봐 줘', want: 'box-abc 세션 로그 봐 줘' },
    { name: 'E20 위탁 번호로 시작하는 첫 지시', node: 'alias-6438', source: 'rule', label: '위탁 #23 진행 상황 알려줘', want: '위탁 #23 진행 상황 알려줘' },
    { name: 'E21 실제 세션 번호는 숨김', node: 'alias-6438', source: 'id', label: sidWin, work: '실제 작업', want: '실제 작업' },
  ];
  for (const c of winCases) {
    const row = { id: sidWin, label: c.label ?? sidWin, logTitle: c.logTitle,
      projectId: 6404, projectName: c.projectName ?? project6404, node: c.node ?? null,
      live: true, alive: false, owned: true, stateKey: 'restorable', stateLabel: '중단됨',
      raw: { title: c.work ?? host, node: c.rawNode ?? (c.node ? { id: c.node, name: c.node, online: true } : undefined),
        labelSource: c.source === undefined ? null : c.source, harness: 'codex', restorable: true } };
    const box = document.createElement('div'); document.body.append(box);
    const view = SC.mountSessionChat(box, row, { terminalSrc: () => null, onResumed: () => {}, onRename: async () => {} });
    const title = () => box.querySelector('.sc-title-t, .sc-title')?.textContent;
    results.push({ name: c.name + ' (상단)', got: title(), want: c.want });
    results.push({ name: c.name + ' (사이드바)', got: SC.sessText(row, row.projectName).main, want: c.want });
    view.destroy(); box.remove();
  }

  SC.clearNodePlatforms();
  // 생성 응답부터 목록 갱신까지 프로젝트가 세션 제목을 따라가도 이름이 바뀌지 않는다.
  for (const platform of [undefined, 'win32', 'darwin']) {
    const raw = { id: 'box-user-6438', node: { id: 'mac-or-win', platform }, harness: 'codex', owned: true, projectId: 6438,
      label: '사이드바 제목을 고쳐 줘', labelSource: 'rule', title: 'laibeulliui-Macmini.local' };
    const [s] = SC.mergeSessions([raw], []);
    const box = document.createElement('div'); document.body.append(box);
    const view = SC.mountSessionChat(box, { ...s, projectName: raw.label }, { terminalSrc: () => null });
    for (const next of [raw, { ...raw, label: '세션 임시 제목', labelSource: 'agent' }, { ...raw, label: '사람이 지은 제목', labelSource: 'human' }]) {
      const [row] = SC.mergeSessions([next], []);
      if (next !== raw) view.update({ ...row, projectName: next.label });
      const name = String(platform) + ' ' + next.labelSource;
      results.push({ name: name + ' 상단', got: box.querySelector('.sc-title-t, .sc-title')?.textContent, want: next.label });
      results.push({ name: name + ' 사이드바', got: SC.sessText(row, next.label).main, want: next.label });
      results.push({ name: name + ' 휴대폰 홈', got: SC.sessDisplayName(row, next.label), want: next.label });
    }
    view.destroy(); box.remove();
  }
  const lateId = 'custom-win-pc';
  const lateRow = {
    id: 'box-late-platform', label: 'box-late-platform', logTitle: '도착 후 대화',
    projectId: 6404, projectName: project6404, node: lateId,
    live: true, alive: false, owned: true, stateKey: 'restorable', stateLabel: '중단됨',
    raw: { title: '가짜 pane 작업', node: { id: lateId, name: '사무실', online: true }, labelSource: null, harness: 'codex', restorable: true },
  };
  results.push({ name: 'E11 플랫폼 미도착·가짜 pane 보존', got: SC.sessWork(lateRow, project6404), want: '가짜 pane 작업' });
  SC.rememberNodePlatforms([{ id: lateId, platform: 'win32' }]);
  results.push({ name: 'E12 플랫폼 도착 후 pane 제외→대화', got: SC.sessWork(lateRow, project6404), want: '도착 후 대화' });
  const boxLate = document.createElement('div'); document.body.append(boxLate);
  const viewLate = SC.mountSessionChat(boxLate, lateRow, { terminalSrc: () => null });
  results.push({ name: 'E12 플랫폼 도착 후 상단', got: boxLate.querySelector('.sc-title-t, .sc-title')?.textContent, want: '도착 후 대화' });
  viewLate.destroy(); boxLate.remove();

  SC.rememberNodePlatforms([{ id: winNode, platform: 'win32' }]);
  for (const [label, work, want] of [
    [sidWin, host, project6404],
    [undefined, '가짜 pane', project6404],
    [undefined, '의미 있는 pane 작업', project6404],
  ]) {
    const raw = { id: sidWin, label, title: work, node: { id: winNode, name: '사무실 모니터 PC', platform: 'win32', online: true },
      harness: 'codex', projectId: 6404, owned: true, restorable: true, labelSource: null };
    const [s] = SC.mergeSessions([raw], [{ session_id: sidWin, title: project6404, name: label, project_id: 6404 }]);
    s.logTitle = project6404;
    const box = document.createElement('div'); document.body.append(box);
    const view = SC.mountSessionChat(box, { ...s, projectName: project6404 }, { terminalSrc: () => null });
    results.push({ name: 'E14 Windows 병합 상단 ' + String(label) + '/' + work, got: box.querySelector('.sc-title-t, .sc-title')?.textContent, want });
    results.push({ name: 'E14 원본 label 불변 ' + String(label), got: raw.label, want: label });
    view.destroy(); box.remove();
  }

  const macRaw = { id: 'box-mac', label: 'box-mac', title: '맥 작업 제목', node: { id: macNode, name: '맥미니', platform: 'darwin', online: true },
    harness: 'codex', projectId: 1, owned: true, restorable: true, labelSource: null };
  const [macS] = SC.mergeSessions([macRaw], []);
  results.push({ name: 'Mac 병합 뒤 pane 보존', got: SC.sessWork({ ...macS }, '맥 프로젝트'), want: '맥 작업 제목' });

  await new Promise(resolve => setTimeout(resolve, 50));
  document.getElementById('out').textContent = JSON.stringify({ results, errors, n: results.length }) + 'ENDRESULT';
}
const html = `<!doctype html><meta charset="utf-8"><div id="toasts"></div><pre id="out">PENDING</pre>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, '<\\/script')}</script>
<script>(${scene.toString()})().catch(e => { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html, serve: true, prefix: 'session-header-', virtualTimeBudget: 8000 });
const output = readOut(dom);
assert.notEqual(output.text, null, 'Chrome이 실제로 결과를 내야 한다');
const result = JSON.parse(output.text);
assert.equal(result.fatal, undefined, result.fatal);
let failures = 0;
for (const c of result.results) {
  try { assert.equal(c.got, c.want); console.log('ok — ' + c.name); }
  catch { failures++; console.error(`FAIL — ${c.name}: expected ${JSON.stringify(c.want)}, actual ${JSON.stringify(c.got)}`); }
}
assert.deepEqual(result.errors, [], '페이지 예외가 없어야 한다');
assert.equal(failures, 0, '상단 이름 회귀');
assert.ok(result.results.length >= 50, '관측 행 수: ' + result.results.length);
console.log('session-header-name: ' + result.results.length + ' passed');
