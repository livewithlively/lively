// 걸음 「결과를 찾습니다」의 짧은 영상.
import { WORKING } from './_common.mjs';
const TAB = (t) => `.pn-dock-it[data-type="${t}"]`;
const SIDE = { x: 836, y: 40, w: 444, h: 500 };   // 우측 사이드바 윗부분
export default {
  name: 'result', captions: false, size: [1280, 800], poster: 6,
  async run(s) {
    await s.open('#/s/' + WORKING, 3400);
    await s.shot({ say: '세션이 한 일은 우측 사이드바에서 찾습니다.', focus: null, spot: [TAB('console'), TAB('knowledge')], hold: 2.8 });
    await s.click(TAB('files'), { say: '「자료」 탭에는 이 프로젝트의 파일이 있습니다.', focus: SIDE, hold: .5, wait: 1800 });
    await s.shot({ hold: 2.2 });
    await s.click(s.page.locator('.pn-fcard', { hasText: '소개_문구' }).first(), { say: '파일을 두 번 누르면 바로 열립니다.', dbl: true, hold: .5, wait: 2200 });
    await s.shot({ focus: null, hold: 2.6, cur: false });
    await s.click(TAB('tasks'), { say: '「프로젝트」 탭에는 이 세션이 맡은 태스크가 있습니다.', focus: SIDE, hold: .5, wait: 1800 });
    await s.shot({ hold: 2.4 });
    await s.click(TAB('knowledge'), { say: '「지식」 탭에는 세션이 쓰고 고친 문서가 있습니다.', hold: .5, wait: 1800 });
    await s.shot({ hold: 2.2 });
    await s.shot({ say: '이 문서는 다음 세션이 일할 때 다시 쓰입니다.', hold: 2.6, cur: false });
  },
};
