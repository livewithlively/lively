// context-map.ts — [맥락 관리] 표지 = 흐름 지도(#762 v5 프로토타입 → #3830 고도화, 2026-09-09 원준 확정 안 1).
//
//  원준 결정의 골자 셋(#762)은 그대로다:
//   ① **표지는 지도다** — 역·기계가 전부 눌리고 상단 탭과 1:1 이라 지도가 곧 목차다.
//   ② **역마다 실물 미니어처** — 아이콘·비유 그림이 아니라 그 화면에 실제로 있는 것의 축소판.
//   ③ **사람 몫은 「확인할 것」 하나**(아래 renderContextInbox).
//
//  #3830 에서 바뀐 것 — 원준: "순서가 [외부앱] -수집기-> [자료] -증류기-> [지식] -주입규칙-> [AI 세션] 이거라는게
//   잘 드러나게 고도화 … 사이즈감·덩어리감·진행되는 느낌은 좋은데 산만하다 … 슬랙이랑 노션 아이콘은 어디 갔어".
//   · **장소 넷과 기계 셋을 재질로 가른다** — 장소(외부 앱·자료·지식·AI 세션)는 흰 카드, 기계(수집기·증류기·AI 주입기)는
//     선로 위 어두운 칩(--chip-dark). 종전엔 수집기가 역(장소)이어서 사용자 모델과 어긋났다.
//   · **역마다 앱 아이콘 문패** — 런치패드·홈과 같은 그림(appGlassIcon: 타일 + 선 아이콘, #4233)이라 "이 역이 곧 그 앱"으로 읽힌다.
//   · **외부 앱의 실물은 공식 서비스 로고**(svc-icons svcTile) — 글자 한 자(#·N·G)로 흉내내지 않는다.
//   · **자료의 실물은 출처별 원문 수**(자료 앱 나무와 같은 숫자) — 종이 더미 그림은 장식이었다.
//   · **선로는 기계가 도는 구간만 흐른다**(CSS 파선 이동) — 진행감이 사실에만 붙는다. 꺼진 구간은 멎어 있다.
//   · 상태는 테두리 색이 아니라 **말 배지**(꺼짐 · 승인 n 대기 · 켜짐)로만.
//  판정 잣대는 새로 만들지 않는다 — context-pipeline 의 *Health 한 벌(stageHealthLevels)을 그대로 쓴다(#1841 규율).
//  데이터도 새 API 없이 조립한다: /org/pipeline(수치·잡) + /org/collectors + /sources/tree + /knowledge + /org/sections
//   + /terminal/sessions. 뒤 다섯은 **장식**이라 실패해도 지도는 선다(try/catch — 수치만으로도 그림이 된다).
import { api, el, fmtNum, hasScope, relTime, toast } from './core.js';
import { skeleton } from './ui-primitives.js';
import { stageHealthLevels } from './context-pipeline.js';
import { presetSvcKey, svcTile } from './svc-icons.js';
import { svcLogo } from './svc-logos.js';
import { appGlassIcon } from './v2/glass-icon.js';   // 리프 모듈(#3830) — 셸 레지스트리를 물지 않는다
import { askAppUi } from './app-ui.js';
import { runsPanel, type RunFilter } from './context-runs.js';   // #4172 지도 아래 「자동 실행」(#4135 3판 — 날짜·기간·자세히 보기)
import { icon as lineIcon } from './v2/icons.js';
import { AI_LOGO, AI_BRAND, AI_ORDER } from './lib/ai-logos.js';   // #5147 AI 세션 역의 실물 — 이 계정에 연결된 AI 로고

const fmt = (n: any) => (Number.isFinite(Number(n)) ? fmtNum(Number(n)) : '—');

/** 서비스 키 → 사람 말. 로고가 그림을 맡으므로 이름은 발치·툴팁에만 쓴다. */
const SVC_LABEL: Record<string, string> = {
  slack: '슬랙', notion: '노션', github: '깃허브', gitlab: '깃랩', 'google-drive': '드라이브', 'google-gmail': 'Gmail', 'google-calendar': '캘린더',
  google: '구글', figma: '피그마', linear: '리니어', clickup: '클릭업', discord: '디스코드', prometheus: '프로메테우스', 'claude-headless': 'Claude',
};
const svcLabel = (key: string, fallback?: string) => SVC_LABEL[key] || fallback || key;

/** 자료 출처(system) → 이름 · 로고 키 · (로고가 없을 때) 선 글리프.
 *  ⚠ 로고 없는 출처에 **이름 첫 글자**를 타일로 쓰지 않는다 — 실측에서 「디 디스코드 · 회의」처럼 같은 글자가
 *   두 번 읽혔다. 브랜드가 아니라 **종류**를 말하는 자리이므로 우리 선 글리프로 떨어진다(대화·문서·파일). */
function sourceFace(system: string, container: string | null): { label: string; svc: string | null; glyph: string } {
  const s = String(system || '').toLowerCase();
  if (s === 'authored') return { label: container === 'transcript' ? '회의 전사록' : '직접 적은 것', svc: null, glyph: 'doc' };
  if (s === 'local' || s === 'local_file' || s === 'file') return { label: '올린 파일', svc: null, glyph: 'src' };
  const svc = presetSvcKey(s);
  const short = container ? String(container).split('/').pop() || '' : '';
  const name = svcLabel(svc, s.replace(/[_-]/g, ' '));
  const chatty = ['discord', 'slack', 'teams', 'telegram'].includes(s);
  return { label: short && short !== name ? name + ' · ' + short : name, svc: svcLogo(svc) ? svc : null, glyph: chatty ? 'chat' : 'doc' };
}

// ── 표지: 흐름 지도 ─────────────────────────────────────────────────────────
export async function renderContextMap(box: HTMLElement, blind?: Promise<HTMLElement | null>): Promise<void> {
  box.replaceChildren(skeleton('맥락 현황을 읽는 중'));
  //  #5147 — 수치(/org/pipeline)와 장식 다섯을 **함께** 읽는다. 종전엔 수치를 다 받은 뒤에야 장식을 읽기 시작했다.
  const pipeP = api('/api/ui/org/pipeline');
  pipeP.catch(() => { /* 아래 await 가 처리한다 — 처리 안 된 거부 경고만 막는다 */ });
  // 장식 데이터(실물 미니어처) — 실패해도 지도는 선다.
  const decoP = Promise.all([
    api('/api/ui/org/collectors').catch(() => null),
    api('/api/ui/sources/tree').catch(() => null),
    api('/api/ui/knowledge?' + new URLSearchParams({ limit: '3', orderBy: 'updated_at', light: '1', lifecycle: 'active,pending', injection: 'recalled' })).catch(() => null),
    api('/api/ui/org/sections').catch(() => null),
    api('/api/ui/terminal/sessions?includeProjects=1').catch(() => null),
    api('/api/ui/me/ai-accounts').catch(() => null),
  ]);
  let d: any = null;
  try { d = await pipeP; } catch (e) {
    box.replaceChildren(el('div', { class: 'card' }, el('p', { class: 'admin-hint', say: '현황을 불러오지 못했습니다. ' + (e as Error).message })));
    return;
  }
  const [colD, treeD, knowD, secD, sessD, aiD] = await decoP;
  const st = (d && d.stages) || {};
  const gates = (d && d.gates) || {};
  const lv = stageHealthLevels(d);

  const backlog = Number(st.distill?.backlog || 0);
  const pending = Number(gates.knowledge_pending || 0);

  // 외부 앱 — **실제로 연결된** 수집기의 서비스 종류만(#1631 원준 2026-09-15). 매니지드는 워크스페이스마다 노션·슬랙 등 수집기 **껍데기**를
  //  enabled:false 로 심어 두는데(자료 가져오기 토글을 껐거나 아직 안 켠 것), 종전엔 그 껍데기까지 세어 «연결도 안 한 슬랙» 이 제 색 아이콘으로 떴다.
  //  연결의 조건: 켜져 있고(enabled) 자격이 있다(인라인 시크릿이 있거나 token_source 가 금고 연결을 가리킨다). 둘 중 하나도 없으면 «연결됨» 이 아니다.
  const collectors: any[] = (((colD && colD.collectors) || []) as any[])
    .filter((c: any) => c && c.enabled === true && (Object.values(c.secretsSet || {}).some(Boolean) || String((c.config && c.config.token_source) || "").trim()));
  const bySvc = new Map<string, { n: number; label: string }>();
  for (const c of collectors) {
    const raw = String(c.preset_key || c.key || '').toLowerCase();
    if (!raw) continue;
    const svc = presetSvcKey(raw);
    const cur = bySvc.get(svc) || { n: 0, label: svcLabel(svc, String(c.preset_label || raw)) };
    cur.n += 1; bySvc.set(svc, cur);
  }
  const svcs = Array.from(bySvc.entries()).sort((a, b) => b[1].n - a[1].n);

  // 자료 — 출처별 원문 수(자료 앱의 나무와 같은 숫자). system 단위로 합쳐 큰 것 넷.
  const nodes: any[] = (treeD && treeD.nodes) || [];
  const bySys = new Map<string, { n: number; container: string | null }>();
  for (const nd of nodes) {
    const key = String(nd.system || 'authored');
    const cur = bySys.get(key) || { n: 0, container: nd.container ?? null };
    cur.n += Number(nd.n || 0);
    if (cur.container !== (nd.container ?? null)) cur.container = null;   // 컨테이너가 여럿이면 이름만
    bySys.set(key, cur);
  }
  const topSys = Array.from(bySys.entries()).sort((a, b) => b[1].n - a[1].n).slice(0, 4);

  const recent: any[] = ((knowD && knowD.entries) || []).slice(0, 3);
  const startDocs = secD && secD.sections ? Object.keys(secD.sections).length : null;
  const sessions: any[] = (sessD && sessD.sessions) || [];
  const busy = sessions.filter((s) => s && (s.agentState === 'busy' || s.agentState === 'waiting')).length;
  //  #4194 — 미분류 지식은 소환되지 않는다. 그 수는 증류기의 카테고리 붙이기가 들고 있다(stages.distill.knowledge ·
  //   배포 중 옛 게이트웨이면 옛 모양 stages.classify).
  const fill = st.distill?.knowledge || st.classify || null;
  const fillN = Number(fill?.backlog || 0);
  const searchable = Math.max(0, Number(st.distill?.output || 0) - fillN);

  // ── 역 넷(장소 = 흰 카드) — 같은 해부 4칸: 문패(앱 아이콘 · 이름 · 수) / 정의 / 실물 / 발치 ──
  //  #3830(2026-09-10 원준): 장소 카드는 **그 장소로** 간다 — 외부 앱→[외부 앱 연결] · 자료→[자료] 앱 · 지식→레일 [위키] ·
  //   AI 세션→레일 [AI 세션]. 이 화면은 새 셸의 액자(iframe) 안에서 살므로 셸에 한 줄 올려 보낸다(goShell). 기계 셋은 이 앱 안의 탭.
  const station = (o: { href: string; go?: ShellDest; icon: string; name: string; v: string; unit: string; def: string; x: HTMLElement; foot: string; lv?: string }) =>
    el('a', { class: 'cxm-st' + (o.lv ? ' is-' + o.lv : ''), href: o.href,
      ...(o.go ? { onclick: (ev: MouseEvent) => { ev.preventDefault(); goShell(o.go!); } } : {}) },
      el('span', { class: 'cxm-st-h' },
        appGlassIcon(o.icon, 'cxm-st-gi'),
        el('b', { class: 'cxm-st-t', text: o.name }),
        el('b', { class: 'cxm-st-n num' }, el('span', { text: o.v }), el('small', { text: o.unit }))),
      el('span', { class: 'cxm-st-def', text: o.def }),
      el('span', { class: 'cxm-st-x' }, o.x),
      el('span', { class: 'cxm-st-more', text: o.foot }));

  const extX = el('span', { class: 'cxm-svts' },
    ...(svcs.length
      ? svcs.slice(0, 6).map(([svc, v]) => { const t = svcTile(svc, v.label, true); t.title = v.label + (v.n > 1 ? ' · 수집기 ' + v.n : ''); return t; })
      : [el('span', { class: 'cxm-empty', text: '연결된 앱이 없습니다. 눌러서 연결하세요' })]));
  const extFoot = collectors.length
    ? '수집 연결 ' + fmt(collectors.length) + '개' + svcs.filter(([, v]) => v.n > 1).slice(0, 2).map(([, v]) => ' · ' + v.label + ' ' + v.n).join('')
    : '외부 서비스를 연결하면 그 내용이 자료로 들어옵니다';
  const stExt = station({ href: '#/connect', go: { route: '#/connect' }, icon: 'apps', name: '외부 앱', v: fmt(svcs.length), unit: '종', def: '슬랙·노션·깃허브처럼 자료가 생기는 곳입니다', x: extX, foot: extFoot, lv: lv.collect });

  const rawX = el('span', { class: 'cxm-srcs' },
    ...(topSys.length
      ? topSys.map(([sys, v]) => {
          const f = sourceFace(sys, v.container);
          //  data-svc — 다크에서 단색-검정 마크(GitHub·Linear)를 밝은 잉크로 되칠하는 CSS 훅(#2247). 이걸 빼면
          //   다크에서 깃허브 마크가 **검은 사각**으로 남는다(실측).
          const mk = f.svc
            ? el('i', { class: 'cxm-src-mk cxm-src-mk--logo', 'data-svc': f.svc }, svcLogo(f.svc)!)
            : el('i', { class: 'cxm-src-mk' }, lineIcon(f.glyph, 'cxm-src-gl'));
          return el('span', { class: 'cxm-src-row', title: f.label + ' ' + fmt(v.n) + '건' }, mk, el('span', { class: 'cxm-src-t', text: f.label }), el('b', { class: 'num', text: fmt(v.n) }));
        })
      : [el('span', { class: 'cxm-empty', text: '아직 들어온 자료가 없습니다' })]));
  const stRaw = station({ href: '#/sources', go: { route: '#/sources' }, icon: 'src', name: '자료', v: fmt(st.collect?.output), unit: '건', def: '가져온 원문 그대로 둡니다. AI 는 자료를 직접 쓰지 않습니다', x: rawX,
    foot: (st.collect?.recent_24h ? '오늘 +' + fmt(st.collect.recent_24h) : '오늘 새 자료 없음') + (backlog ? ' · 증류 대기 ' + fmt(backlog) + '건' : ' · 처리할 자료 없음') });

  const knowX = el('span', { class: 'cxm-kns' },
    ...(recent.length
      ? recent.map((k: any) => el('span', { class: 'cxm-kn-row', title: k.title || k.name },
          el('b', { class: 'cxm-kn-t', text: k.title || k.name }),
          k.lifecycle === 'pending' ? el('span', { class: 'pill pill-warn', text: '승인 대기' }) : el('span', { class: 'cxm-kn-m', text: relTime(k.updated_at) })))
      : [el('span', { class: 'cxm-empty', text: '아직 지식이 없습니다' })]));
  //  발치 첫 칸 — 미분류 지식이 있으면 그 수(검색에 안 잡히는 것)를, 없으면 조용히 «모두 칸에 들어 있음».
  const fillFoot = fillN ? '미분류 지식 ' + fmt(fillN) + '건' : '모두 카테고리에 들어 있음';
  const stKnow = station({ href: '#/knowledge', go: { section: 'wiki', route: '#/knowledge' }, icon: 'wiki', name: '지식', v: fmt(st.distill?.output), unit: '건',
    def: '자료에서 정리한 지식입니다. 카테고리 ' + fmt(d?.taxonomy?.categories ?? st.classify?.categories) + '개로 나눕니다', x: knowX,
    foot: fillFoot, lv: lv.distill });

  //  #5147(원준 2026-10-30) — 실물은 **이 계정에 연결된 AI 의 로고**다(외부 앱 역이 연결된 앱 로고를 보이는 것과 같은 모양).
  //   종전의 대화 한 토막 그림은 어느 AI 가 붙어 있는지 말하지 않았다. 누르면 그 AI 들을 연결하는 [AI 계정 연결] 창으로 간다.
  //   «연결됨» 은 서버가 자격을 확인한 것(loggedIn === true)만 — 확인 못 한 것(null)은 연결됐다고 말하지 않는다.
  const aiOn: string[] = (((aiD && aiD.accounts) || []) as any[])
    .filter((a: any) => a && a.loggedIn === true && AI_LOGO[a.key])
    .map((a: any) => String(a.key))
    .sort((a, b) => AI_ORDER.indexOf(a) - AI_ORDER.indexOf(b));
  //  타일 바탕은 외부 앱 타일과 같이 브랜드 색을 옅게 깐다(--svc-brand — 34-service-logins.css). 로고 표(lib/ai-logos.ts)의 채움 색과 같다.
  //  ⚠ --svc-brand 는 타일의 **글자색**이기도 하다. ChatGPT · Grok 마크는 currentColor 로 그려지는 단색 마크라, 브랜드 초록(#10A37F)을
  //   주면 마크가 초록으로 칠해졌다(원준 2026-10-30 «실제 로고랑 다르다»). 단색 마크는 본문 잉크(--ink)를 준다 — 라이트에선 검정, 다크에선 흰색.
  const AI_TILE_BRAND: Record<string, string> = { claude: '#D97757', codex: 'var(--ink)', antigravity: '#4285F4', cursor: 'var(--ink)', grok: 'var(--ink)' };
  const aiTile = (key: string) => {
    const t = el('span', { class: 'svc-tile', title: (AI_BRAND[key] || key) + ' 연결됨', style: AI_TILE_BRAND[key] ? '--svc-brand:' + AI_TILE_BRAND[key] : null });
    t.innerHTML = AI_LOGO[key];   // 정적 SVG 문자열(lib/ai-logos.ts) — 사람이 넣은 값이 아니다
    return t;
  };
  const aiX = el('span', { class: 'cxm-svts' },
    ...(aiOn.length ? aiOn.map(aiTile) : [el('span', { class: 'cxm-empty', text: '연결된 AI 가 없습니다. 눌러서 연결하세요' })]));
  const stAI = station({ href: '#/system/me-ai', go: { route: '#/system/me-ai', meAi: true }, icon: 'chat', name: 'AI 세션', v: sessD ? fmt(busy) : '—', unit: '작업 중', def: '시작할 때 읽고, 대화 중에 검색해 씁니다', x: aiX,
    foot: '검색 대상 ' + fmt(searchable) + '건' + (startDocs !== null ? ' · 항상 읽는 것 ' + fmt(startDocs) : '') });

  // ── 기계 셋(선로 위 어두운 칩) — 이름 · 수 · 상태 배지 · 살아 있는 점 + 주기 ──
  //  #4135 2판(원준 2026-09-25): 수집기·증류기 칩은 **탭으로 가지 않고** 아래 「자동 실행」 패널을 그 기계로 거른다(filter 를 주면 버튼).
  //   AI 주입기은 거를 기록이 없어 종전처럼 그 탭으로 간다.
  const machine = (o: { href: string; name: string; s: string; pill: string; k: 'ok' | 'warn' | 'dn'; live: boolean; sched: string; extra?: HTMLElement | null; filter?: 'c' | 'd' }) =>
    el(o.filter ? 'button' : 'a', o.filter
      ? { type: 'button', class: 'cxm-mc is-' + o.filter, 'aria-pressed': 'false', title: o.name + ' 기록을 아래에서 보기. 한 번 더 누르면 전체, 두 번 빠르게 누르면 ' + o.name + ' 설정으로 갑니다' }
      : { class: 'cxm-mc', href: o.href },
      el('span', { class: 'cxm-mc-n' }, lineIcon('gear', 'cxm-mc-ic'), el('span', { text: o.name })),
      el('span', { class: 'cxm-mc-s', text: o.s }),
      el('span', { class: 'cxm-mc-p is-' + o.k, text: o.pill }),
      el('span', { class: 'cxm-mc-e' }, el('i', { class: 'cxm-dot' + (o.live ? ' is-live' : ' is-off'), 'aria-hidden': 'true' }), el('span', { text: o.sched })),
      o.extra || null,
      o.filter ? el('span', { class: 'cxm-mc-hint', text: '누르면 아래에서' }) : null);
  const jobLine = (job: any) => !job ? '자동 실행 없음' : (!job.any_enabled ? '자동 실행 꺼짐' : intervalText(job.interval_sec) + (job.last_run_at ? ' · ' + relTime(job.last_run_at) : ' · 미실행'));
  const collectOn = Number(st.collect?.enabled || 0) > 0 && !!st.collect?.job?.any_enabled;
  const mcCollectHref = '#/context/sources', mcDistillHref = '#/context/distill';
  const cut = st.collect?.app_off === true;   // 가져오기 앱이 꺼져 있다
  const mcCollect = machine({ href: mcCollectHref, name: '수집기', s: fmt(st.collect?.configured) + ' · 켜짐 ' + fmt(st.collect?.enabled),
    pill: collectOn ? '켜짐' : cut ? '멈춤' : '꺼짐', k: collectOn ? 'ok' : 'dn', live: collectOn, sched: cut ? '가져오기 앱이 꺼짐' : jobLine(st.collect?.job), filter: 'c' });
  const distillOn = Number(st.distill?.enabled || 0) > 0 && !!st.distill?.job?.any_enabled;
  const held = st.distill?.held === true;   // 증류를 맡은 에이전트가 멈춰 있다
  const mcDistill = machine({ href: mcDistillHref, name: '증류', s: fmt(st.distill?.configured) + (held ? ' · 기다리는 중' : ' · 켜짐 ' + fmt(st.distill?.enabled)),
    pill: pending ? '승인 ' + fmt(pending) + ' 대기' : (distillOn ? '켜짐' : held ? '멈춤' : '꺼짐'), k: pending ? 'warn' : (distillOn ? 'ok' : 'dn'), live: distillOn, sched: held ? '담당 에이전트가 멈춤' : jobLine(st.distill?.job),
    filter: 'd' });
  //  사각지대 배지는 다 읽히면 제자리(안내 문구 앞)에 선다 — 그 수를 세는 데 시간이 걸려도 지도는 먼저 선다(#5147).
  void blind?.then((b) => {
    if (b && held) b.title = '맡은 증류 업무가 없는 자료입니다. 담당 에이전트가 다시 일하면 기본 기준으로 지식이 됩니다';
    if (b && mcDistill.isConnected) mcDistill.insertBefore(b, mcDistill.querySelector('.cxm-mc-hint'));
  });
  const mcInject = machine({ href: '#/context/deliver', name: 'AI에게 전달', s: (startDocs !== null ? '시작 문서 ' + fmt(startDocs) + ' · ' : '') + '검색', pill: '켜짐', k: 'ok', live: true, sched: '세션 시작마다' });

  // ── 관(선로) — 기계가 도는 구간만 흐른다 ──
  const duct = (mc: HTMLElement, flowing: boolean) =>
    el('div', { class: 'cxm-duct' },
      el('span', { class: 'cxm-wire' + (flowing ? ' is-flow' : ' is-still'), 'aria-hidden': 'true' }),
      lineIcon('chevR', 'cxm-arr'),
      el('span', { class: 'cxm-duct-c' }, mc));

  const dCollect = duct(mcCollect, collectOn), dDistill = duct(mcDistill, distillOn), dInject = duct(mcInject, true);
  //  거를 때 관계없는 칸을 흐리게(수집기 = 외부 앱 → 자료 구간 · 증류기 = 자료 → 지식 구간).
  stExt.classList.add('is-dim-d'); dCollect.classList.add('is-dim-d');
  dDistill.classList.add('is-dim-c'); stKnow.classList.add('is-dim-c');
  dInject.classList.add('is-dim-c', 'is-dim-d'); stAI.classList.add('is-dim-c', 'is-dim-d');
  const lane = el('div', { class: 'cxm-floor' }, el('div', { class: 'cxm-lane' },
    stExt, dCollect, stRaw, dDistill, stKnow, dInject, stAI));

  // ── 지도 아래 — 「자동 실행」 패널(#4172 · #4135 2판 A안). 종전의 「확인할 것」 요약 칸은 오른쪽 위 트레이와 겹쳐 뺐다
  //  (원준 2026-09-25: "우측 위에도 있는 것인데 있을 필요가 없다"). 증류 칩의 «카테고리 붙이기 꺼짐» 경고는 패널 머리 주기 옆에 남긴다.
  const root = el('div', { class: 'cxm', 'data-f': 'all' });
  const applyF = (f: RunFilter): void => {
    root.setAttribute('data-f', f);
    mcCollect.classList.toggle('is-sel', f === 'c'); mcCollect.setAttribute('aria-pressed', String(f === 'c'));
    mcDistill.classList.toggle('is-sel', f === 'd'); mcDistill.setAttribute('aria-pressed', String(f === 'd'));
  };
  const panel = runsPanel(d, { onFilter: applyF });
  const pick = (f: 'c' | 'd') => (): void => {
    const next: RunFilter = root.getAttribute('data-f') === f ? 'all' : f;
    applyF(next); panel.setFilter(next);
  };
  //  휴대폰은 한 번 누르면 그 작업의 설정으로 간다(#6920). 기록을 거르는 단추는 아래 패널에 따로 있다.
  const tap = (f: 'c' | 'd', href: string) => (): void => { if (matchMedia('(max-width: 640px)').matches) location.hash = href; else pick(f)(); };
  mcCollect.addEventListener('click', tap('c', mcCollectHref));
  mcDistill.addEventListener('click', tap('d', mcDistillHref));
  //  #5147(원준 2026-10-29) — 한 번 누르면 아래 기록을 거르고(그대로), **두 번 빠르게 누르면 그 기계의 설정 탭**으로 간다.
  //   두 번 누르는 동안 click 도 두 번 와서 거름이 켜졌다 꺼지지만, 곧바로 화면을 떠나므로 그대로 둔다.
  //   (한 번 누름을 늦춰 두 번 누름과 가르면 한 번 누름이 그만큼 굼떠진다 — 자주 쓰는 쪽을 늦추지 않는다.)
  mcCollect.addEventListener('dblclick', () => { location.hash = mcCollectHref; });
  mcDistill.addEventListener('dblclick', () => { location.hash = mcDistillHref; });
  //  #5147(원준 2026-10-30) — 「자동 실행」 머리에 주기를 기다리지 않고 한 번 돌리는 단추.
  //   #5159(원준 2026-10-31) — 둘(수집 · 증류)을 하나로 합쳤다. 순서(수집이 끝난 뒤 증류)는 서버가 잇는다(runNowButtons 머리말).
  if (hasScope('memory')) {
    const now = runNowButtons(cut ? [] : collectors, [st.distill?.job, fill?.job], () => panel.reload(), st.distill?.job?.id, cut);
    panel.root.querySelector('.cxr-head .cxr-more-link')?.before(now);
  }
  const fillWarn = distillFillWarn(fill?.job, fillN);
  if (fillWarn) panel.root.querySelector('.cxr-sched')?.append(fillWarn);

  root.append(
    el('p', { class: 'cxm-cap' }, el('b', { text: '자료 처리 순서' }),
      el('span', { text: '자료가 지식으로 정리되어 AI에게 전달되는 순서입니다.' }),
      //  휴대폰에는 두 번 누르기가 없고 작업 칸도 어둡지 않다 — 이 설명은 컴퓨터에서만 보인다(#6920).
      el('span', { class: 'cxm-cap-more', text: '흰 카드는 저장되는 곳이고, 어두운 칸은 자동으로 하는 작업입니다. 선이 움직이면 그 작업이 실행 중입니다. 작업을 누르면 아래에 기록이 나오고, 두 번 누르면 설정이 열립니다.' })),
    lane,
    panel.root);
  box.replaceChildren(root);
}

// 사각지대 — 어느 증류기에도 안 걸리는 자료. 있으면 증류기 칩 발치에 한 줄.
//  #5147 — 종전엔 이 수를 다 센 뒤에야 지도를 그렸다(/org/distillers 실측 3초 = 표지가 3초 동안 빈 화면). 이제 지도와 함께 읽기 시작하고,
//   지도가 먼저 선 뒤 수가 오면 칩에 붙인다.
async function loadBlindspot(): Promise<HTMLElement | null> {
  try {
    const r: any = await api('/api/ui/org/distillers');
    const n = Number(r?.coverage?.uncovered || 0);
    //  (#5235) 종전 설명은 «이대로 두면 영영 지식이 되지 않습니다» 였는데 #1631 뒤로 사실이 아니다 — 기본 기준으로 나간다.
    return n > 0 ? el('span', { class: 'cxm-mc-x', title: '맡은 증류 업무가 없는 자료입니다. 자동 실행을 할 때마다 기본 기준으로 지식이 됩니다', text: '담당 업무 없는 자료 ' + fmtNum(n) }) : null;
  } catch { return null; }
}
// 셸은 이 이름 하나만 부른다.
export async function renderContextMapScreen(box: HTMLElement): Promise<void> {
  await renderContextMap(box, loadBlindspot());
}

/**
 * «지금 수집·증류» 단추 하나(#5147 → #5159).
 *  종전엔 «지금 수집» · «지금 증류» 둘이었다. 연달아 누르면 증류가 수집보다 먼저 돌아(수집은 뒤에서 수십 초~분이 걸린다)
 *  방금 들어올 자료를 못 보고 끝났다(원준 2026-10-31: "바로 누르면 제대로 안 먹을 것 같다"). 순서는 서버가 잇는다 —
 *  /org/pipeline/run-now 가 **연결된** 수집기(지도의 외부 앱 역과 같은 판정) 전부를 돌리고, 모두 끝나면 증류(자료 → 지식 ·
 *  카테고리 붙이기)를 한 번씩. 곧바로 돌아오고 나머지는 뒤에서 잇는다 — 화면을 떠나도 이어진다.
 *  돌릴 것이 한쪽뿐이면 그 이름(«지금 수집» 또는 «지금 증류»)으로, 둘 다 없으면 단추를 끄고 이유를 툴팁으로 말한다.
 *  (#5235) 증류까지 도는 경우 기본 기준으로 함께 나갈 자료를 누르기 전에 묻는다 — distillJobId 가 그 판정을 읽을 잡이다.
 *   ⚠ 지금 있는 자료로 답한다. 이번 수집이 새로 가져올 자료는 세지 못한다(그래서 툴팁이 그 사실을 함께 말한다).
 *  cut — 가져오기 앱이 꺼져 있어 수집할 수 없다.
 */
export function runNowButtons(collectors: any[], jobs: any[], after: () => void, distillJobId?: string, cut = false): HTMLElement {
  const ids = Array.from(new Set(jobs.filter((j) => j && j.id && j.any_enabled).map((j) => String(j.id))));
  const nc = collectors.length, nd = ids.length;
  const label = nc && nd ? '지금 수집·증류' : nc ? '지금 수집' : '지금 증류';
  const b = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: label }) as HTMLButtonElement;
  if (!nc && !nd) { b.disabled = true; b.title = cut ? '가져오기 앱이 꺼져 있고, 켜진 증류 자동 실행도 없습니다' : '연결된 수집기도, 켜진 증류 자동 실행도 없습니다'; }
  else b.title = nc && nd ? '연결된 수집기 ' + nc + '개가 지금 가져오고, 모두 끝나면 증류가 이어서 한 번 돕니다. 맡은 증류 업무가 없는 자료는 기본 기준으로 함께 나갑니다'
    : nc ? '연결된 수집기 ' + nc + '개가 지금 한 번 가져옵니다(증류 자동 실행이 꺼져 있어 증류는 하지 않습니다)'
    : (cut ? '가져오기 앱이 꺼져 있어' : '연결된 수집기가 없어') + ' 증류만 지금 한 번 돌립니다';
  b.addEventListener('click', async () => {
    b.disabled = true; b.textContent = '시작하는 중…';
    try {
      const opt = distillJobId && ids.includes(String(distillJobId)) ? await askAppUi('confirmDistillRun', String(distillJobId)) : {};
      if (opt === null) return;   // 사람이 멈췄다 — 단추는 finally 가 되돌린다
      const r: any = await api('/api/ui/org/pipeline/run-now', { method: 'POST', body: JSON.stringify({ collector_ids: collectors.map((c) => Number(c.id)), distill_job_ids: ids, ...opt }) });
      const runs: any[] = (r && r.runs) || [];
      const fail = runs.filter((x) => x.error).length, already = runs.filter((x) => x.already_running).length, started = runs.length - fail - already;
      const then = nd ? (nc ? ' 수집이 모두 끝나면 증류를 시작합니다.' : ' 증류를 시작했습니다.') : '';
      toast([nc && started ? `수집기 ${started}개가 수집을 시작했습니다.` : '', nc && already ? `수집기 ${already}개는 이미 수집 중입니다.` : '', then.trim(), fail ? `${fail}개는 시작하지 못했습니다.` : '', '결과는 아래 기록에 나옵니다.'].filter(Boolean).join(' '), fail > 0 && !started && !already);
    } catch (e) {
      toast('시작하지 못했습니다. ' + (e as Error).message, true);
    } finally {
      b.disabled = false; b.textContent = label;
    }
    //  수집·증류는 뒤에서 돈다 — 기록 줄이 생길 즈음 몇 번 다시 읽는다(수집 몇 초 · 증류 1~2분).
    for (const ms of [4000, 30000, 90000, 180000]) setTimeout(after, ms);
  });
  return el('span', { class: 'cxr-now' }, b);
}

/**
 * 증류는 한 단계, 잡은 둘이다(#4194) — 자료 → 지식 잡이 패널 머리의 «증류» 주기를 대표하고, 카테고리 붙이기 잡이 꺼졌거나 없는데
 *  **미분류 지식이 있으면** 그 사실만 한 조각 덧붙인다(칩을 따로 세우면 «수집 · 증류 · 분류 · 점검» 네 단계 줄이 되살아난다).
 */
function distillFillWarn(fillJob: any, fillN: number): HTMLElement | null {
  if (!(fillN > 0 && (!fillJob || !fillJob.any_enabled))) return null;
  return el('span', { class: 'cxh-job-x', title: '미분류 지식 ' + fmtNum(fillN) + '건. 카테고리 붙이기 자동 실행이 ' + (!fillJob ? '없습니다' : '꺼져 있습니다'),
    text: '카테고리 붙이기 ' + (!fillJob ? '미등록' : '꺼짐') });
}
function intervalText(sec: any): string {
  const n = Number(sec) || 0;
  if (!n) return '';
  if (n % 3600 === 0) return n / 3600 + '시간마다';
  if (n % 60 === 0) return n / 60 + '분마다';
  return n + '초마다';
}

// ── 확인할 것 — 사람 손이 필요한 것 전부, 큐 하나 ─────────────────────────────
//  지식 검토(#/knowledge/review) · 카테고리 제안(#/knowledge/classifications) 두 입구를 하나로 모은다(#837 — 처리 화면·저장 경로는 그대로).
//  점검 발견은 #4173 으로 뺐다(아래).
export async function renderContextInbox(box: HTMLElement): Promise<void> {
  box.replaceChildren(skeleton('확인할 것을 세는 중'));
  let d: any = null;
  try { d = await api('/api/ui/org/pipeline'); } catch { d = null; }
  const gates = (d && d.gates) || {};
  const pending = Number(gates.knowledge_pending || 0);
  const proposed = Number(gates.classification_proposed || 0);

  const card = (level: 'warn' | 'note', title: string, line: string, href: string, goLabel: string) =>
    el('div', { class: 'cxh-todo is-' + level },
      el('div', { class: 'cxh-todo-body' }, el('b', { class: 'cxh-todo-t', text: title }), el('p', { class: 'cxh-todo-l', text: line })),
      el('a', { class: 'btn btn-sm ' + (level === 'warn' ? 'btn-primary' : 'btn-ghost'), href, text: goLabel }));

  const tops: HTMLElement[] = [];
  if (pending) tops.push(card('warn', '증류로 만든 지식 ' + fmtNum(pending) + '건 승인 대기',
    'AI 가 쓴 지식이 승인 전이라 검색·세션 전달에서 빠져 있습니다. 승인해야 팀 전체 AI 가 씁니다.', '#/knowledge/review', '승인하기'));
  if (proposed) tops.push(card('note', '카테고리 제안 ' + fmtNum(proposed) + '건',
    'AI 가 카테고리를 제안했지만 확신이 낮아 사람 확인을 기다립니다.', '#/knowledge/classifications', '확인하기'));
  if (!tops.length) tops.push(el('div', { class: 'cxh-allok' },
    el('b', { text: '확인할 것이 없습니다' }), el('span', { text: '승인·카테고리 제안 대기가 모두 비어 있습니다.' })));
  //  #4173 — 「점검이 찾아낸 것」 절은 걷었다. 지금 점검기는 미완성이라 그 결과(발견 수백 건)가 사람을 시끄럽게만 했다.
  //   제대로 만든 점검기가 붙으면(#4174) 필요한 것만 여기로 다시 올린다.
  box.replaceChildren(el('div', { class: 'cxm-inbox' }, el('div', { class: 'cxh-todos' }, ...tops)));
}

/** 상단 트레이 배지 수 — 셸(context.ts)이 탭 줄 오른쪽 트레이에 붙인다. 점검 발견은 세지 않는다(#4173). */
export function inboxCount(d: any): number {
  const g = (d && d.gates) || {};
  return Number(g.knowledge_pending || 0) + Number(g.classification_proposed || 0);
}

// ── 셸로 가는 길(#3830) ─────────────────────────────────────────────────────
//  이 화면은 새 셸의 앱 액자(iframe) 안에서 산다. 다른 앱·구역은 액자 밖이라 location.hash 로는 못 간다 — 셸이 듣는
//  postMessage 로 한 줄 올린다(main.ts: `lively:open-route` 는 그 주소의 탭을 열고, `lively:open-section` 은 레일
//  구역을 고른 뒤 그 구역이 두고 간 자리로 간다). 액자 밖(클래식 셸)이면 그냥 주소로 간다.
//  meAi(#5147) — [AI 계정 연결] 은 탭이 아니라 **창**이다. 새 셸은 주소 `#/me/ai` 를 받으면 그 창을 열고 주소를 되돌린다
//   (v2/main.ts ME_AI_ROUTE). 액자와 셸은 같은 오리진이라 셸의 주소를 직접 바꾼다. 클래식은 [내 AI 계정] 패널 주소로 간다.
type ShellDest = { route: string; section?: 'wiki' | 'sess'; meAi?: boolean };
function goShell(d: ShellDest): void {
  const framed = (() => { try { return window.parent && window.parent !== window; } catch { return false; } })();
  if (d.meAi) {
    if (framed) { try { window.parent.location.hash = '#/me/ai'; return; } catch { /* 셸이 안 받으면 아래 */ } }
    location.hash = '#/system/me-ai';
    return;
  }
  if (framed) {
    try {
      window.parent.postMessage(d.section ? { type: 'lively:open-section', section: d.section } : { type: 'lively:open-route', href: d.route }, location.origin);
      return;
    } catch { /* 부모가 안 받으면 아래 폴백 */ }
  }
  location.hash = d.route;
}
