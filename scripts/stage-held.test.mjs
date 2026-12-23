// 증류를 맡은 에이전트가 멈춰 있을 때 현황이 하는 말(#6744) — 켜진 업무가 0개로 세어지지만 «기본 기준 하나로 본다» 도 «꺼짐» 도 아니다.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadAppModule } from './app-ui-load.mjs';

globalThis.location = { pathname: '/ui/', search: '', hash: '', host: 'x', href: 'http://x/ui/' };
globalThis.fetch = async () => ({ ok: false });
const { stageHealthDetails } = await loadAppModule('web/context-pipeline.ts');
const job = { enabled: true, any_enabled: true, interval_sec: 1800, last_run_at: new Date().toISOString(), last_status: 'ok' };
const says = (held, over = job) => stageHealthDetails({ stages: { distill: { ...held, configured: 2, enabled: 0, backlog: 3, job: over,
  knowledge: { ...held, configured: 1, enabled: 0, backlog: 4, uncovered: 0, job: over } } } }).distill;

test('멈춰 있으면 기다린다고 말하고, 아니면 전과 같은 말을 한다', () => {
  const paused = says({ held: true }), before = says({});
  assert.equal(paused.level, 'off');
  assert.match(paused.line, /에이전트가 멈춰 있어 자료가 기다립니다/);
  assert.match(paused.line, /미분류 지식 4건이 기다립니다/);
  assert.doesNotMatch(paused.line, /기본 기준/);
  assert.match(before.line, /기본 기준/);
  assert.doesNotMatch(before.line, /에이전트/);
});
test('자동 실행을 꺼 두었으면 그 말이 먼저다', () => {
  assert.match(says({ held: true }, { ...job, enabled: false, any_enabled: false }).line, /꺼져 있습니다/);
});
