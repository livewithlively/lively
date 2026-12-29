// 휴지통 화면(#/trash). 네 탭(AI 세션 · 프로젝트 · 자료 · 지식)으로 가르고 되돌리거나 완전히 지운다.
//  세션과 프로젝트는 셸이 준 목록에서 고르고, 지식 · 자료 · 옛 길로 지운 프로젝트는 이 화면이 받는다.
//  파괴 동사는 행 안 코랄 글자(진입점) → 확인창의 코랄 채움(확정) 하나뿐. 채운 파랑은 화면에 0개(P1 컬러 예산).
//  완전 삭제가 무엇까지 지우는지는 셸의 확인창과 서버가 정한다(web/session-actions.ts · #1850 P2~P4) — 여기는 그 창을 부를 뿐이다.
import {
  api, confirmSessionPurge, confirmSessionPurgeLocal, confirmSessionPurgeMany, eulReul, invalidateTrashCounts, isLooseTrashedSess, isTrashedProj, isTrashedSess, projName,
  purgedToast, purgeSessionRecord, sessionNames, sessionTrashOp, sessText, setTrashConfirmSkipped, setTrashCounts, trashConfirmSkipped, type Proj, type Sess, type V2Data,
} from '@lively/shell';
import {
  confirmDialog, el, fillSlide, fillWhere, fmtSize, guard, holdButton, projIcon, renderMarkdown, replaceKids, rowCheck as cb, sessDot as dot, sessIcon, showCtxMenu, toast, when, whenCell,
} from '@lively/ui';
import {
  auditProjItems, bundleOpen, extraCountsOf, fileTrashUrl, groupByProject, knowItems, levelLabel, matchesQuery, pickInitialTab, srcItems, TRASH_TABS,
  type DeletedEntry, type SrcItem, type TabCounts, type TrashedFile, type TrashTab,
} from './tabs.js';

const PAGE = 50;
const DOC_TYPE: Record<string, string> = { decision: '결정', concept: '개념', 'how-to': '절차', reference: '참조', research: '조사', entity: '사람·조직' };

// ── 화면 상태(모듈 수준) ──
//  셸이 목록을 새로 받을 때마다(그리고 되돌리기·완전 삭제 뒤) renderTrash 를 통째로 다시 부르므로, 클로저에 두면 고른 것·검색어·
//  초점·[더 보기]가 20초마다 증발한다(프리뷰 실측 2026-08-27).
const TAB_STORE = 'lively_v2_trash_tab';
const savedTab = (): unknown => { try { return localStorage.getItem(TAB_STORE); } catch { return null; } };
const trashUi = {
  tab: null as TrashTab | null,          // null = 아직 안 정함(첫 그림에서 pickInitialTab)
  q: '', shown: PAGE, sel: new Set<string>(),
  projOpen: new Map<number, boolean>(),  // 프로젝트 안 세션 목록을 사람이 편/접은 기록
  oldOpen: false,                        // 「이름·본문만 되살릴 수 있는 것」 구역
  know: null as string | null,           // 지식 탭에서 읽고 있는 문서(name)
};

// ── 휴지통의 나머지 재료(#3778) — 지식·자료·옛 길로 지운 프로젝트. 세션·프로젝트(data)와 달리 셸의 20초 결에 안 실린다. ──
//  이 화면이 설 때만 받는다(아래 주기). 못 받았으면 직전 판을 그대로 두고,
//  한 번도 못 받았으면 화면이 «확인하지 못했어요» 라고 말한다 — 빈 목록을 «없다» 로 단언하지 않는다.
let extras: { deleted: DeletedEntry[]; files: TrashedFile[] } | null = null;
let extrasAt = 0;
let extrasLoading = false;
let extrasFailed = false;
type Origin = 'knowledge' | 'source' | 'project' | 'file';
let failedOrigins = new Map<Origin, number>();
const origins: Record<TrashTab, Origin[]> = { know: ['knowledge'], src: ['source', 'file'], proj: ['project'], sess: [] };
const incomplete = (tab: TrashTab): boolean => origins[tab].some(name => failedOrigins.has(name));
//  ⚠ 주기 = 60초. 이 목록은 감사 표를 훑는 조회라 셸의 20초 결마다 부르지 않는다(#1851 2차 때의 규율). 되돌리기·완전 삭제 뒤에는
//   refresh() 가 시각을 0 으로 돌려 바로 다시 받는다. 실패도 같은 주기를 탄다 — 안 그러면 «실패 → 다시 그림 → 곧바로 재시도» 가 쉬지 않고 돈다.
const EXTRAS_TTL_MS = 60_000;
let repaintExtras: () => void = () => {};   // 받는 사이 화면을 떠났다 돌아오면 자리가 바뀌므로, 끝났을 때 마지막에 그린 화면을 고친다
function ensureExtras(repaint: () => void): void {
  repaintExtras = repaint;
  if (extrasLoading || ((extras || extrasFailed) && Date.now() - extrasAt <= EXTRAS_TTL_MS)) return;
  extrasLoading = true;
  //  ★ 받은 것을 그 종류로 **다시 거른다** — entity 필터를 모르는 옛 서버(배포가 도는 동안의 API · dev)는 그 인자를 말없이 무시하고
  //   전부를 돌려준다. 안 거르면 세 번 받은 같은 목록이 합쳐져 줄이 세 벌씩 선다(프리뷰 실측 2026-09-20: 지식 43건이 129건으로).
  // 오류가 난 원본만 제외한다. 권한이 바뀐 뒤에는 직전 목록과 지식 본문을 되살리지 않는다.
  const failed = new Map<Origin, number>();
  async function entries<T>(origin: Origin, url: string): Promise<T[]> {
    try {
      const data = await api(url, { cache: 'no-store' });
      if (!Array.isArray(data?.entries)) throw new Error('목록을 읽을 수 없습니다.');
      return data.entries;
    } catch (error) {
      failed.set(origin, Number((error as { status?: number })?.status) || 0);
      return [];
    }
  }
  const list = (entity: 'project' | 'knowledge' | 'source'): Promise<DeletedEntry[]> =>
    entries<DeletedEntry>(entity, '/api/ui/deleted?limit=500&entity=' + entity).then(rows => rows.filter((e) => e.entity === entity));
  const fileList = entries<TrashedFile>('file', '/api/ui/source-trash');
  void Promise.all([list('knowledge'), list('source'), list('project'), fileList])
    .then(([k, s, p, f]) => {
      extras = { deleted: [...k, ...s, ...p], files: f }; extrasAt = Date.now(); extrasFailed = false;
      failedOrigins = failed;
      if (failed.has('knowledge')) previewCache.clear();
      //  사이드바 「휴지통 N」에 이 화면이 센 값을 그대로 준다 — 배지와 탭 숫자가 어긋나지 않는다. 파일 목록을 못 받았으면 주지 않는다(0 이라 단언하지 않는다).
      if (!failed.size) setTrashCounts(extraCountsOf(extras.deleted, extras.files));
    })
    .catch(() => { extrasFailed = true; extrasAt = Date.now(); })
    .finally(() => { extrasLoading = false; repaintExtras(); });
}
//  지식 읽기 칸의 본문 — 한 번 읽은 것은 다시 안 부른다. null = 못 읽음(지워졌거나 권한 없음).
const previewCache = new Map<string, { title: string; body_md: string; truncated: boolean } | null>();

// ══════════════════════════════════ 휴지통 ══════════════════════════════════
//  안 D(원준 2026-09-20 "D로 해서 매니지드까지") — **네 탭으로 하드하게 가르고, 탭마다 그 종류의 원래 생김새로.**
//   · AI 세션  — 있던 프로젝트로 묶은 줄(「지난 세션」 화면과 같은 묶음 문법)
//   · 프로젝트 — 폴더 한 덩이 + 함께 들어간 세션. 아래에 옛 길로 지운 것(이름·본문만 되살릴 수 있는 것)
//   · 자료     — 썸네일 격자(자료 앱과 같은 결)
//   · 지식     — 왼쪽 목록 + 오른쪽 읽기 칸(지우기 전에 본문을 읽는다)
//  종전 안 A 의 곁칸은 걷었다 — 「안에 든 것」은 탭 안에서 말한다(프로젝트 = 세션 목록, 지식 = 본문). 세션이 남긴 결과물은
//  [완전 삭제…] 창이 이름까지 보여 준다(confirmSessionPurge* — 판정은 그대로 #1850 P2~P4).
//  잣대(무엇이 어느 탭에 서나 · 묶는 법 · 처음 설 탭)는 tabs.ts(순수, scripts/trash-tabs.test.mjs).
export function renderTrash(host: HTMLElement, data: V2Data, changed: () => void, requested?: TrashTab): void {
  const ui = trashUi;
  if (requested && requested !== ui.tab) {
    ui.tab = requested; ui.shown = PAGE; ui.q = ''; ui.sel.clear();
  }
  // ── 재료 ──
  const ss = data.sessions.filter(isLooseTrashedSess).sort((x, y) => String(y.trashedAt || '').localeCompare(String(x.trashedAt || '')));
  const tps = data.projects.filter((p) => isTrashedProj(p)).sort((x, y) => String(y.trashed_at || '').localeCompare(String(x.trashed_at || '')));
  const bundleOf = (p: Proj): Sess[] => data.sessions.filter((s) => isTrashedSess(s) && Number(s.trashedWith) === p.id).sort((a, b) => b.lastSeen - a.lastSeen);
  const oldProj = extras ? auditProjItems(extras.deleted) : [];
  const srcs = extras ? srcItems(extras.deleted, extras.files) : [];
  const knows = extras ? knowItems(extras.deleted) : [];
  const counts: TabCounts = { sess: ss.length, proj: tps.length + oldProj.length, src: srcs.length, know: knows.length };
  if (!ui.tab) ui.tab = pickInitialTab(savedTab(), counts);
  const tab = ui.tab;
  const T = TRASH_TABS.find((t) => t.key === tab)!;
  const sessName = (s: Sess): string => sessText(s, projName(data, s.projectId)).main || s.label || s.id;
  const refresh = (): void => { extrasAt = 0; invalidateTrashCounts(); changed(); };

  type Item = { kind: 'project'; key: string; at: string; p: Proj; bundle: Sess[] } | { kind: 'session'; key: string; at: string; s: Sess };

  // 세션 하나는 이름이 둘(박스 id·대화 uuid)이라 서버 응답을 이름이 아니라 **세션 단위**로 읽는다 — 한 이름만 처리돼도 그 세션은 된 것.
  const bySession = (r: { done: string[]; skipped: Array<{ id: string; why: string }> }, list: Sess[]): { ok: Sess[]; failed: Sess[]; why: string } => {
    const done = new Set(r.done);
    const ok = list.filter((s) => sessionNames(s).some((n) => done.has(n)));
    const failed = list.filter((s) => !ok.includes(s));
    const why = failed.length ? (r.skipped.find((k) => sessionNames(failed[0]).includes(k.id))?.why || r.skipped[0]?.why || '처리된 세션이 없어요') : '';
    return { ok, failed, why };
  };
  const logSid = (s: Sess): string => s.logId || (s.stateKey === 'log' ? s.id : '');
  const logNode = (s: Sess): string => String((s.logNode ?? s.node) || '');
  const defaultChoice = { log: true, projects: [] as number[], sources: [] as number[], tasks: [] as number[], categories: [] as number[], activities: false };

  // ── 되돌리기(세션 · 프로젝트) ──
  const restoreItems = (list: Item[]): Promise<void> => guard(async () => {
    if (!list.length) return;
    const sess = list.filter((i): i is Extract<Item, { kind: 'session' }> => i.kind === 'session').map((i) => i.s);
    const pjs = list.filter((i): i is Extract<Item, { kind: 'project' }> => i.kind === 'project').map((i) => i.p);
    let sessDone = 0, pjDone = 0, failed = 0; let why = '';
    if (sess.length) {
      try { const o = bySession(await sessionTrashOp('untrash', sess.flatMap((s) => sessionNames(s))), sess); sessDone = o.ok.length; if (o.failed.length) { failed += o.failed.length; why = o.why; } }
      catch (e: any) { failed += sess.length; why = e?.message || String(e); }
    }
    for (const p of pjs) {
      try { await api('/api/ui/v6/projects/' + p.id + '/trash', { method: 'POST', body: JSON.stringify({ trashed: false }) }); pjDone++; }
      catch (e: any) { failed++; why = e?.message || String(e); }
    }
    const parts: string[] = [];
    if (pjDone) parts.push(`프로젝트 ${pjDone}개`); if (sessDone) parts.push(`세션 ${sessDone}개`);
    if (!parts.length) { toast('되돌리지 못했어요. ' + (why || '처리된 항목이 없어요'), true); return; }
    const where = pjDone ? '를 원래 위치로 되돌렸어요. 함께 보낸 세션도 돌아왔어요.' : '를 지난 세션으로 되돌렸어요.';
    toast(parts.join(', ') + where + (failed ? ` ${failed}개는 되돌리지 못했어요. ${why}` : ''), failed > 0);
    ui.sel.clear(); refresh();
  });

  // ── 완전 삭제(세션 · 프로젝트) — 섞어서 **한 창**. 행·선택·묶음·비우기가 전부 이 길을 탄다. ──
  //  confirmed — 창에서 [완전 삭제]를 눌렀나. 프로젝트 탭은 두 출처를 잇달아 지우는데, 첫 창에서 취소했으면 둘째 창을 띄우지 않는다.
  let confirmed = false;
  const purgeItems = (list: Item[], title: string): Promise<void> => guard(async () => {
    confirmed = false;
    if (!list.length) return;
    const loose = list.filter((i): i is Extract<Item, { kind: 'session' }> => i.kind === 'session').map((i) => i.s);
    const pjs = list.filter((i): i is Extract<Item, { kind: 'project' }> => i.kind === 'project');
    const bundled = pjs.flatMap((i) => i.bundle);
    const all = [...loose, ...bundled];
    const choices = await confirmSessionPurgeMany({
      title,
      sessions: all.map((s) => ({ sid: logSid(s) || null, node: logNode(s), label: sessName(s) })),
      projects: pjs.map((i) => ({ id: i.p.id, name: i.p.name, sessN: i.bundle.length })),
    });
    if (!choices) return;
    confirmed = true;
    let logs = 0, failed = 0; const sum = { pj: 0, src: 0, tk: 0, ct: 0 };
    // ⚠ 같은 창에서 프로젝트도 지울 때, 세션 발자국의 projects 에 그 프로젝트가 있으면 세션 쪽이 먼저 지워
    //  아래 프로젝트 삭제가 404 로 헛돈다(순서 경합). 지금 지우려는 프로젝트 id 는 세션 선택에서 뺀다 —
    //  그 행은 아래 /projects/:id/purge 가 지운다(서버가 묶음 세션 결과물까지 마저 되돌린다 — #1850 P4).
    const purgingPj = new Set(pjs.map((i) => i.p.id));
    for (const s of all) {
      const sid = logSid(s); if (!sid) continue;
      try {
        const c = choices.get(sid) || defaultChoice;
        const r = await purgeSessionRecord(sid, logNode(s), { ...c, projects: c.projects.filter((id) => !purgingPj.has(id)) });
        logs++; sum.pj += r.projects_deleted; sum.src += r.sources_deleted; sum.tk += r.tasks_deleted; sum.ct += r.categories_deleted;
      } catch { failed++; }
    }
    let sessDone = 0, pjDone = 0; let why = '';
    if (loose.length) {
      try { const o = bySession(await sessionTrashOp('purge', loose.flatMap((s) => sessionNames(s))), loose); sessDone = o.ok.length; if (o.failed.length) { failed += o.failed.length; why = o.why; } }
      catch (e: any) { failed += loose.length; why = e?.message || String(e); }
    }
    for (const i of pjs) {
      try { const res: any = await api('/api/ui/v6/projects/' + i.p.id + '/purge', { method: 'POST' }); pjDone++; sessDone += i.bundle.length - (Array.isArray(res?.sessions?.skipped) ? res.sessions.skipped.length : 0); }
      catch (e: any) { failed++; why = e?.message || String(e); }
    }
    const parts: string[] = [];
    if (pjDone) parts.push(`프로젝트 ${pjDone}개`); if (sessDone) parts.push(`세션 ${sessDone}개`);
    if (!parts.length) { toast('지우지 못했어요. ' + (why || '처리된 항목이 없어요'), true); refresh(); return; }
    const tail: string[] = [];
    if (logs) tail.push(`대화 기록 ${logs}건 파기`);
    if (sum.pj) tail.push(`프로젝트 ${sum.pj}건 삭제`); if (sum.src) tail.push(`자료 ${sum.src}건 삭제`);
    if (sum.tk) tail.push(`태스크 ${sum.tk}건 삭제`); if (sum.ct) tail.push(`분류 ${sum.ct}건 삭제`);
    if (failed) tail.push(`⚠ ${failed}건은 지우지 못했어요${why ? '. ' + why : ''}`);
    toast(parts.join(' · ') + '를 완전히 지웠어요.' + (tail.length ? ' ' + tail.join(' · ') : ''), failed > 0);
    ui.sel.clear(); refresh();
  });
  // 세션 하나는 종전의 단일 창(이름·원격 노드 안내가 있다). 프로젝트·여러 개·비우기는 위 공통 창.
  const purgeSession = (s: Sess): Promise<void> => guard(async () => {
    const name = sessName(s);
    const sid = logSid(s);
    try {
      if (sid) {
        const choice = await confirmSessionPurge({ sid, node: logNode(s), title: `「${name}」${eulReul(name)} 완전히 지울까요?`, remoteNode: logNode(s) || null });
        if (!choice) return;
        const r = await purgeSessionRecord(sid, logNode(s), choice);
        const m = bySession(await sessionTrashOp('purge', sessionNames(s)), [s]);
        if (!m.ok.length) { toast('대화 기록은 지웠지만 휴지통에서 빼지 못했어요. ' + m.why, true); refresh(); return; }
        toast(purgedToast(r));
      } else {
        if (!await confirmSessionPurgeLocal({ title: `「${name}」${eulReul(name)} 완전히 지울까요?` })) return;
        await purgeLocal(s); return;
      }
      refresh();
    } catch (e: any) { toast('지우지 못했어요. ' + (e?.message || e), true); }
  });
  //  중앙 기록이 없는 세션의 «지우기» 를 확인창과 떼어 낸다 — 꾹 누르기가 확인창 없이 부른다(purgeLocalNow).
  //   purgeSession 은 이미 guard 안이라 안쪽 몸통(purgeLocal)을 직접 부른다(guard 를 겹치면 안쪽이 바쁨에 막혀 아무것도 안 한다).
  const purgeLocal = async (s: Sess): Promise<void> => {
    try {
      const m = bySession(await sessionTrashOp('purge', sessionNames(s)), [s]);
      if (!m.ok.length) { toast('지우지 못했어요. ' + m.why, true); refresh(); return; }
      toast('완전히 지웠어요.');   // 되돌리기 단추는 없다 — 되돌릴 수 없는 일에 되돌리는 길을 말하지 않는다
      refresh();
    } catch (e: any) { toast('지우지 못했어요. ' + (e?.message || e), true); refresh(); }
  };
  const purgeLocalNow = (s: Sess): Promise<void> => guard(() => purgeLocal(s));

  // ── 되살리기 · 완전 삭제(지식 · 자료 · 옛 길로 지운 프로젝트) — 감사 스냅샷 휴지통과 파일 보관 두 출처를 한 모양으로. ──
  type Loose = { key: string; label: string; restore: () => Promise<unknown>; purge: () => Promise<unknown> };
  const fileOp = (it: SrcItem, op: 'restore' | 'purge'): Promise<unknown> => {
    const url = fileTrashUrl(it, op);
    if (!url) return Promise.reject(new Error('이 파일이 있던 프로젝트를 알 수 없어요'));
    return api(url, { method: 'POST', body: JSON.stringify({ source_id: it.id }) });
  };
  const auditLoose = (entity: string, key: string, label: string): Loose => ({
    key: entity + ':' + key, label,
    restore: () => api('/api/ui/deleted/restore', { method: 'POST', body: JSON.stringify({ entity, key }) }),
    purge: () => api('/api/ui/deleted/purge', { method: 'POST', body: JSON.stringify({ entity, key }) }),
  });
  const looseOfSrc = (it: SrcItem): Loose => it.origin === 'audit' ? { ...auditLoose('source', String(it.id), it.title), key: it.key } : {
    key: it.key, label: it.title,
    //  파일 보관은 폴더마다 길이 다르다(프로젝트 · 내 폴더 · 공유 폴더) — 주소는 잣대가 고른다(tabs.ts fileTrashUrl).
    restore: () => fileOp(it, 'restore'),
    purge: () => fileOp(it, 'purge'),
  };
  const runLoose = async (list: Loose[], op: 'restore' | 'purge'): Promise<{ done: number; failed: number; why: string }> => {
    let done = 0, failed = 0; let why = '';
    //  여섯 개씩 — 옛 길로 지운 것은 수백 건일 수 있다(실측 243건). 하나씩이면 분 단위, 한꺼번에면 서버가 몰린다.
    for (let i = 0; i < list.length; i += 6) {
      const out = await Promise.allSettled(list.slice(i, i + 6).map((x) => (op === 'restore' ? x.restore() : x.purge())));
      for (const o of out) { if (o.status === 'fulfilled') done++; else { failed++; why = String((o.reason as any)?.message || o.reason || ''); } }
    }
    return { done, failed, why };
  };
  const restoreLoose = (list: Loose[], unit: string, where: string): Promise<void> => guard(async () => {
    if (!list.length) return;
    const r = await runLoose(list, 'restore');
    if (!r.done) { toast('되살리지 못했어요. ' + (r.why || '처리된 항목이 없어요'), true); return; }
    toast((list.length === 1 ? `「${list[0].label}」${eulReul(list[0].label)}` : `${unit} ${r.done}건을`) + ` ${where}` + (r.failed ? ` ${r.failed}건은 되살리지 못했어요. ${r.why}` : ''), r.failed > 0);
    for (const x of list) { ui.sel.delete(x.key); previewCache.delete(x.key); }
    refresh();
  });
  const purgeLoose = (list: Loose[], unit: string, lines: string[]): Promise<void> => guard(async () => {
    if (!list.length) return;
    const one = list.length === 1;
    if (!await confirmDialog({
      title: one ? `「${list[0].label}」${eulReul(list[0].label)} 완전히 지울까요?` : `${unit} ${list.length}건을 완전히 지울까요?`,
      message: '영영 사라지고, 되돌릴 수 없어요.', lines, confirmText: '완전 삭제', danger: true,
    })) return;
    const r = await runLoose(list, 'purge');
    if (!r.done) { toast('지우지 못했어요. ' + (r.why || '처리된 항목이 없어요'), true); return; }
    toast(`${unit} ${r.done}건을 완전히 지웠어요.` + (r.failed ? ` ⚠ ${r.failed}건은 지우지 못했어요. ${r.why}` : ''), r.failed > 0);
    for (const x of list) { ui.sel.delete(x.key); previewCache.delete(x.key); }
    refresh();
  });
  const KNOW_BACK = '원래 이름으로 위키에 되살렸어요. 카테고리와 다른 지식과의 연결은 돌아오지 않아요.';
  const KNOW_LOST = ['본문과 고친 기록이 함께 지워져요.'];
  const SRC_BACK = '되살렸어요. 파일은 원래 위치로 돌아갔어요. 글로 적어 둔 자료는 지식과의 연결이 돌아오지 않아요.';
  const SRC_LOST = ['보관해 둔 파일과 자료의 본문이 함께 지워져요. 폴더째 지웠던 것이면, 그 폴더에 함께 있던 그 밖의 파일도 마지막 자료를 지울 때 사라져요.', '이 자료를 출처로 쓰던 지식은 그대로 남고, 출처 표시만 사라져요.'];
  const OLD_BACK = '이름과 본문을 되살렸어요. 태스크, 팀원, 연결은 지울 때 함께 지워져서 돌아오지 않아요.';
  const OLD_LOST = ['남아 있던 이름과 본문이 지워져요.'];

  // ── 찾기 · 고른 것 손질 ──
  const hit = (...hay: Array<string | null | undefined>): boolean => matchesQuery(ui.q, ...hay);
  const visSess = ss.filter((s) => hit(sessName(s), projName(data, s.projectId)));
  const visProj = tps.filter((p) => hit(p.name, '#' + p.id));
  const visOld = oldProj.filter((d) => hit(d.label, '#' + d.key));
  const visSrc = srcs.filter((x) => hit(x.title, x.sub, x.projectId ? projName(data, x.projectId) : ''));
  const visKnow = knows.filter((d) => hit(d.label, d.key));
  const keysNow = new Set<string>([...ss.map((s) => 's:' + s.id), ...tps.map((p) => 'p:' + p.id), ...oldProj.map((d) => 'project:' + d.key),
    ...srcs.map((x) => x.key), ...knows.map((d) => 'knowledge:' + d.key)]);
  if (extras) for (const k of Array.from(ui.sel)) if (!keysNow.has(k)) ui.sel.delete(k);

  const sessItem = (s: Sess): Item => ({ kind: 'session', key: 's:' + s.id, at: String(s.trashedAt || ''), s });
  const projItem = (p: Proj): Item => ({ kind: 'project', key: 'p:' + p.id, at: String(p.trashed_at || ''), p, bundle: bundleOf(p) });
  const oldLoose = (d: DeletedEntry): Loose => auditLoose('project', d.key, d.label);
  const knowLoose = (d: DeletedEntry): Loose => auditLoose('knowledge', d.key, d.label);

  // ── 조립 ──
  const body = el('div', { class: 'v2-trash-body' });
  const barEl = el('div', { class: 'v2-bin-selbar' });
  const segFrom = fillWhere(host.querySelector('.v2-trash-seg') as HTMLElement | null);   // 화면을 통째로 다시 짓기 전에, 지금 알약이 보이는 자리를 적어 둔다
  const segEl = el('div', { class: 'v2-trash-seg', role: 'tablist', 'aria-label': '휴지통 종류' });
  const emptyBtn = el('button', { class: 'btn btn-ghost btn-sm v2-bin-emptyb', type: 'button' }) as HTMLButtonElement;
  const search = el('input', { type: 'search', id: 'v2-trash-q', class: 'v2-bin-search', placeholder: '이 탭에서 이름으로 찾기', 'aria-label': '휴지통에서 이름으로 찾기' }) as HTMLInputElement;
  search.value = ui.q;
  search.addEventListener('input', () => { ui.q = search.value; ui.shown = PAGE; renderTrash(host, data, changed); });
  const pick = (key: string, label: string): HTMLInputElement => cb(ui.sel.has(key), label + ' 선택', (on) => { if (on) ui.sel.add(key); else ui.sel.delete(key); paintBar(); });
  const acts = (...kids: Array<HTMLElement | null>): HTMLElement => el('span', { class: 'acts' }, ...kids.filter(Boolean) as HTMLElement[]);
  /** 폰의 줄 끝 [⋯] — 되돌리기 · 완전 삭제가 줄마다 글자로 서면 이름 자리가 없어 메뉴 판으로 연다. 완전 삭제는 늘 확인창을 거친다. */
  const rowMore = (title: string, back: string, onBack: () => void, onGone: () => void): HTMLElement => el('button', { class: 'v2-sa-more v2-trash-more', type: 'button', 'aria-label': title + ' 메뉴', glyph: '⋯',
    onclick: (ev: MouseEvent) => { ev.stopPropagation(); const b = (ev.currentTarget as HTMLElement).getBoundingClientRect();
      showCtxMenu(b.right - 200, b.bottom + 4, [{ label: back, icon: 'undo', run: onBack }, { label: '완전 삭제', icon: 'trash', danger: true, run: onGone }], { title }); } });
  const tx = (text: string, title: string, onclick: () => void, danger = false): HTMLElement =>
    el('button', { class: 'btn-text' + (danger ? ' danger' : ''), type: 'button', text, title, onclick });
  const more = (total: number): HTMLElement | null => total > ui.shown
    ? el('button', { class: 'btn-text v2-bin-more', type: 'button', text: `외 ${total - ui.shown}개 더 보기`, onclick: () => { ui.shown += PAGE; renderTrash(host, data, changed); } }) : null;
  const note = (text: string): HTMLElement => el('p', { class: 'v2-bin-empty', text });
  const emptyNote = (what: string, how: string): HTMLElement => note(ui.q.trim() ? '찾는 이름이 없어요.' : `버린 ${what}이 없어요. ${how}`);
  const waiting = (): HTMLElement | null => extras ? null : note(extrasFailed ? '목록을 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.' : '확인하는 중…');
  const failure = (tab: TrashTab): HTMLElement | null => {
    if (!incomplete(tab)) return null;
    const labels = { knowledge: '지식', project: '예전 프로젝트', source: '자료', file: '파일 자료' };
    const why = origins[tab].filter(name => failedOrigins.has(name)).map(name => {
      const status = failedOrigins.get(name);
      return labels[name] + (status === 403 ? ' 목록을 볼 권한이 없습니다.' : status === 401
        ? ' 목록을 보려면 다시 로그인하세요.' : ' 목록을 불러오지 못했습니다.');
    });
    const retry = tx('다시 시도', '목록을 다시 확인합니다', () => {
      if (extrasLoading) return;
      extrasAt = 0;
      renderTrash(host, data, changed);
    }) as HTMLButtonElement;
    retry.disabled = extrasLoading;
    return el('div', { class: 'v2-bin-empty', role: 'status' }, why.join(' '), ' ', retry);
  };

  // ── 선택 줄 — 탭마다 제 동사 ──
  const paintBar = (): void => {
    const n = Array.from(ui.sel).filter((k) => (tab === 'sess' ? k.startsWith('s:') : tab === 'proj' ? k.startsWith('p:') || k.startsWith('project:') : tab === 'src' ? k.startsWith('f:') || k.startsWith('a:') : k.startsWith('knowledge:'))).length;
    if (!n) { replaceKids(barEl); barEl.hidden = true; return; }
    barEl.hidden = false;
    const back = (): void => {
      if (tab === 'sess') void restoreItems(visSess.filter((s) => ui.sel.has('s:' + s.id)).map(sessItem));
      else if (tab === 'proj') {
        const olds = visOld.filter((d) => ui.sel.has('project:' + d.key)).map(oldLoose);
        void restoreItems(visProj.filter((p) => ui.sel.has('p:' + p.id)).map(projItem)).then(() => restoreLoose(olds, '항목', OLD_BACK));
      } else if (tab === 'src') void restoreLoose(visSrc.filter((x) => ui.sel.has(x.key)).map(looseOfSrc), '자료', SRC_BACK);
      else void restoreLoose(visKnow.filter((d) => ui.sel.has('knowledge:' + d.key)).map(knowLoose), '지식', KNOW_BACK);
    };
    const gone = (): void => {
      if (tab === 'sess') void purgeItems(visSess.filter((s) => ui.sel.has('s:' + s.id)).map(sessItem), `고른 세션 ${n}개를 완전히 지울까요?`);
      else if (tab === 'proj') {
        const olds = visOld.filter((d) => ui.sel.has('project:' + d.key)).map(oldLoose);
        const pj = visProj.filter((p) => ui.sel.has('p:' + p.id)).map(projItem);
        void (pj.length ? purgeItems(pj, `고른 프로젝트 ${pj.length}개를 완전히 지울까요?`) : Promise.resolve()).then(() => (!pj.length || confirmed ? purgeLoose(olds, '항목', OLD_LOST) : undefined));
      } else if (tab === 'src') void purgeLoose(visSrc.filter((x) => ui.sel.has(x.key)).map(looseOfSrc), '자료', SRC_LOST);
      else void purgeLoose(visKnow.filter((d) => ui.sel.has('knowledge:' + d.key)).map(knowLoose), '지식', KNOW_LOST);
    };
    replaceKids(barEl, 
      el('span', { class: 'n', text: `${n}개 선택` }),
      tx(T.back, '고른 것을 원래 위치로 되돌려요', back),
      tx('완전 삭제', '고른 것을 되살릴 수 없게 지웁니다', gone, true),
      tx('선택 해제', '고른 것을 풉니다', () => { ui.sel.clear(); renderTrash(host, data, changed); }));
  };

  // ── 탭 본문 ──
  const paintSess = (): void => {
    if (!visSess.length) { replaceKids(body, emptyNote('세션', '[지난 세션] 화면이나 사이드바 지난 세션 행의 휴지통 단추로 보낼 수 있어요.')); return; }
    const groups = groupByProject(visSess.slice(0, ui.shown), (s) => s.projectId, (pid) => projName(data, pid) || `#${pid}`);
    replaceKids(body, ...groups.map((g) => el('section', { class: 'v2-trash-grp' },
      el('div', { class: 'v2-trash-gh' }, projIcon(!!g.id), el('b', { text: g.name }), el('span', { class: 'c', text: g.rows.length.toLocaleString('en-US') }), el('span', { class: 'sp' }),
        tx('이 묶음 되돌리기', `「${g.name}」에 있던 ${g.rows.length}개를 지난 세션으로 되돌려요`, () => void restoreItems(g.rows.map(sessItem)))),
      ...g.rows.map((s) => el('div', { class: 'v2-trash-row' }, pick('s:' + s.id, sessName(s)), sessIcon(),
        el('span', { class: 'tw' }, el('a', { class: 't', href: '#/s/' + encodeURIComponent(s.id), text: sessName(s), title: (s.label || '') + '\n세션 대화를 엽니다' }),
          el('span', { class: 'chip', text: logSid(s) ? '대화 기록 있음' : '기록 없음' })),
        el('span', { class: 'sp' }),
        acts(tx('되돌리기', '지난 세션으로 되돌려요', () => void restoreItems([sessItem(s)])),
          //  기록 없는 세션 하나 = 되돌릴 수 없다 · 하나다 · 고를 것이 없다 → 꾹 누르기(안 11). 대화 기록이 있는 세션은 함께 지울 것을 고르므로 확인창 그대로.
          logSid(s) ? tx('완전 삭제', '되살릴 수 없게 지웁니다', () => void purgeSession(s), true)
            : holdButton({ text: '완전 삭제', title: '되살릴 수 없게 지웁니다', run: () => void purgeLocalNow(s), ask: () => void purgeSession(s) })),
        el('span', { class: 'w' }, whenCell(s.trashedAt)),
        rowMore(sessName(s), '되돌리기', () => void restoreItems([sessItem(s)]), () => void purgeSession(s)))))),
      ...[more(visSess.length)].filter(Boolean) as HTMLElement[]);
  };

  const paintProj = (): void => {
    const kids: HTMLElement[] = [];
    //  프로젝트는 **한 그릇 안의 줄**로 세운다 — 프로젝트마다 카드를 따로 세우면 123개가 6천 픽셀이 된다(8/27 에 같은 이유로 걷어낸 그 모양).
    //   함께 들어간 세션은 그 줄 바로 아래에 편다.
    const projRows: HTMLElement[] = [];
    for (const p of visProj.slice(0, ui.shown)) {
      const bundle = bundleOf(p);
      const open = bundleOpen(bundle.length, ui.projOpen.get(p.id));
      const it = projItem(p);
      projRows.push(
        el('div', { class: 'v2-trash-row p' }, pick('p:' + p.id, p.name),
          bundle.length ? el('button', { class: 'v2-bin-gt', type: 'button', 'aria-expanded': String(open), title: open ? '안의 세션 접기' : '안의 세션 펴기',
            onclick: () => { ui.projOpen.set(p.id, !open); renderTrash(host, data, changed); } }, el('span', { class: 'v2-car', 'aria-hidden': 'true', glyph: '›' })) : null,
          projIcon(), el('span', { class: 'tw' }, el('span', { class: 't', text: p.name, title: p.name }),
            el('span', { class: 'sub' }, el('span', { class: 'mono', text: `#${p.id}` }), el('span', { class: 'm', text: bundle.length ? `세션 ${bundle.length}개와 함께` : '안에 든 세션 없음' }))),
          el('span', { class: 'sp' }),
          acts(tx('복원', '프로젝트와 함께 보낸 세션이 원래 위치로 돌아가요', () => void restoreItems([it])),
            tx('완전 삭제', '되살릴 수 없게 지웁니다', () => void purgeItems([it], `「${p.name}」${eulReul(p.name)} 완전히 지울까요?`), true)),
          el('span', { class: 'w' }, whenCell(p.trashed_at)),
          rowMore(p.name, '복원', () => void restoreItems([it]), () => void purgeItems([it], `「${p.name}」${eulReul(p.name)} 완전히 지울까요?`))),
        open ? el('div', { class: 'v2-trash-kids' }, ...bundle.slice(0, 8).map((s) => el('a', { class: 'k', href: '#/s/' + encodeURIComponent(s.id), title: '세션 대화를 엽니다' },
          dot(s.stateKey), el('span', { class: 'kt', text: sessText(s, p.name).main || s.id }), el('span', { class: 'kv', text: s.stateLabel }))),
          bundle.length > 8 ? el('p', { class: 'km', text: `외 ${bundle.length - 8}개. 복원하면 전부 돌아와요.` }) : null) : null);
    }
    if (projRows.length) kids.push(el('section', { class: 'v2-trash-grp' }, ...projRows.filter(Boolean) as HTMLElement[]));
    const m = more(visProj.length); if (m) kids.push(m);
    const partial = failure('proj');
    if (partial) kids.push(partial);
    else if (!visProj.length && !visOld.length) kids.push(extras || tps.length ? emptyNote('프로젝트', '사이드바에서 프로젝트의 메뉴를 열고 [휴지통으로]를 고르면 여기에 들어와요.') : (waiting() as HTMLElement));
    // ── 옛 길로 지운 것 — 프로젝트 앱의 [삭제]는 아직 휴지통을 거치지 않고 바로 지운다. 남는 것은 이름·본문뿐이다. ──
    if (visOld.length) {
      kids.push(el('section', { class: 'v2-trash-old' },
        el('button', { class: 'v2-bin-gt', type: 'button', 'aria-expanded': String(ui.oldOpen), onclick: () => { ui.oldOpen = !ui.oldOpen; renderTrash(host, data, changed); } },
          el('span', { class: 'v2-car', 'aria-hidden': 'true', glyph: '›' }), el('b', { text: '이름과 본문만 되살릴 수 있는 것' }), el('span', { class: 'c', text: ` · ${visOld.length}` })),
        el('p', { class: 'd', text: '프로젝트 앱에서 [삭제]로 지운 프로젝트와 태스크예요. 태스크·팀원·연결은 지울 때 함께 사라져서, 되살려도 이름과 본문만 돌아옵니다.' }),
        ui.oldOpen ? el('div', { class: 'v2-trash-grp' }, ...visOld.slice(0, ui.shown).map((d) => el('div', { class: 'v2-trash-row' }, pick('project:' + d.key, d.label), projIcon(),
          el('span', { class: 'tw' }, el('span', { class: 't', text: d.label, title: d.label }), el('span', { class: 'sub' }, el('span', { class: 'mono', text: `#${d.key}` }), el('span', { class: 'chip', text: levelLabel(d.level) }))),
          el('span', { class: 'sp' }),
          acts(tx('복원', '이름과 본문만 되살립니다', () => void restoreLoose([oldLoose(d)], '항목', OLD_BACK)), tx('완전 삭제', '남은 이름과 본문을 지웁니다', () => void purgeLoose([oldLoose(d)], '항목', OLD_LOST), true)),
          el('span', { class: 'w' }, whenCell(d.at)),
          rowMore(d.label, '복원', () => void restoreLoose([oldLoose(d)], '항목', OLD_BACK), () => void purgeLoose([oldLoose(d)], '항목', OLD_LOST)))),
          visOld.length > ui.shown ? note(`${visOld.length - ui.shown}개가 더 있어요. 위 [외 n개 더 보기]를 누르거나 이름으로 찾아 보세요.`) : null) : null));
    }
    replaceKids(body, ...kids);
  };

  const paintSrc = (): void => {
    const w = waiting(); if (w) { replaceKids(body, w); return; }
    const partial = failure('src');
    if (!visSrc.length) { replaceKids(body, partial || emptyNote('자료', '프로젝트의 자료 칸에서 파일을 지우면 여기로 와요.')); return; }
    replaceKids(body, ...[partial].filter(Boolean) as HTMLElement[], el('div', { class: 'v2-trash-grid' }, ...visSrc.slice(0, ui.shown).map((x) => {
      const where = x.origin === 'file' ? [x.projectId ? projName(data, x.projectId) : '', x.bytes ? fmtSize(x.bytes) : ''].filter(Boolean).join(' · ') : x.sub;
      const one = looseOfSrc(x);
      return el('article', { class: 'v2-trash-file' },
        el('div', { class: 'th' }, el('span', { class: 'ext', text: x.badge }), el('label', { class: 'ck' }, pick(x.key, x.title))),
        el('div', { class: 'bd' },
          el('span', { class: 't', text: x.title, title: x.origin === 'file' ? x.sub : x.title }),
          el('span', { class: 's', text: where || (x.origin === 'file' ? '프로젝트 파일' : '적어 둔 자료') }),
          el('div', { class: 'f' }, whenCell(x.at), el('span', { class: 'sp' }),
            tx('복원', x.origin === 'file' ? '파일을 원래 위치로 되돌려요' : '자료를 되살립니다', () => void restoreLoose([one], '자료', SRC_BACK)),
            tx('완전 삭제', '되살릴 수 없게 지웁니다', () => void purgeLoose([one], '자료', SRC_LOST), true))),
        rowMore(x.title, '복원', () => void restoreLoose([one], '자료', SRC_BACK), () => void purgeLoose([one], '자료', SRC_LOST)));
    })), ...[more(visSrc.length)].filter(Boolean) as HTMLElement[]);
  };

  const paintKnow = (): void => {
    const w = waiting() || failure('know'); if (w) { replaceKids(body, w); return; }
    if (!visKnow.length) { replaceKids(body, emptyNote('지식', 'WIKI 문서의 ⋯ ▸ [삭제]로 지운 지식이 여기로 와요.')); return; }
    if (!ui.know || !visKnow.some((d) => d.key === ui.know)) ui.know = visKnow[0].key;
    const cur = visKnow.find((d) => d.key === ui.know)!;
    const read = el('div', { class: 'v2-trash-read' });
    const paintRead = (): void => {
      const pv = previewCache.get('knowledge:' + cur.key);
      replaceKids(read, 
        el('div', { class: 'hd' },
          cur.doc_type ? el('span', { class: 'cat', text: DOC_TYPE[cur.doc_type] || '지식' }) : null,
          el('span', { class: 'by', text: [cur.actor ? `버린 사람 ${cur.actor}` : '', `버린 때 ${when(cur.at)}`].filter(Boolean).join(' · ') }), el('span', { class: 'sp' }),
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '복원', onclick: () => void restoreLoose([knowLoose(cur)], '지식', KNOW_BACK) }),
          tx('완전 삭제…', '되살릴 수 없게 지웁니다', () => void purgeLoose([knowLoose(cur)], '지식', KNOW_LOST), true)),
        el('h2', { text: cur.label }),
        pv === undefined ? el('p', { class: 'meta', text: '본문을 읽는 중…' })
          : pv === null ? el('p', { class: 'meta', text: '본문을 읽지 못했어요. 이미 완전히 지워졌거나 볼 수 없는 문서예요.' })
          : el('div', { class: 'md-rendered pn-md' }, renderMarkdown(pv.body_md || '_(본문이 비어 있어요)_')),
        pv && pv.truncated ? el('p', { class: 'meta', text: '앞부분만 보여 드려요. 복원하면 전체가 돌아와요.' }) : null,
        el('p', { class: 'ft', text: '복원하면 본문·제목이 지운 때 그대로 돌아와요. 카테고리와 다른 지식과의 연결은 지울 때 끊겨서 돌아오지 않아요.' }));
    };
    paintRead();
    if (!previewCache.has('knowledge:' + cur.key)) {
      const k = cur.key;
      void api('/api/ui/deleted/snapshot?entity=knowledge&key=' + encodeURIComponent(k))
        .then((d: any) => { previewCache.set('knowledge:' + k, d?.preview ? { title: String(d.preview.title || ''), body_md: String(d.preview.body_md || ''), truncated: !!d.preview.truncated } : null); })
        .catch(() => { previewCache.set('knowledge:' + k, null); })
        .finally(() => { if (ui.tab === 'know' && ui.know === k && host.contains(read)) paintRead(); });
    }
    replaceKids(body, el('div', { class: 'v2-trash-know' },
      el('div', { class: 'v2-trash-klist' }, ...visKnow.slice(0, ui.shown).map((d) => el('div', { class: 'kr' + (d.key === cur.key ? ' on' : '') }, pick('knowledge:' + d.key, d.label),
        el('button', { class: 'kb', type: 'button', 'aria-current': d.key === cur.key ? 'true' : 'false', onclick: () => { ui.know = d.key; renderTrash(host, data, changed); } },
          el('span', { class: 't', text: d.label }), el('span', { class: 's', text: [DOC_TYPE[String(d.doc_type || '')] || '', d.actor || '', when(d.at)].filter(Boolean).join(' · ') })))),
        ...[more(visKnow.length)].filter(Boolean) as HTMLElement[]),
      read));
  };

  // ── 비우기 — 지금 탭만. 찾기와 무관하게 그 탭의 전부. ──
  const emptyTab = (): void => {
    if (tab === 'sess') void purgeItems(ss.map(sessItem), `AI 세션 탭의 세션 ${ss.length}개를 비울까요?`);
    else if (tab === 'proj') void (tps.length ? purgeItems(tps.map(projItem), `프로젝트 탭의 프로젝트 ${tps.length}개를 비울까요?`) : Promise.resolve()).then(() => (!tps.length || confirmed ? purgeLoose(oldProj.map(oldLoose), '항목', OLD_LOST) : undefined));
    else if (tab === 'src') void purgeLoose(srcs.map(looseOfSrc), '자료', SRC_LOST);
    else void purgeLoose(knows.map(knowLoose), '지식', KNOW_LOST);
  };

  // ── 조립 ──
  replaceKids(segEl, ...TRASH_TABS.map((t) => el('button', { class: 'v2-trash-segb' + (t.key === tab ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(t.key === tab),
    onclick: () => {
      ui.tab = t.key; ui.shown = PAGE; try { localStorage.setItem(TAB_STORE, t.key); } catch { /* 기억 못 해도 화면은 선다 */ }
      host.dispatchEvent(new CustomEvent('trash-tab', { detail: t.key }));
      renderTrash(host, data, changed);
    } },
    el('span', { text: t.label }), el('span', { class: 'n', text: !incomplete(t.key) && (t.key === 'sess' || extras || (t.key === 'proj' && tps.length)) ? counts[t.key].toLocaleString('en-US') : '…' }))));
  emptyBtn.textContent = `${T.label} 비우기`;
  emptyBtn.title = `휴지통의 ${T.label} 탭에 든 것을 전부 완전히 지웁니다`;
  emptyBtn.hidden = counts[tab] === 0 || incomplete(tab) || (tab !== 'sess' && !extras);
  emptyBtn.onclick = emptyTab;

  const hadFocus = document.activeElement instanceof HTMLElement && document.activeElement.classList.contains('v2-bin-search');
  const pane = host.parentElement, scrollTop = pane?.scrollTop ?? 0;   // 스크롤하는 것은 앱의 자리가 아니라 그것을 담은 칸이다
  replaceKids(host, el('div', { class: 'v2-center v2-binpage wide v2-trash' },
    el('div', { class: 'v2-bin-top' },
      el('div', {},
        el('h1', { class: 'v2-title', text: '휴지통' }),
        el('p', { class: 'v2-desc', text: '지운 것을 종류별로 보여 줘요. 되돌리면 원래 위치로 가고, 완전히 지우는 일은 여기서만 할 수 있어요.' }),
        // '다음부터 묻지 않기'(confirmSessionTrash)를 켜 둔 사람에게 되돌리는 문 — 확인창이 더는 안 뜨니 여기가 유일한 자리다.
        trashConfirmSkipped() ? el('p', { class: 'v2-desc v2-bin-skipnote' },
          el('span', { text: '휴지통으로 보낼 때 묻지 않고 바로 보내도록 해 두셨어요. ' }),
          el('button', { class: 'btn-text', type: 'button', text: '다시 묻기', onclick: (ev: Event) => { setTrashConfirmSkipped(false); (ev.currentTarget as HTMLElement).closest('p')?.remove(); toast('다음부터 휴지통으로 보낼 때 다시 확인해요.'); } })) : null),
      el('div', { class: 'v2-trash-tools' }, search, emptyBtn)),
    segEl, barEl, body,
    el('p', { class: 'v2-bin-fine', text: '삭제한 카테고리는 위키 앱의 휴지통에 있어요.' },
      el('a', { class: 'btn-text', href: location.pathname + '?ui=classic#/trash', target: '_blank', rel: 'noopener', glyph: '열기 ↗' }))));
  if (tab === 'sess') paintSess(); else if (tab === 'proj') paintProj(); else if (tab === 'src') paintSrc(); else paintKnow();
  paintBar();
  fillSlide(segEl as HTMLElement, segFrom);   // 수(…→3)가 채워져 다시 그릴 때는 켜진 탭이 같아 아무 일도 하지 않는다
  ensureExtras(() => { if (host.isConnected && host.querySelector('.v2-trash')) renderTrash(host, data, changed); });
  if (hadFocus) { search.focus(); const n = search.value.length; try { search.setSelectionRange(n, n); } catch { /* 일부 브라우저는 search 타입에 거부 */ } }
  if (pane && scrollTop) pane.scrollTop = scrollTop;
}
