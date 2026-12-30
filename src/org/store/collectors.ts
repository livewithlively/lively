// org_collector — **수집기 인스턴스** 레지스트리(#1419 T1). org_connector(system PK = 종류당 1개)의 후계.
//
//  이 파일이 소유하는 것: 목록 뷰(시크릿 값 비노출) · upsert(필드 SoT 검증 + 시크릿 암호화) · 삭제 ·
//   자동 싱크 잡(org_cron) 동기 · **레거시 마이그레이션**.
//  이 파일이 소유하지 않는 것: 런타임 해소(connectors/config.ts) · 실행(run-tracker) · 프리셋 정의(T2).
//
//  ⚠ org_connector 와의 관계 — 지우지 않고 **폴백원으로 남긴다**. 마이그레이션이 그 행을 여기로 복사하되
//   원본을 삭제하지 않으므로, 롤백(구 코드 배포)해도 종전 그대로 동작한다. 이 되돌릴 수 있음이 무중단의 실체다.
import { dataStores } from "../../db/data-stores.js";
import { failReason } from "./run-fail-reason.js";
import type { PoolClient } from "pg";
import { itemsPool } from "../../db/client.js";
import { requireConnectionOwner } from "../../auth/member-operation.js";
import { CONNECTOR_SPECS, type ConnectorField } from "../../connectors/config.js";
import { encryptSecret, secretsEnabled } from "../credentials/secret-box.js";
import { collectorPresetCatalog, type ResolvedPreset } from "./collector-presets.js";
import { audit } from "./audit.js";
import { managedMode } from "../tenancy/state.js";

/** 관리탭용 수집기 뷰 — 시크릿 '값'은 절대 담기지 않는다(설정 여부만). */
export interface CollectorView {
  id: number;
  key: string;
  preset_key: string;
  instance_key: string;
  label: string;
  enabled: boolean;
  config: Record<string, string>;
  secretsSet: Record<string, boolean>;
  sync_interval_sec: number;
  output_mode: string;
  output_config: Record<string, unknown>;
  note: string | null;
  sort: number;
  updated_at: string | null;
  /**
   * (#5999) 단위 관리 수집기인가 — «인증 하나» 를 대표하고, 무엇을 읽을지는 수집 단위 표의 담당 판정이 정한다.
   *  연결 화면 토글이 만든 수집기만 true. 손으로 만든 수집기는 false(제 설정 범위를 통째로 읽는다).
   */
  unit_managed: boolean;
  /** 프리셋에서 파생 — 폼을 그리는 데 필요한 것들(프론트가 프리셋 표를 따로 안 들고 있게). */
  preset_label: string;
  fields: ConnectorField[];
  guide?: { intro?: string; steps: string[]; url?: string };
  /** 마스터키(CONNECTOR_SECRET_KEY) 설정 여부 — 관리탭 안내용. */
  secrets_enabled: boolean;
  /** 자동 싱크 잡 상태(org_cron). auto_disabled_at — 연속 실패로 서킷 브레이커가 끈 시각(사람이 끈 것과 가른다). */
  sync_job: {
    enabled: boolean; interval_sec: number;
    fail_streak: number; auto_disabled_at: string | null; auto_disabled_reason: string | null;
  } | null;
  /** 최근 실행(connector_run) 요약 — 목록에서 '도는지'가 바로 보이게. */
  /** error — 실패했을 때 사람이 읽을 사정 한 줄(#4135 · 목록의 둘째 줄이 원인을 바로 말한다). 성공이면 null. */
  last_run: { id: number; status: string; mode: string; started_at: string; finished_at: string | null; error?: string | null } | null;
}

/**
 * (#5999) 이 사람의 수집기를 찾는다(순수) — 사람마다 하나인 앱에서.
 *  ① 그 사람의 연결로 도는 수집기(token_source = member:<그 사람>) — 사람마다 하나가 되기 전에 만들어진 옛 단일 수집기
 *     (`<instance>`)도 여기 걸린다. 그 수집기는 지금 주인의 것으로 남아 읽은 위치를 그대로 잇는다(이름을 바꾸면 처음부터 다시 읽는다).
 *  ② 없으면 그 사람 전용 키(`<instance>:<구성원 id>`)의 수집기(연결을 바꿔 token_source 가 비었더라도 제 것이다).
 *  남의 연결로 도는 옛 단일 수집기는 내 것이 아니다 — 내가 켜면 내 것이 따로 생긴다(갈아끼우지 않는다).
 */
export function findMemberCollector<C extends Pick<CollectorView, "preset_key" | "instance_key" | "config">>(
  all: readonly C[], preset: string, instance: string, memberId: string,
): C | undefined {
  const family = all.filter((c) => c.preset_key === preset && (c.instance_key === instance || c.instance_key.startsWith(`${instance}:`)));
  return family.find((c) => c.config?.token_source === `member:${memberId}`)
    ?? family.find((c) => c.instance_key === `${instance}:${memberId}`);
}

/**
 * (#5999) 토글이 수집기를 저장할 때 «단위 관리» 표시를 어떻게 줄지(순수).
 *  **새로 만들 때만** 단위 관리 수집기로 만든다. 이미 있던 수집기는 다시 켜도 표시를 건드리지 않는다(빈 객체 = 지금 값 유지) —
 *  잘 돌던 워크스페이스의 수집기가 배포나 다시 켜기만으로 새 방식(맡은 단위만 읽기 · 단위 공개범위)으로 넘어가면 안 된다.
 */
export function unitManagedOnSave(existing: unknown, wanted = true): { unit_managed?: true } {
  return wanted && !existing ? { unit_managed: true } : {};
}

/** 수집기의 자동 싱크 크론 잡 id — 인스턴스마다 하나. 구 `sync-<system>` 과 네임스페이스가 갈린다. */
export function collectorJobId(id: number): string {
  return `collector-${id}`;
}

/**
 * 자동 수집이 멈춰 있나(#5040, 순수 함수) — 수집기는 켜져 있는데 그 주기 잡을 서킷 브레이커가 끈 상태.
 *  연결 화면·연결 상태는 수집기의 enabled 만 보고 «모으는 중» 이라 말해 왔다(셀프호스트 실측 2026-10-26:
 *  슬랙 두 수집기와 리니어가 자동 정지된 채 «수집 중» 이었고 자료는 0건·이틀째 정지).
 *  잡이 켜져 있는데 auto_disabled_at 만 남은 행은 멈춘 게 아니다(예전 다시 켜기가 흔적을 안 지웠다) — 잡의 enabled 도 본다.
 */
export function collectorStalled(c: Pick<CollectorView, "enabled" | "sync_job">): boolean {
  return c.enabled && !!c.sync_job && !c.sync_job.enabled && !!c.sync_job.auto_disabled_at;
}

/** 멈춘 수집기를 사람에게 한 줄로(순수 함수) — 무엇이 몇 번 실패했고 마지막에 왜였는지, 그리고 다시 켜는 길. */
export function collectorStallNote(c: Pick<CollectorView, "enabled" | "sync_job" | "label" | "last_run">): string | null {
  if (!collectorStalled(c)) return null;
  const n = c.sync_job?.fail_streak ?? 0;
  const why = c.last_run?.status === "error" && c.last_run.error ? ` 마지막 오류: ${c.last_run.error}` : "";
  return `«${c.label}» 자동 수집이 멈췄습니다 — ${n > 0 ? `연속 ${n}회 ` : ""}실패해서 자동으로 껐습니다.${why} 원인을 고친 뒤 수집을 다시 켜면 이어서 모읍니다.`;
}

/**
 * 프리셋 해소 — **내장 ∪ 커스텀** 통합 카탈로그(#1419 T2). 한 번 읽어 Map 으로 넘겨 쓴다
 *  (목록 렌더에서 수집기마다 카탈로그를 다시 읽지 않게).
 */
async function presetMap(): Promise<Map<string, ResolvedPreset>> {
  return new Map((await collectorPresetCatalog()).map((p) => [p.key, p]));
}

export async function listCollectors(): Promise<CollectorView[]> {
  const presets = await presetMap();
  const r = await itemsPool.query(
    `SELECT id, key, preset_key, instance_key, label, enabled, config, secrets,
            sync_interval_sec, output_mode, output_config, sort, note, updated_at, unit_managed
       FROM org_collector ORDER BY sort, id`);

  // 자동 싱크 잡 — 수집기 켬 = 싱크 돎이 화면에서 검증되게 함께 준다(#586 계승).
  const jobs = new Map<string, NonNullable<CollectorView["sync_job"]>>();
  try {
    const jr = await itemsPool.query(
      `SELECT id, enabled, interval_sec, fail_streak, auto_disabled_at, auto_disabled_reason
         FROM org_cron WHERE id LIKE 'collector-%'`);
    for (const row of jr.rows as Array<Record<string, unknown>>) {
      jobs.set(String(row.id), {
        enabled: Boolean(row.enabled), interval_sec: Number(row.interval_sec),
        fail_streak: Number(row.fail_streak ?? 0),
        auto_disabled_at: row.auto_disabled_at ? String(row.auto_disabled_at) : null,
        auto_disabled_reason: (row.auto_disabled_reason as string | null) ?? null,
      });
    }
  } catch { /* org_cron 미생성 — 무시 */ }

  // 최근 실행 — 수집기별 1건. 수집기마다 LIMIT 1 로 인덱스를 탄다(DISTINCT ON 은 전 실행 행을 정렬한다 — unit-store loadCollectors 와 같은 이유).
  const lastRuns = new Map<number, CollectorView["last_run"]>();
  try {
    const rr = await itemsPool.query(
      `SELECT c.id AS collector_id, x.id, x.status, x.mode, x.started_at, x.finished_at,
              CASE WHEN x.status = 'error' THEN right(x.log, 2000) END AS log_tail
         FROM unnest($1::bigint[]) AS c(id)
         CROSS JOIN LATERAL (
           SELECT id, status, mode, started_at, finished_at, log FROM connector_run
            WHERE collector_id = c.id ORDER BY started_at DESC LIMIT 1) x`,
      [r.rows.map((row: Record<string, unknown>) => Number(row.id))]);
    for (const row of rr.rows as Array<Record<string, unknown>>) {
      lastRuns.set(Number(row.collector_id), {
        id: Number(row.id), status: String(row.status), mode: String(row.mode),
        started_at: String(row.started_at), finished_at: row.finished_at ? String(row.finished_at) : null,
        error: String(row.status) === "error" ? (failReason(row.log_tail as string | null) || null) : null,
      });
    }
  } catch { /* connector_run 미생성(한 번도 안 돈 배포) — 무시 */ }

  const secEnabled = secretsEnabled();
  return r.rows.map((row: Record<string, unknown>) => {
    const spec = presets.get(String(row.preset_key)) ?? null;
    const fields = spec?.fields ?? [];
    const rowConfig = (row.config as Record<string, unknown>) ?? {};
    const rowSecrets = (row.secrets as Record<string, unknown>) ?? {};
    const config: Record<string, string> = {};
    const secretsSet: Record<string, boolean> = {};
    for (const f of fields) {
      if (f.secret) secretsSet[f.key] = Boolean(rowSecrets[f.key]);
      else config[f.key] = String(rowConfig[f.key] ?? "");
    }
    const id = Number(row.id);
    return {
      id, key: String(row.key), preset_key: String(row.preset_key), instance_key: String(row.instance_key),
      // 이름이 비면 프리셋 이름으로 — 목록에 'null' 이 뜨지 않게(비개발자 화면 요구).
      label: String(row.label ?? "") || spec?.label || String(row.preset_key),
      enabled: Boolean(row.enabled), config, secretsSet,
      sync_interval_sec: Number(row.sync_interval_sec ?? 600),
      output_mode: String(row.output_mode ?? "preset"),
      output_config: (row.output_config as Record<string, unknown>) ?? {},
      note: (row.note as string) ?? null, sort: Number(row.sort ?? 0),
      updated_at: row.updated_at ? String(row.updated_at) : null,
      unit_managed: row.unit_managed === true,
      preset_label: spec?.label ?? String(row.preset_key),
      fields, guide: spec?.guide,
      secrets_enabled: secEnabled,
      sync_job: jobs.get(collectorJobId(id)) ?? null,
      last_run: lastRuns.get(id) ?? null,
    };
  });
}

export interface CollectorUpsertInput {
  id?: number;
  key?: string;
  preset_key?: string;
  instance_key?: string;
  label?: string | null;
  enabled?: boolean;
  config?: Record<string, string>;
  secrets?: Record<string, string>;  // 미전송/빈 = 미변경(기존 암호문 유지)
  sync_interval_sec?: number;
  output_mode?: string;
  output_config?: Record<string, unknown>;
  sort?: number;
  note?: string | null;
  /** (#5999) 단위 관리 수집기 표시 — 생략하면 지금 값 유지(새 수집기는 false). 연결 화면 토글만 true 로 준다. */
  unit_managed?: boolean;
}

/** key 슬러그 정규화 — URL·잡 id 에 들어가므로 좁게 잡는다. */
function normKey(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
}

/**
 * 이름 미지정 시 자동 key — `slack` · `slack-2` · `slack-3` … (그 프리셋의 첫 인스턴스는 접미 없음).
 *  사람이 읽는 자리(URL·크론 잡 id·로그·감사)에 그대로 박히므로 순번이 타임스탬프보다 낫다.
 */
async function nextAutoKey(presetKey: string): Promise<string> {
  const base = normKey(presetKey) || "collector";
  const taken = new Set((await itemsPool.query<{ key: string }>(
    `SELECT key FROM org_collector WHERE key = $1 OR key LIKE $2`, [base, `${base}-%`])).rows.map((r) => r.key));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${taken.size + 1}`; // 도달 불가에 가까운 백스톱
}

export async function upsertCollector(input: CollectorUpsertInput, actor?: string, source?: string, member?: string): Promise<CollectorView> {
  const cur = input.id
    ? (await itemsPool.query(
        `SELECT id, key, preset_key, instance_key, label, enabled, config, secrets, sync_interval_sec,
                output_mode, output_config, sort, note, unit_managed FROM org_collector WHERE id=$1`, [input.id])).rows[0] as Record<string, unknown> | undefined
    : undefined;
  if (input.id && !cur) throw new Error(`수집기를 찾을 수 없습니다: id=${input.id}`);
  if (member !== undefined) requireConnectionOwner(member, input, cur?.config);

  const presetKey = String(input.preset_key ?? cur?.preset_key ?? "");
  const spec = (await presetMap()).get(presetKey) ?? null;
  if (!spec) throw new Error(`알 수 없는 프리셋: ${presetKey || "(미지정)"}`);
  if (!spec.enabled) throw new Error(`프리셋 '${presetKey}' 가 꺼져 있어 새 수집기를 만들 수 없습니다`);

  // key 자동 생성 — 이름이 한국어면 슬러그가 통째로 비므로(정규화가 a-z0-9 만 남긴다) 프리셋 + 순번으로 짓는다.
  //  타임스탬프를 쓰면 `slack-1785728013251` 같은 게 URL·잡 id·로그에 그대로 박혀 사람이 읽을 수 없다.
  let key = normKey(String(input.key ?? cur?.key ?? ""));
  if (!key) key = await nextAutoKey(presetKey);
  // 커서 네임스페이스는 **만든 뒤 바꾸지 않는다** — 바꾸면 그 수집기가 커서를 잃고 전체 재수집한다.
  //  그래서 신규 생성 시에만 입력을 받고, 기존 행은 저장 페이로드에 뭐가 오든 현재 값을 지킨다.
  const instanceKey = cur
    ? String(cur.instance_key)
    : (String(input.instance_key ?? "").trim() || (key === presetKey ? "_" : key));

  const config: Record<string, unknown> = { ...((cur?.config as Record<string, unknown>) ?? {}) };
  const secrets: Record<string, unknown> = { ...((cur?.secrets as Record<string, unknown>) ?? {}) };
  for (const f of spec.fields) {
    if (f.secret) {
      const v = input.secrets?.[f.key];
      if (v === undefined || v === "") continue; // 미전송/빈 = 미변경(실수로 지우지 않음)
      if (!secretsEnabled()) throw new Error("CONNECTOR_SECRET_KEY 미설정 — 시크릿을 저장하려면 게이트웨이 .env 에 설정하세요 (openssl rand -hex 32).");
      secrets[f.key] = encryptSecret(v);
    } else {
      const v = input.config?.[f.key];
      if (v === undefined) continue;
      if (v === "") delete config[f.key]; else config[f.key] = v;
    }
  }

  const enabled = input.enabled ?? Boolean(cur?.enabled) ?? false;
  const label = input.label === undefined ? ((cur?.label as string) ?? null) : input.label;
  const note = input.note === undefined ? ((cur?.note as string) ?? null) : input.note;
  const interval = Math.min(604_800, Math.max(60, Number(input.sync_interval_sec ?? cur?.sync_interval_sec ?? 600) || 600));
  const outputMode = String(input.output_mode ?? cur?.output_mode ?? "preset");
  const outputConfig = input.output_config ?? ((cur?.output_config as Record<string, unknown>) ?? {});
  const sort = Number(input.sort ?? cur?.sort ?? 0) || 0;
  const unitManaged = input.unit_managed ?? (cur?.unit_managed === true);

  let id: number;
  if (cur) {
    await dataStores.brain(itemsPool).query(
      `UPDATE org_collector SET key=$2, label=$3, enabled=$4, config=$5::jsonb, secrets=$6::jsonb,
              sync_interval_sec=$7, output_mode=$8, output_config=$9::jsonb, sort=$10, note=$11,
              unit_managed=$13, version=version+1, updated_at=now(), updated_by=$12
         WHERE id=$1`,
      [cur.id, key, label, enabled, JSON.stringify(config), JSON.stringify(secrets),
       interval, outputMode, JSON.stringify(outputConfig), sort, note, actor ?? null, unitManaged]);
    id = Number(cur.id);
  } else {
    const ins = await dataStores.brain(itemsPool).query(
      `INSERT INTO org_collector(key, preset_key, instance_key, label, enabled, config, secrets,
                                 sync_interval_sec, output_mode, output_config, sort, note, created_by, updated_by, unit_managed)
         VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10::jsonb,$11,$12,$13,$13,$14) RETURNING id`,
      [key, presetKey, instanceKey, label, enabled, JSON.stringify(config), JSON.stringify(secrets),
       interval, outputMode, JSON.stringify(outputConfig), sort, note, actor ?? null, unitManaged]);
    id = Number((ins.rows[0] as { id: string | number }).id);
  }

  await syncCollectorJob(id, { presetKey, label: label || spec.label, enabled, interval }, actor);
  if (cur?.enabled && !enabled) await stopRunningCollectorRuns(id, actor);

  // 감사 — 시크릿 '값'은 스냅샷에 넣지 않는다(설정된 키 목록만).
  const auditBefore = cur
    ? { key: cur.key, enabled: cur.enabled, config: cur.config, secretKeys: Object.keys((cur.secrets as object) ?? {}), note: cur.note }
    : null;
  await audit("org_collector", String(id), cur ? "update" : "insert", auditBefore,
    { key, preset_key: presetKey, instance_key: instanceKey, enabled, config, secretKeys: Object.keys(secrets), note }, actor, source);

  const view = (await listCollectors()).find((c) => c.id === id);
  return view as CollectorView;
}

/**
 * 첫 수집을 그 자리에서 시작한다 — «켰다» 와 «돈다» 사이를 사람이 짐작하지 않게(#1631, 원준님 2026-08-31).
 *  ⚠ 동적 import 다. 이 모듈은 store 층이고 run-tracker 는 connectors 층이라, 정적으로 얹으면 층이
 *   거꾸로 물린다. 부를 때만 끌어오면 모듈 적재 순서에 영향이 없다.
 *  ⚠ await 하지 않는다(호출부가 `void`). 백필은 길 수 있고, 켜기 응답이 그것을 기다리면 안 된다 —
 *   startConnectorRun 자체가 run_id 를 즉시 주고 뒤는 백그라운드로 도는 계약이다.
 */
async function kickFirstSync(id: number, presetKey: string, actor?: string): Promise<void> {
  try {
    const { startConnectorRun } = await import("../../connectors/run-tracker.js");
    const run = await startConnectorRun(presetKey, { trigger: "manual", startedBy: actor ?? null, collectorId: id });
    console.info(`[collector] 첫 수집 시작 id=${id} preset=${presetKey} run=${run.runId}${run.alreadyRunning ? " (이미 도는 중)" : ""}`);
  } catch (e) {
    // 비치명 — 켜기는 이미 성공했다. 스케줄러가 다음 틱에 같은 일을 한다.
    console.warn(`[collector] 첫 수집 시작 실패(비치명) id=${id}:`, (e as Error)?.message);
  }
}

/**
 * 주기 full 스윕을 둘 프리셋과 그 주기(순수 함수).
 *  · notion 매일 — 댓글 단독 변경·아카이브 전파·search 인덱싱 장기 지연(#586).
 *  · slack 매주, 셀프호스트만(#5040) — 기록 스윕의 증분은 THREAD_LOOKBACK(30일) 안의 스레드만 다시 보므로, 그보다
 *    오래된 스레드의 새 답글과 편집은 full 이 메운다. 매일이 아닌 이유: full 은 답글 달린 스레드마다 replies 를
 *    한 번씩 부른다(첫 수집과 같은 비용). 매니지드엔 두지 않는다 — 라이블리 앱은 여러 워크스페이스에 설치되는
 *    배포 앱이라 슬랙 기록 API 제한(분당 1회·15건, 2025-05-29~ 신규 설치)을 받고, 그 속도로는 full 이 일주일
 *    안에 끝나지 않는다. 그동안 같은 수집기의 증분이 중복 가드에 막힌다.
 */
export function fullSweepOf(presetKey: string, managed: boolean): { intervalSec: number; label: string } | null {
  if (presetKey === "notion") return { intervalSec: 86_400, label: "일일 전체 스윕(아카이브·완결성)" };
  if (presetKey === "slack" && !managed) return { intervalSec: 604_800, label: "주간 전체 스윕(오래된 스레드의 새 답글·편집)" };
  return null;
}

// 다른 설치의 전체 수집을 이어받지 않도록 계정 저장 트랜잭션 안에서 이전 수집과 예약을 멈춘다.
export async function pauseGithubCollectors(db: PoolClient, owner: string, installation: string | null, member: string): Promise<number[]> {
  const previous = await db.query(
    `SELECT meta->>'github_installation_id' AS installation FROM member_secret
      WHERE owner=$1 AND kind='github_pat' AND scope_key='' FOR UPDATE`, [owner]);
  if (installation && previous.rows[0]?.installation === installation) return [];
  const changed = await dataStores.brain(db).query(
    `UPDATE org_collector SET enabled=false, version=version+1, updated_at=now(), updated_by=$2
      WHERE preset_key='github' AND enabled AND config->>'token_source'=$1
        AND lower(coalesce(nullif(trim(config->>'host'), ''), 'github.com'))='github.com'
      RETURNING id`, [owner, member]);
  const ids = changed.rows.map(r => Number(r.id));
  if (!ids.length) return [];
  await dataStores.agents(db).query("UPDATE org_cron SET enabled=false WHERE id = ANY($1::text[])",
    [ids.flatMap(id => [collectorJobId(id), collectorJobId(id) + "-full"])]);
  for (const id of ids) await audit("org_collector", String(id), "update", { enabled: true }, { enabled: false },
    member, "github-account-changed", db);
  return ids;
}

/**
 * 자동 싱크 잡 동기 — 수집기 활성화 = 싱크가 그냥 돈다(#586 계승, 인스턴스별로).
 *  이미 있으면 enabled·주기만 갱신하고 나머지(관리자가 조정한 파라미터)는 보존. 실패는 비치명(저장은 성공).
 */
async function syncCollectorJob(
  id: number, spec: { presetKey: string; label: string; enabled: boolean; interval: number }, actor?: string,
): Promise<void> {
  const jobId = collectorJobId(id);
  try {
    if (spec.enabled) {
      //  ⚠ 켤 때 서킷 브레이커도 함께 푼다(#5040 — cron-store upsertCronJob·updateCronJob 과 같은 규칙).
      //   종전엔 enabled 만 true 로 돌려 fail_streak 이 임계 위에 남았다 → 저장 직후 한 번만 실패해도 곧바로
      //   다시 자동 정지됐다(셀프호스트 실측 2026-10-26: 관리자가 슬랙 수집기를 저장 → 20초 뒤 6번째 실패로 재정지).
      const up = await dataStores.agents(itemsPool).query(
        `INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by)
           VALUES($1,$2,'connector_sync',$3::jsonb,$4,true,$5)
         ON CONFLICT (tenant_id, id) DO UPDATE SET label=EXCLUDED.label, params=EXCLUDED.params,
           interval_sec=EXCLUDED.interval_sec, enabled=true,
           fail_streak=0, auto_disabled_at=NULL, auto_disabled_reason=NULL
         RETURNING last_run_at`,
        [jobId, `${spec.label} 자동 수집`, JSON.stringify({ collector_id: id }), spec.interval, actor ?? null]);
      //  ★ 첫 수집은 **켠 그 자리에서** 시작한다(원준님 2026-08-31).
      //   종전엔 잡만 등록하고 스케줄러가 알아채기를 기다렸다. 그래서 켠 사람은 «만들어졌는데 아직 안 돎» 을
      //   보고, 언제 도는지는 주기(10분·30분·하루)를 보고 **짐작**해야 했다 — 하루 주기면 그 짐작이 하루다.
      //   더 나쁜 것은 그 기다림이 스케줄러가 살아 있다는 가정에 얹혀 있다는 점이다: 오늘 게이트웨이가
      //   메모리 압력으로 26번 재시작한 날, 그 가정은 참이 아니었다.
      //   ⚠ **한 번도 안 돈 것만** 민다(last_run_at IS NULL). 이미 돈 수집기를 저장할 때마다 밀면
      //    설정 한 글자 고칠 때마다 전체 백필이 돈다. 재활성화는 스케줄러의 평소 판정에 맡긴다
      //    (마지막 실행이 오래됐으면 그쪽이 다음 틱에 due 로 읽는다).
      //   ⚠ 실패는 비치명이다 — 켜기 자체는 이미 성공했다. 못 밀어도 스케줄러가 결국 돌린다.
      if (!up.rows[0]?.last_run_at) void kickFirstSync(id, spec.presetKey, actor);
      // 주기 full 스윕 — 증분 델타가 구조적으로 못 보는 것들의 수렴 경로(#586). 인스턴스마다 따로 돈다.
      const full = fullSweepOf(spec.presetKey, managedMode());
      if (full) {
        await dataStores.agents(itemsPool).query(
          `INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, created_by)
             VALUES($1,$2,'connector_sync',$3::jsonb,$4,true,$5)
           ON CONFLICT (tenant_id, id) DO UPDATE SET label=EXCLUDED.label, params=EXCLUDED.params, enabled=true,
             fail_streak=0, auto_disabled_at=NULL, auto_disabled_reason=NULL`,
          [`${jobId}-full`, `${spec.label} ${full.label}`,
           JSON.stringify({ collector_id: id, full: true }), full.intervalSec, actor ?? null]);
      }
    } else {
      await dataStores.agents(itemsPool).query(`UPDATE org_cron SET enabled=false WHERE id = ANY($1::text[])`, [[jobId, `${jobId}-full`]]);
    }
  } catch (e) {
    console.warn(`[collector] 자동 싱크 잡 등록 실패(비치명) id=${id}:`, (e as Error)?.message);
  }
}

export async function removeCollector(id: number, actor?: string, source?: string): Promise<void> {
  const cur = (await itemsPool.query(
    `SELECT key, preset_key, instance_key, enabled, config, note FROM org_collector WHERE id=$1`, [id])).rows[0];
  if (!cur) return;
  await dataStores.brain(itemsPool).query(`DELETE FROM org_collector WHERE id=$1`, [id]);
  // 잡도 함께 지운다 — 남으면 없는 수집기를 가리키는 크론이 매 주기 실패한다.
  try {
    await dataStores.agents(itemsPool).query(`DELETE FROM org_cron WHERE id = ANY($1::text[])`, [[collectorJobId(id), `${collectorJobId(id)}-full`]]);
  } catch { /* 비치명 */ }
  await stopRunningCollectorRuns(id, actor);
  // ⚠ connector_state(커서)는 **남긴다** — 같은 instance_key 로 다시 만들면 이어받는다. 실수 삭제의 복구 여지.
  await audit("org_collector", String(id), "delete", cur, null, actor, source);
}

/**
 * 끄거나 지운 수집기의 진행 중 실행을 멈춘다.
 *  크론 잡만 끄면 이미 돌고 있는 실행은 끝까지 간다 — 최초 전량 수집이면 몇 시간~하루 동안, 사람이 방금 끈
 *  수집기가 계속 자료를 쌓는다(실측: 켠 지 20초 만에 끈 수집기의 첫 실행이 25시간 돌며 약 140만 건을 넣었다).
 *  취소된 실행은 커서를 전진시키지 않으므로 다시 켜면 다음 실행이 그 자리부터 이어 모은다.
 */
export async function stopRunningCollectorRuns(id: number, actor?: string): Promise<void> {
  try {
    const rows = (await itemsPool.query(
      `SELECT id FROM connector_run WHERE collector_id=$1 AND status='running'`, [id])).rows as Array<{ id: string | number }>;
    if (rows.length === 0) return;
    //  동적 import 인 이유는 kickFirstSync 와 같다(store 층이 connectors 층을 정적으로 물지 않는다).
    const { cancelConnectorRun } = await import("../../connectors/run-tracker.js");
    for (const r of rows) await cancelConnectorRun(Number(r.id), actor ?? null);
  } catch (e) {
    //  설정 저장 자체는 이미 끝났다 — 멈추지 못한 실행은 화면의 [중지]로 남긴다(저장을 실패로 돌리지 않는다).
    console.warn(`[collector] 진행 중 실행 중지 실패(비치명) id=${id}:`, (e as Error)?.message);
  }
}

/**
 * 레거시 마이그레이션 — org_connector 1행/시스템 → org_collector 기본 인스턴스(#1419 T1).
 *
 *  불변식 셋:
 *   ① **멱등** — 이미 옮긴 것(preset_key, instance_key='_')이 있으면 건너뛴다. 부팅마다 불려도 안전.
 *   ② **커서 승계** — instance_key='_' 를 그대로 물려받아 connector_state(system,'_') 를 이어 쓴다.
 *      이게 아니면 마이그레이션 직후 전 커넥터가 전체 재수집을 시작한다(고객사 규모에서 수 시간).
 *   ③ **원본 보존** — org_connector 를 지우지 않는다. 구 코드로 롤백해도 그대로 돌고, 해소 폴백원으로도 산다.
 *
 *  구 크론 잡(sync-<system>)은 끈다 — 새 잡(collector-<id>)과 둘 다 켜져 있으면 같은 소스를 두 번 긁는다.
 *  (run-tracker 의 중복 가드가 겹침 자체는 막지만, 매 주기 헛도는 잡을 남길 이유가 없다.)
 */
export async function migrateConnectorsToCollectors(actor = "system:migration"): Promise<{ migrated: string[] }> {
  const migrated: string[] = [];
  let rows: Array<Record<string, unknown>>;
  try {
    rows = (await itemsPool.query(
      `SELECT system, enabled, config, secrets, note FROM org_connector`)).rows as Array<Record<string, unknown>>;
  } catch { return { migrated }; } // org_connector 부재(신규 설치) — 옮길 것이 없다
  if (!rows.length) return { migrated };

  for (const row of rows) {
    const system = String(row.system);
    // 레거시 행은 언제나 **내장** 커넥터다(org_connector 는 CONNECTOR_SPECS 로만 채워졌다) — 커스텀 카탈로그를
    //  볼 이유가 없고, 보면 안 된다(같은 이름의 커스텀 프리셋이 마이그레이션 대상을 바꿔치기할 여지).
    if (!CONNECTOR_SPECS[system]) continue; // 코드에서 사라진 커넥터의 잔존 행 — 되살리지 않는다
    const exists = await itemsPool.query(
      `SELECT 1 FROM org_collector WHERE preset_key=$1 AND instance_key='_'`, [system]);
    if (exists.rows.length) continue; // ① 멱등

    const enabled = Boolean(row.enabled);
    // 구 주기: notion 만 별도 full 잡을 뒀고 본 잡은 전부 600초였다(upsertConnector). 그 값을 승계한다.
    const prevJob = await itemsPool.query(
      `SELECT interval_sec FROM org_cron WHERE id=$1`, [`sync-${system}`]).catch(() => ({ rows: [] as unknown[] }));
    const interval = Number((prevJob.rows[0] as { interval_sec?: number } | undefined)?.interval_sec ?? 600) || 600;

    const ins = await dataStores.brain(itemsPool).query(
      `INSERT INTO org_collector(key, preset_key, instance_key, label, enabled, config, secrets,
                                 sync_interval_sec, sort, note, created_by, updated_by)
         VALUES($1,$1,'_',$2,$3,$4::jsonb,$5::jsonb,$6,0,$7,$8,$8)
       ON CONFLICT (tenant_id, preset_key, instance_key) DO NOTHING
       RETURNING id`,
      [system, CONNECTOR_SPECS[system]?.label ?? system, enabled,
       JSON.stringify(row.config ?? {}), JSON.stringify(row.secrets ?? {}), interval, row.note ?? null, actor]);
    const id = Number((ins.rows[0] as { id?: string | number } | undefined)?.id ?? 0);
    if (!id) continue; // 경합(다른 부팅이 먼저 넣음) — 멱등하게 넘어간다

    await syncCollectorJob(id, { presetKey: system, label: CONNECTOR_SPECS[system]?.label ?? system, enabled, interval }, actor);
    // 구 잡 정지 — 새 잡이 같은 일을 한다(원본 행은 ③에 따라 보존하지만, 잡이 둘일 이유는 없다).
    try {
      await dataStores.agents(itemsPool).query(`UPDATE org_cron SET enabled=false WHERE id = ANY($1::text[])`,
        [[`sync-${system}`, `sync-${system}-full`]]);
    } catch { /* 비치명 */ }
    migrated.push(system);
  }
  if (migrated.length) console.warn(`[collector] 레거시 커넥터 → 수집기 마이그레이션: ${migrated.join(", ")}`);
  return { migrated };
}
