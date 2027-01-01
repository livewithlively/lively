import type { Pool } from "pg";

// 감사 이력과 조회 경로를 분리한다. 실제 삭제가 진행 중인 동안만 원본 앱에 복구 자료를 둔다.
// 이전 판의 완전 삭제도 감사 내용을 비운다. 이 경우에도 복구 자료가 남아서는 안 된다.
export async function initRecoveries(db: Pool): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS project_recovery (
      audit_id BIGINT PRIMARY KEY REFERENCES org_content_audit(id) ON DELETE CASCADE,
      data JSONB NOT NULL);
    CREATE TABLE IF NOT EXISTS brain_recovery (
      audit_id BIGINT PRIMARY KEY REFERENCES org_content_audit(id) ON DELETE CASCADE,
      data JSONB NOT NULL);
    CREATE OR REPLACE FUNCTION purge_content_recovery() RETURNS TRIGGER
      LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
      BEGIN
        IF OLD.entity = 'project' THEN
          DELETE FROM public.project_recovery WHERE audit_id=OLD.id;
        ELSIF OLD.entity IN ('source','knowledge','category') THEN
          DELETE FROM public.brain_recovery WHERE audit_id=OLD.id;
        END IF;
        RETURN NEW;
      END $fn$;
    DO $create$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='org_content_audit'::regclass
                     AND tgname='purge_content_recovery') THEN
        CREATE TRIGGER purge_content_recovery AFTER UPDATE OF before ON org_content_audit
          FOR EACH ROW WHEN (OLD.before IS NOT NULL AND NEW.before IS NULL AND OLD.op='delete')
          EXECUTE FUNCTION purge_content_recovery();
      END IF;
    END $create$;
  `);
}
