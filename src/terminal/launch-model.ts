// 세션을 띄울 모델과 추론강도를 정한다(순수, #6830). 목록은 그 세션이 뜰 자리의 도구가 답한 것이다(member-model-menus.ts).
import { HttpError } from "../http-error.js";
import { MODEL_LIST } from "../node/model-line.js";
import { knowsModel, type Harness } from "./catalog.js";
import { MODEL_NAME_RE, effortAllowed, exactModel, modelEfforts, tellsGone, type ModelMenu } from "./harness-models.js";

export interface ModelPick { model: string; effort: string }

/**
 * 고른 값에서 받을 수 있는 것. 적힌 버전이 없어진 것은 틀린 값이 아니다(settleModel 이 바꾼다).
 *  새로 고른 값이면 받을 수 없는 것은 400 이다. 저장해 둔 값(saved — CreateInput.savedFlags)이면 그것만 뺀다. 고른 뒤에 없어진 것이라, 거절하면 그 세션은 다시 열리지 않는다.
 */
export function checkModel(h: Harness, asked: ModelPick, menu: ModelMenu | null, saved = false): ModelPick {
  const out = { ...asked }, flag = (name: string) => h.flags.find((f) => f.name === name);
  const refuse = (part: keyof ModelPick, why: string): void => { if (!saved) throw new HttpError(400, why); out[part] = ""; };
  //  저장된 이름을 카탈로그가 모르는 것만으로는 없어졌는지 알 수 없다(그 컴퓨터의 목록에서 고른 것일 수 있다). 모양이 맞으면 두고, 목록을 아는 settleModel 이 가린다.
  const known = knowsModel(h, asked.model, menu?.models) || (saved && Object.hasOwn(MODEL_LIST, h.key) && MODEL_NAME_RE.test(asked.model));
  if (asked.model && !known) refuse("model", `${flag("--model")?.label} 값이 허용 목록에 없습니다`);
  if (!asked.effort) return out;
  const model = exactModel(h.key, out.model, menu) || out.model, efforts = modelEfforts(h.effortsByModel, menu, model);
  if (model && efforts && !efforts.includes(asked.effort)) refuse("effort", `${model} 모델은 ${asked.effort} 추론강도를 지원하지 않습니다`);
  else if (!effortAllowed(flag("--effort")?.choices, menu, model, asked.effort)) refuse("effort", `${flag("--effort")?.label} 값이 허용 목록에 없습니다`);
  return out;
}

/**
 * 띄울 값. 빈 글은 «정하지 않는다» 다(도구의 기본값으로 뜬다).
 *  last 는 이어 여는 대화가 마지막에 쓴 것이다. 고른 모델이 없으면 그 대화는 그대로 두고, 그 모델이 없어졌을 때만 같은 계열로 정한다.
 *  그때는 쓰던 강도도 지킨다. 새 모델이 받지 않는 강도는 버린다 — 여는 일을 막지 않는다.
 *  계열이 통째로 없어졌으면 정하지 않는다. 그 이름으로 띄우면 하네스가 곧바로 끝나거나 말을 걸 때마다 실패한다.
 */
export function settleModel(h: Harness, asked: ModelPick, last: ModelPick | null, menu: ModelMenu | null): ModelPick {
  const name = asked.model || last?.model || "", exact = name && exactModel(h.key, name, menu);
  const model = Object.hasOwn(MODEL_LIST, h.key) && tellsGone(menu) && !menu!.models.includes(exact) ? "" : exact;
  if (!asked.model && model === name) return { model: "", effort: asked.effort };
  const efforts = modelEfforts(h.effortsByModel, menu, model), takes = (e: string, unknown: boolean): boolean => !!e && (efforts?.includes(e) ?? unknown);
  return { model, effort: takes(asked.effort, true) ? asked.effort : takes(last?.effort ?? "", false) ? last!.effort : "" };
}
