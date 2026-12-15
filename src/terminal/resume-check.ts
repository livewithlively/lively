// 이어받을 대화가 **그 기계에 있나** — 복원 · 복제의 세 값 판정(#3870 resumeTranscriptCheck)을 라우트에서 떼어 낸 것 (#6302).
//  파일 접근(stat)과 노드 종류는 주입받는다 — 라우트가 소유자 osUser 의 transcript-fs · org_node 를 넘긴다(시험은 가짜를 넘긴다).
//
//  ── #6302 Codex 도 잰다 ──
//  종전엔 claude 가 아니면 무조건 «모른다» 였다(«규약 미실측»). codex 는 대화 파일 이름에 시각이 들어 **규약으로 경로를 만들 수는
//   없지만**(codexIo.pathFor=null), 훅이 그 대화의 파일 경로를 보고한다(transcript_path — /claude-uuid 가 `경로.includes(id)` 를 강제).
//   그 경로가 ① 이 대화의 이름(`rollout-<시각>-<그 id>.jsonl`)이고 ② 그 주인의 codex 뿌리 안일 때만 잰다 — 둘 중 하나라도 아니면
//   «모른다» 다(그 자리에 없다고 그 대화가 없는 게 아니다). codex 는 대화를 다른 칸으로 옮기지 않는다(이어 쓰기는 같은 파일에 덧붙인다).
//  왜 재나: «모른다» 면 복원이 그 id 로 `codex resume <id>` 를 띄운다. 파일이 지워진 대화면 codex 는 «No saved session found with ID …»
//   (0.172.0 바이너리 문구)로 종료코드 1 로 끝난다(catalog LAUNCH_STOP_SH ② 머리말의 T2 실측) — 하네스 종료 규칙 세션만 런처가 새 대화로
//   다시 띄우고, 그 밖은 끝난 판이 남는다. 그래도 화면엔 «이어받았다» 가 뜨고, 새 세션에 옛 대화 id 가 «이 대화를 도는 세션» 으로 적힌다
//   (routes.ts #3891 의 거짓 매핑). 복제는 «복제했다» 고 답한다. «없다» 를 알면 처음부터 새 대화 · 복제 거절이다(resume-plan ③ · forkRefusal).
import path from "node:path";
import { harnessIo } from "./harness-io/adapter.js";
import { codexRolloutConvId } from "./harness-io/codex.js";
import { locateTranscript, ownerHomes, reportedPathOk, type TranscriptStat } from "./harness-io/locate.js";
import { claudeProjectsDirExact } from "./terminal-transcript.js";
import type { ResumeCheck } from "./resume-plan.js";

export interface ResumeCheckSt { harness?: string | null; dir?: string | null; owner?: string | null; transcript_path?: string | null }

export interface ResumeCheckDeps {
  /** 그 세션 소유자 자리의 stat — 로컬 fs 또는 멤버 실행환경 중계(transcript-fs). 중계 실패는 **던진다**(= 못 봤다). */
  stat: TranscriptStat;
  /** 그 노드의 종류(org_node.kind) — 못 읽으면 null. */
  nodeKind: (nodeId: string) => Promise<string | null>;
  /** 소유자 홈들 — 기본은 locate.ownerHomes(시험은 임시 홈을 준다). */
  homes?: (owner: string) => string[];
}

/** codex — 훅이 보고한 경로가 **이 대화의 파일**이고 그 주인의 codex 뿌리 안이면 그 경로, 아니면 null(= 잴 근거가 없다). */
function codexReportedRollout(st: ResumeCheckSt, uuid: string, homes: (owner: string) => string[]): string | null {
  const io = harnessIo("codex");
  const p = String(st.transcript_path || "");
  if (!io || !p || codexRolloutConvId(path.basename(p)) !== uuid) return null;
  const owner = st.owner || "";
  return reportedPathOk(io, p, io.roots(homes(owner), owner)) ? p : null;
}

export async function checkResumeTranscript(st: ResumeCheckSt, uuid: string, nodeId: string | null, deps: ResumeCheckDeps): Promise<ResumeCheck> {
  const harness = st.harness || "claude";
  let codexFile: string | null = null;
  if (harness === "claude") {
    //  작업 폴더를 모르거나 규약이 그 폴더를 정확히 못 짚으면(200자 초과) «없다» 를 말할 자격이 없다 — 빈손은 «못 봤다» 다.
    if (!st.dir || !claudeProjectsDirExact(st.dir)) return "unknown";
  } else if (harness === "codex") {
    codexFile = codexReportedRollout(st, uuid, deps.homes ?? ((o) => ownerHomes(o)));
    if (!codexFile) return "unknown";                                // 경로를 모르거나 남의 것 · 뿌리 밖 — 잴 근거가 없다
  } else {
    return "unknown";                                                // 규약 미실측 — 종전대로 검사 없이 시도한다
  }
  if (nodeId) {
    const kind = await deps.nodeKind(nodeId).catch(() => null);
    if (kind !== "worker") return "unknown";                         // 사람 PC·모르는 노드 — 그 파일은 여기서 안 보인다
  }
  try {
    if (codexFile) {
      const size = await deps.stat(codexFile);
      return size !== null && size > 0 ? "present" : "absent";       // 0바이트는 이어 열 대화가 없다
    }
    const io = harnessIo(harness);
    if (!io) return "absent";
    const found = await locateTranscript(
      io,
      { cwd: st.dir || "", convId: uuid, owner: st.owner || "", reportedPath: st.transcript_path || null },
      deps.stat,
    );
    return found && found.size > 0 ? "present" : "absent";
  } catch { return "unknown"; }                                      // 중계 실패 = «못 봤다»(#2257 과 같은 규율)
}
