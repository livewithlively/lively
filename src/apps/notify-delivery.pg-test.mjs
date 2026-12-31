// #7038 앱 두 개 · 사람 두 명 · 웍스 두 곳. 실제 DB에서 저장부터 화면과 휴대폰 전달까지.
// 외부 중계는 끄고 휴대폰 한 건의 전달 결과만 대역으로 바꾼다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { withAppTestDb } from "./test-tenant-db.mjs";

await withAppTestDb(async ({ A, B, sql, withTenant, owner }) => {
  const { notifyMember, notifySystem, notifyAppInstaller } = await import("../../dist/apps/notify.js");
  const { appNotificationCapabilities } = await import("../../dist/capabilities/app-notifications.js");
  const { lastSentAtMs, listNotifications, markRead, unreadCount } = await import("../../dist/org/store/app-notifications.js");
  const { HEADLESS_NOTICE_COOLDOWN_MS } = await import("../../dist/org/credentials/headless-connect.js");
  const { setNotifyPrefs } = await import("../../dist/v6/notify-pref-store.js");
  const { notifyFeedFor } = await import("../../dist/v6/notify-feed.js");
  const { pushPersonPage } = await import("../../dist/push/dispatch.js");
  const cap = appNotificationCapabilities.find(c => c.name === "app_notify");
  const call = (extra = {}, appId = "alpha") => cap.handler({
    member_id: "one", title: "완료", href: "#/open/" + appId + "?task=9", event_id: "evt-1", ...extra,
  }, { userId: "two", appId });
  for (const ws of [A, B]) {
    for (const id of ["one", "two"]) {
      await owner.query(`INSERT INTO org_member(tenant_id, id, display_name, email, state, kind)
        VALUES($1,$2,$4,$3,'active','human')`, [ws.id, id, id + "@example.test", ws.slug + "-" + id]);
    }
    await withTenant(ws, async () => {
      for (const id of ["alpha", "beta"]) {
        const manifest = { id, title: "업무", version: "1.0.0", publisher: { name: "시험" },
          permissions: { notifications: true, scopes: [], tools: [] },
          ui: { pages: [{ key: "main", title: "목록", entry: "ui/index.html" }] } };
        await sql(`INSERT INTO org_app(id, status, manifest, source, owner_member)
          VALUES($1,'active',$2,'{"kind":"path"}','two')`, [id, manifest]);
        await sql("INSERT INTO org_app_grant(app_id, member_id) VALUES ($1,'one'),($1,'two')", [id]);
      }
    });
  }
  await withTenant(A, async () => {
    const delivered = await Promise.all(Array.from({ length: 8 }, () => call()));
    assert.equal(delivered.filter(x => x.notification).length, 1);
    assert.equal(delivered.filter(x => x.suppressed).length, 7);
    const first = delivered.find(x => x.notification).notification;
    assert.equal(first.actor, "two");
    assert.equal(first.href, "#/open/alpha?task=9");
    const other = (await call({}, "beta")).notification;
    assert.equal(other.app_id, "beta");
    assert.equal((await call({ member_id: "two" })).notification.member_id, "two");
    assert.equal(await markRead("two", [first.id]), 0);
    assert.equal(await unreadCount("one"), 2);
    assert.deepEqual((await listNotifications("one")).map(n => n.actor_name), ["one-two", "one-two"]);
    assert.equal(await unreadCount("two"), 1);
    await withTenant(B, async () => {
      assert.equal(await unreadCount("one"), 0);
      assert.ok((await call()).notification);
      assert.equal(await markRead("one", [first.id]), 0);
    });
    assert.equal(await markRead("one", [first.id]), 1);
    assert.equal(await unreadCount("one"), 1);
    assert.equal(await unreadCount("two"), 1);
    console.log("ok  동시 발송·앱·수신자·웍스·표시 이름·읽음이 분리된다");

    const page = await notifyFeedFor("one", {}, undefined);
    assert.equal(page.items.length, 2);
    assert.ok(page.items.every(n => n.actor_name === "one-two"));
    assert.equal(page.items.find(x => x.key === "app:" + first.id)?.link, first.href);
    const sent = [];
    const send = async item => {
      sent.push([item.key, item.target]);
      return { ok: item.key !== "app:" + first.id || sent.length > 2 };
    };
    const cur = { since: new Date().toISOString(), seen: new Set() };
    const pass = await pushPersonPage(cur, page, send, Date.now());
    assert.equal(pass.failed, 1);
    assert.equal((await pushPersonPage(pass.cursor, page, send, Date.now())).sent, 1);
    assert.equal(sent.length, 3);
    assert.deepEqual(sent.at(-1), ["app:" + first.id, first.href]);
    assert.equal(sent.filter(([key]) => key === "app:" + other.id).length, 1);
    console.log("ok  데스크톱·휴대폰은 같은 화면을 가리키고 실패한 한 건만 다시 보낸다");

    await sql("UPDATE org_app_notification SET created_at=now()-interval '1 day' WHERE id=$1", [first.id]);
    const D = new URL("../../dist/", import.meta.url).href;
    execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { installTenantResolver } from ${JSON.stringify(D + "db/client.js")};
      import { withTenant } from ${JSON.stringify(D + "org/tenant-context.js")};
      import { notifyMember } from ${JSON.stringify(D + "apps/notify.js")};
      installTenantResolver(() => ${JSON.stringify(A.id)});
      const result = await withTenant(${JSON.stringify(A)}, () =>
        notifyMember({ appId: "alpha", memberId: "one", event_id: "evt-1", title: "다시" }));
      process.exit(result.suppressed ? 0 : 1);
    `], { timeout: 60_000, stdio: ["ignore", "ignore", "inherit"] });
    const sweep = { dedupe_key: "상태", event_id: undefined };
    const results = await Promise.all(Array.from({ length: 8 }, () => call(sweep)));
    assert.equal(results.filter(x => x.notification).length, 1);
    assert.equal(results.filter(x => x.suppressed).length, 7);
    assert.equal((await call({ ...sweep, event_id: "new", cooldownMs: 0, now: 1e13 })).suppressed, true);
    await sql("UPDATE org_app_notification SET created_at=now()-interval '61 seconds' WHERE dedupe_key=$1", [sweep.dedupe_key]);
    const app = await call({ ...sweep, event_id: "new", cooldownMs: HEADLESS_NOTICE_COOLDOWN_MS, now: 1, kind: "session", actor: "other" });
    assert.ok(app.notification);
    assert.equal(app.notification.kind, "app");
    assert.equal(app.notification.actor, "two");
    assert.equal((await call({ event_id: "new" })).suppressed, true);
    assert.ok((await call({ event_id: undefined })).notification);
    assert.ok((await call({ event_id: undefined })).notification);
    await assert.rejects(call({ event_id: 123 }), err => err.status === 400);
    console.log("ok  새 프로세스에서도 같은 사건은 한 번만 남고, 60초간 같은 상태만 묶는다");

    await assert.rejects(call({ appId: "alpha" }, null), err => err.status === 403);
    const server = { appId: "alpha", memberId: "one", title: "계정 확인", dedupe_key: "headless", cooldownMs: HEADLESS_NOTICE_COOLDOWN_MS };
    assert.equal(server.cooldownMs, 12 * 60 * 60_000);
    assert.ok((await notifyMember(server)).notification);
    const last = await lastSentAtMs(server.appId, server.memberId, server.dedupe_key);
    assert.ok(Number.isFinite(last));
    for (const elapsed of [60_001, server.cooldownMs - 1]) {
      assert.deepEqual(await notifyMember({ ...server, now: last + elapsed }), { ok: true, suppressed: true });
    }
    assert.ok((await notifyMember({ ...server, now: last + server.cooldownMs })).notification);
    console.log("ok  앱 신원은 본문으로 바꿀 수 없고 서버가 지정한 12시간이 지나야 다시 보낸다");

    const retry = { event_id: "retry" };
    const count = (await listNotifications("one")).length;
    await setNotifyPrefs("one", { apps: { alpha: false } });
    assert.equal((await call(retry)).muted, true);
    await sql("UPDATE org_app_grant SET revoked_at=now() WHERE member_id='one' AND app_id='alpha'");
    await assert.rejects(call(retry), err => err.status === 403);
    await setNotifyPrefs("one", { apps: { alpha: true } });
    await assert.rejects(call(retry), err => err.status === 403);
    await sql("UPDATE org_app_grant SET revoked_at=NULL WHERE member_id='one' AND app_id='alpha'");
    await sql("UPDATE org_app SET visibility='me' WHERE id='alpha'");
    await assert.rejects(call(retry), err => err.status === 403);
    await sql("UPDATE org_app SET visibility='all' WHERE id='alpha'");
    await owner.query("UPDATE org_member SET state='inactive' WHERE tenant_id=$1 AND id='one'", [A.id]);
    await assert.rejects(call(retry), err => err.status === 403);
    await owner.query("UPDATE org_member SET state='active' WHERE tenant_id=$1 AND id='one'", [A.id]);
    assert.equal((await listNotifications("one")).length, count);
    assert.ok((await call(retry)).notification);
    assert.equal((await call(retry)).suppressed, true);
    console.log("ok  알림 끔·동의 회수·비공개·비활성일 때 저장하지 않고 권한을 회복한 뒤 한 번만 보낸다");

    const source = { title: "완료", memberId: "one", event_id: "evt-1" };
    assert.ok((await notifySystem({ ...source, kind: "comment" })).notification);
    assert.ok((await notifySystem({ ...source, kind: "mention" })).notification);
    assert.equal((await notifySystem({ ...source, kind: "mention" })).suppressed, true);
    assert.ok((await notifyAppInstaller({ memberId: "one", title: "실패", appId: "not-installed" })).notification);
    assert.equal((await notifyMember({ ...source, appId: "not-installed" })).ok, false);
    console.log("ok  자체 알림 종류와 설치 결과를 보존하고 설치되지 않은 앱 발송은 차단한다");
  });

  // 서버가 새로 뜰 때마다 스키마 준비가 다시 돈다. 옛 세션 알림의 종류를 바로잡는 일은 종류 칸을 처음 만들 때 한 번만 한다(#6933).
  const { insertNotification } = await import("../../dist/org/store/app-notifications.js");
  const { initAppRegistry } = await import("../../dist/org/schema/apps.js");
  const kinds = async () => Object.fromEntries((await owner.query("SELECT title, kind FROM org_app_notification WHERE member_id='two' AND title LIKE '재기동%'")).rows.map(r => [r.title, r.kind]));
  const inbox = () => withTenant(A, async () => (await listNotifications("two")).map(n => n.title).filter(t => t.startsWith("재기동")).sort());
  const saved = (title, appId, kind) => withTenant(A, () => insertNotification({ appId, memberId: "two", title, body: null, href: null, dedupeKey: null, kind }));
  await saved("재기동 멈춘 업무", "ai-session");
  await saved("재기동 대화", "ai-session", "session");
  await saved("재기동 다른 앱", "alpha");
  assert.deepEqual(await inbox(), ["재기동 다른 앱", "재기동 멈춘 업무"]);
  await initAppRegistry(owner);
  assert.deepEqual(await inbox(), ["재기동 다른 앱", "재기동 멈춘 업무"]);
  assert.deepEqual(await kinds(), { "재기동 멈춘 업무": "app", "재기동 대화": "session", "재기동 다른 앱": "app" });
  console.log("ok  서버가 다시 떠도 멈춘 업무의 알림은 「확인할 것」에 남는다");

  await owner.query("ALTER TABLE org_app_notification DROP COLUMN kind CASCADE, DROP COLUMN event_id CASCADE");
  // 옛 알림을 가르다가 실패하면 칸도 만들지 않는다. 칸만 남으면 다음에 뜬 서버가 이미 갈랐다고 본다.
  await owner.query("CREATE FUNCTION refuse_kind() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '중단'; END $$; CREATE TRIGGER refuse_kind BEFORE UPDATE ON org_app_notification FOR EACH ROW EXECUTE FUNCTION refuse_kind()");
  await assert.rejects(initAppRegistry(owner), /중단/);
  await owner.query("DROP TRIGGER refuse_kind ON org_app_notification; DROP FUNCTION refuse_kind()");
  await initAppRegistry(owner);
  assert.deepEqual(await kinds(), { "재기동 멈춘 업무": "session", "재기동 대화": "session", "재기동 다른 앱": "app" });
  console.log("ok  종류 칸이 없던 옛 설치는 칸을 만들 때 세션 알림을 한 번 가른다");
});
