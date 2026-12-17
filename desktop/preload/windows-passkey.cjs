// 윈도우 일렉트론에는 크롬의 패스키 자동 완성 목록이 없다. 사이트가 자동 완성용 요청
// (navigator.credentials.get 의 mediation: "conditional")을 보내면 일렉트론은 그 요청을 운영체제에
// 그대로 넘기고, 사람이 아무것도 누르지 않았는데 «Windows 보안 · 암호 키 선택» 창이 뜬다
// (electron/electron#47147). 그래서 윈도우 웹 칸에서는 두 가지를 한다.
//  ① 기능 조회(isConditionalMediationAvailable · getClientCapabilities 의 conditionalGet)에 «없음»으로 답한다.
//     조회한 뒤에 요청하는 사이트(슬랙 등)는 요청을 아예 보내지 않는다.
//  ② 조회 없이 보내는 자동 완성 요청은 운영체제에 넘기지 않고 대기시킨다. 사이트가 취소하면 그 취소로 끝난다
//     — 크롬에서 사람이 자동 완성 목록을 고르지 않은 동안과 같은 상태다(#6496). 같은 요청에 암호(password)가
//     함께 들어 있어도 같이 대기한다 — 일렉트론에는 암호 자동 완성 목록도 없다.
// 사람이 [패스키로 로그인]을 눌러 보내는 직접 요청(자동 완성이 아닌 get · create)은 그대로 운영체제가 처리한다.
// 바꾼 함수는 Proxy 로 감싼다 — 이름 · 인자 수는 원래 함수와 같고, toString 은 소스가 아니라
// «function () { [native code] }» 로 보인다(원래 함수의 이름은 빠진다). 사이트의 위변조 검사 대비.
// 이 preload 는 문서의 최상위 칸에서만 돈다(nodeIntegrationInSubFrames: false) — iframe 안의 요청은 손대지 않는다.
"use strict";
if (process.platform === "win32" && window.isSecureContext && location.protocol === "https:") {
  require("electron").contextBridge.executeInMainWorld({
    func: () => {
      const replace = (owner, name, apply) => {
        const original = owner && owner[name];
        if (typeof original !== "function") return;
        try { owner[name] = new Proxy(original, { apply }); } catch { /* 바꿀 수 없으면 원래대로 둔다 */ }
      };
      const key = window.PublicKeyCredential;
      if (key) {
        replace(key, "isConditionalMediationAvailable", () => Promise.resolve(false));
        replace(key, "getClientCapabilities", (original, self, args) =>
          Promise.resolve(Reflect.apply(original, self, args)).then((supported) => ({ ...supported, conditionalGet: false })));
      }
      const container = window.CredentialsContainer && window.CredentialsContainer.prototype;
      replace(container, "get", (original, self, args) => {
        const options = args[0];
        if (!options || options.mediation !== "conditional" || !options.publicKey) return Reflect.apply(original, self, args);
        const signal = options.signal;
        return new Promise((_resolve, reject) => {
          if (!signal) return;
          if (signal.aborted) { reject(signal.reason); return; }
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      });
    },
  });
}
