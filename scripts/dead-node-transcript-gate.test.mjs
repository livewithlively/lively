import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync('src/terminal/chat-routes.ts', 'utf8');
const gateSource = source.slice(source.indexOf('async function gateRead('), source.indexOf('/** (#5598)'));
function gate({ live = null, attach = false, allowed = true, stored = { node_id: 'pc' }, local = false, verdict = { ok: false, code: 4410, reason: 'session-gone' } } = {}) {
  class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
  const dependencies = {
    userOf: () => ({}), idOf: () => 'owner', remoteNodeOfSession: async () => live,
    sessionGone: async () => true, nodeCanAttach: async () => verdict,
    canAttach: async () => attach, getSessionState: async () => stored,
    deadSessionReadable: async () => allowed, isSelfNode: () => local,
    isSessionHostNode: () => local, HttpError,
  };
  const js = ts.transpile(gateSource, { target: ts.ScriptTarget.ES2022 });
  return Function(...Object.keys(dependencies), `${js};return gateRead;`)(...Object.values(dependencies));
}

test('stopped PC session keeps its stored PC coordinate for transcript reads', async () => {
  assert.equal(await gate()('box-stopped', {}, true), 'pc');
});
test('stored owner access is not mistaken for a live local session', async () => {
  assert.equal(await gate({ attach: true })('box-stopped', {}, true), 'pc');
});
test('gone snapshot falls back to the authorized stored session', async () => {
  assert.equal(await gate({ live: 'pc' })('box-stopped', {}, true), 'pc');
});
test('stored PC transcript does not bypass session visibility', async () => {
  await assert.rejects(gate({ allowed: false })('box-stopped', {}, true), { status: 403 });
});
test('live snapshot denial stays denied even when stored metadata exists', async () => {
  await assert.rejects(gate({ live: 'pc', verdict: { ok: false, code: 4403, reason: 'no-access' } })('box', {}, true), { status: 403 });
});
test('local/host coordinates and outbox reads retain the local gate', async () => {
  assert.equal(await gate({ local: true })('box', {}, true), null);
  assert.equal(await gate()('box', {}, false), null);
});
test('missing stored session stays denied', async () => {
  await assert.rejects(gate({ stored: null })('box', {}, true), { status: 403 });
});
