// me-ai.ts — [내 설정 ▸ 내 AI 계정] 패널: 연결된 AI 계정(무엇으로·누구 계정으로)
//  (#1313 R38, admin.ts 에서 verbatim 분리).
//  AI 개인화(org_member.body_md) 편집 폼도 여기 있었는데, 좌하단 내 프로필 창의 [AI 개인화] 탭으로
//   옮겨 갔다(#1843 이 그 창을 만들고 #1898 이 이쪽 사본을 걷었다) — 같은 레코드를 고치는 폼이 두 화면에
//   있으면 어느 쪽이 정본인지 아무도 모른다. 직렬화 규약(PROF_* · profChips · parseMyProfile)은 그대로
//   me-profile.ts 소유이고, 이제 그 창(v2/me-modal.ts)만 쓴다.
import { api, busy, cardHead, el, errorNote, relTime, state, toast, uiText, withTip } from './core.js';
import { confirmDialog } from './ui-primitives.js';
import { dialog } from './settings-ui.js';
import { aiLogoutConfirm, showAiLogout } from './lib/ai-account-view.js';   // #5999 [로그아웃] 을 세울지 · 확인 창의 글(순수)
import { sectionHead } from './admin-widgets.js';
//  헤드리스 토큰을 다시 넣는 폼 — 자격 금고 소유 그대로 부른다(여기서 폼을 다시 만들지 않는다).
import { svcTokenForm } from './admin-credentials.js';
import { AI_LOGO, AI_BRAND, AI_ORDER } from './lib/ai-logos.js';
import { qmark } from './lib/qmark.js';
//  ★ #2477 — «화면에서 끝나는 로그인» 의 프로토콜은 한 벌이다(처음 설정과 공유). 여기선 그리기만 한다.
import { isInlineCardHarness, startInlineAiLogin, HEADLESS_INLINE, type InlineLoginHandle } from './lib/ai-login-inline.js';
//  (#4970) 행 아래 펼쳐지는 로그인 칸은 한 벌이다 — 처음 설정 «AI 연결» 과 같은 부품을 쓴다.
import { aiLoginPanel, aiLoginCodeRow, confirmSharedLogin } from './ai-login-panel.js';
//  #5081 — 내 계정이 앱 AI 공용 시트로 지정됐을 때만 보이는 동의 칸(지정이 없으면 아무것도 안 그린다).
import { myServiceSeatNotice } from './lib/ai-service-seat.js';

// ── [내 설정 ▸ 내 AI 계정] 박스 — 내 AI 계정(#1085). ──
//  '내 AI 에게 무엇을 알려줄까'(개인 규칙, 내 프로필 창)와 달리 이 박스는 '내 AI 가 **무엇으로, 누구 계정으로** 도는가'다.
//  · 무엇으로 — 하네스(Claude Code · Codex). 지금 내 세션이 실제로 어느 것으로 떠 있는지 개수로 보여준다.
//  · 누구 계정으로 — 서버가 보는 자격증명 존재 여부(scope=isolated/profile/shared, /api/ui/me/ai-accounts).
//  ★ 로그인은 **이 자리에서** 끝난다(#2477). 종전엔 새 탭(데스크톱 앱에서는 새 창)으로 세션을 열었는데,
//   그러면 사람은 «어디로 돌아오지» 를 만나고 맥락이 끊긴다. 이제:
//    · codex·claude·grok — 서버가 로그인 명령을 대신 돌리고 **주소·코드만** 이 행 아래 펼쳐 보여 준다.
//    · agy·그 밖        — 주소·코드로 안 끝나므로 **터미널을 이 행 아래 액자로** 띄운다(?embed=1, #1744).
//   그 통로의 정본은 lib/ai-login-inline.ts 이고, 칸(주소·코드 카드 · 터미널 액자 · «터미널에서 직접 로그인»)은 ai-login-panel.ts 한 벌을
//   처음 설정(v2/onboarding-ai.ts «AI 연결»)과 함께 쓴다 — 화면 하나에서만 되는 것은 «된다» 가 아니고, 두 벌로 두면 실측으로 얻은 처방이 갈린다.
//  ⚠ codex 는 하네스 세션을 열어선 안 된다(#1516) — 그 사연과 «터미널에서 직접 로그인» 의 규칙은 ai-login-panel.ts 머리말에 있다.
//   device-auth 인 이유: 웹터미널은 원격이라 기본 플로우의 `http://localhost:1455`(서버의 localhost)에
//   사용자 브라우저가 닿지 못한다. device-auth 는 주소+일회용 코드라 어느 브라우저에서든 된다(실측).
function aiAccountParts(a, mySessions, reload, opts: { grid?: boolean; onLogout?: () => void; onFlow?: AiFlowHook | null } = {}) {
  const mine = (mySessions || []).filter((s) => s.harness === a.key);
  const live = mine.filter((s) => s.agentState && s.agentState !== 'exited' && s.agentState !== 'offline');
  // 공유 계정 = 이 서버의 호스트 홈 자격을 전 구성원이 함께 쓰는 상태. 로그아웃하면 남의 세션까지 끊기므로 잠근다.
  const shared = a.scope === 'shared';
  // 상태는 3-상태다(true/false/null). **배지는 짧게, 사연은 툴팁으로** — 제약 설명(공용 계정·맥 키체인)을
  //  본문에 풀어 쓰면 두세 줄짜리 회색 문단이 되어 정작 '연결됐나?'가 안 읽힌다(사용자 지적).
  // ⚠ '연결됨'은 **자격이 저장돼 있다**는 뜻이지 '지금 쓸 수 있다'가 아니다(#1516). 만료·무효 토큰은 서버가
  //  알아낼 방법이 없다 — 파일 존재는 물론 `codex login status`·`codex doctor` 도 만료된 토큰을 정상으로
  //  보고한다(실측). 그래서 툴팁으로 그 한계를 말하고, 아래에서 **연결됨이어도 [다시 로그인]을 열어 둔다**.
  const st = a.loggedIn === true
    ? { text: '연결됨', cls: 'pill pill-ok', tip: (shared ? '이 서버 공용 계정으로 연결되어 있습니다' : '내 계정으로 연결되어 있습니다') + '(' + a.where + '). 로그인 정보가 저장되어 있다는 뜻이며, 만료 여부는 서버가 확인할 수 없습니다. AI 세션에서 로그인 오류가 나면 [다시 로그인]을 누르세요.' }
    : a.loggedIn === false
      ? { text: '연결 안 됨', cls: 'pill', tip: '로그인하지 않았습니다. [로그인]을 누르면 로그인 화면이 이 자리에 열리고, 그곳에서 로그인하면 연결됩니다.' }
      //  ★ #2477 — «모름» 에도 두 종류가 있다. probe 하네스(agy)는 **아직 안 물어본 것**이지 못 잰 것이 아니다.
      //   그 둘을 같은 문장으로 말하면 사람이 «이 서버가 고장났나» 로 읽는다.
      : a.how === 'probe'
        ? { text: '확인 필요', cls: 'pill', tip: a.label + '는 로그인 정보가 파일로 남지 않아, 프로그램에 직접 물어봐야 로그인 여부를 알 수 있습니다. [확인]을 누르면 지금 확인합니다(몇 초 걸립니다).' }
        : { text: '확인 불가', cls: 'pill', tip: '이 서버에서 로그인 상태를 확인할 수 없습니다. 로그인 정보가 서버 키체인에 있거나 접근 권한이 없는 경우입니다. AI 세션이 정상적으로 실행되면 연결된 상태입니다.' };
  const badge = withTip(el('span', { class: st.cls, text: st.text }), st.tip);
  //  ── 이 행 아래 펼쳐지는 로그인 자리(#2477) — 부품은 ai-login-panel.ts 한 벌(#4970 처음 설정 «AI 연결» 과 같은 것). ──
  const login = aiLoginPanel(a, reload);
  const { panel } = login;
  const run = (restart?: boolean) => login.run(restart);

  const openLogin = async (ev) => {
    //  (#5999) 가져오기의 로그인 흐름으로 보낸다 — 로그인과 (필요하면) 자료 정리 승인을 한 자리에서 이어 받는다.
    if (opts.onFlow && isLoginFlowAi(a.key)) { opts.onFlow({ ai: a.key, ...(a.loggedIn === true ? { why: 'again' as const } : {}) }); return; }
    // 공용 계정에서의 로그인은 **남의 것까지 바꾼다** — 먼저 묻는다(물음은 ai-login-panel 한 벌).
    if (!confirmSharedLogin(a)) return;
    const btn = ev.currentTarget; btn.disabled = true;
    //  ⚠ 사람이 [로그인]/[다시 로그인] 을 **명시적으로** 눌렀다 = «지금 새로 하고 싶다» 다.
    //   restart 없이 부르면 서버가 «이미 돌고 있다» 며 지난 시도의 **만료된 코드**를 그대로 보여 준다(#2232 실측).
    run(true);
    btn.disabled = false;
  };
  //  (#5999 · 2026-12-14) 확인은 화면의 확인 창으로 — 무엇이 멈추고 무엇이 남는지를 말한다(lib aiLogoutConfirm). 끝나면 칸을 다시 그린다(reload).
  //   ⚠ 단추는 확인 창을 기다리기 **전에** 잡아 둔다 — 기다린 뒤에는 ev.currentTarget 이 비어 있다.
  const logout = async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    if (!await confirmDialog({ ...aiLogoutConfirm(a, live.length), danger: true })) return;
    btn.disabled = true;
    try { await api('/api/ui/me/ai-accounts/logout', { method: 'POST', body: JSON.stringify({ harness: a.key }) }); toast(a.label + ' 로그아웃됨'); }
    catch (e: any) { toast('로그아웃하지 못했습니다 — ' + ((e && e.message) || e), true); }
    void reload();
    //  이 표를 품은 화면(가져오기)이 제 AI 칸도 다시 읽게 — 표만 다시 그리면 그 화면의 «연결됨» 이 그대로 남는다.
    try { opts.onLogout?.(); } catch (_) { /* 비치명 */ }
  };
  // 부제는 **한 줄**만 — 지금 이 AI 로 도는 내 세션이 몇 개인지(이 화면에서 사람이 실제로 궁금해하는 것).
  //  공유 계정 같은 단서는 짧은 꼬리표로만 붙이고 사연은 툴팁에 둔다.
  const sub = live.length ? `내 세션 ${live.length}개가 이 AI로 실행 중` : '이 AI로 실행 중인 내 세션 없음';
  const sharedTag = shared ? withTip(el('span', { class: 'pill', text: '서버 공용' }),
    '이 AI 계정은 이 서버의 모든 구성원이 함께 사용합니다. 로그아웃하면 다른 구성원의 AI 세션도 끊기므로 로그아웃을 막아 두었습니다.') : null;
  //  표(새 창)에 쓰는 짧은 꼬리말 — 누구 계정인지(내 계정 / 서버 공용)만. 실행 중 세션 개수는 클래식 행에만 남긴다.
  const meta = a.loggedIn === true ? (shared ? '' : '내 계정') : '';
  const acts = el('div', { class: 'aiacct-act' },
      // 로그인 버튼은 **언제나 연다**(#1516). 종전엔 '연결 확정'이면 감췄는데, 판정이 자격 **파일 존재**만
      //  보므로 만료된 자격도 '연결됨'이 된다 → 세션이 인증 오류로 죽는 바로 그 상황에서 화면에 로그인
      //  진입점이 하나도 없었다(상민님 신고: "비개발자가 어떻게 로그인을 하라는건지도 알기 어렵다").
      //  다시 로그인은 어떤 상태에서도 해가 없다 — 강조만 낮춘다(연결됨이면 ghost).
      //  ★ probe 하네스(agy)는 «지금 재 보기» 를 준다 — 목록 조회에 4.3초짜리 프로브를 넣지 않는 대신,
      //   사람이 궁금할 때 그 행만 묻는다(서버 교리와 같은 자리: 뜨거운 경로에 프로브를 올리지 않는다).
      a.how === 'probe' ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '확인',
        onclick: async (ev) => {
          const b2 = ev.currentTarget as HTMLButtonElement; b2.disabled = true; const was = b2.textContent; b2.textContent = '확인 중…';
          try {
            const r: any = await api('/api/ui/me/ai-accounts/check', { method: 'POST', body: JSON.stringify({ harness: a.key }) });
            //  ⚠ null 은 통과가 아니다 — «모름» 을 «연결됨» 으로 접지 않는다(이 화면의 교리).
            toast(r && r.loggedIn === true ? a.label + ' 에 연결돼 있습니다.'
              : r && r.loggedIn === false ? a.label + ' 에 아직 로그인하지 않았습니다.'
              : a.label + ' 로그인 여부를 확인하지 못했습니다(그 자리에서 CLI 를 못 불렀습니다).');
          } catch (e: any) { toast('확인하지 못했습니다 — ' + ((e && e.message) || e), true); }
          b2.disabled = false; b2.textContent = was;
        } }) : null,
      el('button', { type: 'button', class: a.loggedIn === true ? 'btn btn-ghost btn-sm' : 'btn btn-primary btn-sm',
        //  표(새 창)에서 주소·코드로 안 끝나는 AI(agy)는 이 자리에 로그인 터미널이 열린다 — 그래서 «AI 세션에서 로그인».
        text: a.loggedIn === true ? '다시 로그인' : (opts.grid && !isInlineCardHarness(a.key) ? 'AI 세션에서 로그인' : '로그인'), onclick: openLogin }),
      //  로그인돼 있지 않은 칸 · 서버 공용 계정에는 세우지 않는다(lib showAiLogout).
      showAiLogout(a) ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '로그아웃', onclick: logout }) : null);
  //  ⚠ panel 은 **부른 쪽이 화면에 붙인다.** 안 붙이면 `panel.hidden=false` 가 아무 데도 안 보이고,
  //   `alive: () => document.body.contains(panel)` 이 늘 false 라 폴링도 즉시 죽는다 — 눌러도
  //   **아무 일도 안 일어난다**(오류도 없다). 실측(2026-09-01, 상민님 신고)으로 밟았다.
  return { badge, sharedTag, sub, meta, acts, panel };
}
function aiAccountRow(a, mySessions, reload) {
  const p = aiAccountParts(a, mySessions, reload);
  return el('div', { class: 'aiacct' },
    el('div', { class: 'aiacct-txt' },
      el('div', { class: 'aiacct-head' },
        el('span', { class: 'aiacct-name', text: a.label }), p.badge, p.sharedTag),
      el('div', { class: 'aiacct-sub', text: p.sub })),
    p.acts,
    p.panel);
}
// ── 사람 없이 도는 작업(#4012 T12 · #4051) ─────────────────────────────────────────────
//  **무엇이 다른가:** 위 계정 행들은 «내가 앉아서 쓰는 세션» 이 무엇으로 도는지다. 이 칸은 «사람이 안 보는 동안 도는
//   것»(증류 · 분류 · 관리)이 무엇으로 도는지다. 그 실행은 중앙 샌드박스 판에서 **따로 연결한 자격**
//   (member_secret claude_setup_token · codex_auth_json)으로만 돈다 — 위의 대화형 로그인을 빌리지 않는다.
//  **왜 여기 있나:** 종전엔 그 자격을 넣는 길이 «터미널에서 setup-token → 숨은 화면에 붙여넣기» 뿐이었고, 자격이 없으면
//   증류가 조용히 `no_credential` 로 끝났다(잡 겉상태는 초록). 이제 [연결]이 대화형 로그인과 같은 «주소 열기 → 코드
//   넣기» 로 끝나고, 멈췄으면 이 행이 사유를 말한다(#1675 의 «인증 실패» 줄은 이 행의 «멈춤» 상태로 흡수했다 —
//   그 줄은 토큰을 이미 등록한 사람에게만 떴다. **아예 없는 사람**이 정작 막혀 있었다).
//  ⚠ 행 아래 펼쳐지는 카드는 지우는 경로가 없다(위 aiAccountRow 와 같은 교리 — 받은 주소·치던 코드를 지키려고).
const HEADLESS_HINT: Record<string, string> = {
  claude: '주소를 열어 Claude 계정으로 로그인하고 Authorize 를 누르세요. 브라우저에 나온 코드를 아래에 붙여넣으면 끝납니다.',
  codex: '주소를 열고 아래 코드를 입력한 뒤 ChatGPT 계정으로 로그인하세요. 로그인하면 이 화면에 연결 상태가 자동으로 표시됩니다.',
};

/** 연결 끊기 확인 문구가 알아야 하는 둘레 — 이 사람이 워크스페이스 실행 멤버인가, 끊은 뒤에도 남는 자동 작업 AI 는 무엇인가. */
interface HeadlessCtx { runnerIsMe: boolean; others: string[] }
function headlessCtxOf(st: any, h: any): HeadlessCtx {
  const rows = ((st?.harnesses || []) as any[]);
  return {
    runnerIsMe: !!st?.runner?.is_me,
    others: rows.filter((r) => r && r.key !== h.key && r.connected).map((r) => AI_BRAND[r.key] || r.label || r.key),
  };
}
/**
 * (#5147) [연결 끊기] 앞에서 묻는 말 — **끊으면 무엇이 달라지는지**를 그 사람 처지대로 말한다.
 *  자동 작업은 자격이 있는 AI 중 Claude 를 먼저 고르고, 하나도 없으면 멈춘다(resolveSandboxHarness).
 *  그래서 «내가 실행 멤버인데 남는 AI 가 없다» 가 유일하게 워크스페이스 전체를 세우는 경우다 — 그때만 크게 경고한다.
 */
export function headlessDisconnectPrompt(name: string, ctx: HeadlessCtx): string {
  const head = `수집·증류에 쓰는 ${name} 연결을 끊을까요?\n\n저장해 둔 ${name} 로그인 정보를 지웁니다. 다시 연결하면 복구됩니다. AI 세션 로그인은 그대로입니다.`;
  if (ctx.runnerIsMe && !ctx.others.length) {
    return `${head}\n\n이 워크스페이스의 수집·증류가 내 계정으로 실행되고 있습니다. 연결된 다른 AI 가 없어서, 끊으면 다시 연결할 때까지 수집·증류가 멈춥니다.`;
  }
  if (ctx.others.length) return `${head}\n\n끊은 뒤에는 수집·증류가 ${ctx.others.join(', ')} 계정으로 실행됩니다.`;
  return head;
}

/**
 * 자료 정리 승인(사람 없이 도는 작업의 자격)을 받는 칸 하나 — [AI 계정 연결] 표의 «수집·증류» 와 가져오기의 로그인 흐름이 같은 것을 쓴다(#5999).
 *  칸은 부른 쪽이 화면에 붙인다. plain — 처음 보는 사람의 화면: [토큰을 직접 넣기] 를 세우지 않는다(그 길은 [AI 계정 연결] 에 있다).
 */
export function headlessLoginPanel(h: { key: string; label: string; kind?: string }, reload: () => void, o: { plain?: boolean } = {}): { panel: HTMLElement; run(restart?: boolean): void; stop(): void; pasteToken(): void } {
  const panel = el('div', { class: 'aiacct-login', hidden: true });
  let handle: InlineLoginHandle | null = null;
  /** 토큰을 이미 갖고 있는 사람의 탈출로 — 종전 붙여넣기 폼을 그대로 연다(폼은 자격 금고 소유). */
  const pasteToken = () => {
    const w = dialog({ title: `${AI_BRAND[h.key] || h.label} 로그인 정보 넣기`, kind: 'small', body: svcTokenForm(h.kind ?? '', () => { w.close(); reload(); }) });
  };

  const paint = () => {
    const addr = el('code', { class: 'aiacct-addr', text: '주소를 받는 중이에요…' });
    const open = el('a', { class: 'btn btn-primary btn-sm', target: '_blank', rel: 'noopener', text: '열기 ↗', hidden: true });
    const code = aiLoginCodeRow();
    const pasteRow = el('div', { class: 'aiacct-paste', hidden: true });
    const inp = el('input', { class: 'input', type: 'text', placeholder: '브라우저에서 받은 코드', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const put = el('button', { class: 'btn btn-primary btn-sm', text: '넣기' }) as HTMLButtonElement;
    const hint = el('div', { class: 'aiacct-note', style: 'padding:0 12px 10px', text: HEADLESS_HINT[h.key] || '' });
    const noteEl = el('span', { class: 'aiacct-note' });
    const note = (t: string) => { noteEl.textContent = t || ''; };
    const submit = async () => {
      const v = inp.value.trim(); if (!v || !handle) return;
      put.disabled = true; put.textContent = '넣는 중…';
      try { await handle.paste(v); put.textContent = '넣었어요'; note('코드를 넣었어요 — 자격을 받아 저장하는 중이에요.'); }
      catch (e: any) { put.disabled = false; put.textContent = '넣기'; note('코드를 넣지 못했어요 — ' + ((e && e.message) || e)); }
    };
    put.onclick = submit;
    inp.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); void submit(); } };
    pasteRow.append(inp, put);
    panel.replaceChildren(
      el('div', { class: 'aiacct-addrrow' }, addr, open),
      hint, code.row, pasteRow,
      el('div', { class: 'aiacct-foot' },
        el('button', { type: 'button', class: 'ob-linkbtn', text: '다시 시도', onclick: () => { handle?.stop(); run(true); } }),
        o.plain ? null : el('button', { type: 'button', class: 'ob-linkbtn', text: '토큰을 직접 넣기', onclick: () => pasteToken() }),
        noteEl));
    return {
      url: (u: string) => { addr.textContent = u.replace(/^https?:\/\//, ''); open.setAttribute('href', u); open.hidden = false; },
      code: (c: string) => code.set(c),
      needsPaste: () => { pasteRow.hidden = false; setTimeout(() => inp.focus(), 100); },
      done: () => {
        panel.replaceChildren(el('div', { class: 'aiacct-ok', text: '✓ 연결했어요. 이제 사람 없이 도는 작업이 이 계정으로 실행됩니다.' }));
        setTimeout(() => reload(), 1200);
      },
      failed: (m: string) => note(m + (o.plain ? ' — [다시 시도] 를 눌러 보세요.' : ' — [다시 시도] 를 누르거나, 토큰이 있으면 직접 넣으셔도 됩니다.')),
      stalled: () => note('주소가 늦네요 — 조금 더 기다려 주세요.'),
    };
  };
  //  연타 방지 — 짧은 간격의 두 시작은 서버에서 러너 둘이 잠깐 같은 파일을 두고 겨룬다(리뷰 #4051). 사람의 두 번째 누름은
  //   대개 «반응이 없나» 라서, 막는 대신 조용히 흘린다(진행 중인 카드는 그대로 채워진다).
  let startedAt = 0;
  const run = (restart?: boolean) => {
    if (Date.now() - startedAt < 2500) return;
    startedAt = Date.now();
    panel.hidden = false;
    handle?.stop();   // 앞 시도의 폴링을 멈춘다 — panel 이 같은 노드라 alive() 로는 안 멈춘다
    handle = startInlineAiLogin(h.key, paint(), { restart, purpose: 'headless', alive: () => document.body.contains(panel) });
  };
  return { panel, run, stop: () => { handle?.stop(); }, pasteToken };
}

/** (#5999) 이 표의 로그인 · 연결을 가져오기의 «AI 로그인» 흐름으로 보내는 길 — 준 화면에서만(클래식 [내 AI 계정] 은 이 자리에서 펼친다). */
export type AiFlowHook = (o: { ai: string; why?: 'again' | 'distill' }) => void;
/** 그 흐름이 맡는 AI — 로그인과 자료 정리 승인을 이 자리에서 끝낼 수 있는 것(주소 · 코드). 그 밖의 AI 는 종전 칸이다. */
export const isLoginFlowAi = (key: string): boolean => HEADLESS_INLINE[key] === true;

function headlessParts(h: any, reload: () => void, ctx: HeadlessCtx = { runnerIsMe: false, others: [] }, onFlow: AiFlowHook | null = null) {
  const login = headlessLoginPanel(h, reload);
  const { panel, pasteToken, run } = login;
  const fail = h.failure;
  const st = fail
    ? { text: '멈춤', cls: 'pill pill-warn', tip: String(fail.message || '') + (fail.reason === 'auth_failure'
      //  #1675 의 안내를 잇는다 — 내 PC(노드)의 로그인으로 돈 작업이었다면 여기서 다시 연결해도 그 PC 는 그대로다.
      ? ' 내 PC(노드)에서 돈 작업이었다면 그 PC 에서 Claude 로그인을 다시 하셔야 합니다(이 표시는 30일 뒤 사라집니다). 멈춘 예약은 자동화에서 다시 켜세요.'
      : '') }
    : h.connected
      ? { text: '연결됨', cls: 'pill pill-ok', tip: '수집·증류가 이 계정으로 실행됩니다. 로그인 정보가 저장되어 있다는 뜻이며, 인증에 실패하면 이 자리에 «멈춤»이 표시됩니다.' }
      //  (#5999) 이 사람의 승인이 쓰이지 않으면 «연결 안 됨» 으로 다그치지 않는다 — 자료 정리는 워크스페이스 실행 계정으로 돈다.
      : h.needed === false
        ? { text: '필요 없음', cls: 'pill', tip: h.need_reason === 'session_login'
          ? '수집·증류는 위의 Claude 로그인으로 실행됩니다. 따로 연결하지 않아도 됩니다.'
          : h.need_reason === 'runner_not_ready'
          ? '수집·증류는 워크스페이스 실행 계정으로 도는데, 그 계정의 연결이 아직 없습니다. 그 계정의 주인이나 관리자가 연결하면 됩니다.'
          : '수집·증류는 워크스페이스 실행 계정으로 실행됩니다. 내 계정을 따로 연결하지 않아도 됩니다.' }
        : { text: '연결 안 됨', cls: 'pill', tip: '연결하지 않았습니다. [연결]을 누르면 이 자리에서 연결할 수 있습니다.' };
  const sub = fail
    ? `${fail.message} · ${relTime(fail.at)}`
    : h.connected
      ? `${h.via === 'screen' ? '화면에서 연결함' : '토큰으로 연결함'}${h.connected_at ? ' · ' + relTime(h.connected_at) : ''}`
      : h.needed === false
        ? (h.need_reason === 'session_login' ? 'Claude 로그인으로 실행됩니다 — 따로 연결하지 않아도 됩니다.'
          : h.need_reason === 'runner_not_ready' ? '워크스페이스 실행 계정의 연결이 필요합니다(내 연결은 쓰이지 않습니다).' : '워크스페이스 실행 계정으로 실행됩니다 — 따로 연결하지 않아도 됩니다.')
        : '연결하지 않았습니다.';

  const canInline = HEADLESS_INLINE[h.key] === true;
  const badge = withTip(el('span', { class: st.cls, text: st.text }), st.tip);
  //  표(새 창)에 쓰는 짧은 꼬리말 — 언제 연결했는지(날짜). 멈췄으면 사유는 배지 툴팁에 있다.
  const at = h.connected_at ? new Date(h.connected_at) : null;
  const meta = !fail && h.connected && at && !isNaN(at.getTime()) ? `${at.getMonth() + 1}월 ${at.getDate()}일 연결` : '';
  const connect = canInline
    ? el('button', {
      type: 'button', class: h.connected && !fail ? 'btn btn-ghost btn-sm' : 'btn btn-primary btn-sm',
      text: h.connected ? '다시 연결' : '연결',
      //  ⚠ 누르면 **새로** 띄운다(restart) — 지난 시도의 주소·코드는 이미 죽었다(대화형 로그인과 같은 이유, #2232).
      //  (#5999) 가져오기의 로그인 흐름이 맡을 수 있으면 그리로 — 아직 없거나 멈춘 승인만(이미 된 것을 다시 받는 일은 이 자리에서 한다).
      onclick: () => { if (onFlow && h.needed !== false && (!h.connected || fail)) onFlow({ ai: h.key, why: 'distill' }); else run(true); },
    })
    : el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '토큰 넣기', onclick: () => pasteToken() });
  //  (#5147) 연결을 거두는 길 — 종전엔 이 칸에 넣는 버튼만 있고 빼는 버튼이 없었다(AI 세션 칸엔 [로그아웃]이 있다).
  //   자격은 내 멤버 비밀 한 칸이라, 내 자격 삭제(me_credential_delete)로 그 칸만 지운다. 판은 매번 저장소에서 읽으므로
  //   다음 실행부터 곧바로 반영된다(캐시 없음 — sandbox-credentials).
  const disconnect = async (ev: Event) => {
    const name = AI_BRAND[h.key] || h.label;
    const btn = ev.currentTarget as HTMLButtonElement;   // 묻고 나면 currentTarget 이 비어 있다
    const [title = '', ...lines] = headlessDisconnectPrompt(name, ctx).split('\n\n');
    if (!await confirmDialog({ title, lines, confirmText: '연결 끊기', danger: true })) return;
    btn.disabled = true;
    login.stop();
    try {
      const r: any = await api('/api/ui/me/credential/delete', { method: 'POST', body: JSON.stringify({ kind: h.kind, scope_key: '' }) });
      toast(r && r.deleted === false ? `${name} 수집·증류 연결이 이미 없습니다.` : `${name} 수집·증류 연결을 끊었습니다.`);
    } catch (e: any) { toast('연결을 끊지 못했습니다 — ' + ((e && e.message) || e), true); }
    reload();
  };
  const act = el('div', { class: 'aiacct-act' }, connect,
    h.connected ? el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '연결 끊기', onclick: disconnect }) : null);
  return { badge, sub, meta, act, panel };
}

function headlessRow(h: any, reload: () => void, ctx?: HeadlessCtx) {
  const p = headlessParts(h, reload, ctx);
  return el('div', { class: 'aiacct' },
    el('div', { class: 'aiacct-txt' },
      el('div', { class: 'aiacct-head' },
        el('span', { class: 'aiacct-name', text: h.label }), p.badge),
      el('div', { class: 'aiacct-sub', text: p.sub })),
    p.act,
    p.panel);
}

/**
 * 워크스페이스 실행 멤버 한 줄 — «누구 계정으로 도나» 를 사실대로. 모르면 말하지 않는다.
 *  연결은 됐는데 아직 비어 있으면(예전 판에서 연결했거나 자동 지정이 빠졌을 때) 여기서 바로 정하게 한다 —
 *  관리 화면을 찾아가라고 하면 첫 사용자는 거기서 멈춘다(실측 2026-09-17: 데스크톱에서 연결한 관리자).
 */
function runnerLine(st: any, reload: () => void): HTMLElement | null {
  const r = st?.runner;
  if (!r) return null;
  const connected = ((st?.harnesses || []) as any[]).some((h) => h && h.connected);
  let text = '';
  let action: HTMLElement | null = null;
  if (r.is_me) text = '이 워크스페이스의 증류·점검은 내 계정으로 실행됩니다.';
  else if (r.member) text = `이 워크스페이스의 증류·점검은 ${r.name || r.member}님 계정으로 실행됩니다. 여기서 연결한 내 자격은 내 이름으로 도는 작업에만 쓰입니다.`;
  else if (st.can_set_runner && r.source === 'db') text = '이 워크스페이스의 실행 멤버가 비어 있어요. 증류·점검은 각 작업을 켠 사람 계정으로 실행됩니다.';
  else if (st.can_set_runner && connected) {
    text = '연결은 됐지만 이 워크스페이스의 실행 멤버가 아직 정해지지 않았어요. 정하면 증류·점검이 내 계정으로 실행됩니다.';
    const btn = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '실행 멤버로 정하기' }) as HTMLButtonElement;
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = '정하는 중…';
      try {
        const out = await api('/api/ui/me/headless/runner', { method: 'POST', body: JSON.stringify({}) }) as any;
        toast(out?.runner === 'filled' ? '이제 이 워크스페이스의 증류·점검이 내 계정으로 실행됩니다.'
          : out?.runner === 'cleared' ? '이 워크스페이스는 실행 멤버를 비워 두기로 정해져 있어요 — 바꾸려면 관리 설정에서 정해 주세요.'
            : '실행 멤버가 이미 정해져 있어요.');
        reload();
      } catch (e: any) {
        btn.disabled = false; btn.textContent = '실행 멤버로 정하기';
        toast('정하지 못했어요 — ' + ((e && e.message) || e), true);
      }
    };
    action = btn;
  }
  else if (st.can_set_runner) text = '아직 실행 멤버가 정해지지 않았어요. 여기서 연결하면 이 워크스페이스의 증류·점검이 내 계정으로 실행됩니다.';
  else text = '이 워크스페이스의 실행 멤버는 관리자가 정합니다. 여기서 연결한 내 자격은 내 이름으로 도는 작업에만 쓰입니다.';
  if (!action) return el('p', { class: 'admin-hint', style: 'margin:6px 0 0', text });
  return el('div', { style: 'margin:6px 0 0; display:flex; align-items:center; gap:10px; flex-wrap:wrap' },
    el('p', { class: 'admin-hint', style: 'margin:0; flex:1 1 260px', text }), action);
}

/** (#5999) 관리자에게만 — Claude 로그인 한 번으로 자료 정리까지 돌릴지. 끄면 종전대로 따로 연결해야 돈다. */
function sessionLoginToggle(st: any, reload: () => void): HTMLElement {
  const on = st?.session_login_allowed !== false;
  const sw = el('input', { type: 'checkbox', ...(on ? { checked: true } : {}) }) as HTMLInputElement;
  sw.onchange = async () => {
    sw.disabled = true;
    try {
      await api('/api/ui/org/context-job/session-login', { method: 'POST', body: JSON.stringify({ allowed: sw.checked }) });
      toast(sw.checked ? '이제 Claude 로그인 한 번으로 자료 정리까지 실행됩니다.' : '이제 자료 정리는 따로 연결한 계정으로만 실행됩니다.');
      reload();
    } catch (e: any) {
      sw.checked = on; sw.disabled = false;
      toast('바꾸지 못했어요 — ' + ((e && e.message) || e), true);
    }
  };
  return el('label', { class: 'inline admin-hint', style: 'margin:6px 0 0; display:flex; gap:8px; align-items:center' },
    sw, el('span', { text: 'Claude 로그인 한 번으로 자료 정리까지 실행(이 워크스페이스 전체 · 관리자)' }));
}

/** «사람 없이 도는 작업» 묶음 — 계정 행들 **아래**에 한 칸 띄워 앉힌다(카드 안에 카드를 만들지 않는다, 디자인시스템 §9). */
function headlessSection(st: any, reload: () => void): HTMLElement[] {
  const rows = (st?.harnesses || []) as any[];
  if (!rows.length) return [];
  const anyFail = rows.some((r) => r.failure);
  const line = runnerLine(st, reload);
  return [
    el('div', { style: 'margin:22px 0 2px; display:flex; align-items:center; gap:8px; flex-wrap:wrap' },
      el('span', { class: 'aiacct-name', text: '사람 없이 도는 작업' }),
      anyFail ? el('span', { class: 'pill pill-warn', text: '확인 필요' }) : null),
    el('p', { class: 'admin-hint', style: 'margin:4px 0 0', text: st?.session_login_allowed !== false
      //  (#5999) Claude 는 위에서 한 로그인으로 돈다 — 두 번째 연결을 하라고 읽히지 않게.
      ? '증류·점검처럼 내가 자리에 없어도 도는 작업입니다. Claude 는 위에서 한 로그인으로 실행돼서 따로 연결하지 않아도 됩니다.'
      : '증류·점검처럼 내가 자리에 없어도 도는 작업은, 여기서 따로 연결한 계정으로 실행됩니다.' }),
    ...(line ? [line] : []),
    ...(st?.can_set_runner ? [sessionLoginToggle(st, reload)] : []),
    ...rows.map((r) => headlessRow(r, reload, headlessCtxOf(st, r))),
  ];
}

function myAiAccountsCard() {
  const body = el('div');
  // 제목이 '내 AI 계정'이면 거짓말이 될 수 있다 — 구성원별 격리가 없는 서버에서는 아래 상태가 **서버 공용 계정**의
  //  것이고 내가 연결한 게 아니다(사용자 지적: "Codex는 내가 연결한 적 없"). 중립 제목 + 상황별 배너로 바로잡는다.
  const card = el('div', { class: 'card' },
    cardHead('연결된 AI 계정', '내 AI 세션이 이 계정으로 실행됩니다. 계정이 구성원별로 갈리지 않는 서버에서는 \'서버 공용\' 표시가 붙습니다.'),
    body);
  const load = async () => {
    busy(body, el('p', { class: 'admin-hint' }, ...uiText('불러오는 중…')));
    try {
      // 세션은 실패해도 계정 카드는 보여준다(개수는 부가정보) — 터미널이 없는 배포에서도 로그인 상태는 유효하다.
      //  자격도 같다 — 못 읽으면 헤드리스 경고 줄만 없고 계정 행은 그대로 뜬다(부가 신호 하나가 화면을 못 잡아먹는다).
      const [acc, ses, headless] = await Promise.all([
        api('/api/ui/me/ai-accounts'),
        api('/api/ui/terminal/sessions?includeProjects=1').catch(() => ({ sessions: [] })),
        //  #4051 — 못 읽으면(구 서버 등) 그 칸만 없다. 계정 행은 그대로 뜬다.
        api('/api/ui/me/headless').catch(() => null),
      ]);
      const meId = (state.me && (state.me.userId || state.me.email)) || '';
      const mine = (((ses || {}) as any).sessions || []).filter((s) => s.owner === meId);   // 프로젝트 세션은 전원 공개라 소유자로 좁힌다
      const accounts = ((acc || {}) as any).accounts || [];
      // 공용 계정이라는 사실은 행의 '서버 공용' 배지(+툴팁)로 충분하다 — 같은 말을 배너로 또 적지 않는다(사용자 요구).
      const seat = await myServiceSeatNotice(meId, () => void load());
      body.replaceChildren(...(accounts.length
        ? accounts.map((a) => aiAccountRow(a, mine, load))
        : [el('p', { class: 'admin-hint' }, ...uiText('이 서버에 로그인이 필요한 AI 가 없습니다.'))]),
      ...headlessSection(headless, load), ...(seat ? [seat] : []));
    } catch (e) { body.replaceChildren(errorNote(e, '내 AI 계정 상태를 불러오지 못했습니다')); }
  };
  void load();
  return card;
}


// ── 새 창 [AI 계정 연결] 탭의 표(원준 2026-09-28) — 줄 = AI, 열 = «AI 세션» · «수집·증류»(#5147 에서 «자동 작업» 을 바꿨다 — 앱 이름과 같은 말). ────────────
//  카드(액자)를 걷고 한 장의 표로 둔다. 로그인 · 연결 동작은 위 부품(aiAccountParts · headlessParts)을 그대로 쓴다
//  — 클래식 [내 AI 계정] 과 같은 한 벌이다. 설명은 열 머리의 (?) 두 개에만 넣는다(궁금한 사람만 본다).
function aiLogo(key: string): HTMLElement {
  const w = el('span', { class: 'v2me-plogo' });
  if (AI_LOGO[key]) w.innerHTML = AI_LOGO[key];   // 정적 문자열(lib/ai-logos.ts)
  return w;
}
function runnerSentence(st: any): string {
  const r = st?.runner;
  if (!r) return '';
  if (r.is_me) return '이 워크스페이스의 수집·증류는 내 계정으로 실행됩니다.';
  if (r.member) return `이 워크스페이스의 수집·증류는 ${r.name || r.member}님 계정으로 실행됩니다.`;
  return '';
}
/**
 * (#6237) «내 컴퓨터» 칸 — 서버가 줄에 실은 pc(켜 둔 내 컴퓨터의 로그인 · src/terminal/pc-login.ts). 칸 없음 = 켜 둔 내 컴퓨터에 이 AI 가 없다.
 *  로그인 전이면 어떻게 하는지 한 줄로 말한다 — 그 컴퓨터에서 세션을 열면 그 AI 가 먼저 로그인을 묻는다.
 */
function pcCell(a: any, cell: (badge: HTMLElement | null, meta: string, extra: HTMLElement | null, acts: HTMLElement | null) => HTMLElement): HTMLElement {
  const pc = a && a.pc && typeof a.pc === 'object' ? a.pc : null;
  if (!pc) return cell(el('span', { class: 'pill pill-na', text: '없음' }), '켜 둔 내 컴퓨터에 이 AI가 없어요', null, null);
  const at = typeof pc.node === 'string' && pc.node ? '🖥 ' + pc.node : '';
  if (pc.loggedIn === true) return cell(el('span', { class: 'pill pill-ok', text: '로그인됨' }), at, null, null);
  if (pc.loggedIn === false) return cell(el('span', { class: 'pill pill-warn', text: '로그인 전' }), [at, '그 컴퓨터에서 세션을 열면 먼저 로그인을 물어요'].filter(Boolean).join(' · '), null, null);
  return cell(el('span', { class: 'pill', text: '확인 중' }), at, null, null);
}
function myAiAccountsGrid(gridOpts: { onLogout?: () => void; onFlow?: AiFlowHook | null } = {}) {
  const body = el('div', { class: 'v2me-pgrid' });
  const load = async () => {
    busy(body, el('p', { class: 'admin-hint' }, ...uiText('불러오는 중…')));
    try {
      const [acc, ses, headless] = await Promise.all([
        api('/api/ui/me/ai-accounts'),
        api('/api/ui/terminal/sessions?includeProjects=1').catch(() => ({ sessions: [] })),
        api('/api/ui/me/headless').catch(() => null),
      ]);
      const meId = (state.me && (state.me.userId || state.me.email)) || '';
      const mine = (((ses || {}) as any).sessions || []).filter((s) => s.owner === meId);
      const accounts: any[] = ((acc || {}) as any).accounts || [];
      const hl: any[] = ((headless || {}) as any).harnesses || [];
      const keys = [...AI_ORDER.filter((k) => accounts.some((a) => a.key === k) || hl.some((h) => h.key === k)),
        ...accounts.map((a) => a.key).filter((k) => !AI_ORDER.includes(k))];
      const tipHeadless = ['수집, 증류, 점검처럼 라이블리가 서버에서 자동으로 실행하는 작업에 쓰는 계정입니다. AI 세션 로그인과 별도로 연결하며, Claude와 ChatGPT만 지원합니다.',
        runnerSentence(headless)].filter(Boolean).join(' ');
      //  (#6237 상민 2026-12-14 «AI 로그인은 PC 에 한 번») 로그인은 자리마다 따로다 — 내 컴퓨터(그 PC 의 평소 로그인 · 노드가 알린다) ·
      //   중앙 컴퓨터(서버의 내 홈 — 종전 «AI 세션» 칸) · 수집·증류. 같은 로그인을 두 자리에 나눠 쓰면 한쪽이 끊기므로 합치지 않고 나란히 보인다.
      const rows: HTMLElement[] = [el('div', { class: 'v2me-phead v2me-p4' },
        el('span', { class: 'v2me-pk', text: 'AI' }),
        el('span', { class: 'v2me-pk' }, '내 컴퓨터', qmark('켜 둔 내 컴퓨터에서 이 AI에 로그인돼 있는지입니다. 내 컴퓨터에서 여는 세션은 그 컴퓨터의 로그인으로 실행됩니다.')),
        el('span', { class: 'v2me-pk' }, '중앙 컴퓨터', qmark('중앙 컴퓨터(서버)에서 여는 AI 세션과, Claude·ChatGPT에 연결해 둔 앱을 읽는 데 쓰는 로그인입니다. 내 컴퓨터에서만 쓰면 없어도 됩니다.')),
        el('span', { class: 'v2me-pk' }, '수집·증류', qmark(tipHeadless)))];
      for (const k of keys) {
        const a = accounts.find((x) => x.key === k);
        const h = hl.find((x) => x.key === k);
        const ap = a ? aiAccountParts(a, mine, load, { grid: true, onLogout: gridOpts.onLogout, onFlow: gridOpts.onFlow }) : null;
        const hp = h ? headlessParts(h, load, headlessCtxOf(headless, h), headless?.needed === true ? gridOpts.onFlow ?? null : null) : null;
        const cell = (badge: HTMLElement | null, meta: string, extra: HTMLElement | null, acts: HTMLElement | null) =>
          el('div', { class: 'v2me-pcell' },
            el('div', { class: 'v2me-pst' }, badge, extra, meta ? el('span', { class: 'v2me-pm', text: meta }) : null),
            acts);
        rows.push(el('div', { class: 'v2me-pblock' },
          el('div', { class: 'v2me-prow v2me-p4' },
            el('div', { class: 'v2me-pid' }, aiLogo(k),
              el('div', {}, el('div', { class: 'v2me-pname', text: AI_BRAND[k] || (a && a.label) || k }),
                el('div', { class: 'v2me-pprod', text: (a && a.label) || (h && h.label) || '' }))),
            pcCell(a, cell),
            ap ? cell(ap.badge, ap.meta, ap.sharedTag, ap.acts) : cell(el('span', { class: 'pill', text: '없음' }), '', null, null),
            hp ? cell(hp.badge, hp.meta, null, hp.act) : cell(el('span', { class: 'pill pill-na', text: '지원 안 함' }), '', null, null)),
          ap ? ap.panel : null, hp ? hp.panel : null));
      }
      //  실행 멤버를 정해야 하는 경우만 표 아래에 드러낸다(버튼이 필요하다). 나머지 사실은 (?) 안에 있다.
      const line = headless && !runnerSentence(headless) ? runnerLine(headless, load) : null;
      const seat = await myServiceSeatNotice(meId, () => void load());
      body.replaceChildren(...rows, ...(line ? [line] : []), ...(seat ? [seat] : []));
      if (!keys.length) body.replaceChildren(el('p', { class: 'admin-hint' }, ...uiText('이 서버에 로그인이 필요한 AI가 없습니다.')), ...(seat ? [seat] : []));
    } catch (e) { body.replaceChildren(errorNote(e, 'AI 계정 상태를 불러오지 못했습니다')); }
  };
  void load();
  return body;
}

// ── [내 설정 ▸ 내 AI 계정] — 화면 조립(**클래식 전용 자리**). ──
//  AI 개인화 편집 폼(개인 레이어 org_member.body_md — #846 이 주입 배선을 완성)은 좌하단 내 프로필 창의
//  [AI 개인화] 탭으로 옮겨 갔다(#1843·#1898). 여기는 계정 카드만 남고, 규칙은 안내 한 줄로 그 창을 가리킨다.
//  ⚠ 새 셸에서는 이 화면이 통째로 그 창의 [AI 계정 연결] 탭이다(#1898) — admin-shell sectionHidden 이
//   새 셸에서만 감춘다. 클래식엔 그 창이 없으므로 여기가 유일한 자리라 지우지 않는다.
function myAiSection(detail) {
  detail.replaceChildren(
    sectionHead('내 AI 계정', '내 AI 세션이 어떤 AI 로, 누구 계정으로 실행되는지 보고 필요하면 로그인합니다.'),
    el('div', { class: 'admin-stack' },
      myAiAccountsCard(),
      el('p', { class: 'admin-hint' }, ...uiText('역할·호칭·말투·사용 언어 같은 **AI 개인화**는 화면 왼쪽 아래의 내 이름을 눌러 열리는 내 프로필 창 [AI 개인화] 에서 편집합니다.'))));
}

export {
  //  #5167 — 처음 설정 «AI 연결» 장면이 «사람 없이 도는 작업» 자격 칸을 **이 부품 그대로** 쓴다(발급 규칙이 한 곳에만 있게).
  headlessParts,
  //  #1898 — 내 프로필 창([AI 계정 연결] 탭)이 **이 카드를 그대로** 쓴다. 로그인 세션을 여는 규칙
  //  (claude 는 그 하네스로 · codex 는 셸 + device-auth)이 여기 한 곳에만 있어야 한다.
  myAiAccountsCard,
  //  새 창 [AI 계정 연결] 탭은 표 한 장(원준 2026-09-28).
  myAiAccountsGrid,
  myAiSection,
};
