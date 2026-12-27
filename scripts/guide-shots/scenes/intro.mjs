// 안내 영상 「라이블리 둘러보기」. 세션, 프로젝트, 자료, 지식이 무엇이고 어떻게 이어지며 누가 보는지.
import { WORKING } from './_common.mjs';
const TERM = { x: 330, y: 36, w: 960, h: 540 };
export default {
  name: 'intro', file: 'welcome-intro', posterFile: 'welcome-intro-poster', dest: 'public/media',
  size: [1440, 810], out: [1920, 1080], poster: 5, crf: 25,
  async run(s) {
    const P = s.app('projects2'), C = s.app('context');
    const DOC = '.v2-wk-row[data-doc="autumn-menu-pricing"] a.t';
    s.card({ kicker: '라이블리 둘러보기', title: '팀이 AI와 함께 일하는 곳', sub: '세션, 프로젝트, 자료, 지식. 이 넷이 어떻게 이어지는지 봅니다.', hold: 3.6 });

    await s.open('#/s/' + WORKING, 3800);
    await s.shot({ say: '세션은 AI에게 일 하나를 맡기는 자리입니다.', focus: null, hold: 3.2, cur: false });
    await s.shot({ say: 'AI는 답하기 전에 팀의 지식을 찾아 읽습니다. 배경을 길게 설명하지 않아도 됩니다.', focus: TERM, hold: 4.2, cur: false });
    await s.shot({ say: '세션은 중앙 컴퓨터나 연결한 내 컴퓨터에서 실행됩니다. 화면을 닫아도 일은 계속됩니다.', focus: null, hold: 4.2, cur: false });

    await s.click('.pn-title-btn', { say: '세션은 프로젝트에 속합니다. 맨 위의 프로젝트 이름을 누릅니다.', focus: '.pn-door', pad: 90, hold: .6, wait: 3800 });
    await s.shot({ say: '프로젝트는 하려는 일 하나와 그 기록입니다. 본문, 태스크, 세션, 파일이 여기에 모입니다.', focus: null, hold: 4.4, cur: false });
    await s.click(P.locator('.pjh-share-btn').first(), { say: '새 프로젝트는 만든 사람만 봅니다.', hold: .6, wait: 1600 });
    await s.shot({ say: '[공유]에서 사람을 초대하거나 전체 공개로 바꾸면 함께 봅니다.', focus: P.locator('.pn-share.pj-share').first(), pad: 110, hold: 4.2 });

    await s.open('#/sources', 3200);
    await s.shot({ say: '자료는 원문입니다. 연결한 앱의 대화와 문서, 올린 파일, 세션이 만든 파일이 그대로 남습니다.', focus: null, hold: 4.6, cur: false });
    await s.click('a.v2-kcat[data-sel="system=slack"]', { say: '사이드바에서 출처를 고르면 그 앱에서 온 것만 봅니다.', hold: .5, wait: 1800 });
    await s.shot({ hold: 2.8 });

    await s.open('#/app/knowledge', 3200);
    await s.shot({ say: '지식은 자료에서 골라낸 사실과 결정입니다. 위키에 문서로 저장됩니다.', focus: null, hold: 4.2, cur: false });
    await s.click('a.v2-kcat[data-name="가격 정책"]', { say: '문서는 분류별로 정리됩니다.', hold: .5, wait: 1800 });
    await s.click(DOC, { say: '문서를 누르면 내용이 보입니다. 틀린 곳은 사람이 고칩니다.', hold: .5, wait: 1800 });
    await s.shot({ hold: 3.4 });

    await s.open('#/app/context', 3600);
    await s.shot({ say: '이 넷은 한 줄로 이어집니다. 외부 앱에서 자료를 모으고, 자료를 지식으로 정리하고, AI 세션이 그 지식을 읽습니다.', focus: C.locator('.cxm-lane').first(), pad: 30, hold: 6, cur: false });
    s.card({ kicker: '누가 보나', title: '지식과 자료는 워크스페이스가 함께 씁니다', sub: '누가 볼지는 관리자가 「수집 · 증류」의 「공개범위」에서 정합니다.', hold: 4.4 });
    s.card({ kicker: '다음', title: '「시작하기」에서 직접 해 봅니다', sub: '사용 가이드가 한 걸음씩 안내합니다.', hold: 3.4 });
  },
};
