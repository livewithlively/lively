// 커넥터 증분 싱크 — 모든 커넥터(커서 기반). 스케줄러 action='connector_sync' 가 서브프로세스로 호출.
//  사용: node --env-file-if-exists=.env dist/connectors/run-sync.js <system> [--full]
//    <system> = clickup | slack | discord | notion | …(레지스트리). --full = 커서 무시 전체 재수집(부트스트랩).
//  필요 env: ITEMS_DATABASE_URL (+커넥터 토큰 — 관리탭 org_connector 또는 .env, connectors/config.ts 해소).
//
//  이 파일은 **오케스트레이터**다 — 커넥터가 뭔지 모른다(#1313 R44). 커넥터별 특례(원장 로드·링크 물질화·
//  아카이브 스윕 등)는 전부 SPI 라이프사이클 훅(types.ts: prepareSync/runStats/postSync)으로 소유 모듈에 있다.
//  새 커넥터 추가 = 모듈 1개 + connectors/index.ts 등록. 여기 손댈 일 없음.
//
//  두 경로:
//   · clickup — 특수(List 나열 + folderless/archived 패스 + team date_updated_gt). instance=teamId 단위 커서.
//   · 그 외   — generic 증분: connector_state(system,'_') 커서 → backfill({since}) → max 관측시각으로 커서 전진.
//
//  멱등: 아이템은 (system,instance,external_id) upsert — 두 번 돌려도 중복 없음(라우팅에 따라 project/knowledge/source).
//  커서는 **모든 단계 성공 후에만** 전진 — 중도 실패 run 은 같은 윈도를 다음 run 이 재폴링한다(유실 없음 불변식, CTO wiki-sync 동일).
//   그 판정은 sync-cursor.planCursorWrite(순수·단위테스트) 한 곳에 있고, 커넥터는 postSync 반환값으로만 개입한다.
import { dataStores } from "../db/data-stores.js";
import {
  ingestItems,
  getConnectorState, setConnectorState,
  type RawItem,
} from "../items/store.js";
import { itemsPool } from "../db/client.js";
import { SweepProgress, parseSweepState } from "./sweep-progress.js";
import { flushProjectEmbeds } from "../v6/connector-mirror.js"; // #624 미러 프로젝트 재임베딩(배치 후 flush)
import { initAllSchemas } from "../boot/schemas.js";
import { loadEnterprise } from "../enterprise/load.js";
import { connectors } from "./index.js";
import { runClickupSync } from "./clickup/sync.js";
import { CURSOR_EPSILON_MS, eventsFrom, planCursorWrite } from "./sync-cursor.js";
import { bindCollector, collectorClaimKey, collectorInstanceKey, setScopeOverride } from "./config.js";
import { beginUnitRun, type UnitRun } from "./unit-run.js";
import { logger } from "../log.js";
import { installOrphanGuard, type OrphanGuard } from "./orphan-guard.js";

const name = process.argv[2];
const fullFlag = process.argv.includes("--full");
// --collector <id> (#1419 T1) — 이 실행이 대리하는 수집기 인스턴스. 없으면 레거시 단일 인스턴스 모드.
const collectorArgIdx = process.argv.indexOf("--collector");
const collectorId = collectorArgIdx >= 0 ? Number(process.argv[collectorArgIdx + 1]) : 0;
// --run <id> (#3994 T2-a) — 이 실행을 기록하는 connector_run 행. 생존 증거(heartbeat)를 **자식이 직접** 찍는다.
//  종전엔 부모(게이트웨이)가 자식 stdout 을 읽어 1.5초마다 찍었다. 그래서 부모가 재시작하면 하트비트가
//  멈추고, 수집 자식은 부모와 함께 죽지 않으므로 «살아서 긁는 실행» 이 유령으로 판정돼 error 로 닫혔다.
//  번호를 못 받으면(옛 부모·수동 실행) 자기기록을 건너뛴다 — 종전 동작 그대로.
const runArgIdx = process.argv.indexOf("--run");
const runRowId = runArgIdx >= 0 ? Number(process.argv[runArgIdx + 1]) : 0;
// 부모(게이트웨이)를 잃었을 때의 뒷일(#5012) — 파이프 오류를 삼키고, 그 뒤 로그·끝 기록을 run 행에 직접 남긴다.
//  부모가 살아 있는 동안은 아무것도 하지 않는다. 상세 orphan-guard.ts 머리말.
let orphan: OrphanGuard | null = null;

// 이름 검증은 **수집기 바인딩 뒤로** 미룬다(#1419 T2) — 커스텀 프리셋(http/rss/webhook)은 코드 레지스트리에
//  없는 이름이라 여기서 거르면 범용 수집기가 영영 못 뜬다. 프리셋 카탈로그를 봐야 판정할 수 있고,
//  그 카탈로그는 DB 라 스키마 체인 이후에나 읽힌다. 인자 자체가 비었을 때만 즉시 거른다.
if (!name) {
  const known = ["clickup", ...Object.keys(connectors).filter((k) => k !== "clickup")];
  logger.error(`사용: run-sync <${known.join("|")}|커스텀프리셋> [--collector <id>] [--full]`);
  process.exit(1);
}

// 스키마 직렬 체인(item→org→domainmap→v6) — 서버 부팅과 단일 규약(boot/schemas.ts). 단독 CLI(신규 DB)도 성립(멱등).
//  (item: person/connector_state 등 보조 스키마 · org: v6 미러/매핑 적재 전제 · domainmap: activity 등 initV6Schema 의
//   ALTER/FK 선행 의존 · v6: 미러 수용 테이블 project/knowledge/source + PM 계층 #541). quiet — CLI 는 종전대로 무로그.
// Enterprise(src/ee) 적재 — **게이트웨이와 같은 규약**(index.ts 가 부팅에서 하는 일). 없으면 조용히 코어로 진행.
//
//  ⚠ 이게 빠져 있었다(2026-08-25 실측). 그 결과 이 CLI 는 조직이 설정한 **인입 허용선 정책을 통째로
//   무시**했다 — EE 훅이 없으니 규칙이 빈 배열(= 디폴트 auto)로 읽혀, 관리자가 "이건 받지 마라"고 켜 둔
//   게이트가 커넥터 인입에만 적용되지 않았다. #783 의 고아 가드가 그 조용한 우회를 시끄러운 실패로
//   바꿔 놓아 드러났다(수집이 페이지를 다 받고 미러 적재에서 거부). 가드를 끄는 게 아니라 **적재를
//   맞추는 것**이 답이다 — 부모가 집행하는 정책을 자식도 똑같이 집행해야 한다.
await loadEnterprise();

await initAllSchemas({ quiet: true });
// 큐에서 기다리는 동안 사용을 중지했을 수 있다. 자격을 읽거나 커서를 진행하기 전에 다시 확인한다.
await (await import("../apps/optional-package-gate.js")).optionalAppGate.assertConnect();

// 자기기록 — 유령 판정 임계보다 충분히 짧은 주기로 자기 생존을 적는다(#3994 T2-a).
//  unref: 이 타이머가 프로세스 종료를 막지 않는다. 실패는 삼킨다 — 기록이 안 된다고 수집을 멈추지 않는다.
if (Number.isFinite(runRowId) && runRowId > 0) {
  const { HEARTBEAT_STALE_MS } = await import("./run-tracker.js");
  const { childHeartbeatMs } = await import("./sync-outcome.js");
  const beat = setInterval(() => {
    void dataStores.brain(itemsPool).query(`UPDATE connector_run SET heartbeat_at=now() WHERE id=$1 AND status='running'`, [runRowId])
      .catch(() => { /* 비치명 — 다음 주기에 다시 */ });
  }, childHeartbeatMs(HEARTBEAT_STALE_MS));
  beat.unref();
  const { LOG_CAP } = await import("./run-tracker.js");
  orphan = installOrphanGuard({ runId: runRowId, write: (q, p) => dataStores.brain(itemsPool).query(q, p), logCap: LOG_CAP });
}

// ── 수집기 바인딩(#1419 T1) — **첫 설정 해소보다 먼저.** 이 뒤로 모든 resolveConnectorConfig 는 이 인스턴스의
//  config/secrets 를 본다(커넥터 모듈은 그 사실을 모른 채 종전 코드 그대로 돈다). 바인딩 실패는 치명이다 —
//  엉뚱한(레거시) 설정으로 남의 워크스페이스를 긁어 커서를 오염시키느니 실행을 접는 편이 안전하다.
if (collectorId) {
  const cr = await itemsPool.query<{
    preset_key: string; instance_key: string; enabled: boolean;
    output_mode: string; output_config: Record<string, unknown> | null; version: number;
  }>(`SELECT preset_key, instance_key, enabled, output_mode, output_config, version FROM org_collector WHERE id=$1`, [collectorId]);
  const row = cr.rows[0];
  if (!row) { logger.error({ collectorId }, "수집기를 찾을 수 없습니다 — 삭제됐거나 잘못된 id"); process.exit(1); }
  if (row.preset_key !== name) {
    logger.error({ collectorId, expected: row.preset_key, got: name }, "수집기 프리셋과 실행 대상이 다릅니다");
    process.exit(1);
  }
  bindCollector({
    id: collectorId, presetKey: row.preset_key, instanceKey: row.instance_key,
    outputMode: (row.output_mode ?? "preset") as never,
    outputConfig: row.output_config ?? {},
    version: Number(row.version),
  });
  logger.info({ collectorId, preset: row.preset_key, instance: row.instance_key, output: row.output_mode },
    "수집기 인스턴스 바인딩");
}

// ── 이 실행이 쓸 커넥터 해소(#1419 T2) ──
//  내장·복제 프리셋이면 기존 커넥터 모듈, http/rss/webhook 프리셋이면 설정으로 조립한 커넥터가 나온다.
//  둘 다 같은 SPI 라 아래 오케스트레이션(커서·배치·후처리)은 어느 쪽인지 모른다.
//  수집기 없이(레거시 경로) 부른 경우엔 종전대로 코드 레지스트리만 본다.
let activeConnector = connectors[name];
if (collectorId) {
  const { connectorForPresetKey } = await import("./generic/index.js");
  const { resolveConnectorConfig } = await import("./config.js");
  try {
    // 범용 드라이버는 URL·토큰 등 **수집기 설정**을 알아야 조립된다 — 바인딩이 이미 걸려 있어 이 해소가
    //  그 인스턴스의 값을 준다. 내장 프리셋 경로에선 이 값이 쓰이지 않는다(커넥터가 스스로 해소).
    const settings = await resolveConnectorConfig(name);
    const r = await connectorForPresetKey(name, settings, collectorId);
    activeConnector = r.connector;
  } catch (e) {
    logger.error({ err: (e as Error)?.message, preset: name, collectorId }, "수집기 커넥터 해소 실패");
    process.exit(1);
  }
}
if (name !== "clickup" && !activeConnector) {
  logger.error({ name }, "알 수 없는 커넥터·프리셋 — 등록된 프리셋인지 확인하세요");
  process.exit(1);
}

// ⚠ 남은 커넥터 이름 분기 1건(#1313 R44 1단계 잔류) — clickup 만 커서 shape(instance=teamId·tasks_max_updated_ms·
//  lossless_full_done)과 전진 조건(fetch 실패 집계·full 승격)이 generic 시간커서와 달라 훅으로 흡수하지 않았다.
//  구현은 커넥터 모듈(clickup/sync.ts)에 있으므로 '커넥터 추가=모듈 1개'는 성립 — 여기 남은 건 이 진입 한 줄뿐이다.
const failed = name === "clickup" ? await runClickupSync({ fullFlag }) : await runGenericSync(name, activeConnector);
await orphan?.finish(failed ? 1 : 0);
process.exit(failed ? 1 : 0);

// ── generic 증분 — clickup 외 모든 커넥터(slack/discord/notion/…). 커넥터 SPI backfill({since}) 를 커서로 몰아 증분화. ──
//  instance = 수집기 인스턴스의 커서 네임스페이스(#1419 T1). 바인딩이 없으면 종전 그대로 '_'(레거시 단일).
//   수집기가 여럿이면 여기서 갈린다 — 같은 슬랙이라도 인스턴스마다 자기 커서를 갖는다. 갈라 두지 않으면
//   워크스페이스 A 의 진행이 B 의 커서를 앞당겨 **B 가 그 구간을 영영 안 읽는다**(조용한 유실).
//   마이그레이션된 기본 수집기는 instance_key='_' 를 물려받아 종전 커서를 그대로 이어 쓴다(재수집 없음).
//  커서 max_updated_iso = 이번 run 이 관측한 아이템 updated_at(없으면 occurred_at)의 최대(시작한 때를 넘지 않는다). 성공 후에만 전진.
async function runGenericSync(system: string, conn: import("./types.js").Connector): Promise<boolean> {
  const instance = collectorInstanceKey();
  // 수집기 표식(#4059) — 적재가 미러 행에 남기고, 후처리 스윕이 «내 몫» 을 가르는 값. 둘이 같은 값을 써야 한다.
  const claimKey = collectorClaimKey(system);
  const cursor = await getConnectorState(system, instance);
  const prevIso = (cursor as { max_updated_iso?: unknown } | null)?.max_updated_iso;
  const prevMs = typeof prevIso === "string" && prevIso ? Date.parse(prevIso) : 0;
  const incremental = !fullFlag && Number.isFinite(prevMs) && prevMs > 0;
  // since 는 epsilon 만큼 당겨 경계 아이템을 재수집(멱등 upsert 라 중복 무해, 유실만 방지).
  const sinceMs = incremental ? prevMs - CURSOR_EPSILON_MS : undefined;
  let sinceOpt: { since?: string; ledger?: unknown; retryIds?: string[]; resume?: Record<string, unknown> } | undefined
    = sinceMs !== undefined ? { since: new Date(sinceMs).toISOString() } : undefined;
  // 커서에 남은 재시도 목록 — 훅 반환값과 대사해 '변경됐을 때만' 다시 기록한다(파싱은 소유 커넥터도 각자:
  //  SPI 는 커서 원문을 통째로 넘기고, 그걸 어떤 backfill 옵션으로 만들지는 커넥터가 정한다).
  const prevRetry: string[] = Array.isArray((cursor as Record<string, unknown> | null)?.retry_ids)
    ? ((cursor as Record<string, unknown>).retry_ids as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  // 사전 준비 훅 — 커넥터가 커서를 보고 backfill 옵션을 보탠다(notion: 미러 원장·재시도 시드). 훅 없으면 무변.
  const prepared = conn.prepareSync ? await conn.prepareSync(cursor, { full: fullFlag }) : undefined;
  if (prepared) sinceOpt = { ...(sinceOpt ?? {}), ...prepared };

  let maxMs = Number.isFinite(prevMs) ? prevMs : 0;
  let batch: RawItem[] = [];
  let ingested = 0;
  let mirrorFailures = 0; // 항목 단위 미러 실패 — 커서 동결(clickup 경로와 동일 불변식 #541)
  // 바뀐 지식을 업무에 알릴 기준. 지난번에 읽지 못해 다시 읽는 항목은 읽은 위치보다 앞서므로 시각으로 거르지 않는다.
  let news = eventsFrom(prevMs);
  const eventsSince = (it: RawItem) => (news !== undefined && prevRetry.includes(String(it.provenance.external_id)) ? 0 : news);
  const flush = async () => { if (batch.length) { ingested += await ingestItems(batch, { onError: () => { mirrorFailures++; }, claimKey, eventsSince }); batch = []; } };
  // (#5999) 단위 관리 수집기 — 목록 · 담당 판정으로 이번 실행의 범위를 정한다(unit-run.ts). 그 밖의 수집기는 passes=null(종전 한 판).
  //  목록 조회가 실패하면 여기서 던진다 → 실행 실패(자격이 끊긴 수집기가 «읽을 것 없음» 으로 조용히 성공하지 않게).
  let unitRun: UnitRun | null = null;
  // #551 full 스윕 기준(이 시각 이전 last_synced_at = 이번 run 미관측). last_synced_at 은 DB now() 로 찍히므로
  //  기준 시각도 DB 시계로(노드↔DB 시계 스큐로 인한 오탐 아카이브 방지).
  //  #4059 — **마이크로초까지** 문자열로 받는다. JS Date 를 거치면 밀리초로 잘리는데, 비교 상대(DB 가 now() 로 찍은
  //   표식·비게 된 시각)는 마이크로초다. 같은 밀리초 안의 앞뒤가 뒤집혀 보관 판정이 흔들린다(리뷰가 실 DB 로 재현).
  const runStartIso = String((await itemsPool.query(
    `SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t`)).rows[0]?.t ?? new Date().toISOString());
  //  전량 수집의 진도(#6921) — 읽던 채널과 끝낸 채널을 커서 옆에 적어, 끊겨도 다음 실행이 이어 읽는다.
  //   커서가 이미 있는데 [전체 다시 수집]을 부른 실행은 처음부터 다 읽는 것이 목적이라 쓰지 않는다.
  const savedSweep = parseSweepState(cursor);
  const sweep = fullFlag && prevMs > 0 ? null : new SweepProgress(savedSweep, runStartIso, {
    flush, failed: () => mirrorFailures > 0, maxMs: () => maxMs,
    save: (state) => setConnectorState(system, instance, { ...(cursor ?? {}), sweep: state }),
  });
  if (sweep && savedSweep) maxMs = Math.max(maxMs, sweep.savedMaxMs);

  try {
    if (collectorId) unitRun = await beginUnitRun({ collectorId, system, full: fullFlag, cursorIso: incremental && typeof prevIso === "string" ? prevIso : null });
    //  판 — 범위를 덮지 않는 수집기는 종전 그대로 한 판. 덮는 수집기는 «수집기의 읽은 위치부터» 판과 «새로 맡은 단위» 판.
    //   새로 맡은 단위 판은 그 단위들의 읽은 위치부터 읽는다(없으면 처음부터 — 커넥터가 설정의 시작일을 하한으로 쓴다).
    const passes: Array<{ overlay: Record<string, string> | null; opt: typeof sinceOpt; news: number | undefined }> = unitRun?.passes
      ? unitRun.passes.map((p) => ({
          overlay: p.overlay,
          opt: p.kind === "cursor" ? sinceOpt : { ...(prepared ?? {}), ...(p.since ? { since: p.since } : {}) },
          news: eventsFrom(prevMs, fullFlag, p),
        }))
      : [{ overlay: null, opt: sinceOpt, news }];
    if (unitRun?.passes && passes.length === 0) logger.info({ system, collectorId }, "맡은 단위가 없어 읽지 않는다 — 다른 인증이 모으고 있거나 보이는 것이 없다");
    for (const pass of passes) {
      if (pass.overlay) setScopeOverride(pass.overlay);
      news = pass.news;
      const opt = sweep && !pass.opt?.since ? { ...(pass.opt ?? {}), sweep } : pass.opt;
      for await (const item of conn.backfill(opt)) {
        batch.push(item);
        const t = item.updated_at ?? item.occurred_at;
        const ms = t ? Date.parse(t) : NaN;
        if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
        if (batch.length >= 200) await flush();
      }
      await flush();
    }
    await flushProjectEmbeds(itemsPool).catch(() => {}); // #624 이름/설명 바뀐 미러 프로젝트만 재임베딩(배치 후·best-effort)
  } catch (err) {
    await unitRun?.finish(false, runStartIso).catch(() => {});
    //  실패 전에 받은 것은 적재한다 — 커넥터가 «멀쩡한 부분은 다 주고 끝에 실패를 알리는» 경우(Zotero: 라이브러리 하나만 막힘)
    //   마지막 묶음(<200건)이 버려지면, 그 실패가 이어지는 동안 멀쩡한 쪽도 영영 덜 들어온다. 적재는 멱등이고 커서는 그대로 묶인다.
    await flush().catch(() => {});
    //  fetch 실패는 message 가 «fetch failed» 한 줄뿐이고 원인(어느 호스트·DNS·연결시간초과·리셋)은 cause 에만 있다.
    //   cause 를 버리면 간헐 실패를 크론 알림으로 받고도 «무엇이 끊겼나» 를 가를 수 없다(2026-11-07 운영 사례: Drive 수집기 실패 로그가 «fetch failed» 한 줄뿐이었다).
    const errText = describeErr(err);
    logger.error({ err: errText, system }, "generic 싱크 실패 — 커서 동결(다음 run 재수집)");
    orphan?.note(JSON.stringify({ level: 50, err: errText, system, msg: "generic 싱크 실패 — 커서 동결(다음 run 재수집)" }));
    return true;
  }

  // 후처리 훅 — 커넥터 고유 마무리(notion 링크 물질화·스윕, domain-wiki 삭제 전파). 반환값이 커서 전진을 지배한다.
  const post = conn.postSync
    ? await conn.postSync({ pool: itemsPool, runStartIso, incremental, ingested, mirrorFailures, claimKey })
    : null;

  // 커서 전진 판정(sync-cursor.ts) — 훅 동결 · 미러 실패 · 무진전 · 재시도 목록 변경을 한 곳에서 해소.
  //  이어 읽은 수집의 시작은 처음 시작한 때다 — 그때 끝낸 채널에 그 뒤로 달린 답글까지 다음 증분이 받는다.
  const startIso = sweep?.used ? sweep.startedIso : runStartIso;
  const plan = planCursorWrite({ prevIso, prevMs, maxMs, startMs: Date.parse(startIso), mirrorFailures, prevRetry, post, prevState: (cursor as { state?: unknown } | null)?.state });
  if (plan.freeze) { await unitRun?.finish(false, runStartIso).catch(() => {}); return true; } // 훅이 요구한 동결 — 커서 미기록 + run 실패(적재분은 멱등 보존)
  if (plan.write) await setConnectorState(system, instance, plan.write);
  else if (mirrorFailures === 0 && (sweep?.used || savedSweep)) {
    //  끝까지 읽었으면 진도를 지운다 — 남겨 두면 다음에 새로 맡은 채널을 «이미 읽었다» 로 건너뛴다.
    const { sweep: _done, ...rest } = cursor ?? {};
    await setConnectorState(system, instance, rest);
  }
  // (#5999) 맡은 단위에 «여기까지 읽었다» — 적재 실패가 있었으면 적지 않는다(커서도 동결된다 — 다음 실행이 같은 구간을 다시 읽는다).
  await unitRun?.finish(mirrorFailures === 0, startIso).catch(() => {});
  const summary = {
    system, mode: incremental ? "incremental" : "full",
    ingested, mirrorFailures, cursorIso: plan.advance ? String(plan.write?.max_updated_iso) : (typeof prevIso === "string" ? prevIso : null),
    cursorAdvanced: plan.advance, retryPending: post?.retryIds?.length ?? 0,
  };
  logger.info(summary, "generic 싱크 완료");
  orphan?.note(JSON.stringify({ level: 30, ...summary, msg: "generic 싱크 완료" })); // 부모를 잃었으면 pino 줄은 사라진다 — 요약은 여기로
  return mirrorFailures > 0;
}

/** 오류 문장 + 원인 사슬(cause) 한 단계 — undici 의 «fetch failed» 는 원인을 cause 에만 담는다. */
function describeErr(err: unknown): string {
  const e = err as (Error & { cause?: unknown }) | undefined;
  const base = e?.message ?? String(err);
  const c = e?.cause;
  const fresh = (x: unknown): x is string => typeof x === "string" && x.length > 0 && !base.includes(x);
  if (fresh(c)) return `${base} (cause: ${c})`;
  if (!c || typeof c !== "object") return base;
  const { code, message } = c as { code?: unknown; message?: unknown };
  //  Node 네트워크 오류는 message 에 code 가 이미 든다(getaddrinfo ENOTFOUND host) — 겹치면 code 를 뺀다.
  const msg = fresh(message) ? message : "";
  const detail = [fresh(code) && !msg.includes(code) ? code : "", msg].filter(Boolean).join(" ");
  return detail ? `${base} (cause: ${detail})` : base;
}
