import { strict as assert } from "node:assert";
import test from "node:test";
import { subscribeNotify, type NotifyEvent, type NotifyRoute } from "../v6/notify-bus.js";
import { hereSlug } from "../v6/notify-scope.js";
import { announcePeopleChanged, touchesFace } from "./people-notify.js";
import { faceColor, faceInitials, faceOf } from "./face.js";

// ── 얼굴 명부 알림(#5918) ──
//  원준(2026-12-04): «내가 프로필 바꾸면 저기서도 바꿔져야 하는데 … 이 앱 뿐만 아니라 앞으로 다른 모든 앱에서도».
//  조용히 고장 나는 방식: ① 고친 사람 자기 화면에만 가고 다른 사람에겐 안 간다 ② 다른 워크스페이스로 샌다
//  ③ 개인 규칙(body_md)만 고친 저장에도 모두를 깨운다 ④ 명부 조회가 실패하면 프로필 저장까지 실패한다.

const route = (ws: string, member: string): NotifyRoute[] => [{ ws, member, label: { slug: ws, name: ws, current: true, via: "same" } }];

test("N1 모든 활성 구성원에게 people 사건 하나씩 — 내용 없이 «다시 읽어라» 만", async () => {
  const ws = hereSlug();
  const got: Record<string, NotifyEvent[]> = { alice: [], bob: [], carol: [] };
  const subs = Object.keys(got).map((m) => subscribeNotify(route(ws, m), (e) => got[m]!.push(e)));
  try {
    const n = await announcePeopleChanged("test", async () => ["alice", "bob"]);
    assert.equal(n, 2, "받을 사람 둘에게 민 스트림 둘");
    assert.equal(got.alice!.length, 1);
    assert.equal(got.bob!.length, 1);
    assert.equal(got.carol!.length, 0, "명부에 없는 사람(비활성 · 에이전트)은 안 받는다");
    const e = got.alice![0]!;
    assert.equal(e.type, "people");
    assert.deepEqual(Object.keys(e).sort(), ["key", "ts", "type", "ws"], "누가 무엇으로 바꿨는지는 싣지 않는다");
  } finally { for (const s of subs) s.close(); }
});

test("N2 다른 워크스페이스의 같은 아이디로는 새지 않는다(#4054)", async () => {
  const got: NotifyEvent[] = [];
  const s = subscribeNotify(route("other-ws", "alice"), (e) => got.push(e));
  try {
    await announcePeopleChanged("test", async () => ["alice"]);
    assert.equal(got.length, 0);
  } finally { s.close(); }
});

test("N3 명부 조회가 실패해도 던지지 않는다(프로필 저장은 이미 끝났다)", async () => {
  const n = await announcePeopleChanged("test", async () => { throw new Error("db down"); });
  assert.equal(n, 0);
});

test("N4 얼굴을 건드린 저장만 알린다 — 개인 규칙(body_md)만 고친 저장은 아니다", () => {
  assert.equal(touchesFace({ body_md: "x" }), false);
  assert.equal(touchesFace({}), false);
  assert.equal(touchesFace(null), false);
  for (const k of ["display_name", "nickname", "use_nickname", "avatar", "avatar_char", "avatar_color"]) {
    assert.equal(touchesFace({ [k]: null }), true, k + " 를 비우는 것도 얼굴이 바뀐 것");
  }
});

test("F1 얼굴 규칙 — 워크스페이스(web/lib/avatar.ts)와 같은 값", () => {
  assert.equal(faceInitials("윤상민"), "윤", "한글은 첫 글자 하나(성을 떼지 않는다)");
  assert.equal(faceInitials("원준"), "원");
  assert.equal(faceInitials("john doe"), "JD");
  assert.equal(faceInitials("ab"), "AB");
  assert.equal(faceInitials(""), "?");
  assert.equal(faceColor("wonjoon-jang"), "hsl(219, 50%, 60%)", "원준 = 파랑(워크스페이스 실측)");
  assert.equal(faceColor("sangmin-yoon"), "hsl(287, 50%, 60%)", "윤상민 = 보라(워크스페이스 실측)");
  assert.deepEqual(faceOf({ id: "sangmin-yoon", display_name: "윤상민" }),
    { id: "sangmin-yoon", name: "윤상민", image: null, char: "윤", color: "hsl(287, 50%, 60%)" });
  assert.deepEqual(faceOf({ id: "a", display_name: "에이", avatar_char: "★", avatar_color: "#123456" }),
    { id: "a", name: "에이", image: null, char: "★", color: "#123456" }, "프로필 글자 · 색이 먼저");
  assert.equal(faceOf({ id: "a", display_name: "에이", avatar_color: "red" }).color, faceColor("a"), "#rrggbb 가 아닌 색은 쓰지 않는다");
  assert.equal(faceOf({ id: "a", avatar: "data:image/png;base64,AA" }).image, "data:image/png;base64,AA");
  assert.equal(faceOf({ id: "bot", display_name: "가온", kind: "agent" }).kind, "agent");
});
