import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  addPending,
  linkDir,
  noteSingleSession,
  prepareWorkspace,
  rememberWorkspace,
  saveWorkspaceLinks,
  workspaceRoute,
  writeScopeFile,
} from './record-scope.mjs';

const account = 'routing-test';
const a = {
  id: 'a'.repeat(24), name: '개인', gateway: 'https://alpha.test',
  original: true, active: true,
};
const b = {
  id: 'b'.repeat(24), name: '팀', gateway: 'https://beta.test',
  original: false, active: true,
};

function setup(t, { links = [a, b], missingScope } = {}) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'workspace-route-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const root = join(home, '.lively');
  const shared = join(home, 'shared');
  const nested = join(shared, 'project');
  const deep = join(nested, 'src');
  const onlyA = join(home, 'only-a');
  const onlyB = join(home, 'only-b');
  const outside = join(home, 'outside');
  for (const path of [root, deep, onlyA, onlyB, outside]) {
    mkdirSync(path, { recursive: true });
  }

  saveWorkspaceLinks(root, account, links);
  for (const link of links) {
    const lively = link.original ? root : linkDir(root, link.id);
    mkdirSync(lively, { recursive: true });
    writeFileSync(join(lively, 'gateway-url'), link.gateway);
    writeFileSync(join(lively, 'token'), 'dummy');
    if (link.id !== missingScope) {
      writeScopeFile(lively, {
        scope: 'work_folders',
        work_roots: [shared, link.id === a.id ? onlyA : onlyB],
      });
    }
  }

  function route(sid, options = {}) {
    return workspaceRoute({ root, dir: shared, sid, env: {}, start: true, ...options });
  }
  return { root, shared, nested, deep, onlyA, onlyB, outside, route };
}

function assertTarget(result, expected) {
  assert.equal(result.inScope, true);
  assert.equal(result.link?.id, expected.id);
  assert.equal(result.link?.name, expected.name);
}

function assertChoices(result, expected) {
  assert.equal(result.inScope, false);
  assert.deepEqual(result.choices.map(link => link.id).sort(), expected.map(link => link.id).sort());
}

test('두 곳 모두 허용되면 기존 연결을 기본값으로 쓰지 않고 선택을 기다린다', t => {
  const { route } = setup(t);
  assertChoices(route('undecided'), [a, b]);
  assert.equal(route('undecided', { start: false }).inScope, false);
});

test('허용된 연결이 하나면 그곳을 선택하고 허용된 연결이 없으면 꺼진다', t => {
  const { route, onlyA, onlyB, outside } = setup(t);
  assertTarget(route('one-a', { dir: onlyA }), a);
  assertTarget(route('one-b', { dir: onlyB }), b);
  assert.equal(route('none', { dir: outside }).inScope, false);
});

test('작업 범위 설정이 없는 연결은 직접 지정해도 켜지지 않는다', t => {
  const { route, onlyB } = setup(t, { missingScope: b.id });
  assert.equal(route('missing', { dir: onlyB }).inScope, false);
  assert.equal(route('missing-explicit', { dir: onlyB, requested: b.id }).inScope, false);
});

test('가장 가까운 상위 폴더의 선택을 따르고 기억을 지우면 그 위의 선택을 따른다', t => {
  const { root, shared, nested, deep, route } = setup(t);
  rememberWorkspace(root, shared, a.id);
  rememberWorkspace(root, nested, b.id);
  assertTarget(route('nearest', { dir: deep }), b);
  assertTarget(route('parent', { dir: shared }), a);
  rememberWorkspace(root, nested, null);
  assertTarget(route('inherited', { dir: deep }), a);
  rememberWorkspace(root, shared, null);
  assertChoices(route('forgotten', { dir: deep }), [a, b]);
});

for (const [kind, requested] of [['이름', b.name], ['슬러그', 'beta'], ['식별자', b.id]]) {
  test(`직접 지정한 ${kind}이(가) 폴더에 기억한 선택보다 우선한다`, t => {
    const { root, shared, route } = setup(t);
    rememberWorkspace(root, shared, a.id);
    assertTarget(route('explicit', { requested }), b);
    assertTarget(route('next'), a);
  });
}

test('이름이 같으면 선택을 요청하고 식별자로는 구분한다', t => {
  const sameName = { ...b, name: a.name };
  const { route } = setup(t, { links: [a, sameName] });
  assertChoices(route('ambiguous', { requested: a.name }), [a, sameName]);
  assertTarget(route('by-id', { requested: sameName.id }), sameName);
});

test('직접 지정하거나 기억한 대상이 허용 범위 밖이면 다른 연결로 대체하지 않는다', t => {
  const { root, onlyA, route } = setup(t);
  assertTarget(route('allowed', { dir: onlyA }), a);
  assert.equal(route('explicit', { dir: onlyA, requested: b.id }).inScope, false);
  rememberWorkspace(root, onlyA, b.id);
  assert.equal(route('remembered', { dir: onlyA }).inScope, false);
});

test('같은 폴더에서 시작한 두 세션은 폴더 선택이 바뀌어도 각자의 연결을 유지한다', t => {
  const { root, shared, route } = setup(t);
  rememberWorkspace(root, shared, a.id);
  assertTarget(route('first'), a);
  assertTarget(route('second', { requested: b.id }), b);
  rememberWorkspace(root, shared, b.id);
  assertTarget(route('first', { start: false }), a);
  assertTarget(route('third'), b);
  rememberWorkspace(root, shared, a.id);
  assertTarget(route('second', { start: false }), b);
  assertTarget(route('first', { start: false }), a);
});

test('유일한 후보로 시작한 세션을 다른 폴더에서 재개해도 그 폴더의 선택으로 바뀌지 않는다', t => {
  const { root, onlyB, shared, deep, route } = setup(t);
  rememberWorkspace(root, shared, a.id);
  assertTarget(route('moving', { dir: onlyB }), b);
  assertTarget(route('new', { dir: deep }), a);
  assertTarget(route('moving', { dir: deep, start: false }), b);
});

test('폴더에 기억한 연결이 사라지면 남은 한 곳을 자동 선택하지 않는다', t => {
  const { root, shared, route } = setup(t);
  rememberWorkspace(root, shared, b.id);
  assertTarget(route('before'), b);
  saveWorkspaceLinks(root, account, [a]);
  assert.equal(route('after').inScope, false);
  rememberWorkspace(root, shared, null);
  assertTarget(route('after-forget'), a);
});

test('세션의 연결이 사라지면 새 세션만 남은 연결을 사용할 수 있다', t => {
  const { root, route } = setup(t);
  assertTarget(route('existing', { requested: b.id }), b);
  saveWorkspaceLinks(root, account, [a]);
  assertTarget(route('fresh'), a);
  assert.equal(route('existing', { start: false }).inScope, false);
});

test('웹 세션은 로컬 폴더 선택과 무관하게 시작한 연결에 고정된다', t => {
  const { root, shared, deep, route } = setup(t);
  const env = {
    LIVELY_SESSION_ID: 'web-id',
    LIVELY_GATEWAY_URL: b.gateway,
    LIVELY_LINK_KEY: b.id,
  };
  rememberWorkspace(root, shared, a.id);
  assertTarget(route('web-id', { env }), b);
  assertTarget(route('local'), a);
  assertTarget(route('web-id', { dir: deep, env, start: false }), b);
});

test('허용을 취소한 뒤 원래 폴더의 세션을 재개해도 다른 곳에서 기록하지 않는다', t => {
  const { root, shared, route } = setup(t);
  assertTarget(route('revoked', { requested: b.id }), b);
  writeScopeFile(linkDir(root, b.id), { scope: 'work_folders', work_roots: [] });
  assert.equal(route('revoked', { start: false }).inScope, false);
  assertTarget(route('after-revoke', { dir: shared }), a);
});

test('한 곳을 쓰던 때 확인한 세션은 다른 곳을 연결한 뒤에도 그대로 이어진다', t => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'workspace-existing-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.lively');
  noteSingleSession(root, 'old-session', home, a.gateway);
  saveWorkspaceLinks(root, account, [a, b]);
  writeFileSync(join(root, 'gateway-url'), a.gateway);
  writeFileSync(join(root, 'token'), 'dummy');
  writeScopeFile(root, { scope: 'work_folders', work_roots: [home] });
  rememberWorkspace(root, home, b.id);
  assertTarget(workspaceRoute({ root, dir: home, sid: 'old-session', env: {} }), a);
  assert.equal(workspaceRoute({ root, dir: home, sid: 'unknown-old', env: {} }).inScope, false);
});

test('이전 계정에서 기억한 폴더는 새 계정으로 넘어가지 않는다', t => {
  const { root, shared, route } = setup(t);
  rememberWorkspace(root, shared, b.id);
  saveWorkspaceLinks(root, 'another', [a]);
  assertTarget(route('new-account'), a);
});

test('전용 프로젝트에서 실행한 세션은 재개할 수 있고 다른 폴더는 허용하지 않는다', t => {
  const { root, route, outside } = setup(t);
  const dir = join(linkDir(root, b.id), '..', 'lively', 'projects', '42');
  mkdirSync(dir, { recursive: true });
  const env = { LIVELY_RUN: '1', LIVELY_WORKSPACE: b.id, LIVELY_RUN_PROJECT: '42' };
  assertTarget(route('project', { dir, env }), b);
  assertTarget(route('project', { dir, input: { source: 'resume' } }), b);
  assert.equal(route('other', { dir: outside, env }).inScope, false);
});

test('허용 범위를 확인한 뒤에만 도구가 열린다', async t => {
  const { root, shared, route } = setup(t);
  const env = { LIVELY_WORKSPACE: b.id };
  let checked = false;
  const result = await prepareWorkspace({ root, dir: shared, env, sid: 'checking', start: true, send: async () => {
    checked = true;
    assert.equal(route('checking', { start: false, env }).inScope, false);
    return new Response(JSON.stringify({ preference: { scope: 'work_folders', work_roots: [shared], exclude_roots: [], off_roots: [] } }));
  } });
  assert.ok(checked);
  assertTarget(result, b);
  assertTarget(route('checking', { start: false, env }), b);
});

test('기존에 프로젝트로 확인한 세션만 단일 연결에서 이관한다', t => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'workspace-project-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.lively');
  noteSingleSession(root, 'confirmed', home, a.gateway, 'project');
  const dir = join(home, 'lively', 'projects', '42');
  mkdirSync(dir, { recursive: true });
  const env = { LIVELY_RUN: '1', LIVELY_RUN_PROJECT: '42' };
  noteSingleSession(root, 'run-42', dir, a.gateway, 'spawned', env);
  noteSingleSession(root, 'wrong-path', home, a.gateway, 'spawned', env);
  saveWorkspaceLinks(root, account, [a, b]);
  writeFileSync(join(root, 'gateway-url'), a.gateway);
  writeFileSync(join(root, 'token'), 'dummy');
  writeScopeFile(root, { scope: 'work_folders', work_roots: [] });
  assertTarget(workspaceRoute({ root, dir: home, sid: 'confirmed', env: {} }), a);
  assertTarget(workspaceRoute({ root, dir, sid: 'run-42', env: {} }), a);
  assert.equal(workspaceRoute({ root, dir: home, sid: 'wrong-path', env: {} }).inScope, false);
  assert.equal(workspaceRoute({ root, dir: home, sid: 'unknown', env: {}, start: true, input: { source: 'resume' } }).inScope, false);
});

test('한 곳으로 기억한 폴더도 권한 확인 중에는 미전송 설정을 보내지 않는다', async t => {
  const { root, shared } = setup(t);
  rememberWorkspace(root, shared, b.id);
  addPending(linkDir(root, b.id), { remove: [shared] });
  const methods = [];
  const result = await prepareWorkspace({ root, dir: shared, env: {}, sid: 'check-only', start: true, send: async (_, opts) => {
    methods.push(opts.method || 'GET');
    return new Response(JSON.stringify({ preference: { scope: 'work_folders', work_roots: [], exclude_roots: [], off_roots: [] } }));
  } });
  assert.equal(result.inScope, false);
  assert.deepEqual(methods, ['GET']);
});
