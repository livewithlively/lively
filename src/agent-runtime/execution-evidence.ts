// 공개 실행 이력에는 지정한 모델, 추론 강도와 실제로 측정된 수치만 남긴다.
import { z } from "zod";

const model = z.string().regex(/^[a-z0-9][a-z0-9.\-\[\]_]{1,119}$/i);
const effort = z.enum(["minimal","low","medium","high","xhigh","max"]);
const tokens = z.number().int().nonnegative().safe();
const cost = z.number().finite().nonnegative();

export const configuredFields = {
  configuredModel: model.optional().catch(undefined),
  effort: effort.optional().catch(undefined),
};

export function configuredExecution(values: { model?: unknown; effort?: unknown }) {
  const named = model.safeParse(values.model), depth = effort.safeParse(values.effort);
  return {
    ...(named.success ? { configuredModel: named.data } : {}),
    ...(depth.success ? { effort: depth.data } : {}),
  };
}

export const measurementFields = {
  reportedModel: model.optional(),
  costUsd: cost.optional(),
  tokensIn: tokens.optional(),
  tokensOut: tokens.optional(),
};

export function runnerMeasurements(result:Record<string,unknown>) {
  const usage = result.usage && typeof result.usage==="object" ? result.usage as Record<string,unknown> : {};
  const name = model.safeParse(result.model), amount = cost.safeParse(result.cost_usd);
  const input = tokens.safeParse(usage.input_tokens), output = tokens.safeParse(usage.output_tokens);
  return {
    ...(name.success ? {reportedModel:name.data} : {}),
    ...(amount.success ? {costUsd:amount.data} : {}),
    ...(input.success ? {tokensIn:input.data} : {}),
    ...(output.success ? {tokensOut:output.data} : {}),
  };
}
