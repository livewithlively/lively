// 걸음 「화면을 익힙니다」의 짧은 영상.
import { ROW, WORKING } from './_common.mjs';
export default {
  name: 'look', captions: false, size: [1280, 800], poster: 1,
  async run(s) {
    await s.open('#/');
    await s.shot({ say: '화면은 어디서나 같은 다섯 구역으로 되어 있습니다.', focus: null, hold: 2.6 });
    await s.shot({ say: '맨 윗줄에는 검색과 앞뒤로 가는 단추가 있습니다.', focus: '.v2-omnib', pad: 170, spot: '.v2-omnib', hold: 3 });
    await s.shot({ say: '왼쪽 끝의 레일에서 갈 곳을 고릅니다.', focus: ['.v2-rail-it[data-key="home"]', '.v2-rail-it[data-key="learn"]'], pad: 110, spot: ['.v2-rail-it[data-key="home"]', '.v2-rail-it[data-key="learn"]'], hold: 3 });
    await s.shot({ say: '그 옆 사이드바에는 열어 둔 세션이 프로젝트별로 보입니다.', focus: '.v2-side', pad: 40, spot: '.v2-pg', hold: 3.2 });
    await s.click(ROW(WORKING), { say: '세션을 누르면 가운데 화면에 열립니다.', hold: .5, wait: 3200 });
    await s.shot({ say: '가운데 화면에서 AI와 일합니다.', focus: null, spot: { x: 394, y: 42, w: 540, h: 756 }, hold: 3, cur: false });
    await s.shot({ say: '오른쪽의 우측 사이드바에서 파일과 기록을 함께 봅니다.', spot: { x: 942, y: 42, w: 336, h: 756 }, hold: 3.2 });
    await s.shot({ say: '어느 화면에서든 이 다섯 구역은 같은 위치에 있습니다.', focus: null, hold: 2.4 });
  },
};
