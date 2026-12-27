// 걸음 「진행을 보고 답합니다」의 짧은 영상.
import { DONE, NEEDS, ROW, ROWBOX } from './_common.mjs';
const ROWS = [ROWBOX(NEEDS), ROWBOX(DONE)];
export default {
  name: 'follow', captions: false, size: [1280, 800], poster: 8,
  async run(s) {
    await s.open('#/');
    await s.shot({ say: '사이드바의 세션 줄에는 점으로 상태가 보입니다.', focus: ROWS, pad: 46, hold: 2.4 });
    await s.shot({ say: '파랑은 작업 중, 초록은 작업 완료입니다.', hold: 2.4 });
    await s.point(ROW(NEEDS), { say: '주황은 확인 필요입니다. AI가 내 답을 기다립니다.', hold: 2.2 });
    await s.click(ROW(NEEDS), { hold: .4, wait: 3400 });
    await s.shot({ say: '세션을 열면 AI가 무엇을 묻는지 보입니다.', focus: null, hold: 2.6 });
    await s.shot({ say: '우측 사이드바의 「요청」 탭에 질문과 선택지가 나옵니다.', focus: '.liv-pick-card', pad: 70, hold: 2.8 });
    await s.click(s.page.locator('.liv-pick-card button.liv-pick').first(), { say: '선택지를 누르면 AI에게 답이 전달됩니다.', hold: .5, wait: 2600 });
    await s.shot({ say: 'AI가 답을 받고 하던 일을 계속합니다.', focus: null, hold: 3, cur: false });
    await s.shot({ say: '화면을 닫아도 세션은 계속 실행됩니다.', hold: 2.6, cur: false });
  },
};
