// 안내 영상 「온보딩 영상(기초)」. 화면의 구역과 첫 지시를 1분 남짓에 보여 준다. 앱의 처음 설정과 사용 가이드 첫 화면에서 뜬다.
import { DONE, FLOW, NEEDS, NEW_SESSION, ROWBOX } from './_common.mjs';
const TAB = (t) => `.pn-dock-it[data-type="${t}"]`;
const TERM = { x: 330, y: 36, w: 960, h: 540 };    // 가운데 화면의 터미널
const SIDE = { x: 900, y: 36, w: 540, h: 304 };    // 우측 사이드바 윗부분
export default {
  name: 'tour', file: 'welcome-film', posterFile: 'welcome-film-poster', dest: 'public/media',
  size: [1440, 810], out: [1920, 1080], poster: 5, crf: 25,
  async run(s) {
    s.card({ kicker: '온보딩 영상(기초)', title: '라이블리 화면 둘러보기', sub: '어디에 무엇이 있는지 1분 남짓에 봅니다.', hold: 3.2 });
    await s.open('#/');
    await s.shot({ say: '화면은 어디서나 같은 구역으로 되어 있습니다.', focus: null, hold: 3, cur: false });
    await s.shot({ say: '왼쪽 끝은 레일입니다. 맨 위가 워크스페이스이고, 그 아래에서 갈 곳을 고릅니다.', focus: ['.v2-rail-stack', '.v2-rail-it[data-key="learn"]'], pad: 130, spot: ['.v2-rail-stack', '.v2-rail-it[data-key="learn"]'], hold: 4, cur: false });
    await s.shot({ say: '「홈」과 「가져오기」는 늘 있고, 그 아래에는 최근에 연 앱이 놓입니다.', hold: 3.6, cur: false });
    await s.point('.v2-rail-me', { say: '맨 아래의 내 프로필에서 AI 계정과 내 컴퓨터를 관리합니다.', focus: ['.v2-rail-it[data-key="apps"]', '.v2-rail-me'], pad: 170, hold: 3.4 });
    await s.shot({ say: '레일 옆의 사이드바에는 세션이 프로젝트별로 보입니다. 점의 색이 지금 상태입니다.', focus: [ROWBOX(NEEDS), ROWBOX(DONE)], pad: 60, hold: 4.2, cur: false });
    await s.shot({ say: '가운데는 홈입니다. 시킬 일을 적어 보내는 곳입니다.', focus: '.v2-launch', pad: 90, hold: 2.6, cur: false });
    await s.click('.v2-launch-in', { hold: .3 });
    await s.type('가을 메뉴 출시 일정을 지난주 회의에서 정한 대로 표로 정리해 줘.', { step: 3, per: .1, hold: .9 });
    await s.click('.v2-dest-in', { say: '위 칸에서 프로젝트를 고릅니다. 비워 두면 새 프로젝트가 만들어집니다.', hold: .5, wait: 900 });
    await s.click(s.page.locator('.v2-dest-row', { hasText: '가을 메뉴 출시' }).first(), { hold: .6, wait: 700 });
    await s.point('.v2-run-prov', { say: '아래 줄에서 일할 컴퓨터와 AI, 모델을 고릅니다. 처음에는 그대로 둡니다.', hold: 3.2 });
    await s.click('.v2-launch-send', { say: '[시키기]를 누르면 이 일을 맡은 세션이 열립니다.', hold: .6, wait: 3600 });
    await s.shot({ focus: null, hold: 1.8, cur: false });
    await s.flow((FLOW[NEW_SESSION] || []).map((t) => () => s.term(NEW_SESSION, t)), { say: '가운데 화면에서 AI가 일하는 모습이 보입니다. 팀의 지식을 찾아 읽고 답을 씁니다.', focus: TERM, per: 1, hold: 2.8, settle: 350 });
    await s.shot({ say: '오른쪽은 우측 사이드바입니다. 탭을 눌러 프로젝트, 자료, 지식을 봅니다.', focus: SIDE, spot: [TAB('console'), TAB('knowledge')], hold: 3.6, cur: false });
    await s.click(TAB('files'), { say: '「자료」 탭에는 이 프로젝트의 파일이 있습니다. 세션이 만든 파일도 여기에 생깁니다.', hold: .5, wait: 1800 });
    await s.shot({ hold: 3 });
    await s.click('.v2-rail-it[data-key="apps"]', { say: '다른 앱은 레일의 [앱]에서 찾습니다.', focus: null, hold: .5, wait: 1300 });
    await s.shot({ say: 'WIKI, 자료, 자동화, 휴지통 같은 앱이 모두 여기에 있습니다.', hold: 3.6, cur: false });
    await s.page.keyboard.press('Escape'); await s.wait(600);
    await s.click('.v2-omnib', { say: '찾을 것이 있으면 맨 윗줄의 검색을 누릅니다. Mac 에서는 ⌘K, Windows 에서는 Alt+K 입니다.', hold: .5, wait: 900 });
    await s.shot({ hold: 3.4, cur: false });
    s.card({ kicker: '다음', title: '홈에서 첫 지시를 보내 보세요', sub: '사용 가이드의 「시작하기」가 한 걸음씩 안내합니다.', hold: 3.4 });
  },
};
