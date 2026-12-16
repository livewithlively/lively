import { saveDistiller } from "../store/ingest.js";
import { importDraft } from "./import-presets.js";

// 수집 경로마다 같은 기본값을 쓴다. 처음에만 켜며 실행 계정과 주기는 워크스페이스 설정을 따른다.
// saveDistiller가 공통 예약을 보장한다. 별도 예약으로 사람이 꺼 둔 정기 실행을 우회하지 않는다.
export async function ensureImportDistiller(
  app: string, actor: string, source: string, via: "collector" | "member_ai" = "collector",
) {
  const draft = importDraft(app, via);
  if (!draft) return null;
  try {
    const result = await saveDistiller({ ...draft, enabled: true, requester: null },
      actor, `collect-toggle:${source}`, { createOnly: true });
    return { key: draft.key, enabled: !!result.row.enabled, job_plan: result.job_plan };
  } catch {
    // 수집은 이미 켜졌다. 응답에는 실패한 단계만 싣고 원문이나 연결 정보는 남기지 않는다.
    console.warn(`[distill] 기본 증류기 ${draft.key} 준비 실패`);
    return { key: draft.key, error: "setup_failed" as const };
  }
}
