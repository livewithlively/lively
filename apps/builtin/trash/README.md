# 휴지통 (trash)

버린 AI 세션, 프로젝트, 자료, 지식을 되돌리거나 완전히 지우는 앱입니다. 서버 코드는 없습니다.

- `lively-app.json` 이름과 주소(`#/trash`)
- `ui/main.ts` 화면 입구, `ui/app.ts` 네 탭의 화면, `ui/trash.css` 이 화면만 쓰는 스타일
- `ui/tabs.ts` 어느 탭에 무엇을 세울지 고르는 셈. 화면 없이 시험합니다(`scripts/trash-tabs.test.mjs`)

세션과 프로젝트는 셸이 들고 있는 목록(`lively.shell.desk`)에서 고르고, 자료와 지식은 이 화면이 60초마다 받습니다. 버리기, 되돌리기, 완전 삭제와 그 확인창은 코어에 있습니다. 사이드바의 개수도 셸이 셉니다(`web/v2/trash-counts.ts`).
