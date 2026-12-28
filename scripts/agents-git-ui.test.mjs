// 「에이전트」 설정의 «코드 저장소 자격»(#6666) — 셈과 글(apps/builtin/agent-record/ui/git-model.ts)을 값으로, 배선을 소스로 잰다.
//  실행: npm run build:web && node scripts/agents-git-ui.test.mjs
//  이게 틀리면: 붙여 넣은 주소에 든 토큰이 저장소 주소로 저장되어 화면에 보이거나, 볼 수 없는 사람에게 칸이 보인다. 또는 있던 자격이 묻지 않고 바뀐다.
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   H1 레포 주소를 통째로 붙여 넣는다(https · ssh:// · git@ · 포트 · 대문자 · 끝의 점) → 호스트만   H2 비어 있으면 github.com
//   H3 주소에 든 사용자 이름 · 토큰은 버린다   H4 주소가 아니다(한 마디 · 빈칸 · 밑줄 · 너무 긴 것 · 경로만) → 못 읽음
//   K1 저장 전에 볼 것 — 토큰인데 비었다 · 빈칸뿐이다 · 키는 토큰이 없어도 된다 · 주소가 틀리면 그것부터
//   T1 안내 — 깃허브 · 깃랩(회사가 띄운 것 포함) · 그 밖   T2 토큰 안내는 어디서든 «모든 레포에 되는 토큰은 넣지 마세요» 로 끝난다
//   T3 바꾸기 전에 할 말 — 종류에 맞는 조사
//   N1 사람이 연결한 컴퓨터에서 도는 에이전트 — 여기 넣은 자격이 쓰이지 않는다고 말한다(이름을 모르면 id) · 그 밖에는 말하지 않는다
//   W  칸은 볼 수 있다고 확인된 뒤에만 보인다(403 · 404 는 숨김) · 지우기와 바꾸기는 묻는다 · 토큰은 비밀 입력칸이다 · 설정에 칸이 서 있다
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), ".."), read = (p) => readFileSync(join(root, p), "utf8"), code = (s) => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
let pass = 0, fail = 0;
const ok = (c, n, got) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: 160 })})`}`); } }, eq = (got, want, n) => ok(isDeepStrictEqual(got, want), n, got);
const M = await loadAppModule("apps/builtin/agent-record/ui/git-model.ts");

eq(["https://github.com/org/repo.git", "git@github.com:org/repo.git", "ssh://git@git.example.com:2222/org/repo", "GitLab.Example.COM/group", "github.com.", "github.com?tab=1"].map(M.gitHostOf), ["github.com", "github.com", "git.example.com", "gitlab.example.com", "github.com", "github.com"], "H1 레포 주소를 통째로 넣어도 호스트만 남는다");
eq(["", "   ", null, undefined].map(M.gitHostOf), Array(4).fill("github.com"), "H2 비어 있으면 github.com");
eq(["https://me:ghp_SECRET@github.com/org/repo", "https://ghp_SECRET@github.com", "https://a@b:tok@git.example.com/x"].map(M.gitHostOf), ["github.com", "github.com", "git.example.com"], "★ H3 주소에 든 사용자 이름과 토큰은 버린다");
eq(["github", "git hub.com", "my_git.com", "-a.com", "a..com", `${"a".repeat(250)}.com`, "/org/repo", "https://", "<b>.com"].map(M.gitHostOf), Array(9).fill(null), "H4 저장소 주소가 아니면 못 읽는다");
eq([["https", "github.com", ""], ["https", "github.com", "  "], ["https", "github.com", "t"], ["ssh", "github.com", ""], ["https", "아무 데", ""]].map((x) => M.gitAskError(...x)), ["토큰을 입력해 주세요", "토큰을 입력해 주세요", null, null, "저장소 주소를 확인해 주세요. 예: github.com"], "K1 저장하기 전에 볼 것");
ok(/Deploy keys/.test(M.deployKeyHow("github.com")) && /Allow write access/.test(M.deployKeyHow("github.com")) && /\[Repository\], \[Deploy keys\]/.test(M.deployKeyHow("gitlab.com")) && M.deployKeyHow("gitlab.example.com") === M.deployKeyHow("gitlab.com") && !/Settings/.test(M.deployKeyHow("git.example.com")) && M.deployKeyHow("notgitlab.com") === M.deployKeyHow("git.example.com"), "T1 공개키를 등록할 자리 — 아는 곳만 메뉴 이름을 말한다");
ok(["github.com", "gitlab.com", "git.example.com", ""].every((h) => M.tokenHow(h).endsWith("내 계정의 모든 레포에 되는 토큰은 넣지 마세요.")), "★ T2 어디서든 넓은 토큰은 넣지 말라고 말한다");

eq(["ssh", "https"].map(M.replaceNote), ["지금 있는 SSH 키는 지워지고 새것만 남아요. 저장소 주소마다 자격은 하나예요.", "지금 있는 토큰은 지워지고 새것만 남아요. 저장소 주소마다 자격은 하나예요."], "T3 바꾸기 전에 할 말");
const NODES = [{ id: "mac-1", name: "회의실 맥" }, { id: "mac-2", name: "" }];
ok(/지금은 회의실 맥 컴퓨터에서/.test(M.nodeGitNote({ node: "mac-1", nodes: NODES })) && /그 컴퓨터에 저장된 Git 인증 정보를 쓰고/.test(M.nodeGitNote({ node: "mac-1", nodes: NODES })) && /지금은 mac-2 컴퓨터에서/.test(M.nodeGitNote({ node: "mac-2", nodes: NODES })) && /지금은 gone 컴퓨터에서/.test(M.nodeGitNote({ node: "gone" })), "N1 사람이 연결한 컴퓨터에서 돌면 여기 넣은 자격이 쓰이지 않는다고 말한다");
eq([null, undefined, {}, { node: null, nodes: NODES }, { node: "" }].map(M.nodeGitNote), Array(5).fill(null), "N1 워크스페이스의 실행 자리에서 돌면 그 말이 없다");
const V = code(read("apps/builtin/agent-record/ui/git.ts")), S = code(read("apps/builtin/agent-record/ui/app.ts"));
ok(/box\.hidden = true;\s+void draw\(\);/.test(V.replace(/\/\/[^\n]*/g, "")) && /\[403, 404\]\.includes\(Number\([^\n]*\)\) box\.hidden = true/.test(V), "★ W 볼 수 있는 사람인지 알기 전에는 칸이 없고, 볼 수 없으면 그대로 숨는다");
ok((V.match(/await confirmDialog\(/g) ?? []).length === 2 && /if \(old && !\(await confirmDialog/.test(V), "W 지우기와 바꾸기는 묻는다"); ok(/token = secretInput\(/.test(V) && !/type: 'password'/.test(V), "W 토큰은 비밀 입력칸이다(로그인 칸으로 보이지 않는다)");
ok(/gitTile\(String\(a\.key\), spec\.run\)/.test(S) && /앱이 부탁한 일에는 쓰이지 않아요/.test(V) && V.includes("/git-credential`") && V.includes("${base}/delete"), "W 설정에 칸이 서 있고 약속한 주소를 부른다");
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
