// Execute the real launch function with IO dependencies injected. No network or live sessions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { tsImport } from 'tsx/esm/api';
const { supportsSessionIsolation, sessionIsolationReason } =
  await tsImport('../src/agent-runtime/session-asset-plan.ts', import.meta.url);
const { permits } = await tsImport('../src/auth/permissions.ts', import.meta.url);
const text = fs.readFileSync(new URL('../src/terminal/session-launch.ts', import.meta.url), 'utf8');
const source = ts.createSourceFile('session-launch.ts', text, ts.ScriptTarget.Latest, true);
const functions = ['launchSession', 'attachLaunchTask'];
const code = source.statements.filter(s => ts.isFunctionDeclaration(s) && functions.includes(s.name?.text))
  .map(s => s.getText(source).replace(/^export /, '')).concat(instanceFunctions(),
    guards('../v6/session-task-access', ['mayWriteSessionTasks', 'assertLaunchTasks', 'requireTaskWrite']),
    guards('initial-agent', ['checkAgentSession']), guards('opening', ['checkOpening', 'needsOpening'])).join('\n');

// 담당 · 세션 도구 검사는 실제 서버 함수를 거친다. 계정·DB와 실행기 호출만 모의 처리한다.
function guards(file, names) {
  const path = '../src/terminal/' + file + '.ts';
  const module = ts.createSourceFile(path, fs.readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  const fns = module.statements.filter(s => ts.isFunctionDeclaration(s) && names.includes(s.name?.text));
  assert.equal(fns.length, names.length);
  return fns.map(s => s.getText(module).replace(/^export /, ''));
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function instanceFunctions() {
  const names = new Set(['registerSessionInstance', 'reviveSessionInstance']);
  return source.statements.filter(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => names.has(d.name.getText(source))))
    .map(s => s.getText(source).replace(/^export /, ''));
}
const compiled = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

for (const nodeId of ['', 'mac']) {
  for (const kind of ['human', 'auxiliary']) {
    test(`creation ${nodeId || 'central'}/${kind}: only human work creates an initial home instance and task`, async () => {
      const calls = { instances: 0, tasks: 0, created: [], mirrored: [], opened: [] };
      const session = { id: 'box-alice-12345678', label: 'deploy', harness: 'shell', flags: {} };
      const create = async (input) => { calls.created.push(input); return { ...session, label: input.label, harness: input.harness }; };
      const deps = {
        HttpError, supportsSessionIsolation, sessionIsolationReason, permits,
        openConversationSession: async (input, member, node, start) => {
          calls.opened.push({ member, node, agent: input.agentKey, assets: input.sessionAssets, prior: calls.created.length });
          return start();
        },
        idOf: u => u.userId, isWorkSession: k => k === 'human',
        createSession: async (_u, input) => create(input),
        createAppInstance: async () => { calls.instances++; },
        recordSessionTenant: async () => {}, rememberUsedModel: async () => {},
        withChatFields: s => s, requireCreatableNode: async () => {},
        getNode: async () => null, nodeHostProfile: () => false,
        prepareRemoteAppSession: async i => i,
        nodeProjectCreatePlan: input => ({ createInput: input.initialPrompt
          ? { ...input, label: '배포 확인', labelSource: 'rule' } : input }), nodeSupports: () => true,
        withPreissuedIdentity: async (_u, i, next) => next(i),
        relayNodeOp: async (_node, _op, { input }) => create(input),
        bindNodeSessionProjectOrKill: async () => {},
        mirrorNodeSession: async (_s, _node, input) => calls.mirrored.push(input),
        ensureSessionTask: async () => { calls.tasks++; return { created: false }; },
        logger: { warn() {}, info() {} },
      };
      const launch = new Function(...Object.keys(deps), compiled + '\nreturn launchSession;')(...Object.values(deps));
      const origin = kind === 'auxiliary' ? { actor: 'agent', purpose: 'auxiliary', parentSession: null } : undefined;
      const input = { kind, creationOrigin: origin, projectId: 6408, harness: 'shell', label: 'deploy' };
      const result = await launch({ userId: 'alice', scopes: ['memory'] }, input, { nodeId, invites: [] });
      assert.equal(calls.created.length, 1, 'real creation path must execute');
      assert.equal(calls.instances, kind === 'human' ? 1 : 0);
      assert.equal(calls.tasks, kind === 'human' ? 1 : 0);
      assert.equal(result.kind, kind);
      assert.deepEqual(result.creationOrigin, origin);
      if (nodeId) assert.deepEqual(calls.mirrored[0].creationOrigin, origin);
      const withAgent = { ...input, harness: 'codex', agentKey: 'writer', sessionAssets: { hooks: [], apps: ['bulletin'] } };
      const run = next => launch({ userId: 'alice', scopes: ['memory'] }, next, { nodeId, invites: [] });
      await assert.rejects(() => run({ ...withAgent, harness: 'shell' }), { status: 400 });
      if (kind === 'human') {
        await assert.rejects(() => run({ ...withAgent, agentKey: undefined, harness: 'grok' }),
          { status: 400, message: sessionIsolationReason });
      }
      await assert.rejects(() => run({ ...withAgent, agentKey: undefined, resume: 'existing' }), { status: 400 });
      if (kind === 'auxiliary') await assert.rejects(() => run(withAgent), { status: 400 });
      assert.equal(calls.created.length, 1, 'invalid selections cannot start a session');
      // 기존 노드가 이름만 돌려줘도 첫 화면과 복원 기록에 임시 제목의 출처가 함께 남아야 한다.
      if (nodeId && kind === 'human') {
        const first = await launch({ userId: 'alice', scopes: ['memory'] }, { ...input, harness: 'codex', label: '', initialPrompt: '배포 확인.' }, { nodeId, invites: [] });
        for (const row of [calls.created[1], calls.mirrored[1], first]) {
          assert.equal(row.label, '배포 확인');
          assert.equal(row.labelSource, 'rule');
        }
      }
      if (kind === 'human') {
        const prior = calls.created.length;
        await run(withAgent);
        assert.deepEqual(calls.opened.at(-1), {
          member: 'alice', node: nodeId || null, agent: 'writer', assets: withAgent.sessionAssets, prior,
        }, 'agent and assets are applied before the first launch');
        assert.equal(calls.created.length, prior + 1);
        assert.equal(calls.instances, prior + 1);
        assert.equal(calls.tasks, prior + 1);
        for (const mode of [{ readOnly: true }, { incognito: true }]) {
          await run({ ...input, ...mode });
          assert.equal(calls.tasks, prior + 1, '내용을 쓰지 않는 세션은 이름이 있어도 과업을 만들지 않는다');
          const count = calls.created.length;
          await assert.rejects(() => run({ ...input, ...mode, taskId: 42 }), { status: 403 });
          assert.equal(calls.created.length, count, '명시한 과업을 연결할 수 없으면 세션 시작 전에 거절한다');
        }
        const limited = next => launch({ userId: 'alice', scopes: [] }, next, { nodeId, invites: [] });
        await limited(input);
        assert.equal(calls.tasks, prior + 1, '내용 권한이 없으면 자동 생성하지 않는다');
        const count = calls.created.length;
        await assert.rejects(() => limited({ ...input, taskIds: [3, 4] }), { status: 403 });
        assert.equal(calls.created.length, count);
      }
    });
  }
}

for (const kind of ['auxiliary', 'human', null]) {
  for (const state of ['none', 'closed', 'active', 'dismissed']) {
    test('restore ' + kind + '/' + state + ': creates a home row only for ordinary sessions without one', async () => {
      let instances = 0;
      const revive = new Function('sessionInstanceStatus', 'createAppInstance', compiled + '\nreturn reviveSessionInstance;')(
        async () => state, async () => { instances++; },
      );
      await revive('box-alice-12345678', 'alice', { kind });
      assert.equal(instances, kind !== 'auxiliary' && ['none', 'closed'].includes(state) ? 1 : 0);
    });
  }
}

// /restore의 실제 생성·소속 기록 구간을 실행한다. 서로 다른 번호와 반환값을 사용해
// 원본이나 다른 노드가 돌려준 번호를 정리하는 실수도 검출한다.
const routes = fs.readFileSync(new URL('../src/terminal/routes.ts', import.meta.url), 'utf8');
const restoreAt = routes.indexOf('app.post("/api/ui/terminal/sessions/:id/restore"');
function restorePart(start, stop) {
  const i = routes.indexOf(start, restoreAt), j = routes.indexOf(stop, i);
  assert.ok(restoreAt >= 0 && i > restoreAt && j > i, '복원 구간을 찾지 못했다');
  return routes.slice(i, j)
    .replace('await import("../agent-runtime/session-assets.js")', 'assets')
    .replace('await import("../apps/session-apps.js")', 'apps')
    .replace('await import("../v6/record/session-agent.js")', 'agents')
    .replace('await import("../agent-runtime/session-asset-access.js")', 'stored');
}
const restoreSteps = {
  node: restorePart('const remoteInput = await prepareRemoteAppSession(input, owner)', 'await mirrorNodeSession({ ...session, invites }'),
  box: restorePart('const sameId = await sameIdRestoreOn(goneVerdict)', 'const inRow = mappedId'),
};
const tenantFn = source.statements.find(s => ts.isVariableStatement(s) &&
  s.declarationList.declarations.some(d => d.name.getText(source) === 'recordSessionTenant'));
const restoreHelpers = [tenantFn.getText(source).replace(/^export /, ''),
  ...guards('../node/provision-remote', ['bindNodeSessionProjectOrKill']),
  ...guards('../sessions/gateway-capabilities', ['stageSessionCarry'])].join('\n');
for (const [host, body] of Object.entries(restoreSteps)) {
  const js = ts.transpileModule(restoreHelpers + '\nasync function restore() {\n' + body + '\n}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  test(`복원 직후 ${host} 소속 기록 실패 시 종료 확인과 이번 승계만 연결한다`, async () => {
    const original = 'box-m-11111111', next = 'box-m-22222222', member = 'm';
    for (const failure of host === 'node' ? ['tenant', 'project', 'none'] : ['tenant', 'reuse', 'none']) {
      // 고른 것이 없는 대화는 노드에 범위를 보내지 않는다. 그때도 승계와 되돌리기는 같다.
      for (const scope of host === 'node' ? [{ runId: 'run' }, undefined] : [undefined])
      for (const reply of failure === 'none' ? ['ok'] : host === 'node' ? ['ok', 'timeout', 'negative'] : ['ok', 'timeout']) {
        const calls = [], same = failure === 'reuse', target = same ? original : next;
        const kill = async sid => {
          calls.push(['kill', sid]);
          if (reply === 'timeout') throw Error('no confirmation');
          return { ok: reply === 'ok' };
        };
        const pickup = async (from, to, undo) => {
          calls.push(['carry', from, to]);
          undo.push(async () => { calls.push(['rollback', to]); });
          return 1;
        };
        const input = { projectId: 6933, harness: 'claude' };
        const deps = {
          HttpError, id: original, owner: member, input, nodeId: 'node', invites: [], hostProfile: false,
          home: {}, st: {}, projRef: {}, modelPlan: {}, boxPlan: {}, mappedId: null, goneVerdict: true,
          history: { hideOriginals: host === 'node' },
          stored: { getStored: async sid => { assert.equal(sid, next); return { agentKey: 'reviewer' }; } },
          agents: {
            carrySessionAgents: async (from, to, undo) => {
              calls.push(['agent', from, to]);
              undo.push(async () => { calls.push(['rollback-agent', to]); });
              return 1;
            },
            keepsSessionSelection: async (sid, uid, agent) => {
              assert.equal(sid, next); assert.equal(uid, member); return agent === 'reviewer';
            },
          },
          logger: { error() {}, warn() {} }, currentTenant: () => ({ id: 'w' }), PRIMARY_TENANT_ID: 'primary',
          setSessionWorkspace: async sid => {
            calls.push(['tenant', sid]);
            if (failure === 'tenant' || same) throw Error('tenant failed');
          },
          setExecutionSessionProject: async ({ id }) => {
            calls.push(['project', id]);
            return failure === 'project' ? null : { desired_revision: 1 };
          },
          markExecutionSessionApplied: async () => {}, revokeSessionHookToken: async () => {},
          nodeSupports: () => true, lendLogins: async () => {}, registerSessionInstance: async () => {},
          prepareRemoteAppSession: async i => i, apps: { carrySessionApps: pickup },
          assets: { resumeSessionAssets: async () => scope, endSessionAssets: async (sid, run) => { calls.push(['end', sid, run]); } },
          withPreissuedIdentity: async (_user, i, open) => open({ ...i, preissued: { id: next } }, async () => { calls.push(['revoke', next]); }),
          relayNodeOp: async (_node, op, args) => op === 'create' ? { id: next } : kill(args.id),
          nodeRpc: async (_node, op, args) => { assert.equal(op, 'kill'); return kill(args.id); },
          sameIdRestoreOn: async () => same, normalizeSessionKind: () => 'human', carriedSourceOf: () => 'human',
          createSession: async (_user, i, ready) => {
            if (i.carryAppsFrom) {
              const undo = [];
              await pickup(i.carryAppsFrom, target, undo);
              ready?.(undo[0]);
            }
            return { id: target };
          },
          killSession: async (_user, sid) => { await kill(sid); },
        };
        const run = new Function(...Object.keys(deps), js + '\nreturn restore;')(...Object.values(deps));
        if (failure === 'none') await run();
        else await assert.rejects(run(), { status: failure === 'project' ? 503 : 500 });
        const expected = same ? [] : [['carry', original, target]];
        if (host === 'node') expected.push(['agent', original, target]);
        expected.push(['tenant', target]);
        if (host === 'node' && (failure === 'project' || failure === 'none')) expected.push(['project', target]);
        if (failure !== 'none') {
          expected.push(['kill', target]);
          if (host === 'node' && failure === 'tenant' && reply === 'ok') expected.push(['revoke', target]);
          if (!same && reply === 'ok') {
            if (host === 'node') expected.push(['end', target, 'session:' + target]);
            expected.push(['rollback', target]);
            if (host === 'node') expected.push(['rollback-agent', target]);
          }
          if (host === 'node' && failure === 'project') {
            expected.push(['revoke', target]);
          }
        }
        assert.deepEqual(calls, expected, `${host}/${failure}/${reply}/${scope ? '범위 있음' : '범위 없음'}`);
      }
    }
  });
}
