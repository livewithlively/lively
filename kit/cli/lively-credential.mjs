#!/usr/bin/env node
// 샌드박스(중앙 세션 · 내 컴퓨터의 격리 실행) 안의 git 과 gh 에게 **내 토큰**을 서버에서 그때그때 받아 건넨다(#6807).
//
// 왜: 샌드박스의 홈은 컴퓨터마다 따로다. 로그인을 홈에 두면 컴퓨터마다 다시 해야 하고, 홈끼리 복사하면 한쪽이 토큰을 갱신하는 순간
//  다른 쪽이 끊긴다. 그래서 원본은 서버 하나에 두고 여기서는 쓸 때 묻는다. 받은 토큰은 부른 쪽에 넘기고 끝난다. 파일 · 명령줄 · 로그에 남기지 않는다.
//
// 부르는 곳:
//  · git — 샌드박스 홈의 git 설정에 자격 도우미로 걸려 있다(src/org/credentials/git-credential-materialize.ts). `… git get` 으로 부르고 자리를 표준 입력으로 준다.
//    상대가 토큰을 거절하면 `… git erase` 로 한 번 더 부른다. 우리가 준 토큰이었으면 어디서 고치는지 알린다.
//  · gh  — 세션 이미지의 껍데기(/usr/local/bin/gh)가 `… token github.com` 으로 부른다.
//
// 사람이 이 샌드박스에서 직접 한 로그인이 먼저다. gh 껍데기는 그때 여기를 부르지 않고, `gh auth setup-git` 은 깃허브 자리의 도우미를 제 것으로 바꿔 둔다.
// 줄 것이 없으면 빈손으로 끝난다(종료 코드 0). git 은 다음 도우미로 넘어가거나 제 오류를 말한다. 사람이 고칠 수 있는 까닭만 표준 오류로 한 줄 적는다.
//  ⚠ 직접 도는 컴퓨터(격리 밖)의 git 설정에는 걸지 않는다. 거기서는 그 컴퓨터의 설정이 그대로 쓰인다.
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { entrypointHostEffects } from "./host-effects.mjs";

//  언제나 이 홈(HOME)의 것을 읽는다. LIVELY_HOME 은 따르지 않는다 — 앱 세션은 그 자리에 앱의 열쇠를 두고 서버는 그 열쇠로 git 자격을 내주지 않아서,
//   따르면 앱 세션의 git 이 끊긴다. 이 도우미를 거는 git 설정도 HOME 의 것이다.
const LIVELY = join(homedir(), ".lively");
const file = (name) => { try { return readFileSync(join(LIVELY, name), "utf8").trim(); } catch { return ""; } };
//  파일이 정본이고 환경변수는 세션을 띄울 때의 사본이다(lively.mjs 의 token · gateway 와 같은 규칙).
const token = () => file("token") || (process.env.LIVELY_TOKEN || "").trim();
const gateway = () => (file("gateway-url") || (process.env.LIVELY_GATEWAY_URL || "").trim() || "http://localhost:8080").replace(/\/+$/, "").replace(/\/mcp$/, "");

/** 못 받은 까닭(ask 의 reason)을 사람에게 옮긴 말. */
export const WHY = {
  denied: "라이블리 접속 열쇠가 없거나 끝났습니다. 세션을 새로 열어 주세요.",
  unsupported: "이 서버는 아직 이 기능을 모릅니다.",
  unavailable: "서버에 닿지 못했습니다. 잠시 뒤 다시 해 주세요.",
};
/** 서버에 묻는다. 던지지 않는다 — 답의 본문이거나 { reason, error? }. error 는 서버가 말한 까닭이다(401 의 글은 «unauthenticated» 뿐이라 싣지 않는다). */
export async function ask(path, body, { fetch, timeoutMs = 8000 }) {
  const t = token();
  if (!t) return { reason: "denied" };
  //  한 게이트웨이가 여러 워크스페이스를 맡는 곳에서는 이 머리말로 어느 워크스페이스의 등록인지 가린다.
  const workspace = (process.env.LVLY_TENANT_SLUG || "").trim();
  try {
    const r = await fetch(gateway() + path, {
      method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${t}`, "content-type": "application/json", ...(workspace ? { "x-lively-workspace": workspace } : {}) },
    });
    //  400 · 404 = 이 물음을 모르는 옛 게이트웨이다. 사람에게 할 말이 없다.
    if (!r.ok) {
      const error = r.status === 401 ? undefined : await r.json().then((j) => (typeof j?.error === "string" ? j.error.slice(0, 300) : undefined), () => undefined);
      return { reason: r.status === 400 || r.status === 404 ? "unsupported" : r.status === 401 || r.status === 403 ? "denied" : "unavailable", error };
    }
    const j = await r.json();
    return j && typeof j === "object" ? j : { reason: "unavailable" };
  } catch { return { reason: "unavailable" }; }
}
export const leaseAt = (origin, o) => ask("/api/ui/me/git-credential/lease", { origin }, o);

/** git 이 표준 입력으로 준 `이름=값` 줄들. 빈 줄에서 끝난다. */
export function gitAttrs(text) {
  const out = {};
  for (const line of String(text).split("\n")) {
    if (!line.trim()) break;
    const at = line.indexOf("=");
    if (at > 0) out[line.slice(0, at)] = line.slice(at + 1).replace(/\r$/, "");
  }
  return out;
}
/** 토큰을 물을 자리. https 가 아니면 묻지 않는다 — 평문으로 나갈 토큰은 받아 오지도 않는다. */
export const originOf = (a) => (a.protocol === "https" && /^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(a.host || "") ? `https://${a.host.toLowerCase()}` : null);

const procOf = (pid) => ({ stat: readFileSync(`/proc/${pid}/stat`, "utf8"), argv: readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean) });
/** 이 도우미를 부른 것이 `git push` 인가 — git 은 도우미에게 무엇을 하는 중인지 알려 주지 않아 위쪽 프로세스를 본다. 모르면 거짓. */
export function calledByPush(pid = process.ppid, read = procOf) {
  for (let i = 0; i < 8 && pid > 1; i++) {
    let p; try { p = read(pid); } catch { return false; }
    if (/(^|\/)git$/.test(p.argv[0] || "")) {
      //  첫 «옵션이 아닌 말» 이 하는 일이다. -C · -c 는 값을 하나 더 먹는다.
      let j = 1; while (j < p.argv.length && p.argv[j].startsWith("-")) j += p.argv[j] === "-C" || p.argv[j] === "-c" ? 2 : 1;
      if (p.argv[j] === "push") return true;
    }
    pid = Number(p.stat.slice(p.stat.lastIndexOf(")") + 2).split(" ")[1]);   // 이름 뒤의 둘째 칸 = 부모. 이름에는 빈칸과 괄호가 들어갈 수 있다
  }
  return false;
}

const LOGIN = "`lively github login` 으로 한 번 로그인하면 내 모든 샌드박스에서 쓸 수 있습니다.";
/** 사람(과 AI)이 고칠 수 있는 까닭 한 줄. 할 말이 없으면 null. */
export function hintOf(lease, host, push = false) {
  const github = host === "github.com";
  if (lease.credential) {
    return push && lease.source === "github-connect" ? `연결한 GitHub 계정은 받기만 될 수 있습니다. 올리기가 거절되면 ${LOGIN}` : null;
  }
  switch (lease.reason) {
    case "no-credential": case "ssh-credential":
      return github ? `GitHub 에 쓸 로그인이 없습니다. ${LOGIN}`
        : `${host} 에 쓸 토큰이 없습니다. 개인 액세스 토큰을 라이블리의 «git 인증»에 한 번 등록하면 내 모든 샌드박스에서 쓸 수 있습니다.`;
    case "github-reconnect": return "GitHub 연결이 만료됐습니다. 라이블리 [가져오기]에서 다시 연결해 주세요.";
    case "github-off": return "GitHub 의 «AI 가 내 계정으로 직접 사용» 이 꺼져 있어 토큰을 받지 않았습니다. 라이블리 [가져오기]에서 켤 수 있습니다.";
    case "port-unregistered": return `${host} 는 라이블리에 등록된 레포의 주소가 아니라서 토큰을 보내지 않았습니다.`;
    case "denied": return "라이블리 접속 열쇠가 없거나 끝나서 서버에서 토큰을 받지 못했습니다. 세션을 새로 열어 주세요.";
    case "unavailable": return "서버에서 토큰을 받지 못했습니다. 잠시 뒤 다시 해 주세요.";
    default: return null;
  }
}
/** 상대가 거절한 토큰이 우리가 준 것이면 고치는 길 한 줄. 사람이 따로 걸어 둔 로그인이면 null. */
export function rejectedHint(lease, host, password) {
  if (!password || lease.credential?.token !== password) return null;
  if (lease.source === "github-connect") return "GitHub 가 연결된 계정의 토큰을 거절했습니다. 라이블리 [가져오기]에서 다시 연결해 주세요.";
  return `${host} 가 라이블리에 저장된 로그인을 거절했습니다(끝났거나 지워진 토큰). ${host === "github.com" ? "`lively github login` 으로 다시 로그인해 주세요." : "«git 인증»에 새 토큰을 등록해 주세요."}`;
}

const readStdin = async () => { let s = ""; process.stdin.setEncoding("utf8"); for await (const c of process.stdin) { s += c; if (/(^|\n)\r?\n/.test(s)) break; } return s; };
const say = (line) => { if (line) process.stderr.write(`라이블리: ${line}\n`); };

export async function main(args, fx = entrypointHostEffects(), out = (s) => process.stdout.write(s)) {
  const [what, arg] = args;
  if (what === "git") {
    //  store 에는 할 일이 없다. 원본은 서버에 있다.
    if (arg !== "get" && arg !== "erase") return 0;
    const a = gitAttrs(await readStdin()), origin = originOf(a);
    if (!origin) return 0;
    const lease = await leaseAt(origin, fx), c = lease.credential, host = new URL(origin).host;
    if (arg === "erase") { say(rejectedHint(lease, host, a.password)); return 0; }
    say(hintOf(lease, host, !!c && calledByPush()));
    if (c && ![c.username, c.token].some((v) => typeof v !== "string" || !v || /[\r\n\0]/.test(v))) out(`username=${c.username}\npassword=${c.token}\n`);
    return 0;
  }
  if (what === "token") {
    const origin = originOf({ protocol: "https", host: arg });
    if (!origin) return 2;
    const lease = await leaseAt(origin, fx);
    say(hintOf(lease, new URL(origin).host));
    if (!lease.credential?.token) return 1;
    out(lease.credential.token + "\n");
    return 0;
  }
  process.stderr.write("사용: lively-credential.mjs git get|erase · token <호스트>\n");
  return 2;
}

const direct = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (direct) main(process.argv.slice(2)).then((code) => { process.exitCode = code; process.stdin.destroy(); }, () => { process.exitCode = 1; process.stdin.destroy(); });
