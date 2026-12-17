// 쓰지 않는 수집기 빈 칸 정리 (#6533).
//
//  ── 왜 ──
//  CP 프로비저너(lvly-cloud control/src/provisioner.ts 의 COLLECTOR_SHELLS)가 새 워크스페이스마다 슬랙 · 노션의 «토큰 붙여넣기» 칸을
//  꺼진 채로 심는다(key = 프리셋 · instance_key '_' · 토큰 없음). 사람이 [가져오기]에서 그 앱을 연결하면 리브가 금고를 가리키는 수집기
//  (config.token_source)를 따로 만든다 — 노션은 그때 빈 칸을 넘겨받지만(capabilities/notion-connect.ts adoptable), 슬랙은 새 칸
//  (lively-search · lively-bot)을 만들어 빈 칸이 그대로 남았다. 남은 칸은 [수집 · 증류 ▸ 수집기 설정]에 «직접 만듦 · 꺼짐 · 접속 토큰이 없어
//  수집할 수 없습니다» 로 서고, 가져오기 화면은 같은 앱을 «연결됨»(모으는 중)으로 보여 두 화면의 말이 갈렸다
//  (윤상민 2026-12-17 «슬랙 보면 가져오기에는 수집 꺼짐 같은 내용 없는데 수집기엔 토큰 넣어야 된다 해»).
//
//  ── 무엇을 지우나 — 가져오기 연결이 일을 넘겨받은, 손대지 않은 빈 칸만 ──
//   ① 첫 인스턴스 자리(instance_key '_') — 프로비저너가 심는 자리다
//   ② 꺼져 있다
//   ③ 토큰이 하나도 없고(secrets 의 값이 전부 비었다) 토큰 출처(config.token_source)도 없다 — 리브가 만든 칸이 아니다
//   ④ 설정 칸이 전부 비었다 — 사람이 범위를 적어 둔 칸은 둔다
//   ⑤ 한 번도 돈 적이 없다(connector_run 이 없다) — 자료 · 읽은 위치가 걸린 칸은 둔다
//   ⑥ 같은 프리셋에 리브가 만든 수집기(token_source 가 있는 칸)가 있고, 그것이 이 칸보다 **나중에** 생겼다 — 가져오기 연결이 이 칸의 일을
//      넘겨받았다는 뜻이다. 가져오기 연결 **뒤에** 사람이 새로 만든 빈 칸(토큰을 곧 넣으려는 칸)은 그 뒤에 생겼으므로 건드리지 않는다.
//   하나라도 어긋나거나 모르면(깨진 행 · 생긴 때를 모름) 사람의 살림으로 보고 둔다.
//   지우기는 removeCollector 로 한다(감사 기록 · 크론 정리 · 읽은 위치는 남긴다).
//
//  ── 언제 ──
//   · 슬랙 «자료 가져오기» 를 켤 때 그 자리에서(capabilities/slack-connect.ts) — 연결하자마자 두 화면이 맞는다.
//   · 요청 정비표(sessions/outbox-request-sweep.ts «collector-shell-prune», 6시간) — 이 기능 전에 연결한 워크스페이스와 노션의 남은 칸을 줍는다.
//     지울 것이 없으면 조회 한 번이다.
import { itemsPool } from "../db/client.js";
import { removeCollector } from "./store/collectors.js";

/** 판정에 쓰는 수집기 한 줄 — DB 행 그대로다(목록 뷰가 아니다: 뷰는 프리셋 칸을 빈 값으로 채워 «설정이 비었나» 를 가린다). */
export interface ShellCandidate {
  id: number;
  preset_key: string;
  instance_key: string;
  enabled: boolean;
  config: unknown;
  secrets: unknown;
  created_at: string | number | Date;
  /** 이 수집기로 돈 실행(connector_run)이 하나라도 있나. */
  ran: boolean;
}

const blank = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/** 값이 전부 비었나. 객체가 아니면(깨진 행) 빈 것으로 보지 않는다 — 모르면 지우지 않는다. */
function allBlank(o: unknown): boolean {
  if (o === null || o === undefined) return true;
  if (typeof o !== "object" || Array.isArray(o)) return false;
  return Object.values(o as Record<string, unknown>).every(blank);
}

/** 리브가 만든 칸의 표식 — 가져오기 연결이 금고를 가리키며 만든 흔적(web/context-collectors.ts isLivMade 와 같은 잣대). */
function tokenSourceOf(config: unknown): string {
  if (!config || typeof config !== "object" || Array.isArray(config)) return "";
  return String((config as Record<string, unknown>).token_source ?? "").trim();
}

function timeOf(v: string | number | Date): number {
  const t = v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(String(v));
  return Number.isFinite(t) ? t : Number.NaN;
}

/** (순수) ①~⑤ — 손대지 않은 빈 칸인가. */
export function isUntouchedShell(c: ShellCandidate): boolean {
  return c.instance_key === "_" && c.enabled === false && c.ran === false
    && !tokenSourceOf(c.config) && allBlank(c.config) && allBlank(c.secrets);
}

/** (순수) 지울 빈 칸의 id — ⑥ 까지 본다. 받은 순서대로 돌려준다. */
export function shellsToPrune(rows: readonly ShellCandidate[]): number[] {
  const out: number[] = [];
  for (const c of rows) {
    if (!isUntouchedShell(c)) continue;
    const born = timeOf(c.created_at);
    if (!Number.isFinite(born)) continue;   // 언제 생겼는지 모르면 둔다
    const takenOver = rows.some((x) => x.id !== c.id && x.preset_key === c.preset_key
      && !!tokenSourceOf(x.config) && timeOf(x.created_at) > born);
    if (takenOver) out.push(c.id);
  }
  return out;
}

/**
 * 지울 빈 칸을 찾아 지운다. presetKey 를 주면 그 프리셋만 본다. 지운 것의 id · 프리셋을 돌려준다.
 *  실패는 부르는 쪽이 삼킨다 — 정리는 본업이 아니다(슬랙 켜기를 실패로 돌리지 않는다).
 */
export async function pruneUntouchedShells(opts: { presetKey?: string; actor?: string; source?: string } = {}): Promise<{ removed: Array<{ id: number; preset_key: string }> }> {
  //  실행 기록은 빈 칸 후보(① · ② · 토큰 출처 없음)에만 묻는다 — CASE 가 나머지 행에서 EXISTS 를 부르지 않는다.
  //  후보가 아닌 행의 ran 은 판정에 쓰이지 않는다(⑥ 은 토큰 출처와 생긴 때만 본다).
  const r = await itemsPool.query(
    `SELECT c.id, c.preset_key, c.instance_key, c.enabled, c.config, c.secrets, c.created_at,
            CASE WHEN c.instance_key = '_' AND NOT c.enabled AND coalesce(c.config->>'token_source', '') = ''
                 THEN EXISTS (SELECT 1 FROM connector_run r WHERE r.collector_id = c.id)
                 ELSE true END AS ran
       FROM org_collector c
      WHERE ($1::text IS NULL OR c.preset_key = $1::text)`,
    [opts.presetKey ?? null]);
  const rows: ShellCandidate[] = (r.rows as Array<Record<string, unknown>>).map((x) => ({
    id: Number(x.id), preset_key: String(x.preset_key), instance_key: String(x.instance_key), enabled: x.enabled === true,
    config: x.config, secrets: x.secrets, created_at: x.created_at as Date, ran: x.ran !== false,
  }));
  const removed: Array<{ id: number; preset_key: string }> = [];
  for (const id of shellsToPrune(rows)) {
    await removeCollector(id, opts.actor ?? "system:collector-shell-prune", opts.source ?? "system");
    removed.push({ id, preset_key: rows.find((x) => x.id === id)?.preset_key ?? "" });
  }
  return { removed };
}
