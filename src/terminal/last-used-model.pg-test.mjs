// #6336 실제 PG: 하네스 동시 저장·개인화 patch/옛 전체 교체·회원 분리. CI PG 샤드에서 실행.
import assert from 'node:assert/strict';
const { itemsPool } = await import('../../dist/db/client.js');
const { saveLastUsedModel, getLastUsedModels } = await import('../../dist/terminal/last-used-model.js');
const { patchShellPrefs, setShellPrefs, getShellPrefs } = await import('../../dist/v6/shell-pref-store.js');
const A = '__lastmodel_pg_a__', B = '__lastmodel_pg_b__';
const codex = { '--model': 'gpt-6.2-sol', '--effort': 'ultra' };
const claude = { '--model': 'sonnet', '--effort': 'low' };
const cleanup = () => itemsPool.query('DELETE FROM member_shell_pref WHERE member_id = ANY($1::text[])', [[A, B]]);
try {
  await cleanup();
  assert.deepEqual(await getLastUsedModels(A), {});
  await Promise.all([
    saveLastUsedModel(A, 'codex', codex), saveLastUsedModel(A, 'claude', claude),
    patchShellPrefs(A, { lively_v2_side_group: 'proj' }),
    saveLastUsedModel(B, 'codex', { '--model': 'gpt-6-sol', '--effort': 'medium' }),
  ]);
  assert.deepEqual(await getLastUsedModels(A), { codex, claude });
  assert.equal((await getLastUsedModels(B)).codex['--model'], 'gpt-6-sol');
  assert.equal((await getShellPrefs(A)).prefs.lively_v2_side_group, 'proj');
  assert.deepEqual(Object.keys((await getShellPrefs(A)).prefs), ['lively_v2_side_group']);
  assert.equal(await setShellPrefs(A, {}), null, '구버전 전체 교체는 실제 사용 기억을 지우지 못한다');
  await patchShellPrefs(A, { '~last-used-models': { codex: {} }, lively_v2_side_group: 'other' });
  assert.deepEqual(await getLastUsedModels(A), { codex, claude }, '선택/클라이언트 설정은 실제 사용값을 덮지 못한다');
  await saveLastUsedModel(A, 'codex', codex, 2000000000000);
  await saveLastUsedModel(A, 'codex', { '--model': 'stale', '--effort': 'low' }, 1000000000000);
  assert.deepEqual((await getLastUsedModels(A)).codex, codex, '늦게 도착한 옛 사용 이벤트는 더 최근 값을 덮지 못한다');
  await saveLastUsedModel(A, 'codex', { '--model': '', '--effort': '' }, 2000000000001);
  assert.deepEqual((await getLastUsedModels(A)).codex, { '--model': '', '--effort': '' });
  console.log('ok #6336 PG: 동시 저장·하네스/회원 분리·다른 설정 보존·전용칸 보호·빈 값');
} finally { await cleanup(); await itemsPool.end(); }
