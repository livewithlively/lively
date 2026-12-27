// 걸음 「지식을 찾고 고칩니다」의 짧은 영상.
export default {
  name: 'wiki', captions: false, size: [1280, 800], poster: 12,
  async run(s) {
    const K = s.app('knowledge');
    const ROW = '.v2-wk-row[data-doc="autumn-menu-pricing"] a.t';
    await s.open('#/');
    await s.click('.v2-rail-it[data-key="apps"]', { say: '레일의 [앱]을 누르고 「WIKI」를 고릅니다.', focus: null, hold: .5, wait: 1200 });
    await s.click(s.page.locator('a.v2-pad-item', { hasText: 'WIKI' }).first(), { hold: .5, wait: 2600 });
    await s.shot({ say: '지식은 위키에 저장된 문서입니다. AI는 일할 때 이 문서를 찾아 읽습니다.', hold: 3.2, cur: false });
    await s.click('a.v2-kcat[data-name="가격 정책"]', { say: '분류를 누르면 그 주제의 문서만 보입니다.', focus: '.v2-side', pad: 0, hold: .5, wait: 1800 });
    await s.shot({ focus: null, hold: 1.8 });
    await s.click(ROW, { say: '문서 줄을 한 번 누르면 오른쪽에 미리 보기가 열립니다.', hold: .5, wait: 1800 });
    await s.shot({ hold: 2.4 });
    await s.point('aside.v2-wk-peek a.ibt', { say: '틀린 내용은 [편집]으로 고칩니다. 고친 내용은 다음 세션부터 쓰입니다.', focus: 'aside.v2-wk-peek', pad: 0, hold: 3.2 });
    await s.click(ROW, { say: '두 번 누르면 문서 화면이 열립니다.', focus: null, dbl: true, hold: .5, wait: 3200 });
    await s.shot({ hold: 2, cur: false });
    await s.point(K.locator('button.wk-folio-btn.wk-pin').first(), { say: '[핀]을 눌러 고정한 문서입니다. 고정한 문서의 제목은 세션이 시작할 때마다 AI에게 전달됩니다.', focus: K.locator('button.wk-folio-btn.wk-pin').first(), pad: 200, hold: 4.4 });
  },
};
