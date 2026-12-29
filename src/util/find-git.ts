// 부를 git의 자리. 노드 묶음과 작업 폴더 묶음에도 실리므로 노드 내장 모듈만 쓴다.
import { existsSync, readdirSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

/**
 * 윈도우에서는 전체 경로를 준다. PATH에 올리지 않고 까는 것(깃허브 데스크톱)도 있고 이미 떠 있던 프로그램에는 새 PATH가 들어오지 않으므로, 없다고 하기
 * 전에 흔한 자리도 본다. 라이블리의 도구 폴더에 풀어 둔 MinGit도 PATH에는 없다. 정말 없으면 null이다.
 */
export function findGit():string|null {
  if (process.platform!=="win32") return "git";
  const {PATH,ProgramFiles:all,ProgramW6432:wide,LOCALAPPDATA:own,USERPROFILE:home}=process.env, desk=own && join(own,"GitHubDesktop"), under=(...p:(string|undefined)[])=>p[0] ? [join(...p as string[],"cmd")] : [];
  const apps=desk && existsSync(desk) ? readdirSync(desk).filter(n=>/^app-\d/.test(n)).sort((a,b)=>b.localeCompare(a,"en",{numeric:true})) : [];
  const dirs=[...(PATH??"").split(delimiter).map(d=>d.replace(/^"|"$/g,"")),...under(all,"Git"),...under(wide,"Git"),...under(own,"Programs","Git"),...under(home,"scoop","apps","git","current"),...under(home,".lively","tools","mingit"),...apps.flatMap(n=>under(desk,n,"resources","app","git"))];
  return dirs.filter(isAbsolute).map(d=>join(d,"git.exe")).find(f=>existsSync(f))??null;
}
