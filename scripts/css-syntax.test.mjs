// 스타일 파일은 문법이 깨져도 빌드가 통과한다. 브라우저는 깨진 자리부터 다음 짝까지를 조용히 버린다(#7109 — 선택자 하나가 잘려 그 아래가 통째로 죽었다).
//  esbuild 로 읽어 경고가 하나라도 나오면 실패한다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { transformSync } from "esbuild";

const dir = path.resolve(import.meta.dirname, "..", "public/styles");
const warns = (css) => transformSync(css, { loader: "css", logLevel: "silent" }).warnings;
assert.ok(warns(".a:has(> .b > \n.c { color: red; }").length, "깨진 선택자를 잡는다");
const files = readdirSync(dir).filter((f) => f.endsWith(".css"));
assert.ok(files.length > 20, "스타일 파일을 찾는다");
const bad = files.flatMap((f) => warns(readFileSync(path.join(dir, f), "utf8")).map((w) => `${f}:${w.location?.line} ${w.text}`));
//  전부터 있던 것 — 고치면 죽어 있던 .pn-ov 규칙이 살아나 화면이 바뀌므로 따로 확인하고 고친다.
const KNOWN = /^42-v2-panes\.css:\d+ Unexpected "}"$/;
assert.ok(bad.filter((b) => KNOWN.test(b)).length <= 1, bad.join("\n"));
assert.deepEqual(bad.filter((b) => !KNOWN.test(b)), []);
console.log(`스타일 문법 ${files.length}개 파일 통과`);
