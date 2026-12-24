// ───────────────────────────────────────────────────────────────────────────
// org_hook 소스 (event=Stop · UserPromptSubmit 판 file-link-guard-ask, harness=all) — 파일을 웹 주소로 주지 않게 막는다.
//  ⚠ 키트 번들 파일 아님. run-custom.mjs 가 게이트웨이에서 받아 임시 .mjs(ESM)로 실행한다.
//
//  왜(원준 2026-12-06): «온갖 곳에서 파일을 만든 다음에 링크로 주는데, 누르면 우측 곁칸 웹 칸에 내 앱이 또 뜬다(앱 안 앱).
//   파일 주는 건 항상 경로로 주고 … 요청하지 않는 한 파일을 절대로 url 로 주지 않게끔 하드하게 강제하고 싶음.»
//   글 규칙(2026-10-20 · 11-15 두 번)으로는 안 지켜졌다 — 그래서 턴 끝에 기계가 본다.
//
//  하는 일:
//   · UserPromptSubmit 판 — 사람이 이번 지시에서 링크 · URL 을 **달라고 했나**를 적어 둔다(임시 폴더 표식 <세션>.link-ok).
//     하네스가 밀어 넣은 지시(작업 끝 알림 · 하위 에이전트 보고 — lively_prompt_injected)는 사람 말이 아니라 표식을 건드리지 않는다.
//   · Stop 판 — 이번 턴의 마지막 답(last_assistant_message)에 **파일을 가리키는 웹 주소**가 있으면 한 번 막고(decision:block)
//     같은 파일을 경로로 다시 알리라고 돌려보낸다. 사람이 달라고 한 턴(표식)이면 막지 않는다.
//     잡는 꼴: 자료 보기 화면(`<게이트웨이>/ui/#/f?root=…`) · 서명 주소(`/api/files/s/…` — file_url) · 파일 API(`/api/ui/…/file?…`).
//     코드 블록(```) 안은 보지 않는다(주소 꼴을 설명하는 개발 대화). 자리표(…·<…>)가 든 주소도 실제 링크가 아니라 보지 않는다.
//
//  불변식:
//   · **한 턴에 한 번만** 막는다 — 하네스가 이미 Stop 훅으로 이어 가게 한 턴(stop_hook_active)이면 보지 않는다(러너도 한 번 더 거른다).
//   · 어떤 실패든 무출력 exit 0 — 세션을 붙잡지 않는다. 마지막 답을 모르는 하네스(구판)면 아무것도 안 한다.
//   · 읽기전용 · 인코그니토 세션도 막는다 — 대화 화면에 쓰는 것이지 조직 저장소에 쓰는 것이 아니다.
// lively-hook-runtime: worker
// ───────────────────────────────────────────────────────────────────────────
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FLAG_DIR = path.join(os.tmpdir(), "lively-hooks");   // work-flag · stop-writeback-gate 와 같은 per-user tmp
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** 사람이 링크 · URL 을 **달라고** 했나 — 낱말만 나와서는 아니다(«링크가 왜 앱을 띄우냐» 는 달라는 말이 아니다). */
const ASKS_FOR_LINK = new RegExp([
  //  «링크 줘» · «URL 로 보내» · «주소 알려줘» · «링크 하나 만들어» · «링크 좀 따 줘»
  //   ⚠ 하지 말라는 말(«링크 보내지 마» · «URL 알려주지 마» · «공유하지 말고»)은 요청이 아니다 — 그걸 요청으로 읽으면 막기가 꺼져 사람 뜻과 거꾸로 간다.
  "(?:링크|url|유알엘|웹\\s*주소|주소)\\s*(?:를|을|로|으로|도|좀|만|하나|만)?\\s*(?:좀\\s*)?(?:줘|주세요|주라|줄래|줄\\s*수|달라|부탁|보내|알려|공유|복사|만들어|따\\s*줘|따줘|남겨)(?!\\s*(?:주|하|해)?\\s*(?:지|진|질)\\s*(?:마|말|않|맙))",
  //  «공유 링크» · «공유용 url» · «share link»
  "(?:공유|share)\\s*(?:용|할)?\\s*(?:링크|link|url|주소)",
  //  «send me the link» · «give me a URL»
  "\\b(?:send|give|share|paste)\\b[^\\n.]{0,24}\\b(?:link|url)s?\\b",
].join("|"), "i");

// 답에 웹 주소가 하나도 없으면 턴 끝 판이 볼 것이 없다 — 러너가 띄우지 않는다(kit/hooks/hook-skip.mjs ①). 지시 판의 입력엔 이 자리가 없어 늘 뜬다.
// lively-hook-when: last_assistant_message HAS_URL
const HAS_URL = /https?:\/\//i;
const URL_CHARS = "[^\\s<>()\"'`\\]]";
/** 파일을 가리키는 웹 주소 — 호스트까지 갖춘 것만(설명 속 자리표 꼴은 안 잡는다). */
const FILE_URL_RES = [
  new RegExp(`https?://${URL_CHARS}+?/ui/(?:index\\.html)?#/f\\?${URL_CHARS}*`, "gi"),       // 자료 보기 화면(file_address · file_url 의 link)
  new RegExp(`https?://${URL_CHARS}+?/api/files/s/${URL_CHARS}+`, "gi"),                     // 서명 주소(file_url 의 url)
  new RegExp(`https?://${URL_CHARS}+?/api/ui/(?:terminal/browse/file|terminal/sessions/[^/\\s]+/file|v6/projects/\\d+/file)\\?${URL_CHARS}*`, "gi"),
];

/** 코드 블록(```)을 걷는다 — 주소 꼴을 설명하는 개발 대화는 막지 않는다. 닫히지 않은 블록은 끝까지 코드로 본다. */
function stripFences(text) {
  return String(text || "").replace(/```[\s\S]*?(?:```|$)/g, "");
}

/** 답 글에서 파일 웹 주소들(순서 유지 · 중복 없이). 자리표(…·<…>·{…})가 든 것은 실제 링크가 아니라 뺀다. */
function fileWebUrls(text) {
  const body = stripFences(text);
  const out = [];
  for (const re of FILE_URL_RES) {
    re.lastIndex = 0;
    for (const m of body.matchAll(re)) {
      const u = m[0].replace(/[.,;:!?»」』]+$/, "");
      if (/…|\.\.\.|%E2%80%A6|[{}]|&lt;|<|>/i.test(u)) continue;
      if (!out.includes(u)) out.push(u);
    }
  }
  return out;
}

/** 웹 주소 → 그 파일의 공유 폴더 주소(`shared/project/N/a.md` 꼴의 root · path). 모르면 null. */
function addressOfUrl(u) {
  let url; try { url = new URL(u); } catch { return null; }
  const h = /^#\/f\?(.*)$/.exec(url.hash);
  if (h) {
    const q = new URLSearchParams(h[1]);
    const root = q.get("root") || "", p = (q.get("path") || "").replace(/^\/+/, "");
    return root && p ? { root, path: p } : null;
  }
  const s = /\/api\/files\/s\/v1\.([A-Za-z0-9_-]+)\./.exec(url.pathname);
  if (s) {
    try {
      const j = JSON.parse(Buffer.from(s[1], "base64url").toString("utf8"));
      return j && typeof j.r === "string" && typeof j.p === "string" ? { root: j.r, path: j.p } : null;
    } catch { return null; }
  }
  const root = url.searchParams.get("root"), p = url.searchParams.get("path");
  const pm = /\/api\/ui\/v6\/projects\/(\d+)\/file$/.exec(url.pathname);
  if (pm && p) return { root: "shared", path: `project/${pm[1]}/${p.replace(/^\/+/, "")}` };
  return root && p ? { root, path: p.replace(/^\/+/, "") } : null;
}

/** 공유 폴더 주소 → 이 세션에서 보이는 파일 경로. 작업 폴더가 `…/project/<번호>` 아래면 그 앞자리를 붙인다
 *  (매니지드 `/work/shared/` · 노드 `/Users/<이름>/workspace/`). 프로젝트 자료가 아니면 null — 그때는 file_path 로 바꾸게 한다. */
function sessionPathOf(addr, cwd) {
  if (!addr || addr.root !== "shared" || !/^project\/\d+\//.test(addr.path)) return null;
  if (addr.path.split("/").some((x) => x === "" || x === "." || x === "..")) return null;
  const m = /^(.*\/)project\/\d+(?:\/|$)/.exec(String(cwd || ""));
  return (m ? m[1] : "") + addr.path;
}

/** 막을 때 AI 에게 돌려줄 말 — 무엇이 문제고, 무엇을 할지(경로 목록)까지. */
function blockReason(urls, cwd) {
  const lines = urls.slice(0, 8).map((u) => {
    const p = sessionPathOf(addressOfUrl(u), cwd);
    return p ? `  - ${p}` : `  - (이 주소의 파일 — file_path 도구로 이 세션의 경로를 받아 적으세요) ${u.length > 120 ? u.slice(0, 117) + "…" : u}`;
  });
  return [
    "[라이블리 — 파일은 경로로] 방금 답에 파일을 웹 주소(URL)로 줬습니다. 사람에게 파일은 **경로**로만 알립니다 — 경로를 누르면 곁칸 [자료] 뷰어에서 열리고,",
    "웹 주소는 곁칸 웹 칸에 라이블리 화면을 한 겹 더 띄웁니다(앱 안 앱). 웹 주소는 사람이 «링크 · URL 을 달라» 고 했을 때만 줍니다.",
    "지금 한두 줄로 바로잡으세요 — 같은 파일을 아래 경로로(한 줄에 하나, 인코딩 없이 전체 경로) 다시 알리고, 웹 주소는 다시 적지 마세요:",
    ...lines,
  ].join("\n");
}

const readStdin = () => new Promise((resolve) => {
  let d = "", done = false; const fin = () => { if (!done) { done = true; resolve(d); } };
  try {
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { d += c; if (d.length > 2_000_000) fin(); });
    process.stdin.on("end", fin); process.stdin.on("error", fin); setTimeout(fin, 600);
  } catch { fin(); }
});

/** 표식 열쇠 — 대화 id(session_id) 우선, 없으면 실행 세션 id. 두 판(지시 · 턴 끝)이 같은 값을 받는다. */
function flagOf(input) {
  const sid = String(input.session_id || input.sessionId || process.env.LIVELY_SESSION_ID || "").trim();
  return SID_RE.test(sid) ? path.join(FLAG_DIR, `${sid}.link-ok`) : null;
}

async function main() {
  if (process.env.LIVELY_OFF === "1" || process.env.LIVELY_HOOKS_OFF === "1") return;
  let input = {};
  try { input = JSON.parse((await readStdin()) || "{}") || {}; } catch { return; }
  const event = String(input.hook_event_name || input.hookEventName || "");
  const flag = flagOf(input);
  if (event === "UserPromptSubmit") {
    if (!flag || input.lively_prompt_injected === true) return;   // 하네스가 밀어 넣은 지시 — 사람 말이 아니다
    const asked = ASKS_FOR_LINK.test(String(input.prompt || ""));
    try {
      if (asked) { fs.mkdirSync(FLAG_DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(flag, "", { mode: 0o600 }); }
      else fs.rmSync(flag, { force: true });
    } catch { /* 표식을 못 쓰면 다음 턴 끝에 막을 수도 있다 — 세션은 그대로 */ }
    return;
  }
  if (event !== "Stop") return;
  if (input.stop_hook_active === true || input.stopHookActive === true) return;   // 이미 한 번 이어 갔다
  if (flag) { try { if (fs.existsSync(flag)) return; } catch { /* 못 보면 막는 쪽으로 */ } }
  const reply = input.last_assistant_message ?? input.lastAssistantMessage;
  if (typeof reply !== "string" || !HAS_URL.test(reply)) return;
  const urls = fileWebUrls(reply);
  if (!urls.length) return;
  process.stdout.write(JSON.stringify({ decision: "block", reason: blockReason(urls, input.cwd || process.cwd()) }) + "\n");
}

main().then(() => process.exit(0)).catch(() => process.exit(0));
