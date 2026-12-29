import assert from 'node:assert/strict';
import { sessionLivelyMode, unassignedSessionCopy } from '../public/app/lib/session-project-copy.js';

const cases = [
  [{ livelyMode: 'readonly' }, '읽기 전용 세션', '읽기 전용 세션이라 할당된 프로젝트가 없습니다.'],
  [{ livelyMode: 'incognito' }, '인코그니토 세션', '인코그니토 세션이라 프로젝트를 연결하지 않았습니다.'],
  [{ livelyMode: 'normal' }, '프로젝트 없는 세션', '아직 어느 프로젝트에도 연결되지 않았습니다.'],
  [{}, '프로젝트 없는 세션', '아직 어느 프로젝트에도 연결되지 않았습니다.'],
];

for (const [raw, title, detail] of cases) {
  assert.deepEqual(unassignedSessionCopy(sessionLivelyMode(raw)), { title, detail });
}

console.log('프로젝트 없는 세션 문구: 4 passed');
