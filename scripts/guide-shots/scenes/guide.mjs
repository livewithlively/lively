// 안내 영상 「사용 가이드(라이블리 동작원리)」. 맥락이 쌓이고 쓰이는 길: 수집, 증류, 주입, 다시 저장.
import { WORKING } from './_common.mjs';
const TAB = (t) => `.pn-dock-it[data-type="${t}"]`;
const TERM = { x: 330, y: 36, w: 960, h: 540 };
const SIDE = { x: 900, y: 36, w: 540, h: 304 };
export default {
  name: 'guide', file: 'welcome-guide', posterFile: 'welcome-guide-poster', dest: 'public/media',
  size: [1440, 810], out: [1920, 1080], poster: 12, crf: 25,
  async run(s) {
    const C = s.app('context'), K = s.app('knowledge');
    const MAP = C.locator('.cxm-lane').first();
    s.card({ kicker: '라이블리 동작원리', title: 'AI가 우리 팀의 일을 아는 이유', sub: '자료를 모으고, 지식으로 정리하고, AI에게 전달하고, 결과를 다시 저장합니다.', hold: 3.6 });
    s.card({ kicker: '왜 필요한가요', title: 'AI 모델은 우리 팀의 일을 모릅니다', sub: '우리 제품, 지난주의 결정, 지금 진행 중인 일. 라이블리는 이런 정보를 맥락이라고 부릅니다.', hold: 4.8 });

    await s.open('#/app/context', 3800);
    await s.shot({ say: '「수집 · 증류」 앱의 「자료 처리 순서」입니다. 자료는 왼쪽에서 오른쪽으로 처리됩니다.', focus: MAP, pad: 30, hold: 4.2, cur: false });
    await s.point(C.locator('button.cxm-mc.is-c').first(), { say: '첫째는 수집입니다. 연결한 외부 앱의 대화와 문서, 올린 파일을 자료로 가져옵니다.', focus: [C.locator('.cxm-st').nth(0), C.locator('.cxm-st').nth(1)], pad: 40, hold: 4.6 });
    await s.open('#/sources', 3200);
    await s.shot({ say: '가져온 원문은 「자료」에 그대로 남습니다. 출처별로 모아 봅니다.', focus: null, hold: 4.4, cur: false });

    await s.open('#/app/context', 3800);
    await s.point(C.locator('button.cxm-mc.is-d').first(), { say: '둘째는 증류입니다. 자료에서 사실과 결정을 골라 지식으로 만들고 분류에 맞춰 위키에 저장합니다.', focus: [C.locator('.cxm-st').nth(1), C.locator('.cxm-st').nth(2)], pad: 40, hold: 5 });
    await s.shot({ say: '수집과 증류는 정해 둔 간격으로 자동으로 실행됩니다. 아래에 실행 기록이 남습니다.', focus: null, hold: 4.4, cur: false });

    await s.open('#/app/knowledge', 3200);
    await s.shot({ say: '이렇게 만든 지식은 「WIKI」에 문서로 저장됩니다.', focus: null, hold: 3.4, cur: false });
    await s.click('a.v2-sa-chip.warn', { say: '「사람이 확인한 뒤에 쓰기」를 켜 두면 AI가 새로 쓴 지식은 「검토 대기」에서 승인을 기다립니다.', hold: .6, wait: 2600 });
    await s.shot({ hold: 2.2, cur: false });
    await s.shot({ say: '승인하기 전에는 검색과 세션에 나오지 않습니다.', hold: 3.4, cur: false });

    await s.open('#/app/context', 3800);
    await s.shot({ say: '셋째는 전달입니다. 세션이 시작될 때 워크스페이스의 규칙과 프로젝트의 본문, 고정한 지식의 제목을 AI에게 전달합니다.', focus: [C.locator('.cxm-st').nth(2), C.locator('.cxm-st').nth(3)], pad: 40, hold: 5.6, cur: false });
    await s.open('#/s/' + WORKING, 3800);
    await s.shot({ say: '일하는 중에는 AI가 필요한 문서를 직접 검색해 읽습니다.', focus: TERM, hold: 4.4, cur: false });

    await s.shot({ say: '넷째는 다시 저장입니다. 세션이 일하며 내린 결정과 만든 문서는 지식과 프로젝트 기록으로 남습니다.', focus: null, hold: 4.8, cur: false });
    await s.click(TAB('knowledge'), { say: '우측 사이드바의 「지식」 탭에서 그 문서를 봅니다. 다음 세션은 이 기록을 읽고 시작합니다.', focus: SIDE, hold: .5, wait: 1800 });
    await s.shot({ hold: 3.8 });

    s.card({ kicker: '사람이 하는 일', title: '지시를 보내고, 틀린 지식을 고칩니다', sub: '자료를 모으고 지식으로 정리하는 일은 라이블리가 합니다.', hold: 4.4 });
    s.card({ kicker: '왜 중요한가요', title: '누가 시키든 같은 맥락으로 일합니다', sub: '일을 시킬 때마다 배경을 처음부터 설명하지 않아도 됩니다.', hold: 4.4 });
  },
};
