// 자동화 화면이 말하는 예약 시각(web/lib/cron-words.ts)이 서버가 실제로 도는 때(src/scheduler)와 같은가(#6702).
//  둘은 따로 쓴 코드다. 어긋나면 화면이 오지 않을 시각을 약속한다. 그래서 같은 식을 양쪽에 넣어 맞춰 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAppModule } from './app-ui-load.mjs';

const web = await loadAppModule('web/lib/cron-words.ts');
const srv = await loadAppModule('src/scheduler/cron-expr.ts');
const due = await loadAppModule('src/scheduler/cron-due.ts');

const GOOD = ['0 9 * * *', '30 18 * * 1-5', '*/10 * * * *', '0 */3 * * *', '15 * * * *', '0 9 1 * *', '0 9 1 * 1', '0 0 24 12 *', '0,30 9-18 * * 1,3,5', '5/20 * * * *', '0 9 * * 0', '0 9 * * 7', '0 9 * * 6,7', '59 23 31 * *', '0 0 29 2 *', '0 9 */2 * *', '1-59/2 4 * * *', '* * * * *'];
const BAD = ['', '0 9 * *', '0 9 * * * *', '60 9 * * *', '0 24 * * *', '0 9 0 * *', '0 9 * 13 *', '0 9 * * 8', '@daily', '0 9 * * MON', '5-1 * * * *', '*/0 * * * *', 'a b c d e', '*-5 * * * *'];

test('C1 받는 식과 안 받는 식이 서버와 같다', () => {
  for (const e of [...GOOD, ...BAD]) assert.equal(!!web.parseCron(e), srv.isValidCron(e), JSON.stringify(e));
  //  하나만 일부러 다르다. 서버는 쉼표 뒤 빈칸을 0 으로 읽는다. 화면은 덜 적은 것으로 보고 저장하지 않는다.
  assert.equal(srv.isValidCron('1, * * * *'), true);
  assert.equal(web.parseCron('1, * * * *'), null);
});

test('C2 다음 실행 시각이 서버와 같다(시간대 · 서머타임 · 윤년 포함)', () => {
  const from = ['2026-12-24T06:12:30Z', '2026-12-31T14:59:59Z', '2027-02-28T23:30:00Z', '2027-03-14T06:30:00Z', '2027-11-07T05:30:00Z'];
  for (const tz of ['Asia/Seoul', 'UTC', 'America/New_York', 'Asia/Kolkata']) for (const f of from) for (const e of GOOD) {
    const a = web.nextCron(web.parseCron(e), new Date(f), tz), b = srv.nextCronTime(srv.parseCron(e), new Date(f), tz);
    assert.equal(a?.toISOString() ?? null, b?.toISOString() ?? null, `${e} · ${tz} · ${f}`);
  }
});

test('C3 식을 사람 말로 푼다', () => {
  const say = { '0 9 * * *': '매일 09:00', '30 18 * * 1-5': '평일 18:30', '0 9 * * 6,7': '주말 09:00', '0 9 * * 0,6': '주말 09:00', '0 9 * * 1,3': '매주 월, 수요일 09:00', '0 9 1 * *': '매월 1일 09:00',
    '0 0 24 12 *': '12월 24일 00:00', '15 * * * *': '매시 15분', '*/10 * * * *': '10분마다', '* * * * *': '1분마다', '0 */3 * * *': '3시간마다 0분', '0 9-18 * * 1-5': '평일 9시부터 18시까지 매시 0분', '0 9,18 * * *': '매일 09:00, 18:00' };
  for (const [e, w] of Object.entries(say)) assert.equal(web.cronWords(e), w, e);
  for (const e of GOOD) assert.ok(web.cronWords(e), e + ' 를 풀지 못했다');
  for (const e of BAD) assert.equal(web.cronWords(e), '', e);
});

test('C4 일과 요일을 둘 다 적으면 둘 다 말한다(서버는 어느 하나라도 맞는 날에 돈다)', () => {
  assert.equal(web.cronWords('0 9 1 * 1'), '매월 1일과 매주 월요일 09:00');
});

test('C5 간격을 사람 말로 푼다', () => {
  const say = [[86400, '하루에 한 번'], [172800, '2일마다'], [3600, '1시간마다'], [1800, '30분마다'], [90, '90초마다'], ['', ''], [0, ''], ['x', '']];
  for (const [n, w] of say) assert.equal(web.intervalWords(n), w, String(n));
});

test('N1 한 번도 안 돈 반복 예약은 곧 돈다. 식이 틀렸으면 돌지 않는다', () => {
  const now = new Date('2026-12-24T06:00:00Z'), tz = 'Asia/Seoul';
  assert.equal(web.nextRun({ cron: '0 9 * * *', interval: 0, once: false, last: null }, now, tz).soon, true);
  assert.equal(web.nextRun({ cron: '', interval: 3600, once: false, last: null }, now, tz).soon, true);
  assert.deepEqual(web.nextRun({ cron: '0 9 *', interval: 3600, once: false, last: null }, now, tz), { soon: false, done: false, at: null });
});

test('N2 «곧 돈다» 는 서버의 판정과 같다', () => {
  const now = new Date('2026-12-24T06:00:00Z'), tz = 'Asia/Seoul';
  for (const cron of GOOD) for (const last of ['2026-12-24T05:59:00Z', '2026-12-23T23:59:00Z', '2026-12-20T00:00:00Z']) {
    const mine = web.nextRun({ cron, interval: 0, once: false, last }, now, tz).soon;
    assert.equal(mine, due.cronDue({ expr: cron, lastRunAt: last, now: now.getTime(), tz }), `${cron} · ${last}`);
  }
  assert.equal(due.cronDue({ expr: '0 9 * * *', lastRunAt: null, now: now.getTime(), tz }), true, 'N1 의 근거');
  const iv = (last) => web.nextRun({ cron: '', interval: 3600, once: false, last }, now, tz);
  assert.equal(iv('2026-12-24T05:30:00Z').at.toISOString(), '2026-12-24T06:30:00.000Z');
  assert.equal(iv('2026-12-24T04:30:00Z').soon, true);
});

test('N3 한 번만 도는 예약: 이미 돌았으면 끝, 식이 있으면 다음 맞는 시각, 없으면 곧', () => {
  const now = new Date('2026-12-24T06:00:00Z'), tz = 'Asia/Seoul';
  assert.equal(web.nextRun({ cron: '0 9 * * *', interval: 0, once: true, last: '2026-12-24T00:00:00Z' }, now, tz).done, true);
  assert.equal(web.nextRun({ cron: '', interval: 3600, once: true, last: null }, now, tz).soon, true);
  //  화면이 말한 그 분에 서버도 돌린다. 바로 앞 1초에는 돌리지 않는다.
  const at = web.nextRun({ cron: '0 9 * * *', interval: 0, once: true, last: null }, now, tz).at;
  assert.equal(at.toISOString(), '2026-12-25T00:00:00.000Z');
  const srvSays = (t) => due.runOnceDue({ expr: '0 9 * * *', lastRunAt: null, savedAt: now.toISOString(), now: t, tz });
  assert.equal(srvSays(at.getTime()), true);
  assert.equal(srvSays(at.getTime() - 1000), false);
});

test('N4 시각을 조직 시간대로 말한다', () => {
  assert.equal(web.atWords(new Date('2026-12-24T06:12:00Z'), 'Asia/Seoul'), '12월 24일(목) 15:12');
});
