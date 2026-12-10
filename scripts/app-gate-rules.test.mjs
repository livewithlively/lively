#!/usr/bin/env node
// #5965 앱 문 · 처음 설정 진행의 순수 판정(web/lib/app-gate-rules.ts). 순수 함수라 표로 돈다.
//
//  ★ #6055(2026-12-10 원준 «홈 위에 뒤 비치는 모달은 싹 없애 · 전체 화면 연결 화면으로 통일») — 브라우저의 홈 위 모달을 걷었다.
//   그 모달만 쓰던 판정(무엇을 띄울까 · 다음 장면 · 풀린 뒤 갈 곳 · 받은 양 · 설치 안내 · 초대 주소 · «브라우저에서 사용»)과 그 표(R · U · W · H · T · N · D · B · I · P · E)도 함께 지웠다.
//   남은 것은 연결 화면의 파일 올리기 단계가 진행에 올린 수를 얹는 규칙과, 옛 진행을 읽는 규칙이다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  FP. 앱의 파일 올리기 단계가 진행에 남기는 것(uploadProgress)
//   FP1 앞선 진행 없음 → 장면 name + 올린 수   FP2 앞선 진행의 다른 칸은 그대로   FP3 올린 수는 줄이지 않는다
//   FP4 경계 — 앞선 수와 같으면 이 화면의 «끝» 이 이긴다   FP5 더 나아간 장면을 되돌리지 않는다   FP6 올린 것이 없으면 칸을 만들지 않는다
//  FM. 더 나아간 쪽(laterUpload) — 수가 큰 쪽, 같으면 끝난 쪽
//  G. 올린 파일 읽기 — 정상 / 수 없음 · 0 · 음수 · 글자 → 0 · 끝 아님 / 수 0 인데 끝=true → 끝 아님 / 소수는 내림
//  S. 옛 모달이 남긴 자리 읽기 — 정상 / 옛 intro → install / 모르는 장면 · 객체 아님 → null / 장 번호가 깨짐 → 0 · 소수는 내림
//  U. 앞선 진행 읽기 — 정상 / 장면 없음 · 상태가 배열 · 객체 아님 → null

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const out = mkdtempSync(path.join(tmpdir(), "app-gate-rules-"));
execFileSync(path.join(path.resolve(import.meta.dirname, ".."), "node_modules/.bin/tsc"),
  [path.join(root, "web/lib/app-gate-rules.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const M = await import(path.join(out, "app-gate-rules.js"));
const { readGateSaved, readPrior, readGateUpload, uploadProgress, laterUpload } = M;

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

// ── 2026-12-10 원준 «파일 올리는 것도 앱에 들어가서» — 앱의 파일 올리기 단계가 진행에 남기는 것 ──
t("FP1 ★ 앞선 진행이 없다 — 받기를 누른 뒤의 장면(name)으로 적고 올린 수를 얹는다", () => {
  assert.deepEqual(uploadProgress(null, { uploaded: 2, uploadDone: false }), { scene: "name", state: { scene: "name", uploaded: 2, uploadDone: false } });
  assert.deepEqual(uploadProgress(undefined, { uploaded: 2, uploadDone: true }), { scene: "name", state: { scene: "name", uploaded: 2, uploadDone: true } });
});
t("FP2 ★ 앞선 진행의 다른 칸(웹 모달의 자리 · 이름)은 그대로 둔다 — 올린 파일 칸만 얹는다", () => {
  const prior = { scene: "name", state: { scene: "name", name: "김하나", nameSet: true, gate: { step: "handoff", slide: 0 } } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 2, uploadDone: false }),
    { scene: "name", state: { scene: "name", name: "김하나", nameSet: true, gate: { step: "handoff", slide: 0 }, uploaded: 2, uploadDone: false } });
  assert.deepEqual(prior.state, { scene: "name", name: "김하나", nameSet: true, gate: { step: "handoff", slide: 0 } }, "받은 진행을 고쳐 썼다");
});
t("FP3 ★ 올린 파일 수는 줄이지 않는다 — 앞선 진행의 수가 크면 그 수와 그 «끝» 을 지킨다", () => {
  const prior = { scene: "name", state: { scene: "name", uploaded: 5, uploadDone: true } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 2, uploadDone: false }).state, { scene: "name", uploaded: 5, uploadDone: true });
  assert.deepEqual(uploadProgress(prior, { uploaded: 6, uploadDone: false }).state, { scene: "name", uploaded: 6, uploadDone: false }, "더 올렸는데 앞선 «끝» 이 남았다");
});
t("FP4 경계 — 앞선 수와 정확히 같으면 이 화면의 «끝» 이 이긴다(하나 적으면 앞선 것이 이긴다)", () => {
  const prior = { scene: "name", state: { scene: "name", uploaded: 3, uploadDone: false } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 3, uploadDone: true }).state, { scene: "name", uploaded: 3, uploadDone: true });
  assert.deepEqual(uploadProgress(prior, { uploaded: 2, uploadDone: true }).state, { scene: "name", uploaded: 3, uploadDone: false });
});
t("FP5 ★ 더 나아간 사람의 장면을 되돌리지 않는다", () => {
  const prior = { scene: "ai", state: { scene: "ai", name: "김하나" } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 1, uploadDone: false }), { scene: "ai", state: { scene: "ai", name: "김하나", uploaded: 1, uploadDone: false } });
});
t("FP6 ★ 올린 것이 없으면 올린 파일 칸을 만들지 않는다(앞선 것도 없을 때)", () => {
  assert.deepEqual(uploadProgress(null, { uploaded: 0, uploadDone: false }), { scene: "name", state: { scene: "name" } });
  const prior = { scene: "name", state: { scene: "name", gate: { step: "install", slide: 0 } } };
  assert.deepEqual(uploadProgress(prior, { uploaded: 0, uploadDone: true }).state, { scene: "name", gate: { step: "install", slide: 0 } });
});
t("FM1 더 나아간 쪽 — 수가 큰 쪽, 같으면 끝난 쪽. 둘 다 0 이면 «올린 것 없음»", () => {
  const z = { uploaded: 0, uploadDone: false };
  assert.deepEqual(laterUpload(z, z), z);
  assert.deepEqual(laterUpload(z, { uploaded: 2, uploadDone: true }), { uploaded: 2, uploadDone: true });
  assert.deepEqual(laterUpload({ uploaded: 3, uploadDone: false }, { uploaded: 2, uploadDone: true }), { uploaded: 3, uploadDone: false }, "더 고른 쪽이 아직 올라가는 중이면 끝이 아니다");
  //  경계 — 같은 수
  assert.deepEqual(laterUpload({ uploaded: 2, uploadDone: false }, { uploaded: 2, uploadDone: true }), { uploaded: 2, uploadDone: true });
  assert.deepEqual(laterUpload({ uploaded: 2, uploadDone: true }, { uploaded: 2, uploadDone: false }), { uploaded: 2, uploadDone: true });
});

t("G 올린 파일 읽기 — 수가 없거나 0 · 음수 · 글자면 «올린 것 없음», 수 없이 끝만 있으면 끝이 아니다, 소수는 내림", () => {
  assert.deepEqual(readGateUpload({ uploaded: 3, uploadDone: true }), { uploaded: 3, uploadDone: true });
  assert.deepEqual(readGateUpload({ uploaded: 3 }), { uploaded: 3, uploadDone: false });
  assert.deepEqual(readGateUpload({ uploaded: 3, uploadDone: "true" }), { uploaded: 3, uploadDone: false });
  assert.deepEqual(readGateUpload({ uploaded: 3.9, uploadDone: true }), { uploaded: 3, uploadDone: true });
  for (const bad of [null, undefined, "x", 7, [], {}, { uploaded: 0, uploadDone: true }, { uploaded: -2, uploadDone: true }, { uploaded: "3", uploadDone: true }, { uploaded: NaN, uploadDone: true }, { uploadDone: true }]) {
    assert.deepEqual(readGateUpload(bad), { uploaded: 0, uploadDone: false }, JSON.stringify(bad));
  }
});

t("S 저장된 자리 읽기 — 정상은 그대로, 옛 intro 는 설치 안내로, 모르는 장면 · 객체 아님은 null, 깨진 장 번호는 0 · 소수는 내림", () => {
  for (const step of ["invite", "get", "recv", "install", "handoff"]) assert.deepEqual(readGateSaved({ step, slide: 3 }), { step, slide: 3 }, step);
  assert.deepEqual(readGateSaved({ step: "intro", slide: 3 }), { step: "install", slide: 3 });
  for (const bad of [null, undefined, "intro", 3, {}, { step: "welcome", slide: 1 }, { step: 1 }, { slide: 2 }, { step: "constructor" }, { step: "toString" }, { step: "__proto__" }]) assert.equal(readGateSaved(bad), null, JSON.stringify(bad));
  assert.deepEqual(readGateSaved({ step: "get" }), { step: "get", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "install", slide: "3" }), { step: "install", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "install", slide: NaN }), { step: "install", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "install", slide: -2 }), { step: "install", slide: 0 });
  assert.deepEqual(readGateSaved({ step: "install", slide: 2.9 }), { step: "install", slide: 2 });
});
t("U 앞선 진행 읽기 — 장면과 상태(객체)가 있을 때만", () => {
  assert.deepEqual(readPrior({ at: "x", scene: "upload", state: { a: 1 } }), { scene: "upload", state: { a: 1 } });
  for (const bad of [null, undefined, "x", {}, { scene: "upload" }, { scene: "", state: {} }, { scene: "upload", state: [] }, { scene: "upload", state: null }, { state: { a: 1 } }]) {
    assert.equal(readPrior(bad), null, JSON.stringify(bad));
  }
});
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
