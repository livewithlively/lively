// npm run build:web 후 실행
import test from 'node:test';
import assert from 'node:assert/strict';
import { choices, repoIdentity } from '../public/app/lib/repository-choice.js';

const github = { host: 'github.com', options: [{ id: 'person/api', hint: '비공개', default_branch: 'develop' }, { id: 'org/api' }] };
const connected = { enabled: false, me_connected: true, scope: {} };
test('개인과 조직은 둘 다 선택 가능하고 코드 선택만으로 수집하지 않는다', () => {
  const p = choices('github', github, connected, []);
  assert.equal(p.rows[0].url, 'https://github.com/person/api.git');
  assert.equal(p.rows[0].branch, 'develop');
  assert.equal(p.rows[1].name, 'org-api');
  assert.ok(p.rows.every(row => !row.code && !row.collect));
  p.rows[0].code = true;
  assert.equal(p.change(), null);
  p.rows[1].collect = true;
  assert.deepEqual(p.change(), { enabled: true, scope: { repos: 'org/api' } });
  p.saved();
  assert.equal(p.change(), null);
  p.rows[1].collect = false;
  assert.deepEqual(p.change(), { enabled: false });
});
test('전송 방식과 대소문자가 달라도 호스트와 전체 경로로 중복 등록 방지', () => {
  const p = choices('github', github, connected, [{ name: 'renamed', clone_url: 'git@GitHub.com:PERSON/api.git' }]);
  assert.ok(p.rows[0].registered);
  assert.equal(p.rows[0].name, 'renamed');
  assert.equal(p.rows[1].registered, false);
  assert.equal(repoIdentity('ssh://git@git.example.org:22/a/sub/api.git'), 'git.example.org/a/sub/api');
  assert.notEqual(repoIdentity('https://gitlab.com/a/sub/api.git'), repoIdentity('https://git.example.org/a/sub/api.git'));
});
test('기존 전체 범위를 손대지 않음, 전체 해제는 중지, 잘린 목록으로 전체 범위를 덮지 않음', () => {
  for (const truncated of [true, false]) {
    const p = choices('github', { ...github, truncated }, { ...connected, enabled: true }, []);
    assert.ok(p.rows.every(row => row.collect));
    assert.equal(p.change(), null);
    for (const r of p.rows) r.collect = false;
    assert.deepEqual(p.change(), truncated ? null : { enabled: false });
    if (!truncated) {
      p.saved();
      assert.equal(p.all, false);
      assert.equal(p.change(), null);
    }
  }
});
test('사내 깃랩 하위 그룹과 기존 선택을 보존한다', () => {
  const list = { host: 'git.example.org', options: [{ id: 'org/sub/lib' }, { id: 'org/sub/ui' }], transport: 'ssh' };
  const scope = { projects: 'https://git.example.org/org/sub/lib.git org/other', include_mrs: 'off' };
  const p = choices('gitlab', list, { ...connected, enabled: true, scope }, []);
  assert.equal(p.rows[0].url, 'git@git.example.org:org/sub/lib.git');
  assert.equal(p.change(), null);
  assert.ok(p.rows[0].collect);
  p.rows[0].collect = false;
  p.rows[1].collect = true;
  assert.deepEqual(p.change(), { enabled: true, scope: { projects: 'org/sub/ui org/other' } });
});
