// 데스크톱 앱 e2e(scripts/desktop-e2e/run.ci.mjs) — 시험하는 앱의 메인 프로세스에 `electron -r <이 파일> <앱 폴더>` 로 **먼저** 실린다.
//
//  하는 일 셋뿐이다.
//   ① 네이티브 확인 창(dialog.showMessageBox)에 사람 대신 답한다 — 글이 LIVELY_E2E_ACCEPT(정규식)에 맞는 창만 첫 단추(승인),
//      나머지는 모두 [취소](cancelId). 시험이 고르지 않은 일은 승인하지 않는다.
//   ② 이 PC 밖으로 나가는 일을 막는다 — 브라우저 열기 · 앱 주소(lively://) 등록 · 로그인 자동 시작. 개발자 PC 에서 돌려도
//      운영 앱의 앱 주소를 빼앗지 않는다.
//   ③ 위의 모든 일과 «이 컴퓨터» 다리(IPC lively-web:computer:*)의 입출력을 한 줄씩(JSONL) 적는다 — 시험은 이 기록으로 단언한다.
//
//  ⚠ `-r` 은 개발용 일렉트론(default_app)이 앱보다 먼저 require 해 주는 자리다 — 포장된 앱에는 없다.
//     NODE_OPTIONS=--require 로는 안 된다: 그 시점엔 아직 require("electron") 이 풀리지 않는다(실측: MODULE_NOT_FOUND).
//  ⚠ 그래도 일렉트론 메인 프로세스가 아니면 아무것도 하지 않는다(다른 문맥에 실려도 무해하게).
//  ⚠ 메인은 `import { dialog } from "electron"` 으로 **객체**를 받고 부를 때마다 메서드를 찾는다 — 그래서 여기서 바꾼 메서드가 먹는다.
//  ⚠ 막지 않은 것 — 키체인(safeStorage · 크로미움 쿠키 키) · 알림(Notification) · shell.openPath/showItemInFolder.
//     이 흐름(연결 → 설치 → 로그인 걸음)은 그중 무엇도 부르지 않는다. 금고처럼 키체인을 쓰는 흐름을 더할 땐 여기부터 막는다
//     (키체인은 홈과 무관하게 이 사용자 것 하나뿐이라, 개발자 PC 에서 묻는 창이 뜰 수 있다).
"use strict";

if (process.versions.electron && process.type === "browser") {
  const fs = require("node:fs");
  const { app, dialog, shell, ipcMain } = require("electron");

  //  앱이 자기 인자(process.argv — 앱 주소 · --hidden 등)를 볼 때 이 `-r <파일>` 두 칸이 끼지 않게 뺀다(Playwright 의 일렉트론 로더와 같은 손질).
  const at = process.argv.findIndex((a, i) => (a === "-r" || a === "--require") && /main-stub\.cjs$/.test(String(process.argv[i + 1] || "")));
  if (at > 0) process.argv.splice(at, 2);

  const LOG = process.env.LIVELY_E2E_LOG || "";
  const write = (o) => {
    if (!LOG) return;
    try { fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + "\n"); } catch { /* 기록 실패가 앱을 멈추지 않게 */ }
  };
  let accept = null;
  try { accept = process.env.LIVELY_E2E_ACCEPT ? new RegExp(process.env.LIVELY_E2E_ACCEPT) : null; } catch { accept = null; }

  //  앱 데이터 폴더를 시험 폴더로 — 단일 인스턴스 잠금 · 쿠키 · 창 상태가 이 PC 의 라이블리 앱과 섞이지 않는다(ready 전에만 먹는다).
  //   세션 · 로그 · 충돌 기록 자리도 그 아래로 — 기본값이 홈 밖(맥 ~/Library/Logs 등)을 볼 수 있다.
  const UD = process.env.LIVELY_E2E_USER_DATA;
  if (UD) {
    app.setPath("userData", UD);
    for (const [k, sub] of [["sessionData", "session"], ["logs", "logs"], ["crashDumps", "crash"]]) {
      try { app.setPath(k, require("node:path").join(UD, sub)); } catch { /* 그 이름을 모르는 판 */ }
    }
  }

  //  showMessageBox(window, options) · showMessageBox(options) 둘 다 받는다.
  const isWindow = (x) => !!x && typeof x === "object" && typeof x.isDestroyed === "function";
  const optionsOf = (a, b) => (isWindow(a) || a == null ? b : a) || {};
  const answer = (o) => {
    const message = String(o.message || "");
    const yes = !!accept && accept.test(message);
    const buttons = Array.isArray(o.buttons) ? o.buttons.map(String) : [];
    //  [취소] 자리 — 창이 정한 cancelId 가 먼저다. 없으면 이름으로 찾고, 그래도 없으면 -1(어느 단추도 누르지 않음 — 앱은 0 만 승인으로 본다).
    //   «마지막 단추» 로 짐작하지 않는다: ["취소", "삭제"] 같은 순서면 승인이 된다.
    const named = buttons.findIndex((b) => /취소|아니|닫기|나중|cancel|^no$/i.test(b));
    const cancel = Number.isInteger(o.cancelId) ? o.cancelId : named >= 0 ? named : (buttons.length === 1 ? 0 : -1);
    const response = yes ? 0 : cancel;
    write({ kind: "dialog", message, detail: String(o.detail || ""), buttons, response, cancel });
    return response;
  };
  dialog.showMessageBox = async (a, b) => ({ response: answer(optionsOf(a, b)), checkboxChecked: false });
  dialog.showMessageBoxSync = (a, b) => answer(optionsOf(a, b));
  dialog.showErrorBox = (title, content) => write({ kind: "error-box", title: String(title), content: String(content) });

  shell.openExternal = async (url) => { write({ kind: "open-external", url: String(url) }); };
  app.setAsDefaultProtocolClient = (scheme) => { write({ kind: "protocol", scheme: String(scheme) }); return true; };
  app.setLoginItemSettings = (s) => { write({ kind: "login-item", openAtLogin: !!(s && s.openAtLogin) }); };

  //  «이 컴퓨터» 다리 — 도구 설치 · 로그인 채널은 입출력을 통째로, 나머지는 이름과 걸린 시간만 적는다(상태 스냅샷은 크고 잦다).
  const FULL = /^lively-web:computer:(ai-tool|ai-login|ai-pc-login|setup-apply)/;   // (#6237) ai-pc-login — [연결] 이 이 PC 에 로그인한다
  //  부른 차례 번호 — 답은 끝난 차례로 적히므로(늦게 부른 «작업 중» 이 먼저 끝날 수 있다) 시험이 시작 줄과 번호로 짝짓는다.
  let seq = 0;
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => handle(channel, async (e, ...args) => {
    if (!/^lively-web:computer:/.test(channel)) return fn(e, ...args);
    const t0 = Date.now();
    const id = ++seq;
    //  시작도 적는다 — 시험이 «아직 답하지 않은 설치» 를 기다렸다가 앱을 끈다(설치 도중에 끄면 판정이 엉뚱한 이유로 빨개진다).
    if (FULL.test(channel)) write({ kind: "ipc-start", id, channel, args });
    try {
      const result = await fn(e, ...args);
      write(FULL.test(channel) ? { kind: "ipc", id, channel, args, result, ms: Date.now() - t0 } : { kind: "ipc", id, channel, ms: Date.now() - t0 });
      return result;
    } catch (err) {
      write({ kind: "ipc", id, channel, args, error: String((err && err.message) || err), ms: Date.now() - t0 });
      throw err;
    }
  });

  write({ kind: "stub-loaded", pid: process.pid, electron: process.versions.electron });
}
