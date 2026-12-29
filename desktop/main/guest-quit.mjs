// 앱을 끝내는 순서(#6922). 격리 실행에서 AI 작업이 돌고 있으면 앱을 끝내지 않는다. 창만 치우고 메뉴 막대(트레이)에 남아 그 작업을 돌보다가, 모두 끝나면 그때 끝난다.
//  앱을 끄면 가상 머신을 끄고 절전을 다룰 프로그램이 없어지기 때문이다. 앱이 몇 분 없는 것(업데이트, 오류)은 실행기가 견딘다(guest.mjs 의 LINGER_S).
//  Electron 을 모른다. 창, 독 아이콘, 알림, 끝내기는 main.mjs 가 함수로 넘긴다.

/** 컴퓨터를 끈다는 말을 들은 뒤 이만큼은 정말 꺼지는 것으로 본다. 사람이 끄기를 취소할 수 있다. */
const CLOSING_MS = 2 * 60_000;
/**
 * @param {{ guest:()=>({running:()=>boolean, busy:()=>boolean, sessions:()=>number, quit:(o:{force:boolean})=>Promise<boolean>}|null),
 *   clear:()=>void, tell:(sessions:number)=>void, restore:()=>void, quit:()=>void, now?:()=>number }} o
 *  clear 창을 치운다 · tell 남아 있다고 알린다 · restore 사람이 앱을 다시 쓴다 · quit 앱을 끝낸다(before 를 다시 거친다)
 */
export function createQuitter({ guest, clear, tell, restore, quit, now = Date.now }) {
  let asking = false, done = false, staying = false, all = false, closing = -Infinity;
  const must = () => all || staying || now() - closing < CLOSING_MS;   // 작업이 돌아도 끝낸다
  function ask(g) {
    asking = true; const force = must();
    void g.quit({ force }).catch(() => true).then((go) => {
      asking = false;
      if (!go && must()) return ask(g);   // 도는 작업을 세는 사이에 작업까지 멈추라고 했거나 컴퓨터를 끄기 시작했다
      //  기다릴 것이 없으면 여기가 아직 Electron 의 첫 종료 처리 안이다. 그 처리가 끝나면서 «끝내는 중» 이 거짓이 되므로, 그 안에서 끝내라고 하면 잊힌다(창만 닫히고 앱이 남는다 — #6927).
      if (go) { done = true; return void setImmediate(quit); }
      staying = true; clear(); tell(g.sessions());
    });
  }
  return {
    /** 앱을 끝내려는 참이다. 지금 끝내도 되면 true. false 면 도는 작업을 보고 뒤에서 정한다. 이미 남아 있는데 또 끝내라고 하면(로그아웃 등) 작업까지 멈추고 끝낸다. */
    before() {
      const g = guest();
      if (done || !g?.running()) return true;
      if (!asking) ask(g);
      return false;
    },
    asking: () => asking, staying: () => staying,
    /** 사람이 작업까지 멈추고 끝내라고 했다. */
    stopAll() { all = true; quit(); },
    /** 컴퓨터를 끄는 중이다. */
    shutdown() { closing = now(); },
    /** 창이 다시 떴다. 사람이 앱을 다시 쓰므로 작업이 끝나도 앱을 끝내지 않는다. */
    back() { if (staying) { staying = false; restore(); } },
    /** 격리 실행의 상태가 바뀌었다. 남아서 돌보던 작업이 모두 끝나 가상 머신이 꺼졌으면 앱도 끝낸다. 오류로 꺼져 다시 켜는 중이면 끝난 것이 아니라서, 부른 쪽이 켜기를 시작한 다음에 본다. */
    changed() { if (staying) queueMicrotask(() => { const g = guest(); if (staying && !asking && !g.running() && !g.busy()) ask(g); }); },
  };
}
