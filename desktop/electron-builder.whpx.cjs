// QA 전용 오프라인 묶음. 별도 설정으로만 빌드하고 일반 배포에는 넣지 않는다.
// LIVELY_WHPX_BUILD는 guest/whpx/build.py의 새 출력 디렉터리다.
const base=require("./electron-builder.qa.cjs");
const fs=require("node:fs");
const path=require("node:path");
const dir=fs.realpathSync(process.env.LIVELY_WHPX_BUILD);
const manifest="guest-win32-x64.json";
const spec=JSON.parse(fs.readFileSync(path.join(dir,manifest),"utf8"));
if (spec.version!==2 || spec.backend!=="whpx" || !spec.files?.["guest.img"]) throw Error("missing-whpx");
module.exports={
  ...base,
  files:[...base.files,{from:dir,to:"main",filter:[manifest]}],
  extraResources:[{from:path.join(dir,"guest","win32-x64"),to:"guest/win32-x64",filter:["*"]}],
  // 동봉된 실행기에 서명·리소스 편집을 하면 앱 내부의 해시와 일치하지 않는다.
  win:{...base.win,signAndEditExecutable:false},
};
