// 설치·폴더 선택·쓰기 허용은 운영체제의 네이티브 대화상자로만 한다.
// 원격 페이지에는 IPC도 폴더 목록도 노출하지 않는다.
import { guestPackage } from "./guest-install.mjs";
import { guestReadiness,readinessMessage } from "./guest-platforms.mjs";
import { pinFolder } from "./guest-host.mjs";

const title="이 컴퓨터의 격리 실행";
const central="중앙 실행과 기존 노드 설정은 그대로 유지합니다.";

export function guestControl({runtime,dialog,account,probe=guestReadiness,bundle=guestPackage,pin=pinFolder}) {
  let opening=false,owner=null;
  const info=(message,detail=central)=>dialog.showMessageBox({title,type:"info",message,detail,buttons:["확인"]});
  const ask=async(message,detail,choices)=>{
    const {response}=await dialog.showMessageBox({title,message,detail,type:"question",buttons:[...choices,"취소"],
      defaultId:choices.length,cancelId:choices.length,noLink:true});
    return Number.isInteger(response)&&response>=0&&response<choices.length?response:-1;
  };
  async function open() {
    const who=account();
    if(!who || opening || runtime.phase()!=="off") return;
    opening=true;
    try {
      const result=await probe();
      if (result!=="available") return await info(readinessMessage[result]);
      const pkg=await bundle();
      if (!pkg) return await info("가상화 기능을 사용할 수 있지만 이 앱에는 격리 실행 설치 파일이 없습니다.");
      const mac=pkg.platform==="darwin";
      const choice=await ask("이 컴퓨터에 전용 리눅스 가상 머신을 준비할까요?",
        "실행 중에는 CPU 3코어와 메모리 4GB를 사용합니다. 작업이 없으면 5분 뒤 종료합니다. " +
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
      const status=await runtime.prepare(pkg,folders);
      if (account()!==who) { await runtime.revoke(); return; }
      if (status==="ready") return await info("가상 머신과 격리 실행기의 응답을 확인했습니다.",
        "기존 대화는 현재 위치에서 계속됩니다. 메뉴에서 준비를 해제할 수 있습니다.");
      if (status==="power") return await info("전원과 메모리에 여유가 있을 때 다시 시도해 주세요.");
      if (status==="failed") return await info("실행기와 연결 상태를 확인하지 못했습니다.",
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
