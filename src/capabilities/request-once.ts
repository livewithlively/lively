// 같은 도구로 온 쓰기 요청을 진입점에 관계없이 한 번만 받는다. 권한 검사 뒤, 외부 효과 전에 부른다.
// 글·응답·비밀번호는 기록하지 않는다. 연결이 끊겨 결과를 모르는 경우도 자동으로 재시도하지 않는다.
import { dataStores } from "../db/data-stores.js";
import { createHash } from "node:crypto";
import type { LivelyUser } from "../context.js";
import { itemsPool } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { capMutates } from "./cap-permission.js";
import type { Capability } from "./types.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";

export function requestKeyFromMcp(extra: unknown): unknown {
  return (extra as { _meta?: Record<string,unknown> } | null)?._meta?.["lively/idempotencyKey"];
}
export function parseRequestKey(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(raw)) {
    throw new HttpError(400, "요청 번호는 영문·숫자와 . _ : - 조합으로 128자 안에 적어 주세요.", { body: { code: "invalid_request_key" } });
  }
  return raw;
}

// 발신자가 한 변경 의도마다 번호를 정한다. 같은 본문을 두 번 쓰는 것과 한 요청의 재전송을 구분한다.
export function resolveRequestKey(header: unknown, argument: unknown, required: boolean): string | undefined {
  const first = parseRequestKey(header), second = parseRequestKey(argument);
  if (first && second && first !== second) {
    throw new HttpError(400, "요청 번호가 서로 다릅니다.", { body: { code: "invalid_request_key" } });
  }
  const key = first ?? second;
  if (required && !key) {
    throw new HttpError(400, "변경할 때는 요청 번호를 지정해 주세요. 재시도할 때는 같은 번호를 쓰세요.", { body: { code: "invalid_request_key" } });
  }
  return key;
}

function digest(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]));
    }
    return typeof v === "bigint" ? String(v) : v;
  })).digest("hex");
}

type Mark = "pending" | "finished" | "unknown";
export interface RequestLog {
  claim(key: string, payload: string): Promise<Mark | "conflict" | "new">;
  end(key: string, state: Exclude<Mark,"pending">): Promise<void>;
}

const db: RequestLog = {
  async claim(key, payload) {
    // tenant_id는 이 웍스의 세션에서만 구한다. DB 소유자로 들어와도 다른 웍스 행은 보지 않는다.
    const inserted = await dataStores.apps(itemsPool).query(
      `INSERT INTO org_operation_request(request_key,payload_hash,state) VALUES ($1,$2,'pending')
       ON CONFLICT (tenant_id,request_key) DO NOTHING RETURNING request_key`, [key,payload]);
    if (inserted.rowCount) return "new";
    const old = (await itemsPool.query(
      `SELECT payload_hash,state FROM org_operation_request WHERE request_key=$1 AND tenant_id=${TENANT_DEFAULT_EXPR}`, [key])).rows[0];
    return !old ? "unknown" : old.payload_hash === payload ? old.state : "conflict";
  },
  async end(key, state) {
    await dataStores.apps(itemsPool).query(
      `UPDATE org_operation_request SET state=$2,finished_at=now()
       WHERE request_key=$1 AND tenant_id=${TENANT_DEFAULT_EXPR} AND state='pending'`, [key,state]);
  },
};

const reasons = {
  pending: "먼저 보낸 요청을 처리 중입니다. 기존 요청의 진행 상태를 확인해 주세요.",
  finished: "이미 처리한 요청입니다. 해당 업무의 최신 상태를 확인해 주세요.",
  conflict: "이 요청 번호를 다른 내용에 사용했습니다. 다른 요청에는 새 번호를 지정해 주세요.",
  unknown: "이전 요청의 결과를 확인할 수 없습니다. 다시 보내기 전에 처리 내역을 확인해 주세요.",
} as const;

export async function requestOnce<T>(operation: string, user: LivelyUser, input: unknown, raw: unknown,
  invoke: () => Promise<T>, log: RequestLog = db): Promise<T> {
  const id = parseRequestKey(raw);
  if (!id) return invoke();
  const key = digest([user.userId || user.email, user.appId ?? null, user.run?.run ?? null, operation, id]);
  const state = await log.claim(key,digest(input ?? {}));
  if (state !== "new") throw new HttpError(409, reasons[state], { body: { code: "request_" + state } });
  let outcome: "finished" | "unknown" = "unknown";
  try {
    const value = await invoke();
    outcome = "finished";
    return value;
  } finally {
    // 완료 기록이 실패해도 요청은 이미 접수돼 있어 중복 실행하지 않는다.
    try { await log.end(key,outcome); }
    catch { logger.warn({ operation }, "요청의 완료 상태를 기록하지 못했습니다."); }
  }
}

export function withRequestKey<T>(cap: Capability, user: LivelyUser, args: unknown, key: unknown, invoke: () => Promise<T>) {
  // 이 입구는 앱의 MCP 이름과 똑같은 키를 써야 한다. 동의와 판을 재검사한 뒤 실행기에서 점유한다.
  if (cap.name === "app_operation_write") return invoke();
  if (key === undefined || !capMutates(cap)) return invoke();
  return requestOnce(cap.name,user,args,key,invoke);
}
