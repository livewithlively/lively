// Execute the real launch function with IO dependencies injected. No network or live sessions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
const text = fs.readFileSync(new URL('../src/terminal/session-launch.ts', import.meta.url), 'utf8');
const source = ts.createSourceFile('session-launch.ts', text, ts.ScriptTarget.Latest, true);
const functions = ['launchSession', 'attachLaunchTask'];
const code = source.statements.filter(s => ts.isFunctionDeclaration(s) && functions.includes(s.name?.text))
  .map(s => s.getText(source).replace(/^export /, '')).join('\n');
const compiled = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

for (const nodeId of ['', 'mac']) {
  for (const kind of ['human', 'auxiliary']) {
    test(`creation ${nodeId || 'central'}/${kind}: only human work creates an initial home instance and task`, async () => {
      const calls = { instances: 0, tasks: 0, created: [], mirrored: [] };
      const session = { id: 'box-alice-12345678', label: 'deploy', harness: 'shell', flags: {} };
      const create = async (input) => { calls.created.push(input); return { ...session, label: input.label, harness: input.harness }; };
      const deps = {
        idOf: u => u.userId, isWorkSession: k => k === 'human',
        createSession: async (_u, input) => create(input),
        registerSessionInstance: async () => { calls.instances++; },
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
      const result = await launch({ userId: 'alice' }, input, { nodeId, invites: [] });
      assert.equal(calls.created.length, 1, 'real creation path must execute');
      assert.equal(calls.instances, kind === 'human' ? 1 : 0);
      assert.equal(calls.tasks, kind === 'human' ? 1 : 0);
      assert.equal(result.kind, kind);
      assert.deepEqual(result.creationOrigin, origin);
      if (nodeId) assert.deepEqual(calls.mirrored[0].creationOrigin, origin);
      // 기존 노드가 이름만 돌려줘도 첫 화면과 복원 기록에 임시 제목의 출처가 함께 남아야 한다.
      if (nodeId && kind === 'human') {
        const first = await launch({ userId: 'alice' }, { ...input, harness: 'codex', label: '', initialPrompt: '배포 확인.' }, { nodeId, invites: [] });
        for (const row of [calls.created[1], calls.mirrored[1], first]) {
          assert.equal(row.label, '배포 확인');
          assert.equal(row.labelSource, 'rule');
        }
      }
    });
  }
}
