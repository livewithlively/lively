// v2/launch-composer.ts — 홈의 시키는 칸(#1719 · #3778). 홈(views.ts renderHome)과 휴대폰 공유 창(share-sheet.ts)이 같은 칸을 쓴다.
//  views.ts 에서 떼어 낸 까닭(#6565): 공유 창은 열 때마다 빈 저장소에서 뜨는데, 이 칸이 세션 화면 · 앱 찾기와 한 파일이면 그 코드가 전부
//  딸려 온다(압축 775KB). 이 파일이 새로 들이는 것은 그대로 공유 창의 무게가 된다 — scripts/share-bundle-runtime.test.mjs 가 상한을 지킨다.
import { el, spin12, sv, toast } from '../core.js';
import { composerAttach, type ComposerAttach } from './compose-attach.js';
import { foldWide } from './native-bars.js';
import { touchOnly } from '../lib/touch-only.js';   // #6197 — 손가락 기기는 자동 커서를 두지 않는다(앱 웹뷰가 키보드를 올려 머리줄을 가린다)
import { projMatches } from '../lib/proj-match.js';
import { popIn, popOut } from '../lib/pop-motion.js';   // #5869 안 05 — 프로젝트 고르기 목록의 등장 · 퇴장
import { composerMention } from './compose-mention.js';
import { isCreatingQuickSession, openQuickSession, type SpawnOpts } from './quick-session.js';
import { nativeGlass } from '../lib/native-glass.js';
import { createRunPicker, type InitialAgent } from './run-picker.js';
import type { Proj } from './views.js';   // 모양만 — 값을 들이면 위 까닭이 무너진다

/** 새 작업 창의 «여는 곳» 후보 한 줄(#3778) — 정렬은 사이드바와 **같은 순서**여야 하므로 main.ts 가 projectOrder 로 만들어 넘긴다.
 *  ⚠ views.ts 가 side.ts 를 직접 import 하면 순환이 된다(side.ts 는 이 파일의 값들을 쓴다) — 그 고리는 마운트 시점
 *   TDZ 로 화면을 통째로 죽인 전례가 있다([[mount-time-tdz-panes-declaration-order-762]]). 그래서 **넘겨받는다**. */
export interface HomeDest { proj: Proj; done: boolean }

function homeRunControl(run: HTMLElement): { el: HTMLElement; disable(on: boolean): void } {
  //  컴퓨터 이름이 길면 그쪽만 말줄임하고 AI 이름은 늘 다 보인다(#6920 — 종전엔 한 덩어리라 AI 이름이 통째로 «…» 이 됐다).
  const where = el('span', { class: 'where', text: '실행 설정' }), which = el('span', { class: 'which' });
  const button = el('button', { class: 'v2-phone-home-run-toggle', type: 'button', 'aria-expanded': 'false', 'aria-label': '실행 설정' },
    where, which, sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: 'm6 9 6 6 6-6' }))) as HTMLButtonElement;
  const wrap = el('div', { class: 'v2-launch-ctl' }, button, run);
  const update = (): void => {
    const node = run.querySelector<HTMLSelectElement>('.v2-run-node')?.selectedOptions[0];
    const ai = run.querySelector<HTMLSelectElement>('.v2-run-prov')?.selectedOptions[0];
    const agent = run.querySelector<HTMLSelectElement>('.v2-run-agent')?.selectedOptions[0];
    const provider = ai?.value ? ai.text.split(' · ').at(-1) : '';
    const place = node?.value ? node.text.replace(/ \(공유\)$/, '').trim() : '자동';
    const person = agent?.text.replace(/^담당 · /, '').replace(/^기본 담당 · (.+)$/, '$1 · 기본');
    where.textContent = person && person !== '기본 담당' ? person + ' · ' + place : place;
    button.title = [agent?.text, place, provider].filter(Boolean).join(' · ');
    which.textContent = provider ? '· ' + provider : '';
  };
  const expand = (on: boolean): void => { button.setAttribute('aria-expanded', String(on)); };
  button.addEventListener('click', () => expand(button.getAttribute('aria-expanded') !== 'true'));
  wrap.addEventListener('focusout', (e) => { if (!wrap.contains((e as FocusEvent).relatedTarget as Node | null)) expand(false); });
  wrap.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Escape' || button.getAttribute('aria-expanded') !== 'true') return;
    expand(false); button.focus(); e.stopPropagation();
  });
  run.addEventListener('change', update);
  new MutationObserver(update).observe(run, { childList: true, subtree: true });
  update();
  return { el: wrap, disable(on) { button.disabled = on; if (on) expand(false); } };
}

/** (#6324) 탭(홈을 그린 자리)마다 지금 칸 — 다시 그릴 때 앞 칸을 destroy 한다. */
const homePickers = new WeakMap<HTMLElement, ReturnType<typeof createRunPicker>>();

/** 홈의 시키는 칸(#6565) — 홈 화면과 휴대폰 공유 시트(v2/share-sheet.ts)가 **같은 칸**을 쓴다. 두 벌로 두면 한쪽만 고쳐진다. */
export interface LaunchComposer {
  /** 「프로젝트」·「선행」 두 칸 — 시키는 칸 위에 선다. */
  destWrap: HTMLElement;
  /** 글 · 첨부 칩 · 실행 설정 · [＋] · 보내기가 든 카드. */
  card: HTMLElement;
  /** 첨부 — 공유 시트는 휴대폰이 넘겨준 파일을 여기 칩으로 얹는다. */
  att: ComposerAttach;
  /** 그린 뒤 한 번 — 글 칸 높이를 맞추고(손가락 기기가 아니면) 커서를 둔다. */
  settle(): void;
  destroy(): void;
}
export interface LaunchOpts {
  dests?: HomeDest[];
  initialAgent?: InitialAgent;
  /** 쓰다 만 지시(#2037) — 탭에 얹어 두는 초안. */
  draft?: { text: string; onChange(v: string): void };
  /** 글 칸의 첫 값 — 공유 시트가 받은 글 · 링크. 초안이 있으면 초안이 이긴다. */
  text?: string;
  /** 세션을 연다. 홈은 그 세션 화면으로 옮겨 가고(openQuickSession, 기본), 공유 시트는 만들기만 하고 창을 닫는다. */
  open?: (text: string, opts: SpawnOpts) => Promise<boolean>;
}

/** 시키는 칸을 만든다(#6565 — renderHome 에서 떼어 냄). host 는 이 칸이 들어갈 자리(탭) — 실행 설정 칸의 수명을 그 자리에 묶는다. */
export function launchComposer(host: HTMLElement, o: LaunchOpts): LaunchComposer {
  const { draft, dests } = o;
  const open = o.open || openQuickSession;
  // ⚠ 종전 placeholder 는 «프로젝트 없이 열리고, 소속은 나중에 세션에서 정해요» 였는데 **사실과 반대**였다
  //  (8/25 이후 서버가 늘 프로젝트를 만든다). 이제 어디에 열리는지는 **위 칸이 말하므로** 여기선 말하지 않는다.
  const phone = matchMedia('(max-width: 640px)').matches;
  const short = phone || foldWide();   // 펼친 화면은 목록 옆 567폭이라 긴 안내 글이 칸에서 잘렸다 — 접었을 때와 같은 짧은 글을 쓴다
  const ta = el('textarea', { class: 'v2-launch-in', rows: '2', placeholder: phone ? '무엇을 할까요?' : '무엇이든 시키세요\n@이름을 적으면 그 사람을 이 세션에 초대해요', 'aria-label': '할 일' }) as HTMLTextAreaElement;
  ta.value = draft?.text || o.text || '';   // 쓰다 만 지시를 되받는다(#2037) · 공유 시트는 받은 글(#6565)

  // ── 여는 곳(#3778) — 질문 창 **위** 두 칸: 왼쪽 「프로젝트」, 오른쪽 「선행」 ───────────────
  //  ★ 고르기와 이름짓기를 **한 컨트롤**이 받는다. 둘을 다른 자리에 두면(드롭다운 + 별도 이름칸) 반드시
  //   «어느 쪽이 이기나»가 생기고, 사람은 보내기 전에 무엇이 정해졌는지 확신할 수 없다.
  //  ★ 상태는 늘 보인다 — 고르면 칩으로 굳고, ✕ 로 비우면 «비워 둠(=종전 동작)»으로 돌아온다.
  //  ★ 오른쪽 「선행」(원준 2026-09-09) — 새로 만들 프로젝트가 뒤따르는 앞 일. 왼쪽이 **기존 프로젝트**면 잠근다
  //   (선행은 그 프로젝트의 속성이라 상세에서 바꾼다). 비워 둔 채(자동 생성)로도 고를 수 있다 — 서버가 만든 프로젝트 id 를
  //   응답에 실어 주므로 그 뒤 엣지 한 번이면 된다(quick-session.ts).
  //  ⚠ 이 선택은 **이 판(render)과 같은 수명**이다(첨부 칩과 같다 — 홈은 20초 틱에 다시 그리지 않는다).
  //   초안 글자처럼 탭에 얹지 않은 이유: 잃어버려도 **칩이 사라진 게 눈에 보인다**. 조용히 틀린 곳으로 가는
  //   경우가 없으므로, 그걸 막자고 초안 저장 규약(tabs.ts)까지 바꾸지 않는다.
  type Dest = { kind: 'none' } | { kind: 'proj'; id: number; name: string } | { kind: 'new'; name: string };
  const destRows = dests || [];
  interface DestBox { wrap: HTMLElement; get(): Dest; clear(): void; lock(hint: string | null): void }
  /** 칸 하나 — label 이 머리, allowNew 면 «이 이름으로 새로 만들기» 줄이 붙는다. onPick 은 값이 바뀔 때. */
  function destBox(o: { label: string; placeholder: string; allowNew: boolean; onPick?: () => void }): DestBox {
    let dest: Dest = { kind: 'none' };
    const input = el('input', { class: 'v2-dest-in', type: 'text', autocomplete: 'off', 'aria-label': o.label + ' — ' + o.placeholder, placeholder: o.placeholder }) as HTMLInputElement;
    const slot = el('span', { class: 'v2-dest-slot' });
    const hd = el('div', { class: 'v2-dest-hd' });
    const list = el('div', { class: 'v2-dest-list', role: 'listbox' });
    const pop = el('div', { class: 'v2-dest-pop', hidden: true }, hd, list);
    const box = el('div', { class: 'v2-dest' }, el('span', { class: 'v2-dest-lbl', text: o.label }), input, slot);
    const wrap = el('div', { class: 'v2-dest-wrap' }, box, pop);
    //  #5869 안 05 — 포인터로 연 목록만 140ms 에 닫힌다(Esc · Enter 로 고르기는 바로). 닫히는 중엔 다시 부르지 않는다.
    const close = (): void => { if (!pop.hidden && !pop.classList.contains('pop-out')) popOut(pop, () => { pop.hidden = true; }); };
    function set(next: Dest): void {
      dest = next;
      close();
      if (next.kind === 'none') {
        slot.replaceChildren();
        input.hidden = false;
        input.value = '';
      } else {
        const isNew = next.kind === 'new';
        slot.replaceChildren(el('span', { class: 'v2-dest-chip' + (isNew ? ' new' : ''),
          title: isNew ? `새 프로젝트를 "${next.name}" 이름으로 만듭니다` : (o.allowNew ? `${next.name} · #${next.id} 안에 세션을 엽니다` : `새 프로젝트가 ${next.name} · #${next.id} 을(를) 뒤따릅니다`) },
          el('span', { class: 't', glyph: isNew ? ['＋', '새 프로젝트 · ' + next.name] : [next.name] }),
          el('button', { class: 'x', type: 'button', 'aria-label': o.label + ' 지우기', title: o.label + ' 지우기', glyph: '✕',
            onclick: () => { set({ kind: 'none' }); input.focus(); } })));
        input.hidden = true;
      }
      o.onPick?.();
    }
    function paint(): void {
      const q = input.value.trim();
      const ql = q.toLowerCase();
      // 빈 칸이면 최근 것부터 **넉넉히** 싣는다 — 목록은 max-height 로 스크롤된다(종전엔 5개만 실어 스크롤할 것이
      //  없었다: 「최근 프로젝트」라 적어 놓고 다섯 번째 아래는 갈 길이 없었다, 원준 2026-09-09).
      //  찾기 규칙(번호·#번호·이름·번호 앞자리)은 lib/proj-match.ts 한 곳 — 세션의 프로젝트 바꾸기와 같은 규칙이다.
      const hits = projMatches(destRows, q, 40);
      hd.textContent = ql ? '검색 결과' : '최근 프로젝트';
      const kids: (HTMLElement | null)[] = hits.map((r) => el('button', { class: 'v2-dest-row', type: 'button', role: 'option',
        title: r.proj.name + ' · #' + r.proj.id, onclick: () => set({ kind: 'proj', id: r.proj.id, name: r.proj.name }) },
        el('span', { class: 'n', text: r.proj.name }),
        // 끝난 일에 후속 세션을 여는 경우가 실제로 있다 — 숨기지 않고 **끝났다고 말해 준 뒤** 고르게 한다.
        r.done ? el('span', { class: 'b', text: '완료' }) : null,
        el('span', { class: 'm mono', text: '#' + r.proj.id })));
      if (ql && !hits.length) kids.push(el('p', { class: 'v2-fine v2-dest-none', text: o.allowNew && !matchMedia('(max-width: 640px)').matches ? '그 이름·번호의 프로젝트가 없어요. 아래에서 새로 만들 수 있어요.' : '일치하는 프로젝트가 없어요.' }));
      // Desktop keeps explicit project creation here. Phone home only selects existing
      // projects; new projects remain available in Projects → + 프로젝트.
      if (o.allowNew && !matchMedia('(max-width: 640px)').matches) kids.push(el('button', { class: 'v2-dest-row mk', type: 'button', role: 'option',
        onclick: () => set(q ? { kind: 'new', name: q } : { kind: 'none' }) },
        el('span', { class: 'n', glyph: q ? [`「${q}」 이름으로 새 프로젝트 만들기`] : ['＋', '이름 없이 새 프로젝트로 열기'] })));
      list.replaceChildren(...kids.filter(Boolean) as HTMLElement[]);
      const was = pop.hidden || pop.classList.contains('pop-out');
      pop.hidden = false;
      if (was) popIn(pop);   // 글자를 칠 때마다 오는 paint 에는 부르지 않는다 — 닫혀 있다가 열릴 때만
    }
    input.addEventListener('focus', paint);
    input.addEventListener('input', paint);
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(); return; }
      //  ⚠ 이 칸의 Enter 는 **친 글자로 첫 줄을 고르는 것**이지 지시를 보내는 게 아니다 — 여기서 보내면
      //   방금 친 이름이 어디로 갔는지 모른 채 세션이 열린다. 보내기는 아래 질문 칸의 Enter 다.
      //  ⚠ **빈 칸의 Enter 는 아무것도 고르지 않는다.** 그때 목록에 서 있는 건 «최근»일 뿐 사람이 겨눈 것이 아니라,
      //   집어 버리면 탭으로 들어와 Enter 를 친 사람이 자기도 모르게 남의 프로젝트에 세션을 연다.
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        if (!input.value.trim()) { close(); return; }
        const first = list.querySelector('.v2-dest-row') as HTMLButtonElement | null;
        if (first) first.click();
      }
    });
    //  ⚠ 목록을 **마우스로 고를 때 포커스를 뺏기지 않게** 한다. 사파리는 버튼을 눌러도 포커스를 안 옮기므로,
    //   아래 focusout 이 relatedTarget=null 을 보고 목록을 먼저 닫아 버린다 — 그러면 클릭이 허공을 친다.
    pop.addEventListener('mousedown', (e: MouseEvent) => e.preventDefault());
    //  바깥을 누르면 닫는다 — document 리스너를 매 판마다 걸면 새는 자리라, **이 묶음 안의 포커스 이동**만 본다.
    wrap.addEventListener('focusout', (e: FocusEvent) => {
      const to = e.relatedTarget as Node | null;
      if (to && wrap.contains(to)) return;
      close();
    });
    return {
      wrap, get: () => dest, clear: () => set({ kind: 'none' }),
      lock(hint) {
        const off = hint != null;
        if (off && dest.kind !== 'none') set({ kind: 'none' });
        box.classList.toggle('off', off);
        input.disabled = off;
        input.placeholder = off ? hint : o.placeholder;
      },
    };
  }
  const destPre = destBox({ label: '선행', placeholder: short ? '선행 프로젝트' : '참고할 선행 프로젝트가 있다면 고르세요', allowNew: false });
  const destMain = destBox({ label: '프로젝트', placeholder: short ? '프로젝트' : '프로젝트를 고르거나 새 프로젝트 이름을 적으세요', allowNew: true,
    onPick: () => destPre.lock(destMain.get().kind === 'proj' ? '프로젝트 상세에서 바꿔요' : null) });
  const destWrap = el('div', { class: 'v2-dest-grid' }, destMain.wrap, destPre.wrap);
  const dest = (): Dest => destMain.get();
  //  버튼은 글자와 스피너를 처음부터 함께 갖는다(Emil 안 13) — 보내는 동안 글자를 갈아 끼우면 폭이 바뀌어 옆 단추가 밀린다.
  const send = el('button', { class: 'btn btn-primary v2-launch-send', type: 'button', title: 'Enter 로도 보낼 수 있어요', 'aria-label': '보내기' },
    el('span', { class: 'v2-send-t', text: '시키기' }),
    sv('svg', { class: 'v2-phone-home-pulse', viewBox: '17.2 17.2 65.6 65.6', 'aria-hidden': 'true' },
      sv('circle', { class: 'outer', cx: 50, cy: 50, r: 32.8 }),
      sv('circle', { class: 'inner', cx: 50, cy: 50, r: 25.07 }),
      sv('circle', { cx: 50, cy: 50, r: 13.5 })), spin12()) as HTMLButtonElement;
  // [시키기] 왼쪽 네 칸 — 실행 컴퓨터·제공자(어느 회사 모델)·모델·추론강도(#1758·#3778). 기본은 내가 지난번에 고른 값이고,
  //  여기서 바꾸면 그게 다음 기본이 된다(v2/run-picker.ts — '새 AI 세션' 폼과 같은 기억을 쓴다).
  //  (#6324) 홈을 다시 그리면 앞 칸은 버려진다 — 다시 보임을 지켜보던 것을 놓는다(탭마다 칸 하나).
  homePickers.get(host)?.destroy();
  const runPicker = createRunPicker({ chooseAgent: true, prompt: () => ta.value, initialAgent: o.initialAgent });
  homePickers.set(host, runPicker);
  const runControl = homeRunControl(runPicker.el);
  // 첨부(#1870) — 프로젝트 칸의 새 세션 자리와 **같은 모듈**(v2/compose-attach.ts). 홈은 프로젝트가 없으므로
  //  내 개인 폴더 uploads/ 로 올라가고, 절대경로가 첫 지시 꼬리에 실린다. 홈 화면은 20초 틱에 다시 그리지
  //  않으므로(main.ts — inbox 만 덧칠) 칩·입력 글자와 같은 수명으로 산다.
  //  #3778 — 프로젝트를 골랐으면 첨부도 **그 프로젝트 자료함**으로 간다(개인 uploads/ 가 아니라).
  //   함수를 받는 인자라 고르는 즉시 따라온다 — 이 칸을 다시 그리지 않아도 된다.
  const att = composerAttach({ projectId: () => { const d = dest(); return d.kind === 'proj' ? d.id : 0; } });
  // 초대(#3778) — @이름 으로 고른 사람. 칩은 첨부 칩과 같은 줄에 서고, 목록은 카드 안에 떠서 뜬다(v2/compose-mention.ts).
  const mention = composerMention();
  // 아랫줄은 두 덩어리다(원준 2026-08-25) — 왼쪽 = **무엇으로 열까**(셀렉트 넷, 한 줄 고정), 오른쪽 = **행동**([＋]·[시키기]).
  //  종전엔 [＋]가 줄의 맨 왼쪽 끝, [시키기]가 맨 오른쪽 끝에 떨어져 있었고 그 사이 셀렉트가 두 줄로 접히면
  //  [＋]만 아랫줄에 홀로 남아 어느 쪽에도 속하지 않는 단추로 보였다. 파일도 보내기도 '지금 이 지시에 하는 일'이라
  //  한 덩어리로 묶는다.
  const card = el('div', { class: 'v2-launch' }, att.chips, ta, mention.chips, mention.menu,
    el('div', { class: 'v2-launch-row' },
      //  폰은 [＋] 가 줄 맨 앞에 선다(#6920) — 붙이는 일은 왼쪽, 보내는 일은 오른쪽 끝.
      phone ? att.btn : null, runControl.el,
      el('div', { class: 'v2-launch-act' }, runPicker.gear, phone ? null : att.btn, send)), att.fileIn);
  if (phone) nativeGlass([...(destWrap as HTMLElement).querySelectorAll<HTMLElement>('.v2-dest'), card]);   // 아이폰 앱에서는 애플의 유리판이 바탕이 된다(#6920)
  att.wirePaste(ta);
  mention.wire(ta);
  att.wireDrop(card, card);

  const grow = (): void => { ta.style.height = 'auto'; ta.style.height = Math.min(220, ta.scrollHeight) + 'px'; };
  /** 보내는 중 켜고 끄기(Emil 안 13). viaKey — Enter 로 보냈나. 그때는 버튼 상태를 전환 없이 바꾼다(.kbd). */
  const sending = (on: boolean, viaKey = false): void => {
    card.classList.toggle('sending', on); card.classList.toggle('kbd', on && viaKey);
    send.disabled = on; runPicker.disable(on); runControl.disable(on);
    // 보낸 뒤 비울 선택만 잠근다. 카드 전체를 잠그면 화면 읽기 도구가 전송 상태도 읽지 못한다.
    destWrap.inert = on;
    att.btn.inert = att.chips.inert = on;
    mention.chips.inert = mention.menu.inert = on;
    //  ⚠ 글 칸은 disabled 가 아니라 readOnly — 꺼진 칸은 opacity .55(40-v2.css .v2-launch-in:disabled)라 방금 쓴 글이 흐려진다.
    ta.readOnly = on;
    if (on) { send.setAttribute('aria-busy', 'true'); send.setAttribute('aria-label', '세션을 여는 중'); }
    else { send.removeAttribute('aria-busy'); send.setAttribute('aria-label', '보내기'); }
  };
  const submit = async (viaKey = false): Promise<void> => {
    const text = ta.value.trim();
    // Enter 는 버튼이 잠겨도 들어온다. 실행 위치를 확인하는 동안에도 같은 지시는 한 번만 보낸다.
    if (!text || send.disabled || isCreatingQuickSession()) return;
    // 올리는 중 전송 금지 — 막지 않으면 아직 안 올라간 파일이 지시에서 조용히 빠진다.
    if (att.busy()) { toast('파일을 올리고 있습니다. 다 올라가면 보내 주세요.'); return; }
    sending(true, viaKey);
    let ok = false;
    try {
      // 초안이 남아 있으면 라우터가 '쓰던 홈'으로 보고 세션을 새 탭에 연다(main.ts onHash).
      draft?.onChange('');
      const d = dest(); const pre = destPre.get();
      // 실행 위치를 다시 확인한다. 로그인을 취소하면 전송하지 않고 초안을 복원한다.
      const run = await runPicker.resolve();
      if (!run) return;
      ok = await open(text + mention.tail() + att.tail(), {
        run,
        projectId: d.kind === 'proj' ? d.id : null,
        projectName: d.kind === 'new' ? d.name : '',
        invites: mention.invites(),
        predecessorId: pre.kind === 'proj' ? pre.id : null,
      });
    } catch (e) {
      toast('세션을 열지 못했습니다. ' + (e instanceof Error ? e.message : String(e)), true);
    } finally {
      sending(false);
      if (!ok) {
        draft?.onChange(ta.value);
        if (!host.hidden && card.isConnected) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      } else {
        // #6478 — 응답 전에 탭을 옮기면 원래 홈은 그대로 남는다. 보낸 지시와 그 지시의 선택만 비운다.
        runPicker.resetAgent();
        ta.value = '';
        att.clear(); mention.clear();
        destMain.clear(); destPre.clear();
        ta.style.height = 'auto';   // 숨은 탭에서 scrollHeight 를 재면 0 이다.
      }
    }
  };
  send.onclick = () => { void submit(false); };
  //  ⚠ 값만 밖으로 넘긴다 — 이 칸을 다시 그리지 않는다(한글 조합이 흩어진다, [[ime-safe-search-input-no-full-rerender]]).
  ta.addEventListener('input', () => { grow(); draft?.onChange(ta.value); });
  ta.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void submit(true); }
  });

  return {
    destWrap, card, att,
    destroy() { runPicker.destroy(); if (homePickers.get(host) === runPicker) homePickers.delete(host); },
    settle() {
      grow();
      if (!touchOnly()) ta.focus();
      // 쓰다 만 글을 되받았으면 커서는 그 끝에 — 이어서 치면 된다.
      if (ta.value) { try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) { /* noop */ } }
    },
  };
}
