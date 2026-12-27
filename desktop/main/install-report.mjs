// 설치가 끝났다고 받기 화면에 알린다 (#6783) — 팀 가입 화면은 앱을 받은 창에서 다음 장면(«설치가 끝났어요»)을 기다린다.
//
//  왜 앱이 알리나: 윈도우 설치 도우미(win-installer/Lively-Setup.exe)는 아무 데도 알리지 않는데, 도우미를 새로 지으면 «Windows의 PC 보호» 창이
//   다시 뜬다(평판은 파일의 해시에 붙는다 — installer-helper/README). 앱은 도우미가 받아 까는 파일이라 고쳐도 그 창과 무관하다.
//   맥에서는 설치 프로그램(installer-mac)이 스스로 알린다. 앱이 다운로드 폴더를 읽으면 폴더 접근을 묻는 창이 뜨므로 맥에서는 하지 않는다.
//
//  어느 화면인가: 서버가 받는 사람마다 파일 이름 끝에 여덟 글자를 붙여 준다(Lively-Setup-ab12cd34.exe — lvly-cloud control/src/appdl.ts codedName).
//   ⚠ 받은 주소(Zone.Identifier 의 HostUrl)로 찾지 않는다 — 윈도우는 파일을 여는 순간 그 기록을 지운다(2026-12-27 윈도우 서버 2025 · 엣지 · 파이어폭스 실측).
//   방금(한 시간 안에) 받은 것만 본다. 이름에 글자가 없으면 아무것도 하지 않는다. 보내는 것은 그 여덟 글자와 «끝났다» 뿐이다.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const FRESH_MS = 60 * 60 * 1000;
/** 같은 이름이 있으면 브라우저가 « (1)» 이나 «(1)» 을 붙인다. */
const SETUP = /^Lively(?:-QA)?-Setup-([A-Za-z0-9]{8})(?: ?\(\d{1,3}\))?\.exe$/;

/** 방금 받은 설치 파일을 찾아 «끝났다» 를 한 번 보낸다. 알렸으면 true. 실패는 조용하다 — 못 알려도 그 화면은 «설치가 끝나면 앱을 열어 주세요» 로 간다. */
export async function reportInstalled({ platform, downloads, cloudUrl, now = Date.now(), post = fetch, readdir = readdirSync, stat = statSync }) {
  if (platform !== "win32") return false;
  try {
    const mine = readdir(downloads).map((n) => SETUP.exec(n)).filter(Boolean).map((m) => {
      try { const s = stat(join(downloads, m[0])); return { code: m[1], at: Math.max(s.mtimeMs, s.birthtimeMs || 0) }; } catch { return null; }
    }).filter((x) => x && now - x.at < FRESH_MS).sort((a, b) => b.at - a.at)[0];
    if (!mine) return false;
    const r = await post(`${String(cloudUrl).replace(/\/+$/, "")}/dl/install`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: mine.code, phase: "done" }), signal: AbortSignal.timeout(8000) });
    return r.ok;
  } catch { return false; }
}
