// 걸음 「프로젝트로 일을 묶습니다」의 짧은 영상.
import { WORKING } from './_common.mjs';
export default {
  name: 'project', captions: false, size: [1440, 900], out: [1280, 800], poster: 9,
  async run(s) {
    const F = s.app('projects2');
    await s.open('#/s/' + WORKING, 3400);
    await s.shot({ say: '세션은 프로젝트 안에서 일합니다. 맨 위에 프로젝트 이름이 있습니다.', focus: '.pn-door', pad: 60, hold: 2.8 });
    await s.point('.pn-door .pn-door-btn.btn-primary', { say: '[새 세션]은 같은 프로젝트에서 세션을 하나 더 엽니다.', hold: 2.6 });
    await s.click('.pn-title-btn', { say: '프로젝트 이름을 누르면 프로젝트 전체 화면이 열립니다.', hold: .5, wait: 3400 });
    await s.shot({ say: '본문, 태스크, 세션이 한 화면에 모여 있습니다.', focus: null, hold: 3, cur: false });
    await s.shot({ say: '「내 차례」에는 내 답을 기다리는 일이 모입니다.', focus: F.locator('.h3-turn-i.task').first(), pad: 170, hold: 3 });
    await s.click(F.locator('.pjh-share-btn').first(), { say: '[공유]에서 함께 볼 사람을 정합니다.', focus: null, hold: .5, wait: 1600 });
    await s.shot({ say: '사람을 초대하거나 전체 공개로 바꿉니다.', focus: F.locator('.pn-share.pj-share').first(), pad: 60, hold: 3.2 });
  },
};
