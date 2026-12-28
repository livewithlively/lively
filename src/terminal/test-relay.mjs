// 시험 전용 — 구성원의 홈이 중계 너머에 있는 배포(매니지드)를 흉내 낸다(#6830). 진짜 중계에서 확인한 것이 아니다.
//  부르는 꼴은 <중계> <OS 사용자> -- <명령…> 이다(terminal-isolation.memberSpawnArgv). 로그인이 있는지 보는 스크립트는 /home 을 글자 그대로 쓰므로(profiles.memberLoggedInHarnesses) 시험의 폴더로 바꿔 돌린다.
//  dist 를 읽어 들이기 전에 부른다 — 홈의 자리(LIVELY_MEMBER_HOME_BASE)는 모듈을 읽을 때 정해진다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function fakeRelay() {
  // 맥의 임시 경로에 붙은 시스템 별칭도 로그인 파일 검사에서는 링크로 판정된다.
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "relay-"));
  const homes = path.join(dir, "homes"), log = path.join(dir, "log"), down = path.join(dir, "down"), relay = path.join(dir, "relay.sh");
  fs.mkdirSync(homes);
  fs.writeFileSync(relay, `#!/bin/sh
echo "$1 $3" >> "${log}"
[ -e "${down}" ] && exit 1
shift 2
if [ "$1" = sh ]; then exec sh -c "$(printf %s "$3" | sed 's#/home/#${homes}/#g')"; fi
exec "$@"
`, { mode: 0o755 });
  process.env.LIVELY_MEMBER_HOME_BASE = homes;
  return {
    on() { process.env.LIVELY_MEMBER_EXEC = relay; },
    off() { delete process.env.LIVELY_MEMBER_EXEC; },
    /** 중계가 닿지 않는다. */
    broken(v) { if (v) fs.writeFileSync(down, ""); else fs.rmSync(down, { force: true }); },
    /** 그 사람의 홈에 파일을 둔다. text 가 null 이면 지운다. */
    put(osUser, rel, text) { const f = path.join(homes, osUser, rel); if (text === null) return fs.rmSync(f, { force: true }); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); },
    /** 그 사람의 자리에 무엇을 시켰나 — sh = 파일이 있는지만 봤다 · node = 파일을 읽었다. 읽으면 비운다. */
    asked(osUser) { const all = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n") : []; fs.rmSync(log, { force: true }); return all.filter((l) => l.startsWith(`${osUser} `)).map((l) => l.split(" ")[1]); },
    end() { this.off(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
