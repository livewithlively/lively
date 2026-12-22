// 설치·폴더 선택·쓰기 허용은 운영체제의 네이티브 대화상자로만 한다.
// 원격 페이지에는 IPC도 폴더 목록도 노출하지 않는다.
import { authorizeGuestDownload } from "./guest-download.mjs";
import { guestPackage,verifyArtifact } from "./guest-install.mjs";
import { checkWhpx } from "./guest-bundle.mjs";
import { enableWindowsGuestFeatures,guestReadiness,readinessMessage,whpxReadiness } from "./guest-platforms.mjs";
import { pinFolder } from "./guest-host.mjs";

// 이 비교값은 메모리 안에만 유지하고, VM 프로필이나 메뉴에 남기지 않는다.
export function guestIdentity({gateway,member,generation,binding}) {
  if (!gateway || !Number.isSafeInteger(generation)) return null;
  return JSON.stringify([gateway,member??null,generation,binding??null]);
}

const title="이 컴퓨터의 격리 실행";
const central="중앙 실행과 기존 노드 설정은 그대로 유지합니다.";

export function guestControl({runtime,dialog,account,probe=guestReadiness,bundle=guestPackage,pin=pinFolder,
  enableFeatures=enableWindowsGuestFeatures,platform=process.platform,accelerator=whpxReadiness}) {
  let opening=false,owner=null;
  const info=(message,detail=central)=>dialog.showMessageBox({title,type:"info",message,detail,buttons:["확인"]});
  const ask=async(message,detail,choices)=>{
    const {response}=await dialog.showMessageBox({title,message,detail,type:"question",buttons:[...choices,"취소"],
      defaultId:choices.length,cancelId:choices.length,noLink:true});
    return Number.isInteger(response)&&response>=0&&response<choices.length?response:-1;
  };
  async function offerWindowsFeatures(who,result,prepared) {
    const whpx=result==="platform-off";
    const current=()=>account()===who && runtime.phase()==="off";
    // 명세만 있거나 파일이 잘못된 앱으로 OS 변경을 권하지 않는다.
    try {
      const pkg=prepared?prepared.pkg:await bundle();
      if (!pkg || pkg.platform!=="win32" || pkg.download) throw Error("missing-windows-guest");
      if (whpx) await prepared.check();
      else {
        await verifyArtifact(pkg.binary,pkg.helperSha256);
        await verifyArtifact(pkg.image,pkg.imageSha256);
      }
    } catch {
      if (current()) await info(readinessMessage[result],"이 앱에서 격리 실행 설치 파일을 확인하지 못했습니다. "+central);
      return;
    }
    if (!current()) return;
    const choice=whpx?await ask("Windows 하이퍼바이저 플랫폼을 켤까요?",
      "Windows 관리자 승인이 필요합니다. 자동으로 재시작하지 않습니다. 필요하면 직접 다시 시작해 주세요. "+central,
      ["관리자 승인 요청"]):await ask("이 컴퓨터에서 Hyper-V 기능을 켤까요?",
      readinessMessage[result]+" Windows 관리자 승인을 받으면 하이퍼바이저, 가상 머신 서비스와 관리 도구를 준비합니다. "+
      "개인 WSL 설정은 변경하지 않습니다. 필요하면 직접 컴퓨터를 다시 시작해 주세요. "+central,["관리자 승인 요청"]);
    if (choice!==0 || !current()) return;
    // 확인창이 열린 사이에 설정·로그인·실행 상태가 바뀌면 새 승인이 필요하다.
    const recheck=async()=>{
      if (!whpx) return probe();
      await prepared.check();
      return accelerator(prepared.pkg);
    };
    const before=await recheck();
    if (!current()) return;
    if (before!==result) return info("컴퓨터 상태가 바뀌었습니다. 다시 확인해 주세요.");
    const outcome=whpx?await enableFeatures({whpx:true}):await enableFeatures();
    if (!current() || outcome==="cancelled") return;
    if (outcome!=="recheck") return info(readinessMessage[outcome]??readinessMessage["setup-failed"]);
    const after=await recheck();
    if (!current()) return;
    if (after==="available") return info(whpx?"Windows 하이퍼바이저 플랫폼을 사용할 수 있습니다.":"Hyper-V를 사용할 수 있습니다.",
      "메뉴에서 격리 환경을 다시 선택하면 가상 머신을 준비할 수 있습니다. "+central);
    return info(readinessMessage[after]??readinessMessage.unknown);
  }
  async function open() {
    const who=account();
    if(!who || opening || runtime.phase()!=="off") return;
    opening=true;
    try {
      const local=platform==="win32"?await bundle():null;
      const whpx=local?.backend==="whpx";
      const prepared=platform==="win32"?{pkg:local,check:whpx?await checkWhpx(local,verifyArtifact):null}:null;
      if (account()!==who || runtime.phase()!=="off") return;
      if (whpx) await prepared.check();
      const result=whpx?await accelerator(local):await probe();
      if (account()!==who || runtime.phase()!=="off") return;
      if (whpx?result==="platform-off":result==="features-off" || result==="management-off")
        return await offerWindowsFeatures(who,result,prepared);
      if (result!=="available") return await info(readinessMessage[result]);
      const pkg=prepared?prepared.pkg:await bundle();
      if (account()!==who || runtime.phase()!=="off") return;
      if (!pkg) return await info("가상화 기능을 사용할 수 있지만 이 앱에는 격리 실행 설치 파일이 없습니다.");
      const mac=pkg.platform==="darwin";
      const choice=await ask("이 컴퓨터에 전용 리눅스 가상 머신을 준비할까요?",
        (pkg.download?"설치 파일이 없으면 라이블리에서 최대 "+Math.ceil(pkg.download.bytes/1_000_000)+"MB를 받아 이 앱 전용 폴더에 저장합니다. 메뉴에서 준비를 취소할 수 있습니다.\n\n":"")+
        "코덱스를 격리 환경에서 한 번 시작하고 시험 환경을 정리할 수 있는지 확인합니다.\n\n"+
        (whpx?"가상 머신에 CPU 2코어와 메모리 3GB를 할당합니다. ":"실행 중에는 CPU 3코어와 메모리 4GB를 사용합니다. ")+
        "작업이 없으면 5분 뒤 종료합니다. " +
        (mac?"디스크 상한은 14GB입니다. 공유할 폴더는 직접 선택합니다.":"개인 WSL과 드라이브는 연결하지 않습니다."),
        mac?["폴더 없이 준비","폴더 선택…"]:["준비"]);
      if (choice===-1 || account()!==who) return;
      const folders=[];
      if (choice===1) {
        const selected=await dialog.showOpenDialog({title:"격리 실행에 연결할 작업 폴더",properties:["openDirectory"]});
        if (selected.canceled || selected.filePaths.length!==1 || account()!==who) return;
        const folder=await pin(selected.filePaths[0]);
        const mode=await ask("이 폴더에 어떤 접근을 허용할까요?",folder.path+
          "\n\n하위 폴더도 포함됩니다. 쓰기를 허용하면 파일을 고치거나 지울 수 있습니다.",["읽기만 허용","읽기와 쓰기 허용"]);
        if(mode===-1 || account()!==who) return;
        folders.push({...folder,write:mode===1});
      }
      if (account()!==who) return;
      owner=who;
      authorizeGuestDownload(pkg);
      const status=await runtime.prepare(pkg,folders);
      if (account()!==who) { await runtime.revoke(); return; }
      if (status==="ready") return await info("격리 환경에서 코덱스를 시작하고 시험 환경을 정리했습니다.",
        "기존 대화는 현재 위치에서 계속됩니다. 메뉴에서 준비를 해제할 수 있습니다.");
      if (status==="power") return await info("전원과 메모리에 여유가 있을 때 다시 시도해 주세요.");
      if (status==="failed") return await info("격리 환경의 코덱스 준비와 정리를 확인하지 못했습니다.",
        runtime.phase()==="off"?central:"실행 상태를 확인할 때까지 가상 머신을 강제로 끄지 않습니다. "+central);
    } catch {
      await info("설치 파일과 선택한 폴더를 확인해 주세요.").catch(()=>{});
    } finally { opening=false; }
  }
  function tick() {
    if (runtime.phase()==="off") { owner=null;return; }
    return owner!==account() && runtime.phase()!=="draining" ? runtime.revoke() : runtime.tick();
  }
  return {open,tick};
}

// 정리가 끝나지 않았다면 창을 닫아도 VM과 파일 접근 권한이 남을 수 있다.
// 로그아웃·계정 전환 뒤에는 이전 사용자의 경로와 작업 내용은 보여 주지 않는다.
export async function guestQuitAllowed(runtime,dialog,timeoutMs=15_000) {
  let timer;
  const timeout=new Promise(resolve=>{ timer=setTimeout(resolve,timeoutMs); });
  try { await Promise.race([runtime.shutdown(),timeout]); }
  catch { /* 종료 확인 실패도 잔여 자원 안내를 거친다. */ }
  finally { clearTimeout(timer); }
  const {phase,folders,writable}=runtime.remaining();
  if (phase==="off") return true;
  const share=folders===0 ? "" : folders===null ? "공유 폴더의 연결이 남아 있을 수 있습니다. " :
    "연결한 폴더 "+folders+"개에 대한 "+(writable?"읽기·쓰기":"읽기")+" 권한이 남아 있을 수 있습니다. ";
  const choice=await dialog.showMessageBox({
    title:"격리 실행 확인",type:"warning",message:"가상 머신의 종료를 확인하지 못했습니다.",
    detail:"앱을 종료해도 가상 머신이 계속 실행되며 CPU와 메모리를 사용할 수 있습니다. "+share+
      "실행 중인 작업은 강제로 중단하지 않습니다. 앱을 열어 두거나 다시 시작하면 종료 여부를 재확인합니다.",
    buttons:["앱을 열어 두기","앱만 종료"],defaultId:0,cancelId:0,noLink:true,
  });
  return choice.response===1;
}
