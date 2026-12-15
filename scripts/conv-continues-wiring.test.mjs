// 배선 — 훅이 밝힌 «옮겨 이어 간 대화»(continues)를 /claude-uuid 가 **언제 · 어떤 값만** 적는가 (#6254).
//
//  무엇을 적고 거절하나(같은 주인 · 같은 박스 · 자기 자신)는 src/sessions/conv-continues.pg-test.mjs 가 실제 SQL 로 잰다.
//  여기서는 라우트가 그 저장을 **올바른 자리에서** 부르는지를 잰다 — 판정이 맞아도 라우트에서 순서가 틀리면 모든 시험이 초록인 채로
//   사고가 난다(scripts/nested-harness-wiring.test.mjs 와 같은 이유 · 같은 틀). 라우트는 DB·tmux·노드 릴레이에 묶여 단위로 못 띄운다.
//   W1 매핑을 못 적어 404 로 답하는 판엔 이어짐도 안 적는다 — 저장은 «못 적었으면 404» 검사 **뒤**, 200 답 **앞**
//   W2 다른 하네스의 보고(foreignReportReply)면 이어짐도 안 적는다 — 그 판정이 저장보다 먼저
//   W3 형식이 대화 id(uuid) 꼴이 아니거나 이 보고의 대화 자기 자신이면 부르지 않는다 — 부르는 자리의 조건
//   W4 훅이 보낸 값(body.continues)을 쓴다 — 문자열일 때만
//  빨강 입증: SRC_ROOT 로 옛 트리를 가리키면 W1~W4 가 빨개진다.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = process.env.SRC_ROOT || root;
const src = readFileSync(join(SRC_ROOT, "src/terminal/routes.ts"), "utf8");
let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok  ${name}`); return; }
  fail++; console.error(`FAIL  ${name}${detail !== undefined ? " — " + JSON.stringify(detail) : ""}`);
};

/** 그 경로를 등록한 처리기 본문 — 다음 app.<method>( 등록 직전까지(nested-harness-wiring 과 같은 자). */
const handler = (path) => {
  const head = `app.post("/api/ui/terminal/sessions/:id/${path}"`;
  const i = src.indexOf(head);
  if (i < 0) return "";
  const rest = src.slice(i + head.length);
  const j = rest.search(/\n {2}app\.(get|post|put|delete|patch)\(/);
  return j < 0 ? rest : rest.slice(0, j);
};
const cu = handler("claude-uuid");
ok(cu.length > 0 && cu.includes("setClaudeSessionId("), "배선 — /claude-uuid 처리기 본문을 찾았다");

const save = cu.indexOf("recordConvContinuation(");
const gate404 = cu.indexOf("mappingReportStatus(rowOk, mapOk) !== 200");
const reply = cu.lastIndexOf("res.json({ ok: true })");
ok(save >= 0 && gate404 >= 0 && reply >= 0 && gate404 < save && save < reply,
  "W1 이어짐 저장은 «매핑을 못 적었으면 404» 검사 뒤 · 200 답 앞", { gate404, save, reply });

const foreign = cu.indexOf("foreignReportReply(");
ok(foreign >= 0 && save >= 0 && foreign < save, "W2 다른 하네스의 보고 판정이 이어짐 저장보다 먼저", { foreign, save });

//  저장을 부르는 if 의 조건 — 그 줄 하나를 꺼내 본다.
const ifLine = (() => {
  if (save < 0) return "";
  const before = cu.slice(0, save);
  const k = before.lastIndexOf("if (");
  return k < 0 ? "" : cu.slice(k, cu.indexOf("\n", k));
})();
const UUID_RE_SRC = "/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(";
ok(ifLine.includes(UUID_RE_SRC) && /!==\s*uuid\b/.test(ifLine), "W3 대화 id 꼴(uuid)이고 이 보고의 대화 자신이 아닐 때만 부른다", ifLine);

ok(/typeof body\.continues === "string"/.test(cu) && /recordConvContinuation\(req\.params\.id, uuid, \w+, idOf\(userOf\(req\)\)\)/.test(cu),
  "W4 훅이 보낸 continues(문자열)를 이 박스 · 이 대화 · 보고한 사람으로 적는다");

console.log(`conv-continues-wiring: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
if (fail) process.exit(1);
