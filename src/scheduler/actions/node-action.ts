// 크론 액션: 노드 작업(node_action · #6097) — 노드에서 도는 등록 작업(첫 작업: 저장소 정리).
//
//  ★ 이 릴리스는 **스텁**이다. 값(node_action)을 허용목록·레지스트리에 먼저 올려 두는 릴리스이고, 실제 실행기와 행을 만드는
//   노드 화면은 다음 릴리스에 온다. 그렇게 나눠야 다음 릴리스를 되돌려도 구버전 부팅이 안 깨진다(허용목록 밖 값의 행이 있으면
//   DROP+ADD CONSTRAINT 가 실패한다 — sessions-infra.ts #1289 메모).
//  스텁은 `skipped` 를 돌려준다 — 브레이커에 중립(cron-breaker)이라 다음 릴리스에서 되돌아와도 잡이 자동 정지되지 않는다.
//   (`unknown action` error 였다면 5회 만에 잡이 꺼지고 다시 안 깔린다.)
export async function runNodeAction(): Promise<{ status: string; summary: unknown }> {
  return { status: "skipped", summary: { skipped: "이 버전의 게이트웨이는 노드 작업을 실행하지 않는다(#6097 — 실행기는 다음 배포)" } };
}
