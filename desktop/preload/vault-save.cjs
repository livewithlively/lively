// 암호 관리(#5918) — 로그인 저장 창(renderer/vault-save.html)의 preload. 이 창은 앱에 든 파일만 싣는다(게이트웨이 화면이 아니다).
//  메인이 이 창(webContents)에서 온 것만 받는다(desktop/main/main.mjs fromSaveWin). 노출은 함수 다섯뿐 — ipcRenderer 를 넘기지 않는다.
//  ⚠ sandbox preload 는 CommonJS 로만 로드된다.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("vaultSave", {
  init: () => ipcRenderer.invoke("lively-vault-save:init"),
  submit: (v) => ipcRenderer.invoke("lively-vault-save:submit", {
    title: String((v && v.title) || ""),
    hosts: String((v && v.hosts) || ""),
    username: String((v && v.username) || ""),
    password: String((v && v.password) || ""),
    otp: String((v && v.otp) || ""),
    ai_policy: String((v && v.ai_policy) || "ask"),
  }),
  cancel: () => ipcRenderer.invoke("lively-vault-save:cancel"),
  //  사람이 직접 로그인해서 연 창에서만 — 이 사이트는 다음부터 묻지 않는다(메인이 이 창의 사이트로 정한다 · 창이 고르지 않는다).
  never: () => ipcRenderer.invoke("lively-vault-save:never"),
  close: () => ipcRenderer.invoke("lively-vault-save:close"),
});
