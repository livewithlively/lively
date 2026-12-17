// Proton WebClients packages/shared/lib/helpers/desktop.ts 는 UA 의 Electron 하나로
// 자체 앱이라 가정한다. 그러면 계정→메일 전환 때 웹과 다른 clientID 를 써서 422가 난다.
// 이 세 출처의 문서에서만 엔진 포장 이름을 뺀다. 라이블리 이름, 실제 Chromium 버전,
// HTTP 헤더와 다른 사이트의 브라우저 정보는 그대로 둔다 (#5023).
"use strict";
if (["https://account.proton.me", "https://mail.proton.me", "https://calendar.proton.me"].includes(location.origin)) {
  require("electron").contextBridge.executeInMainWorld({
    func: () => {
      const ua = navigator.userAgent;
      const web = ua.replace(/\sElectron\/[\d.]+(?=\s|$)/ig, "");
      if (web !== ua) Object.defineProperty(navigator, "userAgent", { value: web, configurable: true });
    },
  });
}
