# 애자일 (agile)

이번 주기에 끝내기로 한 일(계획 · 백로그)과 날마다의 스크럼, 주기 끝의 회고를 사람과 에이전트가 같은 기록에 적는 앱입니다.

- `lively-app.json` 이름, 권한, 주소(`#/agile`)
- `ui/main.ts` 화면 입구, `ui/app.ts` 계획과 백로그, `ui/scrum-retro.ts` 화면 틀과 스크럼, 회고, `ui/slack-publish.ts` 스크럼을 슬랙에 올리는 단추
- `shared/model.ts` 묶기와 날짜, 줄 다듬기, 슬랙 글 읽기. 화면 없이 시험합니다(`scripts/agile-app.test.mjs`)

서버(표 · AI 도구 · 슬랙 맞추기)는 아직 코어에 있습니다(`src/v6/record`, `src/capabilities/agile-slack*.ts`). 켜고 끄는 값은 코어 설정 표에 있습니다(`src/v6/record/enabled.ts`).
