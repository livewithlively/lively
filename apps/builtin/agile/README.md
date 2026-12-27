# 애자일 (agile)

이번 주기에 끝내기로 한 일(계획 · 백로그)과 날마다의 스크럼, 주기 끝의 회고를 사람과 에이전트가 같은 기록에 적는 앱입니다.

- `lively-app.json` 이름, 권한, 주소(`#/agile`)
- `ui/main.ts` 화면 입구, `ui/app.ts` 계획과 백로그, `ui/scrum-retro.ts` 화면 틀과 스크럼, 회고, `ui/slack-publish.ts` 스크럼을 슬랙에 올리는 단추(스크럼 리마인더가 올라오는 워크스페이스와 설정해 둔 사람에게만 보입니다)
- `shared/model.ts` 묶기와 날짜, 줄 다듬기, 슬랙 글 읽기. 화면 없이 시험합니다(`scripts/agile-app.test.mjs`)
- `server/index.ts` 서버 입구, `server/lively.ts` 게이트웨이가 준 손잡이를 두는 자리
- `server/specs.ts` AI 도구와 REST 주소의 정의, `server/plan.ts` 계획과 스크럼, 회고의 구현, `server/schema.ts` 표
- `server/slack-sync.ts` 모아 둔 슬랙 글로 스크럼 맞추기, `server/slack-read.ts` 슬랙에서 가져오기, `server/slack-messages.ts` 슬랙 글에서 스크럼을 읽는 셈
- `server/publish.ts` 내 스크럼을 슬랙에 올리기: `publish-message.ts` 올릴 글과 리마인더 찾기, `publish-run.ts` 올리는 순서, `publish-state.ts` 진행 상태, `slack-page.ts` 슬랙 화면에서 도는 코드

도구는 에이전트 기록의 도구로 얹습니다(`lively.record.addRecordTools`). 호출 하나가 트랜잭션 하나이고, 신원과 재시도 열쇠도 기록 도구와 같습니다. 주소도 `/api/ui/record/…` 를 그대로 씁니다. 켜고 끄는 값은 코어 설정 표에 있습니다(`src/v6/record/enabled.ts`).
