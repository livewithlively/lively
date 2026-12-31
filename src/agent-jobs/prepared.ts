// 작업별로 실행기에 보낸 설정의 공개 가능한 요약. 경로·본문·이름·인증값은 넘기지 않는다.
import { z } from "zod";
import { configuredFields, measurementFields } from "../agent-runtime/execution-evidence.js";

const count = z.number().int().nonnegative();
export const preparedSettings = z.object({
  harness: z.enum(["claude", "codex"]),
  timeoutSec: z.number().int().positive(),
  applied: z.object({ skills: count, commands: count, subagents: count, hooks: count, tools: count.optional() }),
});
export type PreparedSettings = z.infer<typeof preparedSettings>;

// 설치 시 선택한 값은 서버에서, 실측값은 인증한 결과에서만 합친다. 준비 요청으로 덮을 수 없다.
export const receivedJobSettings = preparedSettings.extend({
  ...configuredFields, ...measurementFields, location:z.enum(["node","workspace"]).optional(),
});

/** 공용 실행 파일과 효과 확인용 훅을 더하기 전에 사용자 자산만 센다. */
export function kitCounts(kit: {
  files: ReadonlyArray<{ path: string }>;
  hooks: Record<string, unknown> | null;
}): PreparedSettings["applied"] {
  const paths = kit.files.map(f => f.path);
  return {
    skills: paths.filter(p => /^skills\/[^/]+\/SKILL\.md$/.test(p)).length,
    commands: paths.filter(p => /^commands\/[^/]+\.md$/.test(p)).length,
    subagents: paths.filter(p => /^agents\/[^/]+\.md$/.test(p)).length,
    hooks: Object.values(kit.hooks ?? {}).reduce<number>((n, v) => n + (Array.isArray(v) ? v.length : 0), 0),
  };
}
