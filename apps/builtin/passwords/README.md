# 암호 관리 (passwords)

사이트 로그인을 저장하고, 사람이 정한 대로 AI가 브라우저에 넣게 하는 앱입니다. 개인 로그인의 값은 그 사람의 컴퓨터에만 있고 서버에는 이름과 사이트만 옵니다. 공유 그룹의 값은 서버에 잠가 둡니다.

- `lively-app.json` 이름, 권한, 주소(`#/passwords`)
- `ui/main.ts` 화면 입구, `ui/app.ts` 화면
- `ui/autosave.ts` 사람이 웹 칸에서 직접 로그인했을 때의 뒷일, `ui/save-login.ts` AI 브라우저가 이 앱에 묻는 것
- `ui/api.ts` 사람 문을 지나는 요청과 데스크톱 앱 다리, `ui/sync.ts` 이 컴퓨터의 로그인을 목록에 올리기, `ui/pair.ts` 다른 컴퓨터 승인
- `server/index.ts` 서버 입구
- `server/lively.ts` 게이트웨이가 준 손잡이를 두는 자리
- `server/routes.ts` 화면이 부르는 주소(`/api/ui/vault/*`), `server/gate.ts` 그 주소를 사람만 지나게 하는 문
- `server/tools.ts` AI 도구와 스위치 바꾸기, `server/switch.ts` 꺼진 워크스페이스를 거절하는 자리
- `server/store.ts` 표 읽고 쓰기, `server/schema.ts` 표
- `server/plan.ts` 입력 판정, `server/seal.ts` 값 잠그기, `server/totp.ts` 일회용 번호
- `server/local.ts` 컴퓨터에만 둔 로그인, `server/pair.ts` 다른 컴퓨터 승인

데스크톱 앱 쪽은 `desktop/main/vault-*.mjs` 입니다. 켜고 끄는 값은 코어 설정 표에 있습니다(`src/vault/enabled.ts`).

`server/local.ts` · `seal.ts` · `plan.ts` · `totp.ts` 의 규칙은 데스크톱 앱에도 같은 것이 있습니다. 한쪽을 바꾸면 `scripts/vault-local.test.mjs` 와 `scripts/vault-seal-parity.test.mjs` 가 알립니다.
