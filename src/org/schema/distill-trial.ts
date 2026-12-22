// org 스키마 조각 — distill-trial(#6126): **가벼운 증류 시험 실행**의 기록.
//
//  가벼운 증류(서버가 순서를 쥐고 모델은 판단과 글만 낸다 — apps/builtin/distill/server/distill/lean)를 시험 모드로 한 번 돌린 결과다. 시험은 아무것도
//   저장하지 않으므로(지식 · 자료↔지식 연결 · 판정 기록 없음) 결과가 남는 자리는 여기뿐이다.
//   · status  — queued → running → done | failed. 요청이 접수하고 응답한 뒤에 뒤에서 돈다(2단계 한 건이 30~70초).
//   · input   — 무엇을 돌렸나(증류기 key · 자료 id · 모델 · 다시 보는 모델 · 추론 강도 · 뺀 지식 옵션).
//   · result  — 단위별 판정 · 초안 · 서버 검증 · 호출별 토큰과 시간(lean/run.ts LeanResult). 초안 본문이 들어 있어 수십 KB 가 된다.
//   · error   — 실행 자체가 실패했을 때의 까닭(자격 없음 등). 모델 호출 하나가 실패한 것은 result.calls 에 남는다.
//  tenant_id 칸과 테넌트 격리 정책(tenant_isolation)은 여기 적지 않는다 — 공용 DB 마이그레이션이 새 표를 훑어 붙인다(db/tenant-column.ts ·
//   org/tenancy). id 는 전역 시퀀스라 다른 테넌트와 겹치지 않는다. QA 공용 DB 에서 칸 · RLS 강제 · 정책이 붙은 것을 확인했다(2026-12-12).
import type { Pool } from "pg";
import { ensureCheck } from "./ddl-util.js";

export async function initDistillTrial(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_distill_trial(
      id BIGSERIAL PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'queued',
      requester TEXT NOT NULL,
      input JSONB NOT NULL DEFAULT '{}'::jsonb,
      result JSONB,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ);
    ${ensureCheck("org_distill_trial", { org_distill_trial_status_chk: "status IN ('queued','running','done','failed')" })}
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_distill_trial_created_idx ON org_distill_trial(created_at DESC);`);
}
