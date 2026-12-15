// 하루 한 번 도는 데스크톱 앱 e2e 의 결과를 사람에게 알린다 — .github/workflows/desktop-e2e-report.yml 이 부른다(#6252).
//
//  왜 (상민 2026-12-15 «매일 도는 시험 실패하면 어떻게 알 수 있음»)
//   종전(#6250)엔 e2e 실행 안의 report 잡이 실패 이슈를 열기만 했다 — 담당자가 없어 저장소를 지켜보지 않으면 아무도 몰랐다.
//   그리고 기계를 못 받아 취소된 판(맥 러너가 붐빌 때 — 이 프로젝트 수동 실행의 약 3할)은 일부러 알리지 않았다. 그날은 시험이
//   아예 안 돌았는데 조용히 지나갔다.
//
//  무엇을
//   · 실패 → 이슈 «데스크톱 앱 e2e 실패 (하루 한 번 실행)» 를 열어 받는 사람(ASSIGNEE)에게 배정한다 — 깃허브가 그 사람에게
//     메일 · 깃허브 앱으로 알린다. 이미 열려 있으면 댓글을 달고 다시 배정한다(배정된 사람은 댓글마다 알림을 받는다).
//   · 취소 → MAX_ATTEMPTS 번째 시도까지 취소된 잡만 다시 돌린다. 그래도 못 돌면 «끝까지 돌지 못했다» 로 알린다.
//   · 통과 → 열린 이슈가 있으면 «다시 통과» 댓글을 달고 닫는다.
//   · 그 밖의 결과(timed_out · startup_failure · action_required …)는 모두 실패로 알린다 — 조용히 지나가는 길을 두지 않는다.
//
//  같은 실행 안의 잡은 자기 실행을 다시 돌리지 못한다(실행이 끝나야 다시 돌릴 수 있다). 그래서 이 판정은 e2e 실행이 끝난 뒤
//  workflow_run 으로 뜨는 따로 된 워크플로에서 돈다.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const TITLE = "데스크톱 앱 e2e 실패 (하루 한 번 실행)";
export const MAX_ATTEMPTS = 3;
/** 수동 실행으로 알림 길을 시험할 때 실행 이름 앞에 붙는 글(desktop-e2e.yml 의 run-name). 이 실행의 알림은 시험이라고 밝힌다. */
export const ALERT_TEST_MARK = "[알림 시험]";

const TAIL = "작업별 기록(앱 출력 · 확인 창 · 다리 · 요청 · 노드)은 그 실행의 산출물에 있습니다. 시험 장치 설명은 scripts/desktop-e2e/run.ci.mjs 머리말.";

/**
 * @param {{ conclusion:string, attempt:number, runId:string, runUrl:string, assignee:string, displayTitle?:string }} r
 * @param {(args:string[]) => string} gh  깃허브 CLI — 인자를 받아 표준 출력을 돌려준다(시험은 가짜를 넣는다)
 * @returns {string} 한 일 — ok · close:<번호> · rerun · create · comment:<번호>
 */
export function report(r, gh) {
  const test = String(r.displayTitle || "").startsWith(ALERT_TEST_MARK) ? `${ALERT_TEST_MARK} 진짜 실패가 아니라 알림 길을 시험한 실행입니다.\n` : "";
  const openIssue = () => {
    let list = [];
    try { list = JSON.parse(gh(["issue", "list", "--state", "open", "--search", `"${TITLE}" in:title`, "--json", "number,title"]) || "[]"); } catch { list = []; }
    const hit = Array.isArray(list) ? list.find((i) => i && i.title === TITLE) : null;   // 검색은 낱말이 비슷한 다른 이슈도 준다 — 제목이 같은 것만
    return hit ? String(hit.number) : null;
  };
  const notify = (body) => {
    const n = openIssue();
    if (n) {
      gh(["issue", "comment", n, "--body", body]);
      gh(["issue", "edit", n, "--add-assignee", r.assignee]);
      return `comment:${n}`;
    }
    gh(["issue", "create", "--title", TITLE, "--body", body, "--assignee", r.assignee]);
    return "create";
  };

  if (r.conclusion === "success") {
    const n = openIssue();
    if (!n) return "ok";
    gh(["issue", "comment", n, "--body", `${test}다시 통과했습니다: ${r.runUrl}`]);
    gh(["issue", "close", n]);
    return `close:${n}`;
  }
  const attempt = Number(r.attempt) || 1;
  if (r.conclusion === "cancelled" && attempt < MAX_ATTEMPTS) {
    gh(["run", "rerun", String(r.runId), "--failed"]);   // 취소 · 실패한 잡만 — 통과한 잡은 다시 돌지 않는다
    return "rerun";
  }
  const why = r.conclusion === "cancelled"
    ? `${attempt}번 돌려도 끝까지 돌지 못했습니다(맥 러너 부족 등으로 취소 — 오늘은 시험 결과가 없습니다)`
    : `실패했습니다(${r.conclusion || "결과 없음"})`;
  return notify(`${test}하루 한 번 도는 데스크톱 앱 e2e 가 ${why}: ${r.runUrl}\n${TAIL}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const e = process.env;
  if (!e.ASSIGNEE) { console.error("ASSIGNEE(받는 사람의 깃허브 계정)가 없습니다"); process.exit(2); }
  const gh = (args) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  const did = report({ conclusion: e.CONCLUSION, attempt: Number(e.ATTEMPT || 1), runId: e.RUN_ID, runUrl: e.RUN_URL, assignee: e.ASSIGNEE, displayTitle: e.DISPLAY_TITLE }, gh);
  console.log(`결과 ${e.CONCLUSION} · 시도 ${e.ATTEMPT} → ${did}`);
}
