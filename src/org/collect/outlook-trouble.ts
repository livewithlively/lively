// (#6921) 연결은 됐는데 아웃룩 메일이 안 모이는 까닭 — 실행 기록과 단위에 남은 것을 사람에게 할 말로 바꾼다. 연결 상태(org_connect_status)가 싣는다.
import { itemsPool } from "../../db/client.js";
import { OUTLOOK_CONNECTOR } from "./outlook-parse.js";
import { listAssignedUnits } from "./unit-store.js";

export interface RouteTrouble { code: "mailbox" | "mailbox-unknown" | "stuck"; text: string }

const MAILBOX = {
  other: { code: "mailbox", text: "Claude에 연결한 아웃룩 계정이 라이블리 이메일과 다릅니다. 라이블리 이메일과 같은 계정으로 다시 연결해 주세요." },
  unknown: { code: "mailbox-unknown", text: "Claude에 연결한 아웃룩 계정의 이메일 주소를 확인하지 못했습니다. 이메일 주소가 있는 계정으로 다시 연결해 주세요." },
} as const;

/** 러너가 메일함 때문에 아웃룩을 읽지 않은 판이면 그 까닭을 저장 결과에 싣는다 — 원문이 없어 저장 단계는 까닭을 모른다. */
export function withMailboxTrouble<T extends { state?: unknown }>(ingest: T, apps: unknown): T & { mailbox?: "other" | "unknown"; error?: string } {
  const code = (Array.isArray(apps) ? apps as Array<{ app?: unknown; code?: unknown } | null> : []).find((a) => a?.app === "outlook")?.code;
  const mailbox = code === "mailbox" ? "other" : code === "mailbox-unknown" ? "unknown" : null;
  return mailbox ? { ...ingest, mailbox, ...(ingest.state === "failed" ? { error: MAILBOX[mailbox].text } : {}) } : ingest;
}

/** 이 사람의 아웃룩이 지금 왜 안 모이나 — 마지막 판이 메일함에서 멈췄으면 그것, 아니면 맡은 메일함이 멈춰 있는 까닭. 없으면 null. */
export async function outlookTrouble(member: string): Promise<RouteTrouble | null> {
  const r = await itemsPool.query<{ mailbox: string | null }>(
    `SELECT ingest->>'mailbox' AS mailbox FROM collect_run
      WHERE member_id = $1 AND plan->>'execution' = 'direct' AND COALESCE(plan->>'provider', 'claude') = 'claude' AND $2::text = ANY(apps)
        AND ingest->>'state' IN ('done', 'failed') ORDER BY started_at DESC LIMIT 1`, [member, OUTLOOK_CONNECTOR]);
  const mailbox = r.rows[0]?.mailbox;
  if (mailbox === "other" || mailbox === "unknown") return { ...MAILBOX[mailbox] };
  const halted = (await listAssignedUnits(member, { connector: OUTLOOK_CONNECTOR })).find((u) => u.app === "outlook" && u.halted)?.halted;
  return halted ? { code: "stuck", text: `아웃룩 메일을 이어서 모으지 못하고 있습니다(${halted}). 라이블리가 간격을 두고 다시 시도합니다.` } : null;
}
