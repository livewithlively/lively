// 영구 설정, 세션 예외와 일회 입력은 분리한다. 계산만 하는 이 모듈은 저장·실행하지 않는다.
import { SETTING_LAYERS, settingField, type SettingField, type SettingKey, type SettingLayer } from "./setting-fields.js";

type Fields = Record<string, string | number | boolean>;
export type SettingValue = string | number | boolean | string[] | Fields;
export type Settings = Partial<Record<SettingKey, SettingValue>>;
export type SettingLayers = Partial<Record<SettingLayer, Settings>>;
export type AssetEdits = Partial<Record<SettingKey, { add?: string[]; remove?: string[] }>>;
export type LayerEdits = Partial<Record<SettingLayer, AssetEdits>>;
export interface SettingCeiling {
  max?: number;
  min?: number;
  allowed?: readonly string[];
  denied?: readonly string[];
  required?: readonly string[];
  supported?: boolean;
}
export type SettingCeilings = Partial<Record<SettingKey, SettingCeiling>>;
export type SettingIssue = "unknown" | "readonly" | "type" | "widening" | "forbidden" | "required" | "unsupported" | "conflict" | "out_of_range";
export class SettingError extends Error {
  constructor(readonly key: string, readonly layer: string, readonly code: SettingIssue) {
    super(`실행 설정을 적용할 수 없습니다 (${layer} · ${key} · ${code}).`);
  }
}
export interface EffectiveSettings {
  values: Settings;
  sources: Partial<Record<SettingKey, SettingLayer>>;
  excluded: { key: SettingKey; reason: "unsupported" }[];
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const safeKey = (s: string) => !!s && s.length <= 128 && !["__proto__", "constructor", "prototype"].includes(s) && !/[\x00-\x1f]/.test(s);
const positive = new Set<SettingKey>(["timeoutSec", "concurrency", "cpu", "memoryMb"]);
const numeric = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
const string = (v: unknown): v is string => typeof v === "string" && v.length <= 40000 && !v.includes("\0");
const list = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 2048 && v.every(x => string(x) && x.trim().length > 0 && x.length <= 512);
const limits = (v: unknown): v is Record<string, number> => record(v) && Object.entries(v).every(([k, x]) => safeKey(k) && numeric(x));
const isValue = (f: SettingField, v: unknown): v is SettingValue => {
  switch (f.kind) {
    case "flag": return typeof v === "boolean";
    case "time": return string(v) && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
    case "number": return numeric(v) && (f.key === "cpu" || Number.isInteger(v)) && (!positive.has(f.key) || v > 0);
    case "list": return list(v);
    case "limits": return limits(v);
    case "fields": return record(v) && Object.keys(v).length <= 128 && Object.entries(v).every(([k, x]) =>
      safeKey(k) && (string(x) || typeof x === "boolean" || (f.key === "filter" ? Number.isFinite(x) : numeric(x))));
    case "text": return string(v);
  }
};

function writable(key: string, layer: SettingLayer): SettingField {
  const f = settingField(key);
  if (!f) throw new SettingError(key, layer, "unknown");
  const mode = f.modes[layer];
  if (mode === "none" || mode === "inherit" || (mode === "fixed" && layer !== "product")) throw new SettingError(key, layer, "readonly");
  return f;
}

/** 생략한 항목은 유지한다. null은 이 층에서 지우고 상위 값을 다시 따른다. []와 false는 명시적인 값이다. */
export function patchSettings(layer: SettingLayer, previous: Settings, patch: unknown): Settings {
  if (!SETTING_LAYERS.includes(layer) || !record(patch)) throw new SettingError("*", layer, "type");
  const out: Settings = { ...previous };
  for (const [key, v] of Object.entries(patch)) {
    const f = writable(key, layer);
    if (v === null) delete out[f.key];
    else if (isValue(f, v)) out[f.key] = structuredClone(v);
    else throw new SettingError(key, layer, "type");
  }
  return out;
}

// 오른쪽으로 갈수록 제한이 강하다. 의미를 모르는 정책은 같은 값만 허용한다.
const strength: Partial<Record<SettingKey, string[]>> = {
  isolation: ["native", "isolated"], workspaceMode: ["shared", "private", "temporary"],
  history: ["full", "summary", "none"], approval: ["automatic", "prompt", "deny"],
  provenance: ["any", "matched", "proven"],
};

function narrower(key: SettingKey, v: SettingValue, prev: SettingValue | undefined): boolean {
  if (v === prev) return true;
  if (prev === undefined) return typeof v === "number" || limits(v) || (Array.isArray(v) && !v.length)
    || (typeof v === "boolean" && v === (key === "readOnly"));
  if (typeof prev === "number" && typeof v === "number") return v <= prev;
  if (typeof prev === "boolean") return v === (key === "readOnly");
  if (Array.isArray(prev) && Array.isArray(v)) return v.every(x => prev.includes(x));
  if (limits(prev) && limits(v)) return Object.entries(prev).every(([k, n]) => Object.hasOwn(v, k) && v[k] <= n);
  const order = strength[key];
  return !!order && typeof prev === "string" && typeof v === "string" && order.includes(prev) && order.indexOf(v) >= order.indexOf(prev);
}

function checkCeiling(key: SettingKey, layer: SettingLayer, v: SettingValue, cap: SettingCeiling) {
  if (typeof v === "number" && ((cap.min !== undefined && v < cap.min) || (cap.max !== undefined && v > cap.max))) {
    throw new SettingError(key, layer, "out_of_range");
  }
  const items = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
  if (items.some(x => cap.denied?.includes(x) || (cap.allowed && !cap.allowed.includes(x)))) throw new SettingError(key, layer, "forbidden");
  if (cap.required?.some(x => !items.includes(x))) throw new SettingError(key, layer, "required");
}

export function effectiveSettings(layers: SettingLayers, ceilings: SettingCeilings = {}, edits: LayerEdits = {}): EffectiveSettings {
  const restrictions: Settings = {};
  const values: Settings = {}, sources: EffectiveSettings["sources"] = {}, excluded: EffectiveSettings["excluded"] = [];
  for (const layer of [...Object.keys(layers), ...Object.keys(edits)]) {
    if (!SETTING_LAYERS.includes(layer as SettingLayer)) throw new SettingError("*", layer, "unknown");
  }
  for (const layer of SETTING_LAYERS) {
    const config = layers[layer] === undefined ? {} : layers[layer];
    if (!record(config)) throw new SettingError("*", layer, "type");
    for (const [name, delta] of Object.entries(edits[layer] ?? {})) {
      const f = writable(name, layer), key = f.key;
      if (f.modes[layer] !== "extend") throw new SettingError(key, layer, "readonly");
      if (Object.hasOwn(config, name)) throw new SettingError(key, layer, "conflict");
      if (!record(delta) || Object.keys(delta).some(k => k !== "add" && k !== "remove")) throw new SettingError(key, layer, "type");
      const add = delta.add ?? [], remove = delta.remove ?? [];
      if (!list(add) || !list(remove)) throw new SettingError(key, layer, "type");
      if (add.some(x => remove.includes(x))) throw new SettingError(key, layer, "conflict");
      const prev = values[key] ?? [];
      if (!Array.isArray(prev)) throw new SettingError(key, layer, "type");
      const next = [...new Set([...prev.filter(x => !remove.includes(x)), ...add])];
      if (restrictions[key] !== undefined && !narrower(key, next, restrictions[key])) throw new SettingError(key, layer, "widening");
      values[key] = next;
      sources[key] = layer;
    }
    for (const [name, raw] of Object.entries(config)) {
      const f = writable(name, layer), key = f.key;
      if (!isValue(f, raw)) throw new SettingError(key, layer, "type");
      const prev = values[key], mode = f.modes[layer];
      let v = structuredClone(raw);
      if (Array.isArray(v)) {
        if (mode === "extend" && v.length && Array.isArray(prev)) v = [...prev, ...v];
        v = [...new Set(v)];
      }
      if (mode === "narrow" && !narrower(key, v, prev)) throw new SettingError(key, layer, "widening");
      // 제품의 강제 상한은 조직 설정이 덮을 수 없다. 공통 안내 등 '상속' 칸은 writable에서 이미 차단된다.
      if (layer === "workspace" && f.modes.product === "fixed" && prev !== undefined && !narrower(key, v, prev)) {
        throw new SettingError(key, layer, "widening");
      }
      if (restrictions[key] !== undefined && !narrower(key, v, restrictions[key])) throw new SettingError(key, layer, "widening");
      if (mode === "narrow" || mode === "fixed") restrictions[key] = v;
      values[key] = v;
      sources[key] = layer;
    }
  }
  for (const [name, cap] of Object.entries(ceilings)) {
    const f = settingField(name);
    if (!f) throw new SettingError(name, "workspace", "unknown");
    const key = f.key, layer = sources[key] ?? "workspace", v = values[key];
    if (cap.required?.length && (v === undefined || cap.supported === false)) throw new SettingError(key, layer, "required");
    if (v === undefined) continue;
    checkCeiling(key, layer, v, cap);
    if (cap.supported === false) {
      excluded.push({ key, reason: "unsupported" });
      delete values[key];
      delete sources[key];
    }
  }
  if (layers.request?.startAt !== undefined && layers.request?.delaySeconds !== undefined) throw new SettingError("startAt", "request", "conflict");
  if (values.startAt !== undefined) { delete values.delaySeconds; delete sources.delaySeconds; }
  if (limits(values.resources)) {
    for (const key of ["cpu", "memoryMb", "storage"] as const) {
      const n = values[key];
      if (typeof n === "number" && n > values.resources[key]) throw new SettingError(key, sources[key]!, "out_of_range");
    }
  }
  return { values, sources, excluded };
}
