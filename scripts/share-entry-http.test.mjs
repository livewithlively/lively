// #6565 — 실제 서버(src/web.ts serveStatic)가 공유 창에 가벼운 묶음을 주는가. 빌드한 public 을 진짜 라우트로 내어 HTTP 로 본다.
//  여기가 풀리면 공유 창은 전체 화면(7.2MB)을 받는데, 뜨는 모습은 같아 눈으로는 알 수 없다.
//  판 번호(?v=)도 본다 — 문서가 미리 알린 조각과 코드가 부르는 조각의 주소가 갈리면 같은 파일을 두 번 받는다.
import assert from "node:assert/strict";
import express from "express";
import { registerWebUi } from "../dist/web.js";

const app = express();
registerWebUi(app, { verifyAccessToken: async () => { throw new Error("이 시험은 로그인하지 않는다"); } });
const srv = app.listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const get = async (p) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${p}`); return { status: r.status, cache: r.headers.get("cache-control"), body: await r.text() }; };

const share = await get("/ui/?share=1"), full = await get("/ui/");
assert.equal(share.status, 200);
assert.match(share.body, /src="\.\/app\/share\/share-entry\.js\?v=/, "H1 공유 창에 묶음의 문서를 주지 않는다");
assert.ok(!share.body.includes("./app/main.js"), "H1 공유 창이 전체 화면을 싣는다");
assert.equal(share.cache, "no-store", "H2 문서는 굳히지 않는다");
assert.match(full.body, /src="\.\/app\/main\.js\?v=/, "H3 보통 화면이 바뀌었다");
assert.ok(!full.body.includes("app/share/"), "H3 보통 화면이 공유 창 묶음을 싣는다");
assert.match((await get("/ui/?share=0")).body, /app\/main\.js/, "H3 share=0");

// 문서와 코드가 부르는 주소를 끝까지 따라가 파일마다 주소가 하나인지 본다
const at = new Map(), todo = [...share.body.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map((m) => m[1]);
assert.ok(todo.length >= 3, "H4 배선: " + todo);
while (todo.length) {
  const ref = todo.pop(), [file, query = ""] = ref.split("?");
  if (at.has(file)) { assert.equal(query, at.get(file), "H4 같은 파일을 두 주소로 부른다: " + file); continue; }
  at.set(file, query);
  const r = await get("/ui/" + ref);
  assert.equal(r.status, 200, "H5 없는 파일: " + ref);
  assert.match(r.cache, /immutable/, "H6 지금 판의 주소인데 굳히지 않는다: " + ref);
  if (file.endsWith(".js")) for (const m of r.body.matchAll(/\bfrom\s*"\.\/([^"]+)"/g)) todo.push("app/share/" + m[1]);
}
assert.ok([...at.values()].every((q) => /^v=[0-9a-f]{12}$/.test(q)), "H4 판 번호가 없는 주소: " + JSON.stringify([...at]));
console.log(`ok  공유 창 문서 — 실제 서버 · 파일 ${at.size}개가 저마다 주소 하나`);
srv.closeAllConnections();
process.exit(0);   // web.ts 가 끌고 오는 주기 일(타이머 · DB 풀)이 프로세스를 붙든다
