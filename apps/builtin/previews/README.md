# 미리보기 (previews)

아직 반영하지 않은 화면을 시험용으로 띄우고, 끄고, 지우는 앱입니다. 서버 코드는 없습니다.

- `lively-app.json` 이름과 주소(`#/previews`)
- `ui/main.ts` 화면 입구

화면은 관리 화면의 패널(`web/admin-shell.ts` 의 `preview-envs`)을 그대로 세웁니다(`web/v2/admin-app.ts`). 권한 판정과 저장 경로도 그 패널의 것입니다. 옛 주소 `#/system/preview-envs` 는 여기로 옵니다(`web/lib/settings-map.ts`).
