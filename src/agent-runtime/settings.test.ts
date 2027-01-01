import assert from "node:assert/strict";
import test from "node:test";
import { SETTING_FIELDS, SETTING_LAYERS, type SettingKind } from "./setting-fields.js";
import { effectiveSettings, patchSettings, SettingError, type SettingLayers } from "./settings.js";
import { decisionsByNumber, evaluateSettings } from "./settings-evaluation.js";

// 기획표 순서대로 7칸씩, 각 층의 편집 허용/거절과 유형을 고정한다.
// 8번(한 번만 실행할 시각)과 59번(업무 입력 형식)은 받을 곳이 없어 모든 층에서 거절한다(settings-elsewhere.ts).
const expected = `
  DDSSSIS ----W-- ---W--- ----W-- ----W-- DWSSS-- DDDDW-S ------- DD-DW-- DDDDS--
  DDDDN-N DDDDNNN DWNNN-- DDDDS-- DDDDN-N DDDDS-- ----W-- DDSSISS DDSSISS DDSSISS
  DDSSISS -SSSISS FWNNNNN FWNNNNN DDSSNNN ---S-SS DDSSISS DDDDISS DDDDISS DDDDISS
  FWNNNNN DDSSNNN DS----- --W---- --W---- -SSS--- ---S--- ----S-S -----S- -WSSNNN
  --SSISS DDSSNNN FWSSNNN -----SS -WSSS-- -WSNNN- -WSNNN- -WSSIII FWNNNNN FIIIIII
  DWIIIII DWSSNNN DWIIIII DDDSSII DDWIIII DDWIIII --WA-II ---WIII ------- --DWIII
  DDDDSSS ------W ------W ---SSSS FWNNNNN -WSNNNN -WSSNNN DDSSNNN FWNNNNN -----WI
  ---W--- DDDDS-S DDDDS-- ----S-S ----S-S ----SS- DDDDNNN DDDDNN- -----W- DDDDSSS
  FWNNNNN FWIIIII DDSNINN -WAANAS -WSSNSS -WAANAS -WAANAS -WAANAS -WASNSI -WSSNNN
  -W----- -WSNNNN FWNNNNN -WSNNNN -WSSNNN DDSNNNN -WSNN-- FWSNNNN FWNNNNN DWNNNNN
  DWNNNNN FWSNNNN -DSSSSS DDSSISI DW----- ----S-- ----S-- ----W-- ----W-- ----W--
  ----W-- DD-DW-- DDDDW-- DW-DS-- DDSSS-S ----W-- ------W ------W FWNNN-- FWNNN--
`.trim().split(/\s+/);
const modes = { default: "D", set: "W", select: "S", narrow: "N", extend: "A", inherit: "I", fixed: "F", none: "-" };
const example = { text: "test", time: "2027-01-01T00:00:00Z", flag: true, list: ["a"], fields: { id: 1 }, number: 10, limits: { usd: 1 } } satisfies Record<SettingKind, unknown>;

test("설정 120개에 중복·누락이 없다. 자기 업무와 트리거의 변경은 기본 허용한다", () => {
  assert.equal(new Set(SETTING_FIELDS.map(f => f.key)).size, 120);
  assert.equal(SETTING_FIELDS.length, 120);
  for (const key of ["schedule", "dutyEnabled", "triggerEnabled", "triggerState", "task", "dutyState", "event", "filter", "mapping", "trigger"]) {
    assert.equal(SETTING_FIELDS.find(f => f.key === key)?.control, "self");
  }
  assert.equal(SETTING_FIELDS.find(f => f.key === "owner")?.control, "review");
});

for (const [i, f] of SETTING_FIELDS.entries()) test(`${i + 1}. ${f.title}의 일곱 층`, () => {
  assert.equal(f.id, i + 1);
  for (const [j, layer] of SETTING_LAYERS.entries()) {
    const code = expected[i][j];
    assert.equal(modes[f.modes[layer]], code, layer);
    const val = example[f.kind];
    const change = () => patchSettings(layer, {}, { [f.key]: val });
    if ("-I".includes(code)) assert.throws(change, { code: "readonly" });
    else {
      assert.deepEqual(change()[f.key], val);
      assert.throws(() => patchSettings(layer, {}, { [f.key]: [42] }), { code: "type" });
    }
  }
});

test("모든 단계의 실제 계산 결과와 항목별 판정·실행 이력의 번호가 일치한다",()=>{
  let cells=0;
  for(const field of SETTING_FIELDS) {
    const {kind,key,id,modes}=field;
    const exampleValue = kind==="flag" ? key==="readOnly" : example[kind];
    for(const layer of SETTING_LAYERS) {
      const input:SettingLayers={ [layer]:{ [key]:exampleValue } };
      const label=key+" "+layer;
      cells++;
      const mode=modes[layer];
      if (mode==="inherit" || mode==="none") {
        assert.throws(()=>effectiveSettings(input),{code:"readonly"},label);
        continue;
      }
      if(mode==="narrow") {
        const top=SETTING_LAYERS.slice(0,SETTING_LAYERS.indexOf(layer)).find(k=>!["none","inherit","narrow"].includes(modes[k]));
        if(top) input[top]={ [key]:exampleValue };
      }
      const effective=effectiveSettings(input);
      const evaluated=evaluateSettings(effective)[id-1];
      assert.equal(effective.sources[key],layer,label);
      assert.deepEqual(effective.values[key],exampleValue,label);
      assert.equal(evaluated.status,"resolved",label);
      assert.ok(evaluated.consumer && (evaluated.value!==undefined || evaluated.reason),label);
      assert.deepEqual(decisionsByNumber(effective)[id],[layer],label);
      const removed=effectiveSettings({...input,[layer]:patchSettings(layer,input[layer]!,{[key]:null})});
      assert.notEqual(removed.sources[key],layer,label);
    }
  }
  assert.equal(cells,840);
});

test("빈 입력, 상속 복귀, 끄기와 명시적인 빈 목록을 구분한다", () => {
  assert.deepEqual(effectiveSettings({}), { values: {}, sources: {}, excluded: [] });
  const previous = { model: "large", readOnly: false, tools: ["a"] };
  assert.deepEqual(patchSettings("session", previous, {}), previous);
  const config = patchSettings("session", previous, { model: null, tools: [] });
  assert.throws(() => effectiveSettings({ session: config }), { code: "widening" });
  const r = effectiveSettings({ session: config, workspace: { model: "small", tools: ["block"], readOnly: false } });
  assert.deepEqual(r.values, { model: "small", readOnly: false, tools: [] });
  assert.deepEqual(r.sources, { model: "workspace", readOnly: "session", tools: "session" });
  assert.equal(previous.model, "large");
});

test("허용량의 경계와 하위 층이 올릴 수 없는 한도", () => {
  const base = { product: { resources: { memoryMb: 16384, cpu: 8 } }, workspace: { resources: { memoryMb: 12288, cpu: 4 } } };
  for (const memoryMb of [1, 12288]) assert.equal(effectiveSettings({ ...base, request: { memoryMb } }).values.memoryMb, memoryMb);
  assert.throws(() => effectiveSettings({ ...base, session: { memoryMb: 12289 } }), { code: "out_of_range" });
  assert.throws(() => effectiveSettings({ ...base, agent: { resources: { cpu: 4 } } }), { code: "widening" });
  assert.throws(() => effectiveSettings({ ...base, workspace: { resources: { cpu: 9, memoryMb: 100 } } }), { code: "widening" });
  assert.throws(() => effectiveSettings({ duty: { timeoutSec: 600 }, trigger: { timeoutSec: 300 }, session: { timeoutSec: 301 } }), { code: "widening" });
  assert.throws(() => effectiveSettings({ workspace: { readOnly: true }, duty: { readOnly: false } }), { code: "widening" });
  assert.equal(effectiveSettings({ duty: { delaySeconds: 0 } }, { delaySeconds: { min: 0, max: 0 } }).values.delaySeconds, 0);
  assert.throws(() => effectiveSettings({ duty: { delaySeconds: 1 } }, { delaySeconds: { max: 0 } }), { code: "out_of_range" });
  assert.throws(() => effectiveSettings({ request: { memoryMb: 0 } }), { code: "type" });
});

test("추가·제외와 필수·금지·도구 상한은 별도로 지킨다", () => {
  const source = { workspace: { tools: ["a", "b"] }, agent: { tools: ["b", "c"] } };
  const r = effectiveSettings(source, { tools: { allowed: ["a", "c", "d"], required: ["a"] } }, { duty: { tools: { add: ["d"], remove: ["b"] } } });
  assert.deepEqual(r.values.tools, ["a", "c", "d"]);
  assert.throws(() => effectiveSettings(source, { tools: { denied: ["a"] } }), { code: "forbidden" });
  assert.throws(() => effectiveSettings(source, { tools: { required: ["b"] } }, { duty: { tools: { remove: ["b"] } } }), { code: "required" });
  assert.throws(() => effectiveSettings({ ...source, trigger: { tools: ["a"] }, session: { tools: ["b"] } }), { code: "widening" });
  assert.throws(() => effectiveSettings(source, {}, { session: { skills: { remove: ["a"], add: ["a"] } } }), { code: "conflict" });
  assert.throws(() => effectiveSettings(source, {}, { request: { skills: { add: ["a"] } } }), { code: "readonly" });
  assert.deepEqual(source.workspace.tools, ["a", "b"]);
});

test("지원하지 않는 필수 훅은 차단하고 선택 훅은 사유를 남긴다", () => {
  const layers = { workspace: { hooks: ["check"] } };
  const r = effectiveSettings(layers, { hooks: { supported: false } });
  assert.equal(r.values.hooks, undefined);
  assert.deepEqual(r.excluded, [{ key: "hooks", reason: "unsupported" }]);
  assert.throws(() => effectiveSettings(layers, { hooks: { required: ["check"], supported: false } }), { code: "required" });
  assert.throws(() => effectiveSettings({}, { hooks: { required: ["check"] } }), { code: "required" });
});

test("입력할 곳이 없는 항목은 어느 층에서도 받지 않고, 잘못된 입력은 저장 전에 거절한다", () => {
  // 한 번만 실행할 시각은 예약(cron_set run_once)이 정하고, 업무의 입력 형식은 아직 정할 수 없다.
  for (const [key, value] of [["startAt", "2027-01-01T00:00:00Z"], ["inputSchema", { title: "text" }]] as const) for (const layer of SETTING_LAYERS) {
    assert.throws(() => effectiveSettings({ [layer]: { [key]: value } }), { code: "readonly" });
    assert.throws(() => patchSettings(layer, {}, { [key]: value }), { code: "readonly" });
  }
  assert.deepEqual(effectiveSettings({ duty: { delaySeconds: 20 }, request: { delaySeconds: 0 } }).values, { delaySeconds: 0 });
  for (const patch of [{ foo: true }, { toString: 1 }, { delaySeconds: Infinity }, { delaySeconds: -1 }, { startAt: "bad" }, { delaySeconds: 0.1 }]) {
    assert.throws(() => patchSettings("request", {}, patch), SettingError);
  }
  assert.throws(() => effectiveSettings({ request: { model: "bad" } }, { model: { allowed: [] } }), { code: "forbidden" });
});
