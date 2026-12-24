// 서버가 글자만으로 돌려준 오류 화면을 앱이 스스로 다시 연다 (#6707).
//
//  처음 로그인한 창에 «Gateway Timeout» 이라는 글자만 남고, 사람이 새로고침해야 풀렸다(실측 2026-12-24, 앱 0.1.462).
//  서버가 교대하는 동안 앞단의 프록시는 502 · 504 를 글자만으로, 또는 빈 답으로 돌려준다. Electron 은 이것을 실패로 알리지 않는다
//  (실측 43.10: loadURL 은 성공하고 did-fail-load 는 불리지 않는다. did-navigate 의 응답 번호로만 알 수 있다).
//
//  · 사람에게 보이려고 만든 안내(글이 있는 HTML)는 그대로 둔다. 워크스페이스 앞단의 «연결할 수 없습니다» 는 스스로 5초마다 다시 부른다.
//  · 끝까지 안 되면 사람에게 말한다(main.mjs loadFailed 의 [다시 시도]).
//
//  Electron 없이 시험한다(server-late.test.mjs). 화면(wc)은 executeJavaScript 만 쓴다.

/** 다시 여는 간격. 서버의 교대는 몇 초면 끝난다. 모두 더하면 44.5초다. */
export const LATE_DELAYS = [1500, 3000, 5000, 8000, 12_000, 15_000];
export const LATE_TEXT = "서버의 답을 기다리고 있습니다. 답이 오면 바로 엽니다.";

const READ = "({ html: /html/i.test(document.contentType), text: !!document.body && !!document.body.innerText.trim() })";
//  오류 글자를 걷고 기다린다고 말한다. 색은 그 컴퓨터의 밝은 · 어두운 화면을 따른다.
const WAIT = `(() => {
  const root = document.documentElement, body = document.body || root.appendChild(document.createElement("body")), p = document.createElement("p");
  root.style.colorScheme = "light dark"; p.textContent = ${JSON.stringify(LATE_TEXT)};
  p.style.cssText = "margin:0;position:fixed;inset:0;display:flex;align-items:center;justify-content:center;font:15px/1.6 system-ui,sans-serif;background:Canvas;color:CanvasText";
  body.replaceChildren(p);
})()`;

/**
 * @param {object} d
 * @param {() => void} d.again              그 화면을 다시 연다
 * @param {(status: number) => void} d.giveUp  다 해 봤다. 사람에게 말한다
 */
export function createServerLate({ again, giveUp, setTimeout: later = setTimeout, clearTimeout: cancel = clearTimeout }) {
  let status = 0, tries = 0, timer = null, page = 0;
  const stop = () => { if (timer !== null) cancel(timer); timer = null; };
  return {
    /** 본문이 새 답을 받았다(did-navigate). 예약해 둔 다시 열기는 버린다 — 사람이 새로고침했거나 다른 곳으로 갔다. */
    navigated(code) { status = Number(code) || 0; page++; stop(); },
    /** 본문이 다 실렸다(did-finish-load). 글자만인 오류면 잠시 뒤 다시 연다. */
    async finished(wc) {
      const at = page;
      if (status < 500) { tries = 0; return "ok"; }
      let doc;
      try { doc = await wc.executeJavaScript(READ); } catch { return "gone"; }
      if (at !== page) return "gone";   // 읽는 사이에 다른 화면이 됐다
      if (doc?.html && doc.text) { tries = 0; return "page"; }
      if (tries >= LATE_DELAYS.length) { tries = 0; giveUp(status); return "gave-up"; }
      stop();
      timer = later(() => { timer = null; again(); }, LATE_DELAYS[tries++]);
      try { await wc.executeJavaScript(WAIT); } catch { /* 그 사이 문서가 바뀌었다 */ }
      return "again";
    },
    /** 창이 닫혔거나 못 실었다. 더 다시 열지 않는다. */
    stop() { page++; stop(); status = 0; tries = 0; },
  };
}
