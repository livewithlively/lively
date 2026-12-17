// 윈도우 일렉트론에는 크롬의 패스키 자동 완성 목록이 없다. 지원한다고 알리면
// 사이트가 입력란을 준비하는 것만으로 윈도우 보안 창이 뜬다(electron/electron#47147).
// 기능 조회만 바로잡는다. 인증 요청과 응답은 운영체제와 사이트가 직접 처리한다.
"use strict";
if (process.platform === "win32" && window.isSecureContext && location.protocol === "https:") {
  require("electron").contextBridge.executeInMainWorld({
    func: () => {
      const key = window.PublicKeyCredential;
      if (!key) return;
      if (typeof key.isConditionalMediationAvailable === "function") {
        key.isConditionalMediationAvailable = async () => false;
      }
      const capabilities = key.getClientCapabilities;
      if (typeof capabilities === "function") {
        key.getClientCapabilities = async function () {
          const supported = await capabilities.call(this);
          return { ...supported, conditionalGet: false };
        };
      }
    },
  });
}
