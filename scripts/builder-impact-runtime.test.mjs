import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('앱 변경 전 영향', "export { confirmAppChange } from './web/app-impact.ts'", async ({ wait, reply, check, click }) => {
  const app = { id: 'weekly', title: '주간 보고', version: '1', visibility: 'all' };
  let current = true, fail = false, version = '1', impact = [{ name: '중지하면 예약된 보고가 멈춥니다.' }];
  const reads = [];
  window.fetch = async (url, opts) => {
    const u = new URL(url, location.href);
    if (opts?.method === 'POST' || u.pathname !== '/api/ui/app-properties') throw new Error('영향 확인은 읽기만 허용');
    reads.push(u.searchParams.get('id'));
    if (fail) return reply({ error: '비공개 연결' }, 403);
    return reply({ kind: 'installed', id: 'weekly', version, groups: [
      { kind: 'impact', items: impact },
      { kind: 'sessions', total: 48, items: [{ name: '보이는 세션' }] },
      { kind: 'dependents', items: [{ name: '업무 관리' }] },
      { kind: 'triggers', items: [{ name: '보고 요청' }] },
    ] });
  };
  const ask = action => UI.confirmAppChange(app, action, () => current);
  const modal = () => document.querySelector('.st-ask');
  const next = async () => { for (let i = 0; i < 25 && !modal(); i++) await wait(20); };
  const turnOff = ask('disable');
  check(!await ask('disable') && reads.length === 1, '중복 조회 차단');
  await next();
  check(modal().textContent.includes('세션 48건') && modal().textContent.includes('호출 규칙 1건') &&
    modal().textContent.includes('예약된 보고가 멈춥니다.') && modal().textContent.includes('이 앱이 필요한 다른 앱 1건'), '보이는 전체 수와 영향 표시');
  click(modal().querySelector('.st-dft'), '취소'); check(!await turnOff, '취소'); await wait(250);
  const remove = ask('remove'); await next();
  check(modal().textContent.includes('일반 대화는 남습니다.'), '삭제되는 세션과 남는 세션 구별');
  current = false;
  click(modal(), '앱 지우기'); check(!await remove, '다른 앱으로 이동하면 작업 취소'); await wait(250);
  current = true;
  const restrict = ask('restrict'); await next();
  check(!modal().textContent.includes('중지하면') && modal().textContent.includes('다른 구성원'), '공개 범위와 중지를 구별');
  click(modal(), '나만 사용'); check(await restrict, '공개 범위 변경 동의'); await wait(250);
  impact = [{ name: '예약 작업 1건', reason: '주간 정리' }];
  const stop = ask('disable'); await next();
  check(modal().textContent.includes('예약 작업 1건: 주간 정리') && !modal().textContent.includes('내가 볼 수 있는 연결'), '멈추는 것을 종류별로 알리면 연결 수를 되풀이하지 않음');
  click(modal().querySelector('.st-dft'), '취소'); check(!await stop, '종류별 안내 뒤에도 취소'); await wait(250);
  version = '2';
  check(!await ask('remove') && !modal(), '확인 전 버전 변경 시 중단');
  fail = true;
  check(!await ask('disable') && !modal() && !document.getElementById('toasts')?.textContent.includes('비공개 연결'), '권한 없는 연결은 보이지 않음');
});
