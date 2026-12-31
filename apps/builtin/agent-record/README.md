# 에이전트 (agent-record)

사업 목표를 맡은 에이전트가 무엇을 향해 일하고, 무엇을 정했고, 어떻게 나아지는지 보고 판정하는 앱입니다. 주소는 `#/agents` 이고 앱의 id 는 `agent-record` 입니다.

- `lively-app.json` 이름, 권한, 주소
- `ui/main.ts` 화면 입구, `ui/app.ts` 목록과 한 에이전트의 여섯 탭, 승인 요청
- `ui/access.ts` 권한 요청, 허용, 실행 계정, 받는 자산의 칸, `ui/hands.ts` 손발(도구), `ui/run.ts` 모델과 컴퓨터, `ui/git.ts` 코드 저장소 자격, `ui/app-accounts.ts` 바깥 앱 계정
- `ui/atoms.ts` 여러 칸이 함께 쓰는 조각, `ui/agents.css` 스타일
- `ui/model.ts`, `ui/access-model.ts`, `ui/git-model.ts`, `ui/app-accounts-model.ts` 셈과 글. 화면 없이 시험합니다(`scripts/agents-app.test.mjs`, `agents-access-ui.test.mjs`, `agents-git-ui.test.mjs`, `agents-app-accounts-ui.test.mjs`)

에이전트의 신원, 기록, 실행은 코어에 있습니다(`src/v6/record`, `src/capabilities/record-spec.ts`, `src/capabilities/agent-access.ts`, `src/capabilities/agent-accounts.ts`). 자산 하나를 누구에게 배정하는지 고르는 관리 화면의 글은 셸의 `web/lib/harness-rule-text.ts` 에 있습니다.
