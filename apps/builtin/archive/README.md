# 지난 세션 (archive)

멈췄거나 홈 목록에서 치운 AI 세션과 보관한 프로젝트를 찾아 다시 여는 앱입니다. 서버 코드는 없습니다.

- `lively-app.json` 이름과 주소(`#/archive`)
- `ui/main.ts` 화면 입구, `ui/app.ts` 목록과 고르개, `ui/archive.css` 이 화면만 쓰는 스타일

세션과 프로젝트는 셸이 들고 있는 목록(`lively.shell.desk`)을 그대로 그립니다. 표는 [AI 세션] 전체 목록과 같은 부품(`web/v2/sess-table.ts`)입니다. 고른 세션의 카드는 셸의 오른쪽 칸에 섭니다. 세션을 보관하고 되돌리는 일은 코어에 있습니다.
