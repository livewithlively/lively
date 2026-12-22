#!/usr/bin/env node
// 라이블리 앱 스캐폴드 — 동작하는 앱 하나를 통째로 만들어 준다 (#1780 SDK).
//  사용:  node scripts/create-lively-app.mjs <앱id> [대상폴더] [--server]
//  왜 필요한가: 매니페스트 필드·UI 브리지 배관·데이터 선언을 처음부터 손으로 맞추는 건 진입장벽이다.
//   여기서 나온 폴더는 **그대로 설치되어 바로 도는 앱**이다(관리자: org_app_install source={kind:'git'|'path'}).
//  폴더 모양과 입구는 기본 앱(apps/builtin/<앱>)과 같다(#6759). 다른 것은 dist/ 하나 — 커스텀 앱은 pack-lively-app.mjs 가 묶은 것을 설치한다.
import { mkdirSync, writeFileSync, existsSync, copyFileSync } from "node:fs";
import path from "node:path";
import { packApp } from "./pack-lively-app.mjs";

const args = process.argv.slice(2), server = args.includes("--server");
const [rawId, rawDir] = args.filter((a) => a !== "--server");
const id = String(rawId || "").trim();
if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(id)) {
  console.error("사용: node scripts/create-lively-app.mjs <앱id> [대상폴더] [--server]\n  앱id = 소문자 영숫자/- 2~32자(소문자·숫자로 시작) · --server = 서버 코드도 만든다");
  process.exit(1);
}
const dir = path.resolve(rawDir || id);
if (existsSync(dir)) { console.error(`이미 있는 폴더입니다: ${dir}`); process.exit(1); }

const w = (rel, body) => {
  const p = path.join(dir, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, body);
};

w("lively-app.json", JSON.stringify({
  $schema: "https://dev.lvly.io/ui/lively-app.schema.json",
  id,
  title: id,
  version: "0.1.0",
  // 권한 상한 — 설치·동의 때 사람이 이 목록을 그대로 본다. 필요한 것만 남겨라.
  permissions: { scopes: [], tools: ["store_insert", "store_query", "store_update", "store_delete", "store_sql", "store_tables"] },
  // 이 앱 전용 표(app.<앱id>__notes) — 테넌트 격리는 서버가 한다.
  data: { tables: [{ name: "notes", columns: [{ name: "body", type: "text" }, { name: "done", type: "bool" }] }] },
  ui: { pages: [{ key: "main", title: id, entry: "dist/index.html" }] },
  ...(server ? { web: { server: { start: "node dist/lively-server.mjs dist/server.mjs" } } } : {}),
}, null, 2) + "\n");

w("ui/index.html", `<!doctype html>
<html lang="ko">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${id}</title>
<link rel="stylesheet" href="./main.css">
<div id="root"></div>
<script type="module">
  import { mount } from './main.js';
  await lively.ready;
  mount(document.getElementById('root'), lively);
</script>
</html>
`);

w("ui/main.ts", `// 화면 입구. root 에 그리고, 걸어 둔 것(듣개 · 타이머)을 치우는 함수를 돌려준다.
//  lively 는 라이블리가 넣어 주는 손잡이다(설치할 것 없음). 타입은 lively-app.d.ts.
import type { LivelyApp } from '../lively-app.js';
import './app.css';

type Note = { id: number; body: string; done: boolean | null };

export const mount = (root: HTMLElement, lively: LivelyApp): (() => void) => {
  root.innerHTML = '<h1></h1><form><input placeholder="할 일을 적고 Enter" autocomplete="off"><button>추가</button></form><ul></ul>';
  root.querySelector('h1')!.textContent = document.title;
  const input = root.querySelector('input')!, list = root.querySelector('ul')!;
  const draw = async (): Promise<void> => {
    const rows = await lively.store.query('notes', { limit: 100 }) as Note[];
    list.replaceChildren(...rows.map((r) => {
      const li = document.createElement('li'), text = document.createElement('span'), del = document.createElement('button');
      text.textContent = r.body; text.className = r.done ? 'done' : '';
      text.onclick = () => lively.store.update('notes', { id: r.id }, { done: !r.done }).then(draw);
      del.textContent = '삭제';
      del.onclick = () => lively.store.delete('notes', { id: r.id }).then(draw);
      li.append(text, del);
      return li;
    }));
  };
  root.querySelector('form')!.onsubmit = async (e) => {
    e.preventDefault();
    const body = input.value.trim();
    if (!body) return;
    await lively.store.insert('notes', { body, done: false });
    input.value = '';
    await draw();
  };
  void draw();
  return () => root.replaceChildren();
};
`);

w("ui/app.css", `body { font: 14px/1.6 system-ui, sans-serif; margin: 0; padding: 16px; color: #15233B; }
h1 { font-size: 16px; margin: 0 0 12px; }
form { display: flex; gap: 6px; margin-bottom: 12px; }
input { flex: 1; padding: 8px 10px; border: 1px solid #E6ECF5; border-radius: 8px; font: inherit; }
button { padding: 8px 12px; border: 1px solid #E6ECF5; border-radius: 8px; background: #2D6BF0; color: #fff; font: inherit; cursor: pointer; }
li { display: flex; gap: 8px; align-items: center; padding: 6px 0; border-bottom: 1px solid #F0F3F8; }
li button { background: none; color: #8B93A7; border: 0; }
ul { list-style: none; padding: 0; margin: 0; }
.done { text-decoration: line-through; color: #8B93A7; }
`);

const sdk = (from, to) => copyFileSync(path.join(import.meta.dirname, "..", from), path.join(dir, to));   // 타입만. 화면의 lively 는 라이블리가 넣어 준다
sdk("apps/sdk/lively-app.d.ts", "lively-app.d.ts");
w("lively-ui.d.ts", "// 라이블리 부품. 아직 타입을 함께 주지 않아 any 로 읽는다.\ndeclare module '@lively/ui';\n");
w("tsconfig.json", JSON.stringify({
  compilerOptions: { strict: true, target: "es2022", module: "esnext", moduleResolution: "bundler", lib: ["es2023", "dom", "dom.iterable"], types: [], noEmit: true, skipLibCheck: true, noUncheckedSideEffectImports: false },
  include: ["ui", "server", "shared", "lively-ui.d.ts"],
}, null, 2) + "\n");

if (server) {
  w("server/index.ts", `// 서버 입구. 앱 서버를 만드는 함수 하나를 기본으로 내보낸다. '/' 는 화면 자리라 적지 않는다.
//  앱 주소로 연 화면은 fetch('/hello') 로 부른다. 앱 주소가 없는 라이블리에서는 화면이 서버에 바로 닿지 못한다.
import type { CreateAppServer } from '../lively-server.mjs';

const createApp: CreateAppServer = () => ({
  routes: [
    { method: 'GET', path: '/hello', handle: (req) => ({ hello: req.member?.id ?? null }) },
  ],
});
export default createApp;
`);
  w("package.json", JSON.stringify({ name: id, private: true, type: "module" }, null, 2) + "\n");
  sdk("public/sdk/lively-server.d.mts", "lively-server.d.mts");
}

w(`skills/${id}/SKILL.md`, `---
name: ${id}
description: 이 앱으로 세션을 열었을 때 AI 가 무엇을 하는지 한 줄로 적으세요.
---
# ${id}

이 앱 세션의 AI 가 따를 지침을 여기에 씁니다. 이 앱이 가진 도구(매니페스트 permissions.tools)만 쓸 수 있습니다.
`);

w("README.md", `# ${id}

라이블리 앱입니다. 폴더 모양은 라이블리의 기본 앱과 같습니다.

- \`lively-app.json\` 앱 정의(권한, 화면, 데이터). 편집기에서 \`$schema\` 로 자동완성됩니다.
- \`ui/main.ts\` 화면 입구. \`mount(root, lively)\` 를 내보냅니다. \`lively\` 로 도구와 데이터를 씁니다.
- \`ui/index.html\` 화면 껍데기. \`ui/main.ts\` 를 부릅니다.
${server ? `- \`server/index.ts\` 서버 입구. 주소마다 할 일을 적습니다. npm 패키지를 쓰려면 \`package.json\` 에 적습니다.
` : ""}- \`skills/${id}/SKILL.md\` 이 앱으로 연 AI 세션의 지침.
- \`dist/\` 설치되는 파일. 직접 고치지 않습니다.

## 고친 뒤

lively 저장소에서 다시 묶습니다. \`dist/\` 도 함께 커밋합니다.

    node scripts/pack-lively-app.mjs <이 폴더>

라이블리 화면과 같은 부품을 쓰려면 \`import { el, toast } from '@lively/ui'\` 로 가져옵니다. 묶을 때 함께 들어갑니다.

## 설치

관리자가 합니다.

    POST /api/ui/apps/install   { "source": { "kind": "git", "url": "<이 레포 주소>" } }
    (또는 { "kind": "path", "path": "<게이트웨이가 읽을 수 있는 경로>" })

설치 뒤 쓸 사람이 동의하면(앱 목록에서 열기) 세션 화면 우측 사이드바 **[앱]** 탭에서 열립니다.
`);

const packed = await packApp(dir);
console.log(`✓ ${dir} 에 앱을 만들었습니다.
  - lively-app.json (권한·화면·데이터 선언)
  - ui/main.ts      (화면 입구 — 할 일 목록이 그대로 동작합니다)${server ? "\n  - server/index.ts (서버 입구)" : ""}
  - skills/${id}/SKILL.md
  - dist/           (설치되는 파일: ${packed.join(", ")})
고친 뒤에는 node scripts/pack-lively-app.mjs ${rawDir || id}
설치: 관리자에게 org_app_install(source={kind:'git'|'path'}) 요청.`);
