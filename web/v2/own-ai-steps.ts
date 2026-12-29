// v2/own-ai-steps.ts — «쓰는 AI 에서 하기» 세 걸음(#4970): 데스크톱 앱 받기 → 앱에서 이 워크스페이스에 로그인 → 쓰는 AI 에 한 마디.
//  서버에 로그인된 AI 가 없을 때 선다. 리브 화면과 가져오기 앱(apps/builtin/connect/ui/detail.ts)이 같은 말을 쓴다 — 문구와 내려받기 판정은 여기 한 곳에만 둔다.
import { toast } from '../core.js';
import { desktopDownloader, desktopOs } from './desktop-download.js';
import { managedWorkspaces } from './switcher.js';   // 매니지드면 데스크톱 앱의 로그인 문이 다르다(클라우드 로그인 vs 주소 입력)
import { touchText } from '../lib/touch-only.js';

/** 쓰는 AI 에 그대로 말할 한 마디 — 스킬 이름을 넣어 자동 호출이 빗나가도 사람과 AI 가 알아본다. */
export const SAY_IN_AI = '라이블리 liv-connect 스킬로 외부 앱 연결 도와줘';

const esc = (s: unknown): string => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const kbd = (t: string) => `<kbd class="ob-kbd">${esc(t)}</kbd>`;
/** 복사 단추가 붙은 한 줄. **사람이 손으로 타이핑하게 두지 않는다** — 오타 한 글자가 곧 막힘이다. */
const cmdBox = (cmd: string) => `<div class="ob-cmd"><code>${esc(cmd)}</code><button type="button" class="ob-cmd-copy" data-copy="${esc(cmd)}">복사</button></div>`;

/** «쓰는 AI 에서 하기» 세 걸음 — 서버에 로그인된 AI 가 없을 때. 사람이 손대는 것은 받기·로그인·붙여넣기 셋뿐이다.
 *  say — 셋째 걸음에서 쓰는 AI 에 붙여 넣을 말(기본: 외부 앱 연결). 리브 화면은 점검하는 말을 준다. */
/** 앱 받기 · 앱에서 로그인 — 두 걸음(#5060). «쓰는 AI 에서 하기» 의 앞 두 걸음이자, 처음 설정 «앱으로 이어 하기» 장면의 안내다.
 *  [앱 받기]는 data-get — 배선은 wireOwnAiSteps 가 한다(받기 주소를 미리 물어 둔다). */
export function appInstallStepsHtml(): string {
  const os = desktopOs();
  const getBtn = '<button type="button" class="ob-btn ob-btn-sub ob-btn-inline ob-btn-mini" data-get>앱 받기</button>';
  const step1 = os === 'win'
    ? `${getBtn} 를 누르면 <b>Lively-Setup.exe</b> 가 내려받아져요. 내려받은 파일을 두 번 눌러 설치하세요.`
    : os === 'mac'
      ? `${getBtn} 를 누르면 <b>Lively.dmg</b> 가 내려받아져요. 내려받은 파일을 두 번 누르고, 나온 라이블리 아이콘을 ${kbd('응용 프로그램')} 폴더로 끌어다 놓으세요.`
      : `${getBtn} 를 누르면 받는 곳이 새 창으로 열려요. 거기서 내 컴퓨터에 맞는 파일을 골라 받으시면 됩니다.`;
  //  데스크톱 앱 첫 화면은 두 문이다(desktop/renderer/index.html): [라이블리 클라우드로 로그인] · «회사에 직접 설치했어요 — 주소 입력».
  const managed = managedWorkspaces();
  const step2 = managed
    ? `앱을 열고 ${kbd('라이블리 클라우드로 로그인')}을 누르세요. 브라우저에 승인 화면이 뜨면 ${kbd('승인')}을 누르세요.`
    : `앱을 열고 <b>회사에 직접 설치했어요 — 주소 입력</b>을 눌러 아래 주소를 넣고 ${kbd('연결')}을 누르세요. 브라우저에 승인 화면이 뜨면 ${kbd('승인')}을 누르세요.`;
  const host = String(location.host || '');
  return `<div class="ob-ins" data-n="1">
        <b class="ob-ins-t">라이블리 앱을 받아 설치합니다</b>
        <p class="ob-ins-p">${step1}</p>
      </div>
      <div class="ob-ins" data-n="2">
        <b class="ob-ins-t">앱에서 이 워크스페이스에 로그인합니다</b>
        <p class="ob-ins-p">${step2}</p>
        ${managed || !host ? '' : cmdBox(host)}
      </div>`;
}

export function ownAiStepsHtml(say: string = SAY_IN_AI): string {
  return `<p class="ob-q-help">이 워크스페이스에는 아직 로그인된 AI가 없어요. 커서·Claude Code처럼 평소 쓰시는 AI에서 연결을 이어 가시면 됩니다.</p>
    <div class="ob-ins-list">
      ${appInstallStepsHtml()}
      <div class="ob-ins" data-n="3">
        <b class="ob-ins-t">쓰시는 AI에 이렇게 말합니다</b>
        <p class="ob-ins-p">설치가 끝나면 쓰시던 AI를 한 번 껐다 켜고, 새 대화에 아래 말을 그대로 붙여 넣으세요.</p>
        ${cmdBox(say)}
        <p class="ob-ins-n">${say === SAY_IN_AI ? '그 AI가 앱마다 무엇이 준비됐는지 보고, 연결을 한 걸음씩 안내합니다.' : '그 AI가 이 워크스페이스에서 손볼 것을 보고, 한 걸음씩 안내합니다.'} 서버에서 쓰는 AI는 왼쪽 아래 내 이름을 누르면 나오는 [AI 계정 연결]에서 언제든 로그인하실 수 있어요.</p>
      </div>
    </div>`;
}

/** 세 걸음의 배선 — 복사 단추·[앱 받기]. 받기 주소는 **미리** 물어 둔다(누른 순간 await 하면 사용자 제스처가 풀려 새 창이 막힌다). */
export function wireOwnAiSteps(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>('.ob-cmd-copy').forEach((b) => b.onclick = async () => {
    const txt = b.dataset.copy || '';
    try {
      await navigator.clipboard.writeText(txt);
      const was = b.textContent; b.textContent = '복사됨'; b.classList.add('ob-on');
      setTimeout(() => { b.textContent = was; b.classList.remove('ob-on'); }, 1600);
    } catch (_) {
      //  클립보드가 막힌 자리(비 HTTPS·권한 거부) — 글자를 선택해 준다(조용히 실패하지 않는다).
      const code = b.parentElement && b.parentElement.querySelector('code');
      if (code) { const r = document.createRange(); r.selectNodeContents(code); const sel = getSelection(); if (sel) { sel.removeAllRanges(); sel.addRange(r); } }
      toast(touchText('복사하지 못했습니다. 선택된 글을 길게 눌러 복사해 주세요.', '복사하지 못했습니다. 선택된 글을 ⌘C(윈도우는 Ctrl+C)로 복사해 주세요.'));
    }
  });
  const doGet = desktopDownloader();
  root.querySelectorAll<HTMLElement>('[data-get]').forEach((b) => b.onclick = (e) => { e.preventDefault(); doGet(); });
}

