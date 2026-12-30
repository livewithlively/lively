// #7059. 셸의 정기 새로고침과 복원 직후 조회, 원본별 부분 실패, 지난 응답의 순서를 재현한다.
import assert from 'node:assert/strict';
import { loadAppModule } from './app-ui-load.mjs';

const { createTrashSources } = await loadAppModule('apps/builtin/trash/ui/sources.ts', {
  '@lively/shell': "export const NO_PROJECT_NAME = '프로젝트 없음';",
});
let now = 1, scenario = 'partial', complete;
const requests = [], badges = [], paints = [];
const entries = [
  { entity: 'knowledge', key: 'one', label: '업무 안내', at: '2026-01-01' },
  { entity: 'knowledge', key: 'two', label: '지난 안내', at: '2026-01-02', locked: true },
  { entity: 'source', key: '3', label: '자료', at: '2026-01-01' },
  { entity: 'project', key: '4', label: '기존 프로젝트', at: '2026-01-01' },
  { entity: 'category', key: 'one', label: '분류', at: '2026-01-01' },
];
const rows = createTrashSources(async (url, opts) => {
  const path = new URL(url,'https://trash.test');
  const name = path.searchParams.get('entity') || 'file';
  requests.push([name,path.searchParams.get('limit'),opts.cache]);
  if (scenario === 'delayed' && name === 'knowledge') return new Promise(done => { complete = done; });
  if (scenario === 'partial') {
    if (name === 'knowledge') throw {status:403};
    if (name === 'project') throw {status:401};
    if (name === 'file') return {};
  }
  if (name === 'file') return { entries: [{ id:5, title:'안내.txt', path:'guide.txt', project_id:73, at:'2026-01-01' }] };
  // 이전 서버가 필터를 모르는 경우 한 응답에 모든 종류가 섞여 있다.
  return { entries };
}, badge => badges.push(badge), () => now);

await rows.ensure(() => paints.push('처음'));
assert.deepEqual(requests, [['knowledge','500','no-store'],['source','500','no-store'],['project','500','no-store'],['category','500','no-store'],['file',null,'no-store']]);
assert.deepEqual(rows.extras.deleted.map(x=>x.key), ['3','one']);
assert.equal(rows.failure('know'), '지식 목록을 볼 권한이 없습니다.');
assert.equal(rows.failure('proj'), '예전 프로젝트 목록을 보려면 다시 로그인하세요.');
assert.equal(rows.failure('src'), '파일 자료 목록을 불러오지 못했습니다.');
assert.equal(rows.incomplete('sess'), false);
assert.deepEqual(badges, []);
now += 60_000;
await rows.ensure(() => paints.push('이전 목록 사용'));
assert.equal(requests.length, 5);
now++;
scenario = 'ok';
await rows.ensure(() => paints.push('갱신'));
assert.deepEqual(badges, [{knowledge:1,project:1,source:1,files:1,category:1}]);
assert.equal(rows.incomplete('src'), false);
assert.equal(rows.extras.deleted.length, 5);
assert.equal(rows.extras.files.length, 1);
const before = rows.previews;
before.set('knowledge:one', {title:'이전 제목',body_md:'이전 본문',truncated:false});
rows.invalidate();
scenario = 'partial';
await rows.ensure(() => paints.push('권한 변경'));
assert.equal(rows.previews.size, 0);
before.set('knowledge:one', null);
assert.equal(rows.previews.has('knowledge:one'), false);
assert.equal(badges.length, 1);

rows.invalidate();
scenario = 'delayed';
const started = rows.ensure(() => paints.push('떠난 화면'));
assert.equal(rows.loading, true);
await rows.ensure(() => paints.push('마지막 화면'));
assert.equal(requests.length, 20);
rows.invalidate();
complete({ entries });
await started;
assert.deepEqual(paints,['처음','갱신','권한 변경','마지막 화면']);
assert.equal(badges.length, 1);
assert.ok(rows.incomplete('know'));
scenario = 'ok';
await rows.ensure(() => paints.push('복원 후 새로고침'));
assert.equal(requests.length, 25);
assert.equal(rows.failure('know'), '');
assert.equal(badges.length, 2);
console.log('원본별 휴지통 목록·권한·배지·복원 뒤 갱신 검증 통과');
