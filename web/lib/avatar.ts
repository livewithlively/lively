// lib/avatar.ts — 사람·엔티티 아바타 단일 소스(#1313 R29b). core.ts 에서 **verbatim 이동**(로직 변경 0).
//  ⚠ _peopleAvatars/_peopleLoadP 는 **모듈 전역 캐시**다 — 이 맵을 읽고 쓰는 loadPeopleAvatars·setPersonAvatar·
//   paintFace·personFace 는 반드시 여기 동거한다(가르면 화면마다 다른 사본을 보게 된다).
//  ⚠ R30 이 지적한 중복(web/projects/files.ts 의 동명 initials/avatarColor)은 **바이트 동일**임을 확인하고
//   여기로 일원화했다 — files.ts 는 이 모듈에서 받아 그대로 재수출한다(projects.ts 의 import 문 무변경).
//  소비 파일은 종전대로 './core.js' 에서 받는다(core 의 배럴 재수출).
import { el } from './dom.js';
import { api } from './net.js';

// ── 아바타(프로필 원형) — 셀프 업로드 이미지가 있으면 그걸, 없으면 이름 이니셜+결정적 색상. ──
//  구 projects 계열의 동명 헬퍼(web/projects/files.ts)와 **바이트 동일한 사본**이었다 → R29b 에서 이 한 벌로
//  일원화(같은 seed→같은 색/이니셜이라는 불변식을 사본 동기화가 아니라 단일 정의로 보장).
//  projects.ts 가 admin.js 를 import 하므로 여기(lib, 무순환 leaf 계열)에 둬 main/admin 이 순환 없이 공유.
function initials(name) {
  const s = String(name || '').trim();
  if (!s) return '?';
  if (/[가-힣]/.test(s[0])) return s.slice(0, 1);
  const parts = s.split(/\s+/);
  if (parts.length >= 2 && parts[1][0]) return (parts[0][0] + parts[1][0]).toUpperCase();
  return s.slice(0, 2).toUpperCase();
}
function avatarHue(seed: string): number {
  const text = String(seed || '');
  let hue = 0;
  for (let i = 0; i < text.length; i++) hue = (hue * 31 + text.charCodeAt(i)) % 360;
  return hue;
}
function avatarColor(seed: string): string {
  return 'hsl(' + avatarHue(seed) + ', 50%, 60%)';
}
//  얼굴 색은 그 사람의 것이다 — 폭 · 기기와 무관하게 같다(#6761). 폰의 민트 강조색(50-mobile.css)은 조작부에만 쓴다.
//   종전엔 폰에서 파란 계열 얼굴을 민트로 바꿔 칠해, 같은 사람이 컴퓨터와 휴대폰에서 다른 색으로 보였다.
function paintAvatarColor(wrap: HTMLElement, seed: string, custom: unknown): void {
  wrap.style.background = typeof custom === 'string' && /^#[0-9a-fA-F]{6}$/.test(custom) ? custom : avatarColor(seed);
}
// 원형 아바타 element. avatar(data URL)면 <img>, 없으면 색상+글자. cls 로 크기 변형(topbar-ava 등).
//  opts.char/opts.color — 프로필 설정의 커스텀 글자·배경색(이미지 없을 때만). 없으면 이름 이니셜 + id 해시색 폴백.
function profileAvatar(avatar, name, seed, cls?, opts?) {
  const wrap = el('span', { class: 'pava' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true' });
  if (avatar) { wrap.append(el('img', { src: avatar, alt: '' })); }
  else {
    const o = opts || {};
    const ch = o.char != null ? String(o.char).trim() : '';
    paintAvatarColor(wrap, seed || name, o.color);
    wrap.textContent = ch || initials(name);
  }
  return wrap;
}

// ── 사람 아바타 단일 소스(#473 후속) — id→멤버(글자·색·이미지) 맵. 칩·얼굴·작성자 등 모든 '사람' 아바타가 여기서 커스텀 반영. ──
//  기존엔 곳곳이 avatarColor(id)+initials(name) 를 인라인 복제해 커스텀이 안 먹었다 → personFace 한 경로로 통일.
const _peopleAvatars: Record<string, any> = {};
let _peopleLoadP: Promise<any> | null = null;
function loadPeopleAvatars() {
  if (_peopleLoadP) return _peopleLoadP;
  //  이름 맵이라 에이전트 구성원도 함께 받는다(#5827 — 작성자 · 실행 주인이 에이전트일 때 id 대신 이름).
  _peopleLoadP = api('/api/ui/dash/members?agents=1')
    .then((d) => { for (const m of (d && d.members) || []) if (m && m.id) _peopleAvatars[String(m.id)] = m; return _peopleAvatars; })
    .catch(() => _peopleAvatars);
  return _peopleLoadP;
}
// 프로필 저장 등으로 한 사람 아바타가 바뀌면 즉시 맵 갱신(다음 렌더부터 반영).
function setPersonAvatar(id, m) { if (id) _peopleAvatars[String(id)] = Object.assign({}, _peopleAvatars[String(id)], m || {}); }
/** 명부가 아는 얼굴 필드(사진 · 글자 · 색) — 명부에 없으면 null. 내 프로필을 다른 기기에서 바꿨을 때 state.me 를 맞추는 데 쓴다(#6761). */
function personAvatarFields(id: string): { avatar: string | null; avatar_char: string | null; avatar_color: string | null } | null {
  const m = _peopleAvatars[String(id)];
  return m ? { avatar: m.avatar ?? null, avatar_char: m.avatar_char ?? null, avatar_color: m.avatar_color ?? null } : null;
}
function paintFace(wrap, id, name) {
  const m = _peopleAvatars[String(id)] || {};
  const nm = m.display_name || name || id || '';
  wrap.title = nm;
  // 얼굴 내용(텍스트·이미지)만 교체하고 뱃지 등 다른 자식(요소)은 보존 — self-heal 재칠 시 뱃지 안 지워지게.
  Array.from(wrap.childNodes).forEach((n: any) => { if (n.nodeType === 3 || (n.nodeType === 1 && n.tagName === 'IMG')) wrap.removeChild(n); });
  if (m.avatar) { wrap.style.background = ''; wrap.insertBefore(el('img', { src: m.avatar, alt: '' }), wrap.firstChild); }
  else {
    const ch = m.avatar_char != null ? String(m.avatar_char).trim() : '';
    paintAvatarColor(wrap, id || nm, m.avatar_color);
    wrap.insertBefore(document.createTextNode(ch || initials(nm)), wrap.firstChild);
  }
}
// 사람 아바타 얼굴 — 호출부의 기존 클래스(pjv-ava·project-face·cmt-ava 등)를 유지하되 글자·색·이미지는 맵에서. 맵 미로드면 로드 후 self-heal.
function personFace(id, cls, name?) {
  //  data-pid · data-pname — 얼굴이 바뀌었다는 알림(#5918)이 오면 떠 있는 얼굴을 찾아 다시 칠한다(refreshPeopleAvatars).
  const wrap = el('span', { class: (cls || 'pava') + ' pv-face', 'data-pid': String(id ?? ''), ...(name ? { 'data-pname': String(name) } : {}) });
  paintFace(wrap, id, name);
  if (!_peopleAvatars[String(id)]) loadPeopleAvatars().then(() => paintFace(wrap, id, name));
  return wrap;
}
// ── #5918 얼굴 명부의 실시간 갱신 · 앱에 주는 얼굴 ──
//  누군가 프로필(이름 · 사진 · 글자 · 색)을 고치면 서버가 모두에게 «people» 사건을 민다(src/org/people-notify.ts → web/v2/live-sync.ts).
//  그때 명부를 다시 읽고, 떠 있는 얼굴(personFace 가 그린 [data-pid])을 다시 칠하고, 듣는 쪽(앱 화면 다리 app-ui.ts)에 알린다.
type PeopleListener = () => void;
const _peopleListeners = new Set<PeopleListener>();
/** 얼굴 명부가 새로 읽혔을 때 부를 함수를 건다. 돌려주는 함수로 끊는다. */
function onPeopleChanged(fn: PeopleListener): () => void {
  _peopleListeners.add(fn);
  return () => { _peopleListeners.delete(fn); };
}
/** 명부를 서버에서 다시 읽는다(캐시를 버린다) — 실패하면 옛 명부를 그대로 둔다. 다 읽으면 떠 있는 얼굴을 다시 칠하고 듣는 쪽을 부른다. */
function refreshPeopleAvatars(): Promise<Record<string, any>> {
  _peopleLoadP = api('/api/ui/dash/members?agents=1')
    .then((d) => {
      const list = (d && d.members) || [];
      //  빠진 사람(제거 · 비활성)은 명부에서 지운다 — 옛 사람을 계속 부르지 않게. 다 읽은 뒤에만 바꾼다(실패는 아래 catch).
      for (const k of Object.keys(_peopleAvatars)) delete _peopleAvatars[k];
      for (const m of list) if (m && m.id) _peopleAvatars[String(m.id)] = m;
      return _peopleAvatars;
    })
    .catch(() => _peopleAvatars);
  return _peopleLoadP.then((map) => {
    if (typeof document !== 'undefined' && document.querySelectorAll) {
      document.querySelectorAll('[data-pid]').forEach((n: any) => {
        const id = n.getAttribute('data-pid');
        if (id) paintFace(n, id, n.getAttribute('data-pname') || undefined);
      });
    }
    for (const fn of [..._peopleListeners]) { try { fn(); } catch { /* 한 곳의 오류가 다른 곳을 막지 않는다 */ } }
    return map;
  });
}
/** 앱에 주는 얼굴 — 워크스페이스가 그리는 것과 같은 값(사진 · 또는 글자 + 색). 서버의 같은 규칙: src/org/face.ts faceOf. */
interface Face { id: string; name: string; image: string | null; char: string; color: string; kind?: 'agent'; /** 에이전트만 — 멈췄거나 물러났으면 false */ active?: boolean }
function faceFor(id: string, fallbackName?: string): Face {
  const m = _peopleAvatars[String(id)] || {};
  const name = String(m.display_name || fallbackName || id || '');
  const ch = m.avatar_char != null ? String(m.avatar_char).trim() : '';
  const color = (m.avatar_color && /^#[0-9a-fA-F]{6}$/.test(m.avatar_color)) ? m.avatar_color : avatarColor(id || name);
  return { id: String(id), name, image: m.avatar ? String(m.avatar) : null, char: ch || initials(name), color, ...(m.kind === 'agent' ? { kind: 'agent' as const, active: m.active !== false } : {}) };
}
/** 워크스페이스의 얼굴 명부 전체(사람 · 에이전트) — 아직 안 읽었으면 읽고 준다. */
function peopleFaces(): Promise<Face[]> {
  return loadPeopleAvatars().then(() => Object.keys(_peopleAvatars).map((id) => faceFor(id)));
}

// 명부의 표시 이름(#4135 허브) — 프로젝트 구성원 목록이 비어 있을 때 세션 주인·담당자·기록 작성자를 id 대신 이름으로 부르기 위해.
//  맵이 아직 안 왔으면 ''(호출자가 id 로 대신 쓰고, loadPeopleAvatars 뒤 다시 그린다).
function personDisplayName(id: string): string {
  const m = _peopleAvatars[String(id)];
  return m && m.display_name ? String(m.display_name) : '';
}

export {
  avatarColor,
  faceFor,
  initials,
  loadPeopleAvatars,
  onPeopleChanged,
  peopleFaces,
  personAvatarFields,
  refreshPeopleAvatars,
  personDisplayName,
  personFace,
  profileAvatar,
  setPersonAvatar,
};
