// 규칙이 걸린 도구의 입력이 그 도구의 꼴인가(#6818) — 확인(confirm-tools)과 입력 제한(agent-limits)은 이것을 지난 값만 본다.
//   왜 따로 보나   MCP 로 온 입력은 도구의 꼴(zod)로 걸러져 오지만, REST 로 온 것은 본문이 그대로 처리기까지 간다. 규칙은 `enabled === true` 를 보고
//                 처리기는 `Boolean(enabled)` 를 받으면, `enabled: 1` 은 확인 없이 켜진다. 글로 적은 config 도 규칙에는 빈 것으로 보이고 표에는 그대로 들어간다.
//   무엇을 보나    그 도구가 적어 둔 칸(Capability.input)마다 그 꼴인지, 적어 두지 않은 칸이 섞였는지.
//  값이 null 인 칸은 그 도구가 null 을 받으면 뜻이 있는 값이고, 아니면 비운 것과 같다 — REST 는 비운 칸을 null 로 채워 보내기도 한다.
import type { ZodTypeAny } from "zod";

type Shape = Readonly<Record<string, ZodTypeAny>>;

/** 이 꼴에 맞지 않으면 그 까닭(AI 가 읽는다), 맞으면 null. */
export function shapeRefusal(shape: Shape, args: unknown): string | null {
  if (args === undefined || args === null) return null;   // 입력을 읽지 못한 호출 — 규칙이 대상을 찾지 못해 스스로 거절한다
  if (typeof args !== "object" || Array.isArray(args)) return "입력을 읽지 못했습니다. 칸 이름과 값으로 적어 부릅니다";
  const a = args as Record<string, unknown>, given = Object.keys(a).filter((k) => a[k] !== undefined);
  const extra = given.filter((k) => !Object.hasOwn(shape, k));
  if (extra.length) return `이 도구에 없는 칸입니다: ${extra.join(" · ")}. 그 칸을 빼고 부릅니다`;
  const fits = (k: string): boolean => shape[k].safeParse(a[k]).success || (a[k] === null && shape[k].isOptional());
  const bad = given.filter((k) => !fits(k));
  return bad.length ? `값의 종류가 이 도구와 맞지 않는 칸이 있습니다: ${bad.join(" · ")}. 참 · 거짓은 true · false, 번호는 숫자로 적습니다` : null;
}

/** 등록된 도구의 꼴로 본다. 등록부에 없는 이름은 볼 것이 없다 — 부르는 쪽이 이미 없는 도구로 거절한다. */
export async function inputMisfit(tool: string, args: unknown): Promise<string | null> {
  const { registry } = await import("../../capabilities/index.js");   // 등록부가 이 폴더를 부른다 — 서로 불러 도는 것을 피한다
  const cap = registry.get(tool);
  return cap ? shapeRefusal(cap.input as Shape, args) : null;
}
