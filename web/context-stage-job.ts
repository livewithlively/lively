// context-stage-job.ts — 파이프라인 단계의 「자동 실행」 판(구 '언제 도나' 카드). 수집·증류(자료 레인·카테고리 붙이기 레인)·관리 공용.
//
//  왜 한 곳으로 모았나(#1618): 단계마다 실행 제어의 수준이 제각각이었다 —
//   · 수집: 수집기를 켜면 잡이 자동 생성·활성(syncCollectorJob). 사람이 잡을 의식할 일이 없다.
//   · 증류: 화면에 '만들기' 버튼은 있었지만 **꺼진 채로** 만들고, 다시 '켜기'를 눌러야 했다.
//   · 분류: 만들기 버튼이 없고 "[설정 ▸ 자동화]에서 만드세요"라는 **문장만** 있었다.
//   · 관리: 카드 자체가 없었다 — 관리기를 켜면 초록 점이 켜지고, 그게 곧 '돈다'로 읽혔다.
//  마지막 것이 실제로 우리를 물었다: dev 게이트웨이가 관리기 3개를 켠 채 run_managers 잡 없이 8일을 보냈고,
//  화면은 그동안 초록 점 3개를 보여줬다. 그 셋은 결정적 SQL 판정이라 **비용 0으로 돌 수 있는 것**이었다.
//
//  그래서 이 카드가 지는 계약 셋:
//   ① **'설정했다'와 '돈다'를 절대 같은 신호로 만들지 않는다.** 잡이 없거나 꺼져 있으면 그 사실이 첫 줄이다.
//   ② **여기서 끝난다.** 만들기·켜고끄기·주기·의뢰자·지금 실행이 전부 이 카드 안에 있다. 종전엔 이 중
//      절반이 [설정 ▸ 자동화]에 있어 단계를 보다가 다른 탭으로 나가야 했다 — 나가면 앞뒤(무엇이 밀렸나)를
//      못 보고, 돌아올 때 자기가 뭘 하려 했는지 잃는다.
//   ③ **만들면 켠다.** 꺼진 채 만드는 건 ①이 경고하는 바로 그 상태를 손수 만드는 일이다. 끄고 싶으면
//      같은 카드의 토글이 한 번에 끈다(만들 때 두 번 누르게 하는 것보다 끌 때 한 번 누르게 하는 게 낫다).
//
//  권한: cron 은 #3872(대표 결정 2026-09-12)로 구성원 scope=memory 다 — 증류기 기준을 세우는 사람이 돌리기도 한다.
//   조회가 실패하면 카드가 그 사실을 정직하게 말하고 끝낸다(빈 카드·거짓 초록 금지).
import { api, el, loadPersonDirectory, personSelect, relTime, sv, toast } from './core.js';
import { effectiveRunner, pickLabel, type PickPerson } from './lib/person-pick.js';
import { pickStageJob, stageOffTargets } from './lib/stage-job-pick.js';
import { whyStopped } from './app-off.js';

/** 한 단계의 실행 잡 명세. actions 는 '이 단계의 잡으로 인정할 action' 목록(앞이 현행 권장 경로). */
function statusWord(st: unknown): string {
  const s = String(st || '');
  return s === 'ok' ? '성공' : s === 'running' ? '진행 중' : s === 'canceled' ? '중지됨'
    : s === 'skipped' ? '건너뜀'   // 앞 실행이 아직 도는 중이라 이번 회차를 건너뛴 것 — 실패가 아니다(scheduler/engine)
    : s ? '실패' : '';
}

export interface StageJobSpec {
  /** 카드 문구에 그대로 박히는 단계 이름 — '증류'·'카테고리 붙이기'·'관리'·'수집'. */
  stage: string;
  /** 카드 제목(기본 «자동 실행»). 한 화면에 카드가 둘 설 때 가른다(#4194 — 증류기 탭: 자료 → 지식 · 카테고리 붙이기). */
  title?: string;
  actions: string[];
  /**
   * action 만으로는 이 단계의 잡을 못 가릴 때의 추가 필터(id 기준).
   *  ⚠ 수집이 그렇다: `connector_sync` 를 쓰는 잡이 두 계보다 — 수집기가 소유하는 `collector-<id>` 와,
   *  구 커넥터 축의 `sync-<system>`. 후자를 이 카드가 집으면 **엉뚱한 잡을 켜게 된다** — 실제로
   *  sync-clickup 은 2026-08-05 에 커넥터가 꺼진 채로 홀로 돌며 사람이 지운 space·folder·list 를
   *  4분마다 되살린 전력이 있어(#1534) 비활성 상태로 봉인해 둔 잡이다. 그걸 '수집 자동 실행 켜기'로
   *  되살리면 그 사고를 이 화면이 재현한다.
   */
  matchId?: (id: string) => boolean;
  /** 없으면 '만들기'를 제안하지 않는다(수집처럼 다른 설정이 잡을 소유하는 단계). */
  create?: { id: string; label: string; action: string; params?: Record<string, unknown>; interval_sec: number; note: string };
  /** 잡이 하나도 없을 때 — 왜 이게 문제인지 한 줄. */
  missingLine: string;
  /**
   * 찾은 잡이 **지금 이 조직에서 돌 수 없는** 상태인가 — 돌 수 없으면 그 이유, 아니면 null.
   *
   * ⚠ 왜 필요한가: 잡이 '있다'와 '돌 수 있다'는 다르다. 신규 워크스페이스에는 구 세션주입판
   *  (classify_knowledge·distill_sources)이 **꺼진 채 시드**돼 있는데, 그건 params.session 이 필수라
   *  상시 세션을 먼저 등록하지 않으면 켜는 순간 매 틱 error 를 낸다("타깃 상시 세션 미설정").
   *  이걸 모르면 카드는 "꺼져 있어 안 돕니다 [켜기]"라는 **못 지킬 약속**을 하게 된다 — 눌러도 안 돌고,
   *  사람은 자기가 뭘 잘못했는지 모른다. 그래서 그런 잡엔 '켜기' 대신 **현행 경로로 전환**을 준다.
   */
  unrunnable?: (job: any) => string | null;
  /** 잡을 이 화면이 만들지 않는 단계의 안내(수집: 수집기를 켜면 자동). */
  managedElsewhere?: string;
  /**
   * 상태만 보여 주고 손대지 않는다(수집). 잡의 주인이 따로 있는 단계에서 이 카드가 켜고/끄면
   *  주인(수집기 enabled → syncCollectorJob)과 어긋난 상태가 만들어진다 — 수집기는 꺼졌는데 싱크 잡만
   *  켜져 있는, 위 #1534 와 같은 모양이 된다. 그래서 조작은 주인에게 맡긴다.
   */
  readOnly?: boolean;
  /**
   * 켜면 매 주기 AI 가 실제로 도는 단계인가 — **만들기 버튼 옆 비용 안내**에만 쓴다.
   *  ⚠ 의뢰자 필요 여부 판정에는 쓰지 마라. 그건 단계가 아니라 **그 잡의 action** 이 정한다
   *  (같은 단계에도 의뢰자가 필요 없는 세션주입판이 있다 — 아래 판정부 주석).
   */
  usesAi?: boolean;
  /** 이 단계의 기계 이름(수집기…) — 여러 개가 각자 도는 읽기 전용 단계의 문장에 쓴다(「켜진 수집기 3개가 …」). */
  unitName?: string;
  /**
   * 켜진 잡이 여럿일 때 **대표로 보여 줄 잡**의 조건(#4052 후속, lib/stage-job-pick). 없으면 목록 순 첫 켜진 잡.
   *  조건을 만족하는 잡이 여럿이면 create.id(정본)가 먼저다. 증류가 쓴다 — 한 레인 전용 잡(local-files 10분)이 목록 앞에 오면
   *  카드가 그 주기로 말하고 그 잡만 껐다.
   */
  prefer?: (job: any) => boolean;
  /**
   * [지금 한 번 실행] 직전에 부른다 — 돌려준 값을 실행 요청 본문으로 보내고, null 이면 실행하지 않는다.
   *  증류가 쓴다(#5235) — 기본 기준으로 함께 나갈 자료를 누르기 전에 보인다(apps/builtin/distill/ui/run-check.ts).
   */
  beforeRun?: (job: any) => Promise<Record<string, unknown> | null>;
}

/** 주기 선택지 — 초 단위. 분 단위 임의 입력 대신 고른다(60초 미만은 서버가 거부하므로 애초에 못 고르게). */
const INTERVALS: Array<[number, string]> = [
  [600, '10분마다'], [1800, '30분마다'], [3600, '1시간마다'],
  [10800, '3시간마다'], [21600, '6시간마다'], [86400, '하루에 한 번'],
];

function intervalText(sec: number): string {
  const hit = INTERVALS.find(([s]) => s === sec);
  if (hit) return hit[1];
  return sec >= 3600 ? `${Math.round(sec / 3600)}시간마다` : `${Math.max(1, Math.round(sec / 60))}분마다`;
}

/** 주격 조사 — 단계 이름이 받침으로 끝나면 '이', 아니면 '가'. ('수집가 돌지 않습니다'가 사람으로 읽혔다.) */
function subj(word: string): string {
  const last = word.charCodeAt(word.length - 1);
  const hangul = last >= 0xac00 && last <= 0xd7a3;
  return word + (hangul && (last - 0xac00) % 28 !== 0 ? '이' : '가');
}

/** 카드 안에서 잡을 부분수정한다 — 서버가 COALESCE 패치라 보낸 키만 바뀐다(cron-store.ts updateCronJob). */
async function patch(id: string, body: Record<string, unknown>): Promise<void> {
  await api('/api/ui/cron', { method: 'POST', body: JSON.stringify({ id, ...body }) });
}

/**
 * 단계의 「자동 실행」 판을 그린다(구 '언제 도나' 카드). rerender = 변경 후 그 단계 화면을 다시 그리는 콜백
 *  (잡 상태가 단계 요약·잔량 문구를 바꾸므로 카드만 갱신하면 화면이 서로 다른 말을 한다).
 *
 *  #3830(2026-09-10 원준 "비개발자 기준 · 수집기 탭 이상 수준으로") — 수집기·증류기 목록과 같은 문법으로 다시 그렸다.
 *   · 잡 id(`collector-1`·`distill-sources-headless`)를 화면 글자에서 뺐다 — 뜻이 개발자에게만 있어 시계 타일의 툴팁으로만.
 *   · "잡"·"의뢰자" 같은 말을 쓰지 않는다. 상태는 한 문장(「30분마다 자동으로 돕니다 · 마지막 실행 12분 전 · 성공」).
 *   · 켜고 끄기는 스위치 하나(DS §6.4). 위 계약 ①②③은 그대로다 — 모양과 말만 바뀌었다.
 */
export async function stageJobCard(spec: StageJobSpec, rerender: () => void): Promise<HTMLElement> {
  const pill = el('span', { class: 'cxc-state', hidden: true });
  const line = el('p', { class: 'cxr-line' });
  const acts = el('div', { class: 'cxr-acts' });
  const tile = el('span', { class: 'svc-tile cxc-tile cxc-tile-machine', 'aria-hidden': 'true' }, clockIcon());
  const card = el('section', { class: 'cxr-job', 'aria-label': `${spec.stage} 자동 실행` },
    el('div', { class: 'cxr-head' }, tile,
      el('div', { class: 'cxr-main' }, el('div', { class: 'cxc-t' }, el('b', { class: 'cxr-t', text: spec.title || '자동 실행' }), pill), line),
      acts));
  const setState = (on: boolean, text: string) => {
    pill.hidden = false;
    pill.className = 'cxc-state' + (on ? ' is-on' : '');
    pill.replaceChildren(el('span', { class: 'cxc-state-dot', 'aria-hidden': 'true' }), el('span', { text: on ? '켜짐' : '꺼짐' }));
    line.textContent = text;
  };
  const note = (kids: any[], warn = false) => { card.append(el('div', { class: 'cxr-note' + (warn ? ' is-warn' : '') }, ...kids)); };
  const lastRun = (j: any) => (j && j.last_run_at)
    ? ` · 마지막 실행 ${relTime(j.last_run_at)}${statusWord(j.last_status) ? ' · ' + statusWord(j.last_status) : ''}`
    : ' · 아직 실행한 적 없음';
  const turnOn = async (btn: HTMLButtonElement, c: NonNullable<StageJobSpec['create']>) => {
    btn.disabled = true;
    try {
      await patch(c.id, { label: c.label, action: c.action, params: c.params ?? {}, interval_sec: c.interval_sec, enabled: true, note: c.note });
      toast(`${spec.stage} 자동 실행을 켰습니다`); rerender();
    } catch (e) { toast('자동 실행을 켜지 못했습니다. ' + (e as Error).message, true); btn.disabled = false; }
  };

  let jobs: any[] = [];
  try { const r = await api('/api/ui/cron?view=all'); jobs = (r && r.jobs) || []; }
  catch {
    // 못 읽었다 — 조용히 비우면 '없음'으로 오독되므로 사정을 말한다(cron 은 #3872 로 구성원 scope=memory — 권한 탓이 아니다).
    line.textContent = `${spec.stage} 자동 실행 상태를 불러오지 못했습니다. 잠시 뒤 다시 열어 보세요.`;
    return card;
  }

  // 같은 단계에 구·신 액션이 함께 있으면 **켜진 것**이 현행이다(둘 다 꺼져 있으면 권장 액션 순).
  //  matchId 가 있으면 같은 action 을 쓰는 남의 계보를 먼저 걷어낸다(수집의 sync-<system> — 위 주석).
  const found = spec.actions.map((a) => jobs.filter((j) => j.action === a)).flat()
    .filter((j) => !spec.matchId || spec.matchId(String(j.id)));
  const job = pickStageJob(found, spec.prefer, spec.create?.id);

  // ── 없다 ──────────────────────────────────────────────────────────────
  if (!job) {
    setState(false, spec.missingLine);
    if (spec.managedElsewhere) { note([el('span', { text: spec.managedElsewhere })]); return card; }
    if (!spec.create) return card;
    const c = spec.create;
    const mk = el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: `${intervalText(c.interval_sec)} 자동 실행 켜기` }) as HTMLButtonElement;
    mk.addEventListener('click', () => { void turnOn(mk, c); });
    acts.append(mk);
    if (spec.usesAi) note([el('span', { text: '켜면 정한 주기마다 AI가 실제로 돌아 비용이 듭니다. 켠 뒤에 주기를 늦추거나 언제든 끌 수 있습니다.' })]);
    return card;
  }
  tile.setAttribute('title', '자동 실행 ID: ' + (found.length === 1 ? String(job.id)
    : `${found.length}개: ` + found.slice(0, 3).map((j) => j.id).join(', ') + (found.length > 3 ? ' …' : '')));

  // ── 읽기 전용(수집) — 잡의 주인이 따로 있다. 여러 개가 각자 돌므로 합쳐서 한 문장으로 말한다. ──
  if (spec.readOnly) {
    const onJobs = found.filter((j) => j.enabled);
    const latest = found.filter((j) => j.last_run_at)
      .sort((a, b) => String(b.last_run_at).localeCompare(String(a.last_run_at)))[0];
    const unit = spec.unitName, by = onJobs[0]?.stopped_by;   // 맡은 앱이 꺼져 있으면 켜진 예약도 실행하지 않는다
    if (by) setState(false, whyStopped(by) + lastRun(latest));
    else setState(onJobs.length > 0, (onJobs.length
      ? `켜진 ${unit ? unit + ' ' : ''}${onJobs.length}개가 각자 정한 주기로 자동으로 돕니다`
      : `켜진 ${unit ? subj(unit) : '것이'} 없어 ${subj(spec.stage)} 돌지 않습니다`) + lastRun(latest));
    if (spec.managedElsewhere) note([el('span', { text: spec.managedElsewhere })]);
    return card;
  }

  // 돌 수 없는 잡(구 세션주입판 등) — '켜기'를 주면 안 된다. 눌러도 매 틱 error 를 낼 뿐이다.
  //  대신 현행 경로(create 명세 = 헤드리스판)로 **전환**을 준다. 구 잡은 꺼진 채 남겨 둔다(남의 설정을 대신 지우지 않는다).
  const blocked = spec.unrunnable?.(job) ?? null;
  if (blocked && spec.create && spec.create.id !== job.id) {
    const c = spec.create;
    setState(false, blocked);
    const sw = el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: '지금 방식으로 자동 실행 켜기' }) as HTMLButtonElement;
    sw.addEventListener('click', () => { void turnOn(sw, c); });
    acts.append(sw);
    note([el('span', { text: '지금 등록된 옛 방식은 꺼진 채로 둡니다. 나중에 늘 켜 둔 AI 세션을 연결해 쓰고 싶으면 그때 켜세요.' })]);
    return card;
  }

  // ── 있다 — 한 문장 + [주기][지금 한 번 실행][스위치]. 여기서 끝나야 [설정 ▸ 자동화]로 나갈 일이 없다. ──
  const cur = Number(job.interval_sec || 0);
  //  꺼져 있으면 그게 첫 문장이다 — 잔량이 0이어도 '깨끗함'이 아니라 '멈춤'이다.
  setState(!!job.enabled, (job.enabled ? `${intervalText(cur)} 자동으로 돕니다` : `꺼져 있어 ${subj(spec.stage)} 돌지 않습니다`) + lastRun(job));

  const sel = el('select', { class: 'cxc-in cxr-sel', 'aria-label': `${spec.stage} 실행 주기` }) as HTMLSelectElement;
  const opts = INTERVALS.some(([s]) => s === cur) ? INTERVALS : [...INTERVALS, [cur, intervalText(cur)] as [number, string]];
  for (const [sec, label] of opts.sort((a, b) => a[0] - b[0])) {
    sel.append(el('option', { value: String(sec), text: label, ...(sec === cur ? { selected: 'selected' } : {}) }));
  }
  sel.addEventListener('change', async () => {
    const next = Number(sel.value);
    sel.disabled = true;
    try { await patch(job.id, { interval_sec: next }); toast(`주기를 ${intervalText(next)}로 바꿨습니다`); rerender(); }
    catch (e) { toast('주기를 바꾸지 못했습니다. ' + (e as Error).message, true); sel.disabled = false; sel.value = String(cur); }
  });

  // '지금 실행' — 설정 직후 "이게 진짜 도나"를 그 자리에서 확인하는 길. 이게 없으면 다음 주기까지
  //  사람이 화면을 믿고 기다려야 하는데, 그 믿음이 틀렸던 게 이 카드의 출발점이다.
  const run = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '지금 한 번 실행' }) as HTMLButtonElement;
  run.addEventListener('click', async () => {
    run.disabled = true;
    run.textContent = '실행 중…';
    try {
      const body = spec.beforeRun ? await spec.beforeRun(job) : {};
      if (body === null) { run.disabled = false; run.textContent = '지금 한 번 실행'; return; }
      const r = await api(`/api/ui/cron/${encodeURIComponent(job.id)}/run`, { method: 'POST', body: JSON.stringify(body) });
      const st = (r && (r.status || r.last_status)) || 'ok';
      toast(st === 'error' ? '실행했지만 오류가 났습니다. 마지막 실행 상태를 보세요'
        : st === 'skipped' ? '다른 실행이 끝나지 않아 이번에는 실행하지 않았습니다. 그 실행이 끝난 뒤 다시 눌러 주세요'
        : `${spec.stage}를 한 번 실행했습니다`, st === 'error');
      rerender();
    } catch (e) { toast('실행하지 못했습니다. ' + (e as Error).message, true); run.disabled = false; run.textContent = '지금 한 번 실행'; }
  });

  const sw = el('input', { type: 'checkbox', class: 'cxc-sw', role: 'switch', 'aria-label': `${spec.stage} 자동 실행 켜기` }) as HTMLInputElement;
  sw.checked = !!job.enabled;
  sw.addEventListener('change', async () => {
    const next = sw.checked;
    sw.disabled = true;
    //  끌 때는 이 단계의 켜진 잡 **전부**를 끈다(#4052 후속) — 대표 하나만 끄면 같은 일을 하는 다른 잡이 계속 돌아
    //   다시 그려도 «켜짐» 이고, 사람은 끈 줄 알았는데 AI 비용이 난다. 켤 때는 대표 하나만(꺼 둔 다른 잡은 되살리지 않는다).
    const targets = next ? [job] : stageOffTargets(found, job);
    try {
      for (const t of targets) await patch(t.id, { enabled: next });
      toast(targets.length > 1 ? `${spec.stage} 자동 실행 ${targets.length}개를 ${next ? '켰' : '껐'}습니다.` : `${spec.stage} 자동 실행을 ${next ? '켰' : '껐'}습니다.`);
      rerender();
    } catch (e) {
      //  여럿을 끄다 중간에 실패하면 일부만 꺼졌다 — 추측으로 되돌리지 말고 다시 그려 실제 상태를 보인다.
      toast('자동 실행 설정을 바꾸지 못했습니다. ' + (e as Error).message, true); sw.checked = !next; sw.disabled = false;
      if (targets.length > 1) rerender();
    }
  });
  acts.append(sel, run, sw);

  if (job.enabled && job.last_status && !['ok', 'running', 'canceled'].includes(String(job.last_status))) {
    note([el('span', { say: '마지막 실행이 실패했습니다. [지금 한 번 실행]을 눌러 확인해 보세요.' })], true);
  }

  // ── 실행 계정 — 헤드리스 단계의 숨은 전제. 없으면 매 주기 HEADLESS_REQUESTER_MISSING 으로 죽는다.
  //  ⚠ 판정은 **그 잡의 action** 으로 한다(단계로 하면 안 된다) — 같은 단계의 구 세션주입판은 params.session 으로 돌아
  //   계정이 필요 없다. 단계로 판정했더니 정상 동작 중인 세션주입 잡에 "매번 실패합니다"라는 거짓 경고가 붙었다.
  if (String(job.action || '').endsWith('_headless')) card.append(await runnerNote(spec.stage, job, rerender));
  return card;
}

/**
 * 이 자동 실행이 **누구의 이름으로** 도는지 — 자료를 읽는 권한의 주인이다. 이름으로 말하고, 그 자리에서 바꾸게 한다(#4052).
 *  쓰는 AI 계정은 그 사람의 것만이 아니다(#6830) — 업무를 맡은 에이전트에 할당된 계정과 워크스페이스 계정도 쓴다. 차례는 src/ai-accounts/duty · delegate 가 정한다.
 *
 *  종전엔 «AI는 sangmin-yoon 의 계정으로 돌고…» 처럼 구성원 id 를 그대로 보였고, 정해지지 않았으면 [내 계정(id)으로
 *   정하기] 단추 하나뿐이었다 — 다른 사람으로 정할 길이 없었고, 그 id 가 누구인지 볼 화면도 없었다(상민님 2026-09-17).
 *
 *  보이는 계정은 **서버가 실제로 쓰는 것**과 같아야 한다 — 순서는 scheduler/actions/_headless.resolveJobRunner 그대로:
 *   ① 이 자동 실행에 정한 계정(params.requester) → ② 워크스페이스 실행 계정(context_job_policy.runner_member)
 *   → ③ 자동 실행을 만든 사람(created_by). 종전 카드는 ②를 건너뛰어, 워크스페이스 설정으로 도는 잡을 «만든 사람» 계정으로 보였다.
 *  ⚠ 레인(증류기·분류기·관리기)이 자기 실행 계정을 정했으면 그 레인은 **그 계정으로** 돈다 — 그 사실은 레인 설정 칸이 말한다.
 *  고르는 칸의 값은 ①이다. 비우면 ②·③을 따르고, 그 이름을 칸의 빈 글로 보인다.
 *  ③이 명부에 없는 계정이면(매니지드에선 운영 계정이 잡을 심는다) 경고한다 — 그 계정엔 AI 자격이 없어 실제로는 돌지 않는다.
 */
async function runnerNote(stage: string, job: any, rerender: () => void): Promise<HTMLElement> {
  const explicit = String((job.params && job.params.requester) || '').trim();
  const [runner, people] = await Promise.all([
    api('/api/ui/me/headless').then((r: any) => (r && r.runner) || null).catch(() => null),
    loadPersonDirectory('people').catch((): PickPerson[] | null => null),
  ]);
  const wsId = String((runner && runner.member) || '').trim();
  const creator = String(job.created_by || '').trim();
  const known = (id: string): boolean => !people || !!pickLabel(people, id)?.known;   // 명부를 못 읽었으면 경고하지 않는다
  const nameOf = (id: string): string => {
    const lab = people ? pickLabel(people, id) : null;
    if (lab && lab.known) return lab.name;
    return id === wsId && runner && runner.name ? String(runner.name) : id;
  };
  const fallback = effectiveRunner({ workspace: wsId, creator })?.id ?? '';
  const effective = effectiveRunner({ explicit, workspace: wsId, creator })?.id ?? '';

  //  빈 칸의 글 — 비웠을 때 **실제로** 누구로 도는지. 그 계정이 명부에 없으면(매니지드 운영 계정 admin 등) 이름 대신
  //   «돌 계정이 없다» 고 말한다 — «비워 두면 … admin» 은 그 계정으로 멀쩡히 돈다고 읽힌다(프리뷰 실측).
  const emptyText = !fallback ? '누구의 계정으로 돌릴지 고르세요'
    : !known(fallback) ? '비워 두면 실행할 계정이 없습니다. 골라 주세요'
    : wsId ? `비워 두면 워크스페이스 기본: ${nameOf(wsId)}`
    : `비워 두면 자동 실행을 켠 사람: ${nameOf(creator)}`;
  const pick = personSelect({
    value: explicit,
    label: `${stage} 실행 계정`,
    emptyText,
    onChange: async (id) => {
      const params: Record<string, unknown> = { ...(job.params || {}) };
      if (id) params.requester = id; else delete params.requester;
      try {
        await patch(job.id, { params });
        toast(id ? `실행 계정을 ${nameOf(id)} 님으로 정했습니다`
          : fallback && known(fallback) ? `이 자동 실행의 실행 계정을 비웠습니다. ${nameOf(fallback)} 님의 권한으로 실행합니다`
          : '실행 계정을 비웠습니다');
        rerender();
      } catch (e) { toast('실행 계정을 바꾸지 못했습니다. ' + (e as Error).message, true); pick.set(explicit); }
    },
  });

  let text: string;
  let warn = false;
  if (!effective) {
    text = '실행할 AI 계정이 정해지지 않아 돌지 않습니다. 누구의 계정으로 돌릴지 골라 주세요.';
    warn = true;
  } else if (!known(effective)) {
    text = `구성원 목록에 없는 계정(${effective})으로 실행하게 되어 있습니다. 그 계정에 AI 로그인이 없으면 실행되지 않습니다. 사람을 골라 주세요.`;
    warn = true;
  } else {
    text = `AI는 ${nameOf(effective)} 님의 권한으로 자료를 읽고, 에이전트에 할당된 계정과 워크스페이스 계정, ${nameOf(effective)} 님의 계정을 씁니다.`;
  }
  return el('div', { class: 'cxr-note cxr-runner' + (warn ? ' is-warn' : '') },
    el('span', { class: 'cxr-runner-t', text }),
    el('div', { class: 'cxr-runner-pick' }, pick.el));
}

function clockIcon(): SVGElement {
  const n = sv('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  n.append(sv('circle', { cx: 12, cy: 12, r: 9 }), sv('path', { d: 'M12 7v5l3 2' }));
  return n;
}
