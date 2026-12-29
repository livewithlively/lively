// 암호 관리(#5918) — 로그인 저장 창(renderer/vault-save.html)의 preload. 이 창은 앱에 든 파일만 싣는다(게이트웨이 화면이 아니다).
//  메인이 이 창(webContents)에서 온 것만 받는다(desktop/main/main.mjs fromSaveWin). 노출은 아래 함수뿐 — ipcRenderer 를 넘기지 않는다.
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
  //  고른 권한을 새 로그인의 기본값으로 — 누구의 기본값인지는 메인이 정한다(창이 고르지 않는다).
  setDefaultPolicy: (p) => ipcRenderer.invoke("lively-vault-save:default-policy", String(p || "")),
  close: () => ipcRenderer.invoke("lively-vault-save:close"),
  //  창 높이를 내용에 맞춘다 — 숫자(내용 높이 px) 하나만 보낸다. 메인이 화면 안으로 자른다(값은 지나지 않는다).
  fit: (h) => ipcRenderer.invoke("lively-vault-save:fit", Number(h) || 0),
  //  주소 → 사이트 이름 · 로고(앱에 든 표에서만). 표에 없는 사이트의 그림은 늦게 올 수 있다(onIcon).
  site: (host) => ipcRenderer.invoke("lively-vault-save:site", String(host || "").slice(0, 300)),
  onIcon: (cb) => { ipcRenderer.on("lively-vault-save:icon", (_e, p) => { try { cb(p); } catch { /* noop */ } }); },
});
