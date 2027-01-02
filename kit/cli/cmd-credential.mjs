// ═══════════════════════════════════════════════════════════════════════════
// `lively github login|status|logout` — 깃허브 로그인을 **한 번** 받아 서버에 둔다(#6807).
//  cmd-session.mjs 와 같은 레일: lively.mjs 가 dynamic import 로 부르고 공용 원시함수를 ctx 로 주입한다.
//
//  로그인 자체는 깃허브의 공식 도구(gh)가 한다. 사람은 주소를 열어 코드를 넣는다. 받은 토큰은 내 «git 인증»에 저장되고,
//  그 뒤로는 내 모든 샌드박스의 git 과 gh 가 쓸 때마다 서버에서 받는다(lively-credential.mjs).
//   · gh 의 설정을 잠깐 쓰는 폴더에 둔다. 이 컴퓨터에 이미 해 둔 gh 로그인과 git 설정은 읽지도 바꾸지도 않는다.
//   · 맥과 윈도우에서는 하지 않는다. gh 는 로그인할 때 그 컴퓨터의 암호 저장소에 있는 로그인부터 지우고, 폴더를 나눠도 그 저장소는 하나다.
//   · 끝나는 때가 없는 토큰을 청한다(--no-expiring). 8시간짜리는 갱신할 때마다 바뀌는데, 갱신할 줄 아는 것이 gh 뿐이라 서버에 둘 수 없다.
//     깃허브가 그래도 8시간짜리를 주면 저장하지 않고 다른 길을 알린다.
//   · 토큰은 화면 · 명령줄 · 파일(잠깐 쓰는 폴더 밖)에 남기지 않는다.
// ═══════════════════════════════════════════════════════════════════════════
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST = "github.com";
//  gh 의 기본 셋(repo · read:org · gist)에 workflow 를 더한다. 없으면 .github/workflows 가 바뀐 커밋을 올리지 못한다.
const SCOPES = "repo,read:org,gist,workflow";
const PAT = "https://github.com/settings/tokens/new?description=Lively&scopes=repo,read:org,gist,workflow";
//  사람이 끊는 길 셋(끊기 · 끝내기 · 터미널 닫기). 어느 쪽이든 토큰이 든 폴더를 지우고 끝난다.
const STOPS = ["SIGINT", "SIGTERM", "SIGHUP"];

/** gh 가 적은 설정이 갱신해야 하는 로그인인가 — gh 는 8시간짜리를 refreshable_oauth_token 아래에 갱신 토큰과 함께 적는다. */
export const expiringLogin = (hostsYml) => /refreshable_oauth_token|refresh_token/.test(String(hostsYml));
/** gh 가 찍은 글에서 사람이 할 일을 꺼낸다. 아직 안 나왔으면 null. */
export function deviceCode(text) {
  const code = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(text)?.[1], url = /https:\/\/github\.com\/login\/device\b/.exec(text)?.[0];
  return code && url ? { code, url } : null;
}

export function credentialCommands(ctx) {
  const { say, ok, info, die, bold, dim, api, has, hostEffects } = ctx;
  const platform = ctx.platform ?? process.platform;
  const mine = (path, body) => api(`/api/ui/me/git-credential${path}`, { inWorkspace: true, ...(body ? { method: "POST", body } : {}) });
  const registered = async () => ((await mine("")).credentials || []).find((c) => c.host === HOST) || null;

  async function login(args) {
    if (platform !== "linux") die(`이 명령은 맥과 윈도우에서 쓰지 않습니다. ${PAT} 에서 토큰을 만들어 라이블리의 «git 인증»에 등록해 주세요.`);
    const cur = await registered();
    if (cur?.kind === "ssh" && !args.includes("--replace")) die(`${HOST} 에 SSH 키가 등록돼 있습니다. 이 로그인으로 바꾸려면 \`lively github login --replace\` 로 다시 실행하세요.`);
    if (!has("gh")) die(`이 컴퓨터에 GitHub CLI(gh)가 없습니다. ${PAT} 에서 토큰을 만들어 라이블리의 «git 인증»에 등록해도 됩니다.`);
    const dir = mkdtempSync(join(tmpdir(), "lively-gh-"));
    const clean = () => rmSync(dir, { recursive: true, force: true });
    let child = null;
    const stop = () => { try { child?.kill(); } catch { /* 이미 끝났다 */ } clean(); process.exit(130); };
    for (const s of STOPS) process.once(s, stop);
    let account = "";
    //  ⚠ 이 안에서는 die 를 쓰지 않는다 — 프로세스를 바로 끝내서, 토큰이 든 폴더를 지우는 finally 가 돌지 않는다.
    try {
      //  GH_TOKEN 이 있으면 gh 는 로그인을 거절한다. git 설정은 이 폴더의 빈 파일을 보게 해, gh 가 이 컴퓨터의 ~/.gitconfig 를 고치지 않게 한다.
      //  리눅스 데스크톱의 암호 저장소는 이 주소로 닿는다. 없는 자리를 줘서 거기 있는 로그인을 건드리지 않게 한다.
      const env = { ...process.env, GH_CONFIG_DIR: dir, GH_PROMPT_DISABLED: "1", GIT_CONFIG_GLOBAL: join(dir, "gitconfig"), DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(dir, "none")}` };
      for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "GH_HOST"]) delete env[k];
      const run = (extra) => new Promise((done) => {
        let text = "", told = false;
        child = hostEffects.spawn("gh", ["auth", "login", "--hostname", HOST, "--git-protocol", "https", "--web", "--insecure-storage", "--scopes", SCOPES, ...extra], { env, stdio: ["ignore", "ignore", "pipe"] });
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (c) => {
          text += c;
          const d = told ? null : deviceCode(text);
          if (!d) return;
          told = true;
          say(`\n${bold("GitHub 에 로그인해 주세요.")}\n  1. ${d.url} 을 엽니다.\n  2. 코드 ${bold(d.code)} 를 넣고 승인합니다.\n\n${dim("승인하면 저절로 이어집니다. 코드는 15분 동안 쓸 수 있습니다.")}`);
        });
        child.on("error", (e) => done({ code: 127, text: String(e?.message || e) }));
        child.on("close", (code) => done({ code, text }));
      });
      let r = await run(["--no-expiring"]);
      //  이 옵션을 모르는 옛 gh 는 오래가는 토큰을 준다.
      if (r.code !== 0 && /unknown flag: --no-expiring/.test(r.text)) r = await run([]);
      if (r.code !== 0) throw new Error(`GitHub 로그인을 마치지 못했습니다. ${r.text.trim().split("\n").pop() || ""}`.trim());
      if (expiringLogin(readFileSync(join(dir, "hosts.yml"), "utf8"))) throw new Error(`GitHub 가 8시간 뒤 끝나는 로그인만 내줘서 저장하지 않았습니다. ${PAT} 에서 토큰을 만들어 라이블리의 «git 인증»에 등록해 주세요.`);
      const t = hostEffects.spawnSync("gh", ["auth", "token", "--hostname", HOST], { env, encoding: "utf8" });
      const token = t.status === 0 ? String(t.stdout).trim() : "";
      if (!token) throw new Error("GitHub 로그인은 끝났는데 토큰을 읽지 못했습니다. 다시 실행해 주세요.");
      account = /Logged in as (\S+)/.exec(r.text)?.[1] || "";
      await mine("", { kind: "https", host: HOST, token, label: account ? `GitHub 로그인 (${account})` : "GitHub 로그인" });
    } finally {
      for (const s of STOPS) process.removeListener(s, stop);
      clean();
    }
    ok(`GitHub 로그인을 저장했습니다${account ? ` (${account})` : ""}. 내 모든 샌드박스에서 git 과 gh 를 로그인 없이 쓸 수 있습니다.`);
    info("그만 쓰려면 `lively github logout` 을 실행하세요.");
  }

  async function status() {
    const lease = await mine("/lease", { origin: `https://${HOST}` });
    if (lease.credential) return lease.source === "github-connect"
      ? info("[가져오기]에서 연결한 GitHub 계정을 씁니다. 받기만 될 수 있습니다. 올리기까지 하려면 `lively github login` 으로 로그인하세요.")
      : ok("저장해 둔 GitHub 로그인을 씁니다.");
    if (lease.reason === "github-reconnect") return info("GitHub 연결이 만료됐습니다. [가져오기]에서 다시 연결해 주세요.");
    if (lease.reason === "github-off") return info("GitHub 의 «AI 가 내 계정으로 직접 사용» 이 꺼져 있습니다. [가져오기]에서 켤 수 있습니다.");
    if (lease.reason === "no-credential" || lease.reason === "ssh-credential") return info("저장해 둔 GitHub 로그인이 없습니다. `lively github login` 으로 로그인하세요.");
    die("서버에서 GitHub 로그인을 확인하지 못했습니다. 잠시 뒤 다시 해 주세요.");
  }

  async function logout() {
    const cur = await registered();
    if (cur?.kind !== "https") return info("저장해 둔 GitHub 로그인이 없습니다.");
    await mine("/delete", { host: HOST });
    ok("GitHub 로그인을 지웠습니다. 다음 요청부터 내 샌드박스에 나가지 않습니다.");
    info("GitHub 에 남은 승인까지 지우려면 https://github.com/settings/applications 에서 «GitHub CLI» 를 지우세요. 다른 컴퓨터의 gh 로그인도 함께 끊깁니다.");
  }

  return {
    async cmdGithub(args) {
      const run = { login, status, logout }[args[0] || "status"];
      if (!run) die("사용법: lively github login [--replace] · lively github status · lively github logout");
      //  앱 세션의 열쇠는 앱의 것이라, 서버가 그것으로는 내 로그인을 다루게 하지 않는다.
      if (process.env.LIVELY_APP_ID) die("이 앱의 도구만 쓰는 대화에서는 GitHub 로그인을 바꾸거나 볼 수 없습니다. 일반 세션에서 실행해 주세요.");
      await run(args.slice(1));
    },
  };
}
