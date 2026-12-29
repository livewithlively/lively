# 자동화 (automation)

정해진 시각이나 간격에 맞춰 저절로 실행되는 예약과 항상 켜 두는 AI를 보고 고치는 앱입니다. 서버 코드는 없습니다.

- `lively-app.json` 이름과 주소(`#/automation`)
- `ui/main.ts` 화면 입구. 항상 켜 두는 AI 탭의 주소는 `#/automation/sessions`

화면은 관리 화면의 패널(`web/admin-shell.ts` 의 `automation`)을 그대로 세웁니다(`web/v2/admin-app.ts`). 권한 판정과 저장 경로도 그 패널의 것입니다. 옛 주소 `#/system/automation` 은 여기로 옵니다(`web/lib/settings-map.ts`).
