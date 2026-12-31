// 여러 앱이 함께 쓰는 것만 남긴다. session-apps-inject 는 대화에 연결한 모든 앱의 안내를 전하므로, 담당에서 에이전트 앱을 빼도 남아야 한다.
// 검토·설계·시험 스킬은 코드 저장소 기능과 함께 쓴다.
export const assets = {
  "hook": [
    "file-link-guard",
    "file-link-guard-ask",
    "session-apps-inject"
  ],
  "skill": [
    "blind-diff-review",
    "design-adversarial-converge",
    "pin-sources",
    "proposal-review",
    "spec-blind-test",
    "spec-failfirst-test"
  ],
  "subagent": [
    "diff-reviewer"
  ]
} as const;
