// 담당에게 저장한 기본 앱 선택을 앱이 지금 제공하는 기능과 대조한다. 데이터베이스를 읽지 않는다.
//  고른 기능은 앱의 판이 바뀌어도 이름이 남아 있는 동안 계속 쓴다. 새로 생긴 기능과 읽기에서 쓰기로 바뀐 기능은
//  관리자가 확인하고 저장할 때까지 쓰지 않는다. 다시 설치한 앱은 선택 전체를 확인받는다.
import { HttpError } from "../http-error.js";
import { currentToolName } from "../mcp/tool-names.js";

export interface ProductPick {
  mode?: "off" | "limit";
  tools?: string[];
  assets?: string[];
  /** 고를 때 읽기만 하던 도구. */
  reads?: string[];
  /** 고를 때 목록에 있었지만 고르지 않은 기능. 없으면 새로 생긴 기능을 가려내지 않는다. */
  left?: string[];
}
export interface ProductOffer {
  tools: { name: string; title: string; write: boolean }[];
  assets: { kind: string; id: string; title: string }[];
}
export type ProductEdit = { allow: boolean; tools?: string[]; assets?: string[] };

const assetKey = (a: { kind: string; id: string }) => a.kind + ":" + a.id;

function checked(requested: string[] | undefined, available: string[]): string[] {
  const given = requested ?? available, known = new Set(available);
  if (given.some(n => !known.has(n)) || new Set(given).size !== given.length)
    throw new HttpError(400, "이 앱에 속하고 담당에게 허용된 기능만 선택해 주세요.");
  return given;
}

/** 저장할 선택. 그때 보여 준 목록을 함께 남겨 다음 판에서 달라진 것만 확인받는다. */
export function productPick(edit: ProductEdit, offer: ProductOffer): ProductPick {
  if (!edit.allow) return { mode: "off", tools: [], assets: [] };
  const names = offer.tools.map(t => t.name), keys = offer.assets.map(assetKey);
  const tools = checked(edit.tools, names), assets = checked(edit.assets, keys);
  const taken = new Set([...tools, ...assets]);
  return { mode: "limit", tools, assets,
    reads: offer.tools.filter(t => !t.write && taken.has(t.name)).map(t => t.name),
    left: [...names, ...keys].filter(k => !taken.has(k)) };
}

/** 고른 도구 가운데 지금 그대로 써도 되는 것. writes 는 그 도구가 지금 쓰기 도구인지 알려 준다. */
export function keptTools(pick: ProductPick, writes: (name: string) => boolean): string[] {
  const reads = new Set((pick.reads ?? []).map(currentToolName));
  return [...new Set((pick.tools ?? []).map(currentToolName))].filter(name => !reads.has(name) || !writes(name));
}

/** 설정 화면에 보낼 상태. disabled 는 앱이나 담당 때문에 고를 수 없을 때만 참이다. */
export function productAccess(o: ProductOffer & {
  pick: ProductPick | null;
  /** 앱이 켜져 있고 담당이 활동 중인가. */
  available: boolean;
  /** 고른 뒤로 앱을 다시 설치하지 않았는가. */
  sameInstall: boolean;
  /** 앱이 그 기능을 아직 제공하는가. 웍스나 담당의 권한 때문에 목록에서 빠진 것과 구분한다. */
  provides: (key: string) => boolean;
}) {
  const { pick, available, tools, assets } = o;
  const base = { available, disabled: !available, tools, assets };
  const names = tools.map(t => t.name), keys = [...names, ...assets.map(assetKey)];
  const closed = available ? undefined : "설치 상태와 담당 에이전트를 확인해 주세요.";
  if (!pick) return { ...base, inherited: true, allowed: available, stale: false, reason: closed,
    selected_tools: names, selected_assets: assets.map(assetKey) };
  if (pick.mode !== "limit") return { ...base, inherited: false, allowed: false, stale: false, reason: closed,
    selected_tools: [], selected_assets: [] };
  const writes = new Set(tools.filter(t => t.write).map(t => t.name));
  const chosen = [...(pick.tools ?? []).map(currentToolName), ...(pick.assets ?? [])];
  const kept = new Set([...keptTools(pick, n => writes.has(n)), ...(pick.assets ?? [])]);
  const known = pick.left && new Set([...chosen, ...pick.left.map(currentToolName)]);
  const review = {
    added: known ? keys.filter(k => !known.has(k)) : [],
    changed: chosen.filter(k => writes.has(k) && !kept.has(k)),
    removed: chosen.filter(k => !o.provides(k)),
  };
  const { added, changed, removed } = review;
  const pending = added.length + changed.length + removed.length > 0;
  const notes = [
    !o.sameInstall && "앱을 다시 설치했습니다.",
    added.length > 0 && `새로 쓸 수 있는 기능이 ${added.length}개 있습니다.`,
    changed.length > 0 && `읽기에서 쓰기로 바뀐 기능 ${changed.length}개는 저장하기 전까지 사용하지 않습니다.`,
    removed.length > 0 && `선택한 기능 ${removed.length}개가 앱에서 없어졌습니다.`,
  ].filter(Boolean);
  return { ...base, inherited: false, allowed: available && o.sameInstall, stale: !o.sameInstall || pending,
    ...(pending ? { review } : {}),
    reason: closed ?? (notes.length ? [...notes, "목록을 확인하고 저장해 주세요."].join(" ") : undefined),
    selected_tools: names.filter(n => kept.has(n)), selected_assets: assets.map(assetKey).filter(k => kept.has(k)) };
}
