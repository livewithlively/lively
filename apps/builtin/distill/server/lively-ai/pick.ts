// 라이블리 AI가 증류할 차례인지 보고, 맡은 업무의 자료를 고른다(#6128). 고르는 규칙은 AI 계정으로 도는 업무와 같은 함수다(distill/distiller.ts).
//  다른 것은 넷이다. 업무에 적힌 맡긴 사람의 눈으로만 읽고(실행 계정으로 넓히지 않는다), 기간이 비었으면 최근 90일만 보고, 계속 다루지 못한 자료는 혼자 내고,
//   글을 일부만 저장한 채 끊긴 자료를 먼저 낸다(대기열은 글이 이어진 자료를 다시 보지 않는다 — batch.ts giveBack).
import { itemsPool, lively, PUBLIC_VIEWER, resolveSourceViewer, sourceVisSql } from "../core.js";
import { countDistillerBacklog, countStrandedSources, listDistillerInbox, listStrandedSources, oneAudienceGroup, type DistillerRow } from "../distill/distiller.js";
import { TRIES } from "./batch.js";
import { byOf, choice, tell, useNow } from "./use.js";

const RECENT_DAYS = 90;
/** 맡은 업무가 없는 자료를 한 번에 보는 수. AI 계정으로 돌릴 때와 같다(jobs/distill.ts). */
const STRANDED = 50;

export interface Picked { ids: number[]; backlog: number }
export interface Turn {
  /** 라이블리 AI가 증류하는 업무인가. null 은 맡은 업무가 없는 자료다. */
  does(duty: number | null): boolean;
  /** 쉬는 까닭. 쓸 수 있으면 null. */
  waiting: string | null;
  /** 이번에 낼 자료. 없으면 null. lanes = 자료의 몫을 가르는 업무들. */
  pick(duty: DistillerRow | null, lanes: DistillerRow[]): Promise<Picked | null>;
}

/** ask = 계정 서버에 쓸 수 있는지 묻는다. 내지 않고 무엇이 나갈지만 볼 때는 묻지 않는다. */
export async function turnOf(ask: boolean): Promise<Turn> {
  const c = await choice(), used = c.workspace === "lively" || [...c.duties.values()].includes("lively");
  let waiting: string | null = null;
  if (used && ask) {
    //  여기서 던지면 AI 계정으로 도는 업무까지 멈춘다. 확인하지 못했으면 라이블리 AI가 맡은 업무만 쉰다.
    try {
      const u = await useNow();
      await tell(u).catch((err: unknown) => lively.log.warn("증류 크레딧 알림을 보내지 못했다", { err }));
      //  새 지식에는 카테고리가 하나 있어야 한다. 처음 설정이 끝나지 않은 워크스페이스에서 돌리면 저장하지 못할 글에 크레딧만 쓴다.
      waiting = u.message ?? ((await itemsPool.query(`SELECT 1 FROM category WHERE state = 'active' LIMIT 1`)).rows.length ? null : "카테고리가 하나도 없어 쉽니다. 카테고리를 만들면 이어서 증류합니다");
    } catch (err) {
      lively.log.warn("라이블리 AI가 증류할 차례인지 확인하지 못했다", { err });
      waiting = "라이블리 AI를 쓸 수 있는지 확인하지 못했습니다";
    }
  }
  return { does: (duty) => byOf(c, duty) === "lively", waiting, pick };
}

async function pick(duty: DistillerRow | null, lanes: DistillerRow[]): Promise<Picked | null> {
  const viewer = await resolveSourceViewer(duty?.requester?.trim() || PUBLIC_VIEWER);
  const { rows: [half] } = await itemsPool.query(
    `SELECT x.source_id FROM org_distill_trouble x JOIN source s ON s.id = x.source_id
      WHERE x.linked AND x.distiller_id IS NOT DISTINCT FROM $1::int AND s.lifecycle = 'active'${viewer == null ? "" : ` AND ${sourceVisSql(2)}`} ORDER BY x.at LIMIT 1`,
    [duty ? Number(duty.id) : null, ...(viewer == null ? [] : [viewer])]);
  if (half) return { ids: [Number(half.source_id)], backlog: 1 };
  const days = duty?.lookback_days ? undefined : RECENT_DAYS;
  const rows = oneAudienceGroup(duty ? await listDistillerInbox(duty, lanes, undefined, days) : await listStrandedSources(lanes, STRANDED, PUBLIC_VIEWER, days));
  if (!rows.length) return null;
  const ids = rows.map((r) => Number(r.id));
  //  거듭 다루지 못한 자료는 혼자 낸다. 함께 묶으면 나쁜 자료 하나 때문에 나머지까지 계속 실패한다.
  const { rows: [bad] } = await itemsPool.query(
    `SELECT x.source_id FROM org_distill_trouble x JOIN source s ON s.id = x.source_id WHERE x.source_id = ANY($1::int[]) AND x.fails >= $2 AND x.at >= s.updated_at ORDER BY x.at LIMIT 1`, [ids, TRIES - 1]);
  return { ids: bad ? [Number(bad.source_id)] : ids, backlog: duty ? await countDistillerBacklog(duty, lanes, days) : await countStrandedSources(lanes, PUBLIC_VIEWER, days) };
}
