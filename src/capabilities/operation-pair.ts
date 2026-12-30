// 주소가 없는 기존 도구도 같은 스키마와 실행 함수를 쓴다. 등록 절차에서 한 번만 만든다.
import { z } from "zod";
import { HttpError } from "../http-error.js";
import type { Capability } from "./types.js";
import { capMutates } from "./cap-permission.js";

export function pairedCapability(cap: Capability): Capability {
  if (!cap.expose.mcp || cap.expose.rest && cap.expose.rest.length) return cap;
  const schema = z.object(cap.input);
  const input = cap.strictInput ? schema.strict() : schema;
  return {
    ...cap,
    mutates: capMutates(cap),
    expose: { ...cap.expose, rest: [{
      method: "POST", paths: ["/api/ui/operations/" + cap.name],
      parse(req) {
        const args = input.safeParse(req.body ?? {});
        if (!args.success) throw new HttpError(400, "도구 입력을 확인해 주세요.", {
          body: { code: "bad_args", field: args.error.issues[0]?.path.join(".") },
        });
        return args.data;
      },
    }] },
  };
}
