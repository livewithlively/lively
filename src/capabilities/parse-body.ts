// REST 본문 → 도구 입력 — MCP 는 SDK 가 스키마로 재지만 REST 어댑터는 재지 않는다. 모르는 칸 · 틀린 꼴을 400 으로 돌려준다(그대로 두면 처리 중에 던져 500 이 된다).
import { z } from "zod";
import { HttpError } from "./rest-util.js";

export const parseBody = (shape: z.ZodRawShape) => (req: { body?: unknown }): Record<string, unknown> => {
  const r = z.object(shape).strict().safeParse(req.body ?? {});
  if (r.success) return r.data;
  const e = r.error.issues[0];
  throw new HttpError(400, `입력이 맞지 않습니다 [${e?.path.join(".") || (e?.code === "unrecognized_keys" ? e.keys.join(", ") : "(전체)")}]: ${e?.message ?? "형식 오류"}`, { body: { code: "bad_input" } });
};
