// 앱 → 앱 호출의 중개(#6667) — 부른 앱 · 사람 · 워크스페이스는 토큰에서 정하고, 공개된 기능만 그 사람의 동의를 보고 한 번만 부른다. 도구 · REST 는 capabilities/app-call.
//  받는 쪽은 게이트웨이 안의 공식 모듈이 낸 기능(ports.registerAppFunction)이다 — 첫 사례 messenger.send. 받는 쪽에 부른 앱의 토큰을 넘기지 않으므로
//   거기서 다시 다른 앱을 부를 길이 없다(돌고 도는 호출이 생기지 않는다).
//  한 번만: (부른 앱, 부른 사람, 요청 번호)가 행 하나다. 사람마다 따로 세어, 한 사람이 쓴 번호 · 횟수가 같은 앱을 쓰는 다른 사람을 막지 않는다. 부르는 도중 프로세스가 죽었으면 같은 번호로 다시 부를 때 같은 callId 로 한 번 더 부른다 — 받는 쪽이 callId 로 두 번 하지 않게 한다.
import { dataStores } from "../db/data-stores.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { itemsPool, one } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { jsonSchemaToZodShape } from "../mcp/json-schema.js";
import { canonicalJson } from "../transfer/bundle.js";
import type { AppCallContext, AppCallInput, AppCallView, AppFunction } from "./contract.js";

const refuse = (status: number, code: string, message: string): HttpError => new HttpError(status, message, { body: { code } });

/** 부른 쪽 — 서버가 토큰에서 정한 값이다. 앱이 보낸 본문에서 읽지 않는다. */
export interface AppCaller { appId: string; memberId: string; workspaceId: string }
export interface AppCallDeps {
  find(appId: string, capability: string): AppFunction | null;
  /** 같은 id 로 사람이 설치한 앱이 있나 — 있으면 받은 동의가 어느 쪽 것인지 모른다. */
  shadowed(appId: string): Promise<boolean>;
  /** 부르는 앱이 이 기능을 선언했고 이 사람이 허락했나 — 아니면 까닭과 함께 던진다. */
  assertAllowed(fn: AppFunction): Promise<void>;
  /** 기다리는 동안 끝나지 않은 부름의 결과를 부른 앱이 고른 자기 자리로 보낸다. */
  notify(route: string, view: AppCallView): Promise<void>;
  waitMs: number;
}

export const APP_CALL_INPUT_MAX = 64 * 1024;
export const APP_CALLS_PER_MIN = 60;
/** 이만큼 끝나지 않았으면 부르던 프로세스가 죽은 것으로 본다(초). 받는 쪽의 기다림(waitMs) · 다시 시도보다 넉넉히 길다. */
export const APP_CALL_LOST_SEC = 5 * 60;
const COLS = `id, caller_app, member_id, target_app, capability, request_id, input_hash, status, output, error, attempts,
  (status='running' AND started_at <= now() - make_interval(secs => ${APP_CALL_LOST_SEC})) AS lost`;
type Row = Record<string, any>;
const LOST = { code: "lost", message: "부르던 중에 멈춰 결과를 확인하지 못했습니다 — 같은 request_id 로 다시 부르면 이어서 확인합니다" };

const viewOf = (r: Row): AppCallView => ({
  callId: `a${r.id}`, appId: r.target_app, capability: r.capability, requestId: r.request_id,
  status: r.lost ? "failed" : r.status, output: r.status === "done" ? r.output : null, error: r.lost ? LOST : r.error ?? null,
});

/** 부르기 한 번 — 결과를 행에 적고 그 모습을 준다. 던지지 않는다(받는 쪽의 까닭은 error 에 담긴다). */
async function invoke(id: number, fn: AppFunction, ctx: AppCallContext, input: Record<string, unknown>): Promise<AppCallView> {
  let status = "done", output: unknown = null, error: { code: string; message: string } | null = null;
  try { output = (await fn.handle(ctx, input))?.output ?? null; }
  catch (e) {
    status = "failed";
    if (e instanceof HttpError) error = { code: typeof e.body?.code === "string" ? e.body.code : `http_${e.status}`, message: e.message };
    else { logger.error({ err: e, call: ctx.callId, fn: `${fn.appId}.${fn.capability}`, caller: ctx.callerAppId }, "[app-call] 공개 기능이 던졌다"); error = { code: "failed", message: "기능을 실행하지 못했습니다" }; }
  }
  const done = await one(dataStores.apps(itemsPool), `UPDATE org_app_function_call SET status=$2, output=$3::jsonb, error=$4::jsonb, ended_at=now() WHERE id=$1 AND status='running' RETURNING ${COLS}`,
    [id, status, JSON.stringify(output), error && JSON.stringify(error)]);
  return viewOf(done ?? (await one(itemsPool, `SELECT ${COLS} FROM org_app_function_call WHERE id=$1`, [id]))!);
}

/** 다른 앱의 공개 기능 하나를 부른다. notifyRoute 는 늦게 끝났을 때 결과를 받을 부른 앱의 라우트다. */
export async function callApp(who: AppCaller, i: AppCallInput & { notifyRoute?: string | null }, d: AppCallDeps): Promise<AppCallView> {
  const name = `${i.appId}.${i.capability}`;
  if (!/^[\x21-\x7e]{1,200}$/.test(i.requestId ?? "")) throw refuse(400, "bad_input", "request_id 는 부름마다 새로 짓는 1~200자의 영문 · 숫자 · 기호입니다(다시 시도할 때는 같은 값)");
  if (i.appId === who.appId) throw refuse(400, "bad_input", "자기 앱의 기능은 다른 앱을 거치지 않고 부릅니다");
  const fn = d.find(i.appId, i.capability);
  if (!fn) throw refuse(404, "no_such_function", `공개된 기능 '${name}' 이(가) 없습니다`);
  if (await d.shadowed(i.appId)) throw refuse(409, "name_taken", `'${i.appId}' 라는 앱이 따로 설치돼 있어 어느 쪽을 부르는지 모호합니다 — 관리자가 그 앱의 id 를 바꿔야 합니다`);
  await d.assertAllowed(fn);

  const shape = z.object(jsonSchemaToZodShape(fn.input));
  const parsed = (fn.input.additionalProperties === false ? shape.strict() : shape).safeParse(i.input ?? {});
  if (!parsed.success) { const e = parsed.error.issues[0]; throw refuse(400, "bad_input", `'${name}' 의 입력과 맞지 않습니다 [${e?.path.join(".") || "(전체)"}]: ${e?.message ?? "형식 오류"}`); }
  const json = canonicalJson(parsed.data);
  if (Buffer.byteLength(json) > APP_CALL_INPUT_MAX) throw refuse(413, "bad_input", `입력이 너무 큽니다(${APP_CALL_INPUT_MAX / 1024}KB 이하)`);
  const hash = createHash("sha256").update(`${name}\n${json}`).digest("hex");

  const find = (): Promise<Row | null> => one(itemsPool, `SELECT ${COLS} FROM org_app_function_call WHERE caller_app=$1 AND member_id=$2 AND request_id=$3`, [who.appId, who.memberId, i.requestId]);
  let row = await find();
  if (!row) {
    const n = Number((await one(itemsPool, `SELECT count(*) AS n FROM org_app_function_call WHERE caller_app=$1 AND member_id=$2 AND created_at > now() - interval '1 minute'`, [who.appId, who.memberId]))?.n);
    if (n >= APP_CALLS_PER_MIN) throw refuse(429, "limit", `한 앱에서 한 사람이 1분에 부를 수 있는 횟수(${APP_CALLS_PER_MIN}번)를 넘었습니다 — 잠시 뒤 다시 하세요`);
    row = await one(dataStores.apps(itemsPool), `INSERT INTO org_app_function_call(caller_app, member_id, target_app, capability, request_id, input_hash) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING ${COLS}`,
      [who.appId, who.memberId, i.appId, i.capability, i.requestId, hash]);
    if (row) return run(row);
    row = (await find())!;   // 같은 부름이 동시에 와 먼저 넣었다
  }
  if (row.input_hash !== hash) throw refuse(409, "request_reused", "이 request_id 는 다른 부름에 이미 썼습니다 — 새 부름에는 새 값을 씁니다");
  if (!row.lost) return viewOf(row);
  //  부르던 프로세스가 죽었다 — 한 쪽만 다시 잡는다. 같은 callId 로 부르므로 받는 쪽은 이미 한 일을 다시 하지 않는다.
  const again = await one(dataStores.apps(itemsPool), `UPDATE org_app_function_call SET attempts=attempts+1, started_at=now() WHERE id=$1 AND status='running' AND attempts=$2 RETURNING ${COLS}`, [row.id, row.attempts]);
  return again ? run(again) : viewOf((await find())!);

  async function run(r: Row): Promise<AppCallView> {
    const going = invoke(Number(r.id), fn!, { callId: `a${r.id}`, workspaceId: who.workspaceId, callerAppId: who.appId, requesterMemberId: who.memberId, requestId: i.requestId }, parsed.data as Record<string, unknown>);
    let timer: NodeJS.Timeout | undefined;
    const first = await Promise.race([going, new Promise<null>((res) => { timer = setTimeout(() => res(null), d.waitMs); })]);
    clearTimeout(timer);
    if (first) return first;
    void going.then((v) => (i.notifyRoute ? d.notify(i.notifyRoute, v) : undefined))
      .catch((err) => logger.warn({ err, call: `a${r.id}`, caller: who.appId }, "[app-call] 늦은 결과를 부른 앱에 알리지 못했다(조회로 볼 수 있다)"));
    return viewOf(r);
  }
}

/** 부른 앱 · 부른 사람만 본다. */
export async function getAppCall(who: Pick<AppCaller, "appId" | "memberId">, callId: string): Promise<AppCallView> {
  const id = /^a([1-9][0-9]{0,15})$/.exec(callId)?.[1];
  const r = id ? await one(itemsPool, `SELECT ${COLS} FROM org_app_function_call WHERE id=$1 AND caller_app=$2 AND member_id=$3`, [id, who.appId, who.memberId]) : null;
  if (!r) throw refuse(404, "no_such_call", "그 번호의 부름이 없습니다");
  return viewOf(r);
}
