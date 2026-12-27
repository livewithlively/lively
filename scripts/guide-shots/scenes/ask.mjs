// 걸음 「첫 지시를 보냅니다」의 짧은 영상.
import { FLOW, NEW_SESSION, ROWBOX } from './_common.mjs';
const TERM = { x: 250, y: 40, w: 832, h: 520 };   // 가운데 화면의 터미널 윗부분
export default {
  name: 'ask', captions: false, size: [1280, 800], poster: 5.4,
  async run(s) {
    await s.open('#/');
    await s.shot({ say: '홈의 입력창에 시킬 일을 적습니다.', focus: '.v2-launch', pad: 60, hold: 1.4 });
    await s.click('.v2-launch-in', { hold: .3 });
    await s.type('가을 메뉴 출시 일정을 지난주 회의에서 정한 대로 표로 정리해 줘.', { step: 3, per: .1, hold: 1.1 });
    await s.click('.v2-dest-in', { say: '위 칸에서 프로젝트를 고릅니다. 비워 두면 새 프로젝트가 만들어집니다.', hold: .5, wait: 900 });
    await s.click(s.page.locator('.v2-dest-row', { hasText: '가을 메뉴 출시' }).first(), { hold: .6, wait: 700 });
    await s.point('.v2-run-prov', { say: '아래 줄에서 컴퓨터와 AI, 모델을 고릅니다. 처음에는 그대로 둡니다.', hold: 2.4 });
    await s.click('.v2-launch-send', { say: '[시키기]를 누르거나 Enter를 누릅니다.', hold: .5, wait: 3400 });
    await s.shot({ say: '이 일을 맡은 세션이 열립니다.', focus: null, hold: 2.2, cur: false });
    await s.flow((FLOW[NEW_SESSION] || []).map((t) => () => s.term(NEW_SESSION, t)), { say: 'AI가 팀의 지식을 찾아 읽고 답을 씁니다.', focus: TERM, per: .95, hold: 2.6, settle: 350 });
    await s.post('/__runtime', { flowDone: true });
    await s.shot({ say: '세션은 사이드바에 남습니다. 언제든 다시 열어 이어서 시킵니다.', focus: null, spot: ROWBOX(NEW_SESSION), hold: 3.2 });
  },
};
