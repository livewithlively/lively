// 설치가 끝났다고 받기 화면에 알린다 (#6783) — 팀 가입 화면은 앱을 받은 창에서 다음 장면(«설치가 끝났어요»)을 기다린다.
//
//  왜 앱이 알리나: 윈도우 설치 도우미(win-installer/Lively-Setup.exe)는 아무 데도 알리지 않는데, 도우미를 새로 지으면 «Windows의 PC 보호» 창이
//   다시 뜬다(평판은 파일의 해시에 붙는다 — installer-helper/README). 앱은 도우미가 받아 까는 파일이라 고쳐도 그 창과 무관하다.
//   맥에서는 설치 프로그램(installer-mac)이 스스로 알린다. 앱이 다운로드 폴더를 읽으면 폴더 접근을 묻는 창이 뜨므로 맥에서는 하지 않는다.
//
//  어느 화면인가: 받은 주소(…/dl/desktop/win?pid=<번호>)를 브라우저가 파일의 Zone.Identifier 에 적어 둔다. 그 번호로 알린다.
//   이름이 설치 파일과 같고 방금(한 시간 안에) 받은 것만 읽는다. 번호가 없거나 우리 서버의 주소가 아니면 아무것도 하지 않는다.
//   보내는 것은 그 번호와 «끝났다» 뿐이다 — 번호는 그 화면이 스스로 만든 일회용이고, 서버는 모르는 번호를 버린다(lvly-cloud appdl.ts).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const FRESH_MS = 60 * 60 * 1000;
/** Lively-Setup.exe · Lively-QA-Setup.exe — 같은 이름이 있으면 브라우저가 « (1)» 을 붙인다. */
const SETUP = /^Lively(-QA)?-Setup(?: ?\(\d{1,3}\))?\.exe$/i;

/** Zone.Identifier 의 글 → 알릴 곳 { origin, pid } 또는 null. 계정 서버(cloudUrl)와 그 사람용 주소(app. 을 뗀 것)만 받는다. **순수**. */
export function reportTarget(zone, cloudUrl) {
  let base; try { base = new URL(cloudUrl); } catch { return null; }
  const hosts = new Set([base.host, base.host.replace(/^app\./, "")]);
  for (const m of String(zone ?? "").matchAll(/^(?:HostUrl|ReferrerUrl)=(\S+)\s*$/gim)) {
    let u; try { u = new URL(m[1]); } catch { continue; }
    const pid = u.searchParams.get("pid") ?? "";
    if (u.protocol === base.protocol && hosts.has(u.host) && u.pathname === "/dl/desktop/win" && /^[A-Za-z0-9_-]{16,64}$/.test(pid)) return { origin: u.origin, pid };
  }
  return null;
}

/** 방금 받은 설치 파일을 찾아 «끝났다» 를 한 번 보낸다. 알렸으면 true. 실패는 조용하다 — 못 알려도 그 화면은 «설치가 끝나면 앱을 열어 주세요» 로 간다. */
export async function reportInstalled({ platform, downloads, cloudUrl, now = Date.now(), post = fetch, readdir = readdirSync, stat = statSync, read = (f) => readFileSync(f, "utf8") }) {
  if (platform !== "win32") return false;
  let files = [];
  try {
    files = readdir(downloads).filter((n) => SETUP.test(n)).map((n) => {
      try { const f = join(downloads, n), s = stat(f); return { f, at: Math.max(s.mtimeMs, s.birthtimeMs || 0) }; } catch { return null; }
    }).filter((x) => x && now - x.at < FRESH_MS).sort((a, b) => b.at - a.at).slice(0, 3);
  } catch { return false; }
  for (const { f } of files) {
    let to = null; try { to = reportTarget(read(`${f}:Zone.Identifier`), cloudUrl); } catch { /* 주소를 적지 않는 브라우저 · 지워진 표시 */ }
    if (!to) continue;
    try {
      const r = await post(`${to.origin}/dl/install`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pid: to.pid, phase: "done", pct: 100 }), signal: AbortSignal.timeout(8000) });
      return r.ok;
    } catch { return false; }
  }
  return false;
}
