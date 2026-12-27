// 걸음 「무엇이든 찾습니다」의 짧은 영상.
export default {
  name: 'find', captions: false, size: [1280, 800], poster: 9,
  async run(s) {
    await s.open('#/');
    await s.shot({ say: '찾을 것이 있으면 맨 윗줄의 검색을 누릅니다.', focus: '.v2-omnib', pad: 150, hold: 1.6 });
    await s.click('.v2-omnib', { hold: .35 });
    await s.shot({ say: '⌘K로도 엽니다. Windows에서는 Alt+K입니다.', focus: '.v2-omni-card', pad: 24, hold: 2.4, cur: false });
    await s.type('가격', { say: '낱말을 입력하면 세션, 프로젝트, 지식, 자료에서 한 번에 찾습니다.', step: 1, per: .22, hold: 2.6 });
    await s.click('.v2-omni-tab[data-tab="know"]', { say: '탭을 누르면 한 종류만 봅니다.', focus: ['.v2-omni-top', '.v2-omni-tab[data-tab="src"]'], pad: 90, hold: .5 });
    await s.shot({ hold: 1.6 });
    await s.point('.v2-omni-row[data-kind="know"]', { say: '줄을 고르면 옆에 미리 보기가 나옵니다.', focus: '.v2-omni-card', pad: 24, hold: 2.4 });
    await s.shot({ say: 'Enter를 누르면 그 화면으로 갑니다.', hold: 2.2 });
  },
};
