// 알림 글 다듬기(#6919) — web/lib/toast-text.ts. 제목과 본문 나누기 · 종류 · 떠 있는 시간 · 조사 · 겹친 글.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const src = readFileSync(new URL('web/lib/toast-text.ts', root), 'utf8');
const out = await build({ entryPoints: [fileURLToPath(new URL('web/lib/toast-text.ts', root))], bundle: true, format: 'esm', write: false });
const T = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

test('단독 터미널의 사본이 정본과 같다', () => {
  const copy = readFileSync(new URL('web/standalone/toast-text.ts', root), 'utf8');
  assert.equal(copy.slice(copy.indexOf('\n') + 1), src);
});

test('첫 문장은 제목, 나머지는 본문이다', () => {
  assert.deepEqual(T.toastSplit('AI가 브라우저에서 도움을 요청했습니다. [완료]를 눌러 주세요.'), { title: 'AI가 브라우저에서 도움을 요청했습니다.', body: '[완료]를 눌러 주세요.' });
  assert.deepEqual(T.toastSplit('저장했습니다.'), { title: '저장했습니다.', body: '' });
  assert.equal(T.toastSplit('버전 1.2 파일을 report.pdf 이름으로 받았습니다. 폴더를 확인하세요.').title, '버전 1.2 파일을 report.pdf 이름으로 받았습니다.');   // 숫자 · 파일 이름의 점은 끝이 아니다
});

test('끝낸 일은 ok, 못 한 일은 error, 안내는 info 다', () => {
  const kinds = { '저장했습니다.': 'ok', '링크를 복사했어요.': 'ok', '저장하지 못했습니다.': 'error', '저장하지 못했어요.': 'error', '되돌릴 작업이 없습니다.': 'info', '연결이 끊겼습니다.': 'info', '파일을 고르세요.': 'info' };
  for (const [say, kind] of Object.entries(kinds)) assert.equal(T.toastKind(say), kind, say);
  assert.equal(T.toastKind('저장했습니다.', true), 'error');
});

test('이름 뒤의 조사를 받침에 맞춘다', () => {
  const says = { '「서울」을(를) 지웠습니다.': '「서울」을 지웠습니다.', '「회의」을(를) 지웠습니다.': '「회의」를 지웠습니다.', '맥북(으)로 바꿨습니다.': '맥북으로 바꿨습니다.', '서울(으)로 바꿨습니다.': '서울로 바꿨습니다.', '[완료] 를 누르세요.': '[완료]를 누르세요.', 'AI 가 답했습니다.': 'AI가 답했습니다.' };
  for (const [a, b] of Object.entries(says)) assert.equal(T.toastTidy(a), b);
});

test('영어 오류 · 오류 번호 · 겹친 글을 사람 말로 바꾼다', () => {
  assert.equal(T.toastTidy('저장하지 못했습니다. Failed to fetch'), '저장하지 못했습니다. ' + T.NET_DOWN_SAY);
  assert.equal(T.toastTidy('저장하지 못했습니다. 요청 실패 (500)'), '저장하지 못했습니다. 서버가 요청을 처리하지 못했습니다. 오류 번호는 500입니다.');
  assert.equal(T.toastTidy('저장하지 못했습니다. 저장하지 못했습니다. 이름이 겹칩니다.'), '저장하지 못했습니다. 이름이 겹칩니다.');
  assert.equal(T.toastTidy('저장했습니다'), '저장했습니다.');
  assert.equal(T.toastTidy('바꿨습니다..'), '바꿨습니다.');
});

test('긴 글은 읽을 시간만큼 떠 있고 12초를 넘지 않는다', () => {
  assert.equal(T.toastLife('저장했습니다.'), 4000);
  assert.equal(T.toastLife('저장하지 못했습니다.', { error: true }), 6000);
  assert.equal(T.toastLife('지웠습니다.', { action: true }), 8000);
  assert.equal(T.toastLife('가'.repeat(100)), 8500);
  assert.equal(T.toastLife('가'.repeat(900)), 12000);
  assert.equal(T.toastLife('저장했습니다.', { ms: 20000 }), 20000);   // 부르는 곳이 더 길게 정했으면 그대로
});
