// lib/studio-flow.ts — 앱빌더와 셸의 다른 화면이 함께 쓰는 앱 만들기 규칙. 순수 함수(import 0). 나머지 흐름은 앱에 있다(apps/builtin/builder/ui/flow.ts).
//  시험: scripts/app-studio-flow.test.mjs

// ── 버전 이름(원준 2026-10-15 «판 이라는 워딩 전면 금지 · 첫 판 = 초안 · 두 번째부터는 「두 번째 버전이 나왔어요」 · 2판 · 3판 → V2 · V3 ·
//  앱빌더 어디서도») — 앱빌더 화면은 판 번호를 이 함수들로만 말한다. 서버 · AI 에게 가는 글의 번호(version_no)는 그대로다.
/** 판 번호 → 화면 이름: 1 = 초안 · 2 이상 = V2 · V3 … · 0 이하(아직 없음) = 빈 글. */
export function verName(n: number): string { const k = Math.floor(Number(n) || 0); return k >= 2 ? 'V' + k : k === 1 ? '초안' : ''; }
/** 낱말 + 조사 — 끝 글자(닫는 「」 · 따옴표는 넘긴다)의 받침으로 고른다: 을/를 · 은/는 · 이/가 · 으로/로(ㄹ 받침은 «로»).
 *  한글이 아니면 영문 · 숫자를 읽는 소리로 어림한다 — 받침 있음: 0 영 · 1 일 · 3 삼 · 6 육 · 7 칠 · 8 팔 · L 엘 · M 엠 · N 엔 · R 알,
 *  그 가운데 ㄹ 받침(«로»): 1 · 7 · 8 · L · R. 화면 글에 «을(를)» 을 남기지 않는다(점검 7-3). */
export function josa(word: string, j: '을' | '은' | '이' | '으로'): string {
  const w = String(word || '').replace(/[」』"'”’)\]\s]+$/u, '');
  const ch = w.slice(-1); const c = ch.charCodeAt(0);
  let jong = -1;   // 받침 번호(0 = 없음)
  if (c >= 0xac00 && c <= 0xd7a3) jong = (c - 0xac00) % 28;
  else if (/[013678lmnrLMNR]/.test(ch)) jong = /[178lLrR]/.test(ch) ? 8 : 4;   // 8 = ㄹ · 4 = ㄴ(받침 있음 대표)
  else jong = 0;
  const has = jong > 0;
  const tail = j === '을' ? (has ? '을' : '를') : j === '은' ? (has ? '은' : '는') : j === '이' ? (has ? '이' : '가') : (has && jong !== 8 ? '으로' : '로');
  return word + tail;
}
/** 버전 이름 + 조사 — 초안은 받침이 있고(초안을 · 초안으로 · 초안이 · 초안은), V2 는 띄어 받침 없는 꼴(V2 를 · V2 로 · V2 가 · V2 는). */
export function verJ(n: number, j: '을' | '으로' | '이' | '은'): string {
  const k = Math.floor(Number(n) || 0);
  if (k <= 1) return '초안' + j;
  return 'V' + k + ' ' + ({ 을: '를', 으로: '로', 이: '가', 은: '는' } as const)[j];
}

/** 앱빌더 ④ 의 «마무리» 저장(이름 · 자리 · 넣기 표시) — AI 가 고친 판이 아니다. 되돌리기 · 대조가 이 판을 건너뛴다(점검 2-7). */
export const isWrapNote = (note: string | null | undefined): boolean => /^마무리 · /.test(String(note || '').trim());
/** 서버 사건 글의 「판」 낱말 — 화면 글에는 이 낱말을 쓰지 않아서(K1 이 소스를 훑는다) 서버가 쓴 글을 읽는 자리만 코드 포인트로 적는다. */
const PAN = '\uD310';
const RE_REVERT = new RegExp('^되돌림 → (\\d+)' + PAN + '$'), RE_PUB = new RegExp('^(\\d*)' + PAN + ' 공개$'), RE_NO = new RegExp('(\\d+)' + PAN, 'g');
/** 앱 사건의 note 가 사람(화면)이 한 일인가 — 되돌림 · 공개 · 마무리 · 배포 설정의 자리 바꿈. 그건 AI 고침이 끝난 표시가 아니다(점검 2-3). */
export function systemNote(note: string | null | undefined): boolean {
  const t = String(note || '').trim();
  return RE_REVERT.test(t) || RE_PUB.test(t) || isWrapNote(t) || /^쓰는 자리 · /.test(t);
}
/** 서버가 적은 글을 화면 말로 — 판 번호 → V · 「—」 는 마침표로 끊는다(점검 6-13 · 2-4). */
export function plainNote(note: string | null | undefined): string {
  const t = String(note || '').trim();
  let m = RE_REVERT.exec(t); if (m) return verJ(Number(m[1]), '으로') + ' 되돌렸어요';
  m = RE_PUB.exec(t); if (m) return m[1] ? verJ(Number(m[1]), '을') + ' 공개했어요' : '공개했어요';
  return t.replace(RE_NO, (_, n) => verName(Number(n)) || n + '번째 버전').replace(/\s*—\s*/g, '. ').replace(/\s*→\s*/g, ', ').trim();
}
const RE_VER_HEAD = new RegExp('^\\s*\\d+\\s*' + PAN + '\\s*[:·]\\s*');
/** 버전 목록 한 줄의 글 — 줄 앞에 버전 이름(V20)이 이미 서니 서버 글 머리의 «20판:» · «20판 ·» 는 걷고, 나머지는 plainNote 와 같이 화면 말로.
 *  빈 글이면 '' (부르는 쪽이 «고침» · «처음 만듦» 으로 채운다). 배포 설정 「버전」 · ⑤ 「이렇게 만들었어요」 가 쓴다. */
export function versionNote(note: string | null | undefined): string {
  return plainNote(String(note || '').replace(RE_VER_HEAD, ''));
}

/** 앱 틀 안에 넣는 탐침 — 「찍어서 의견」: 호스트가 비율 좌표를 주면 그 자리의 요소(태그 · 글)를 알려 주고 테두리를 그린다.
 *  스크롤도 맡는다(점검 3-3) — 코멘트 도구의 덮개가 휠을 넘기면(wheel) 그 자리의 스크롤되는 칸(본문 포함 · 없으면 문서)을 내리고,
 *  무엇이든 스크롤되면(처음 한 번 · 그 뒤 50ms 에 한 번 · 안쪽 칸도 잡는다) 자리를 알린다(scroll): 문서 스크롤 sx · sy(본문이 스크롤 칸이면 본문 것) +
 *  안쪽 칸들의 스크롤 합 ix · iy — 번호는 문서 스크롤을 따라가고, 안쪽 칸이 움직였으면 어느 칸 것인지 몰라 숨긴다. 답(hitres)에도 그때의 값을 싣는다. */
export const PROBE_JS = "(function(){var box=null;function mark(r){if(!box){box=document.createElement('div');box.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #7B61E0;border-radius:4px;background:rgba(123,97,224,.12);box-shadow:0 0 0 2px #fff';document.documentElement.appendChild(box);}box.style.left=r.left+'px';box.style.top=r.top+'px';box.style.width=r.width+'px';box.style.height=r.height+'px';box.style.display='';}"
  + "var seen=[];function at(){var b=document.body,o={sx:Math.round(Math.max(scrollX||0,b?b.scrollLeft:0)),sy:Math.round(Math.max(scrollY||0,b?b.scrollTop:0)),ix:0,iy:0};for(var i=0;i<seen.length;i++){o.ix+=Math.round(seen[i].scrollLeft);o.iy+=Math.round(seen[i].scrollTop);}return o;}"
  + "function tell(){var o=at();o.__studio='scroll';parent.postMessage(o,'*');}var pend=0;tell();"
  + "document.addEventListener('scroll',function(ev){var t=ev.target;if(t&&t.nodeType===1&&t!==document.documentElement&&t!==document.body&&seen.indexOf(t)<0)seen.push(t);if(pend)return;pend=1;setTimeout(function(){pend=0;if(box)box.style.display='none';tell();},50);},{capture:true,passive:true});"
  + "function can(e,dx,dy){var cs=getComputedStyle(e);if(dy&&/(auto|scroll)/.test(cs.overflowY)&&(dy>0?e.scrollTop+e.clientHeight<e.scrollHeight-1:e.scrollTop>0))return true;if(dx&&/(auto|scroll)/.test(cs.overflowX)&&(dx>0?e.scrollLeft+e.clientWidth<e.scrollWidth-1:e.scrollLeft>0))return true;return false;}"
  + "window.addEventListener('message',function(ev){var m=ev.data;if(!m||typeof m!=='object')return;if(m.__studio==='clear'){if(box)box.style.display='none';return;}"
  + "if(m.__studio==='wheel'){var dx=+m.dx||0,dy=+m.dy||0,q=document.elementFromPoint((+m.x||0)*(innerWidth||1),(+m.y||0)*(innerHeight||1));while(q&&q!==document.documentElement){if(can(q,dx,dy)){if(q!==document.body&&seen.indexOf(q)<0)seen.push(q);q.scrollBy(dx,dy);setTimeout(tell,0);return;}q=q.parentElement;}scrollBy(dx,dy);setTimeout(tell,0);return;}"
  + "if(m.__studio!=='hit')return;"
  + "var W=innerWidth||1,H=innerHeight||1,e=document.elementFromPoint(m.x*W,m.y*H)||document.body;var t=(e.innerText||e.textContent||'').replace(/\\s+/g,' ').trim().slice(0,80);var r=e.getBoundingClientRect();mark(r);var o=at();"
  + "parent.postMessage({__studio:'hitres',id:m.id,tag:e.tagName.toLowerCase(),text:t,rect:{l:r.left/W,t:r.top/H,w:r.width/W,h:r.height/H},sx:o.sx,sy:o.sy,ix:o.ix,iy:o.iy},'*');});})();";
