// 얼굴 규칙 두 벌이 같은가(#5918) — 워크스페이스 화면(web/lib/avatar.ts)과 서버(src/org/face.ts)가 같은 사람에게 같은 글자 · 색을 줘야 한다.
//  왜: 앱은 서버(/_lively/people) 나 화면(lively.people) 어느 쪽에서 얼굴을 받든 워크스페이스와 똑같이 그려야 한다(원준 2026-12-04).
//  한쪽만 고치면 새 탭 · 폰에서 연 앱과 라이블리 안의 앱이 다른 얼굴을 그린다 — 이 시험이 그걸 잡는다.
//  컴파일된 두 모듈(public/app/lib/avatar.js · dist/org/face.js)을 돌린다. 빌드가 없으면 건너뛴다(CI 는 run-tests --build).
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "public/app/lib/avatar.js");
const srv = join(root, "dist/org/face.js");
if (!existsSync(web) || !existsSync(srv)) {
  console.log("face-parity: 빌드가 없어 건너뜀(npm run build)");
  process.exit(0);
}
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.location ??= { origin: "http://x", pathname: "/ui/", search: "", hash: "", href: "http://x/ui/" };
const w = await import(web);
const s = await import(srv);

const names = ["윤상민", "원준", "장원준", "john doe", "Ada Lovelace Byron", "ab", "x", "", "  공백  ", "123", "Émile", "李小龙", "a-b c", "🙂 웃음"];
const ids = ["wonjoon-jang", "sangmin-yoon", "raon", "a", "", "agent:gaon", "한글아이디", "x".repeat(64)];
let n = 0;
for (const nm of names) { assert.equal(s.faceInitials(nm), w.initials(nm), `글자 «${nm}»`); n++; }
for (const id of ids) { assert.equal(s.faceColor(id), w.avatarColor(id), `색 «${id}»`); n++; }
// 다 계산한 얼굴 — 명부를 거친 화면 쪽(faceFor)과 서버 쪽(faceOf)
const member = { id: "sangmin-yoon", display_name: "윤상민", avatar: null, avatar_char: null, avatar_color: null };
assert.deepEqual(s.faceOf(member), { id: "sangmin-yoon", name: "윤상민", image: null, char: "윤", color: "hsl(287, 50%, 60%)" }); n++;
assert.deepEqual(w.faceFor("sangmin-yoon", "윤상민"), s.faceOf(member), "명부를 아직 안 읽었어도 이름 · id 로 같은 얼굴"); n++;
// 에이전트 — 멈췄거나 물러났으면 active 가 false 다. 앱은 이 값으로 새로 맡길 수 있는지 가린다. 사람에게는 싣지 않는다.
for (const active of [true, false]) {
  const agent = { id: "agent-survey", display_name: "조사 담당", kind: "agent", active };
  w.setPersonAvatar(agent.id, agent);
  assert.equal(s.faceOf(agent).active, active); n++;
  assert.deepEqual(w.faceFor(agent.id), s.faceOf(agent), "에이전트의 얼굴과 활동 여부가 두 곳에서 같다"); n++;
}
assert.equal("active" in s.faceOf(member), false); n++;
console.log(`face-parity: ${n} 단언 통과`);
