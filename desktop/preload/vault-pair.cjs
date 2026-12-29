// 암호 관리(#5918) — 다른 컴퓨터 승인 창(renderer/vault-pair.html)의 preload. 이 창은 앱에 든 파일만 싣는다(게이트웨이 화면이 아니다).
//  메인이 이 창(webContents)에서 온 것만 받는다(desktop/main/main.mjs fromPairWin). 노출은 아래 함수뿐 — ipcRenderer 를 넘기지 않는다.
//  ⚠ sandbox preload 는 CommonJS 로만 로드된다.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("vaultPair", {
  init: () => ipcRenderer.invoke("lively-vault-pair:init"),
  //  새 컴퓨터 — 사람이 넣은 번호(숫자 6자리만 · 메인이 다시 본다).
  submit: (code) => ipcRenderer.invoke("lively-vault-pair:submit", String(code || "").replace(/\D/g, "").slice(0, 6)),
  cancel: () => ipcRenderer.invoke("lively-vault-pair:cancel"),
  close: () => ipcRenderer.invoke("lively-vault-pair:close"),
  //  창 높이를 내용에 맞춘다 — 숫자 하나만 보낸다.
  fit: (h) => ipcRenderer.invoke("lively-vault-pair:fit", Number(h) || 0),
  onStatus: (cb) => { ipcRenderer.on("lively-vault-pair:status", (_e, s) => { try { cb(s); } catch { /* noop */ } }); },
});
