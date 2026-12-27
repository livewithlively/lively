// 걸음 「쓰던 앱과 파일을 가져옵니다」의 짧은 영상.
export default {
  name: 'bring', captions: false, size: [1280, 800], poster: 4,
  async run(s) {
    await s.open('#/');
    await s.click('.v2-rail-it[data-key="connect"]', { say: '레일의 「가져오기」를 누릅니다.', focus: ['.v2-rail-it[data-key="home"]', '.v2-rail-it[data-key="projects2"]'], pad: 130, hold: .5, wait: 2200 });
    await s.shot({ say: '쓰던 것을 라이블리로 가져오는 곳입니다. 칸은 셋입니다.', focus: null, hold: 2.8 });
    await s.loc('[data-sec="ai"]').scrollIntoViewIfNeeded();
    await s.shot({ say: '「AI」에서는 쓰던 AI 계정으로 로그인합니다.', focus: '[data-sec="ai"]', pad: 30, hold: 3 });
    await s.loc('[data-sec="files"]').scrollIntoViewIfNeeded(); await s.wait(300);
    await s.shot({ say: '「파일」에서는 내 컴퓨터의 파일을 올립니다.', focus: '[data-sec="files"]', pad: 30, hold: 3 });
    await s.loc('[data-sec="apps"]').scrollIntoViewIfNeeded(); await s.wait(300);
    await s.shot({ say: '「쓰던 앱」에서는 슬랙, 노션 같은 앱을 연결합니다.', focus: '[data-sec="apps"]', pad: 30, hold: 3 });
    await s.click('.cnh-tile[data-key="app:slack"]', { say: '연결한 앱을 누르면 무엇을 가져오는지 보입니다.', hold: .5, wait: 2200 });
    await s.shot({ focus: null, hold: 2.6 });
    await s.shot({ say: '가져온 대화와 문서는 자료가 되고, 지식으로 정리됩니다.', hold: 3 });
  },
};
