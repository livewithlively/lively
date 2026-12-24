// admin-storage-folders.ts: 전체 설정 [서버]의 프로젝트 폴더(#6702). 무엇을 비울 수 있는지 재고(분석) 고른 것만 정리한다.
//  프로젝트를 마무리할 때 정리하지만 건너뛰는 일이 잦아, 관리자가 보고 직접 정리하는 자리가 필요하다(#813 · #845).
//  ⚠ 지키는 것 셋:
//   ① 못 하는 일에 단추를 주지 않는다. 저장소 없는 폴더는 따로 접고 분석 단추를 안 만든다.
//   ② 정리는 분석한 것만 한다. 분석은 아무것도 지우지 않는다. 코드 폴더까지 지우기는 저절로 켜지지 않는다.
//   ③ 나눠서 부른다. 한 번에 다 보내면 크기를 재느라 프록시가 끊는다(#600). 서버 상한은 40.
//  열쇠는 폴더다(project_id 아님). 이름이 숫자가 아닌 옛 폴더와, 프로젝트가 지워지고 폴더만 남은 것이 있다.
import { api, el, relTime, toast } from './core.js';
import { fmtBytes } from './admin-widgets.js';
import { planReclaimBatches, wtRemovable } from './admin-storage-plan.js';
import { ask, button, check, clip, dialog, failed, group, item, mono, none, notice, paint, row, tag, value, type Kid } from './settings-ui.js';

const CHUNK = 10, FIRST = 12;
const plain = (s: unknown): string => String(s || '').replace(/\s*—\s*/g, '. ');   // 서버 문장의 줄표
const live = (pr: any): boolean => (pr?.results || []).some((r: any) => r.active_session);   // 작업 중인 세션이 붙어 있으면 고르지 않는다(서버도 거부한다)
const lastUsed = (f: any): string => (f.last_used ? relTime(new Date(f.last_used * 1000).toISOString()) : '');

async function inChunks(path: string, folders: string[], body: object, step: (done: number, got: any[]) => void): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < folders.length; i += CHUNK) {
    const got = (await api(path, { method: 'POST', body: JSON.stringify({ ...body, folders: folders.slice(i, i + CHUNK) }) })).projects || [];
    out.push(...got); step(Math.min(i + CHUNK, folders.length), got);
  }
  return out;
}

/** got 은 목록을 받을 때마다 불린다. 같은 응답에 자동 정리의 마지막 결과가 실려 온다. */
export function projectFolders(host: HTMLElement, data: any, got: (ws: any) => void): void {
  const off = !data.canEdit;
  const analyzed = new Map<string, any>(), selected = new Set<string>(), withCode = new Set<string>();
  const step = value('', 'mut');
  let ws: any = null, all = false, busy = false;

  const load = async (): Promise<void> => {
    if (!ws) host.replaceChildren(group('프로젝트 폴더', null, none('폴더 크기를 재는 중'))!);
    analyzed.clear(); selected.clear(); withCode.clear();
    try { ws = await api('/api/ui/org/workspace'); }
    catch (e) { host.replaceChildren(failed(e, '프로젝트 폴더를 불러오지 못했습니다', () => void load())); return; }
    draw(); got(ws);
  };
  /** 분석 결과를 담는다. 비울 것이 있는 폴더는 미리 골라 둔다(하나씩 켜는 것보다 끄는 것이 빠르다). */
  const keep = (l: any[]): void => l.forEach((pr) => { if (!pr.folder) return; analyzed.set(pr.folder, pr); if (pr.reclaimable_bytes > 0 && !live(pr)) selected.add(pr.folder); });
  const analyze = async (folders: string[]): Promise<void> => {
    busy = true; step.textContent = `분석 중 0/${folders.length}`; draw();
    try { await inChunks('/api/ui/org/workspace/analyze', folders, {}, (done, l) => { step.textContent = `분석 중 ${done}/${folders.length}`; keep(l); }); }
    finally { busy = false; step.textContent = ''; draw(); }
  };
  const askAnalyze = async (folders: string[], title: string): Promise<void> => {
    if (await ask({ title, body: '비울 수 있는 크기만 잽니다. 아무것도 지우지 않습니다.', yes: '분석' })) await analyze(folders);
  };

  const reclaim = async (): Promise<void> => {
    //  코드 폴더까지 지우는 것은 요청마다 하나로 정해져, 섞지 않고 두 번에 나눠 보낸다.
    const { wtFolders, actFolders, derivedOnly, selBytes } = planReclaimBatches(selected, withCode, analyzed);
    if (!actFolders.length) return;
    const ok = await ask({ title: `폴더 ${actFolders.length}개를 정리할까요?`, yes: '정리', danger: true, body: [
      el('p', { text: `다시 만들 수 있는 파일 ${fmtBytes(selBytes)}를 지웁니다. 소스, 커밋, .env, data 폴더는 지우지 않습니다.` }),
      wtFolders.length
        ? el('p', { text: `다음 ${wtFolders.length}개는 코드 폴더까지 지웁니다: ${wtFolders.map((f) => analyzed.get(f)?.name || f).join(', ')}. 커밋은 원격에서 다시 받을 수 있고, 올리지 않은 커밋이나 변경이 있으면 남깁니다.` })
        : el('p', { text: '코드 폴더는 그대로 둡니다.' })] });
    if (!ok) return;
    busy = true; step.textContent = `정리 중 0/${actFolders.length}`; draw();
    try {
      const at = (base: number) => (done: number): void => { step.textContent = `정리 중 ${base + done}/${actFolders.length}`; };
      const res: any[] = [];
      if (derivedOnly.length) res.push(...await inChunks('/api/ui/org/workspace/reclaim', derivedOnly, { remove_worktree: false }, at(0)));
      if (wtFolders.length) res.push(...await inChunks('/api/ui/org/workspace/reclaim', wtFolders, { remove_worktree: true }, at(derivedOnly.length)));
      const applied = res.flatMap((pr) => (pr.results || []).map((r: any) => r.applied)).filter(Boolean);
      const gone = applied.filter((a) => a.worktreeRemoved).length, kept = applied.map((a) => a.worktreeSkippedReason).filter(Boolean);
      toast(`폴더 ${res.length}개에서 ${fmtBytes(res.reduce((s, pr) => s + (pr.freed_bytes || 0), 0))}를 비웠습니다.${gone ? ` 코드 폴더 ${gone}개를 지웠습니다.` : ''}`);
      //  지우라고 했는데 서버가 남긴 것은 까닭과 함께 알린다.
      if (kept.length) toast(`코드 폴더 ${kept.length}개는 남겼습니다. ${plain(kept[0])}`, true);
    } finally { busy = false; step.textContent = ''; await load(); }
  };

  const detail = (f: any, pr: any): void => {
    dialog({ kind: 'side', title: f.name || f.folder, body: [
      pr.skipped ? notice('', plain(pr.skipped)) : null,
      ...(pr.results || []).map((r: any) => group(String(r.worktree || '').split(/[\\/]/).pop() || '코드 폴더', { note: '비울 수 있음 ' + fmtBytes(r.reclaimable_bytes || 0) },
        ...((r.derived || []).length ? clip(r.derived.map((x: any) => row(mono(x.path), null, value(fmtBytes(x.bytes))))) : [none('비울 파일 없음')]),
        row('코드 폴더', { sub: r.worktree_removable ? '커밋을 모두 올렸고 바꾼 파일이 없습니다' : plain(r.worktree_reason) }, value(r.worktree_removable ? '지울 수 있음' : '남겨 둠', 'mut'))))] });
  };
  const line = (f: any): HTMLElement => {
    const pr = analyzed.get(f.folder), free = pr?.reclaimable_bytes || 0, name = f.name || f.folder;
    return item({ cls: 'st-x-e-w st-x-e-d', open: pr ? () => detail(f, pr) : undefined,
      name: [check('', selected.has(f.folder), (on) => { if (on) selected.add(f.folder); else selected.delete(f.folder); draw(); }, { label: name + ' 고르기', disabled: off || busy || !free || live(pr) }), name],
      right: [f.active_session ? tag('작업 중') : null, f.orphan ? tag('지워진 프로젝트') : null, f.kind === 'archived' ? tag('보관됨') : null,
        lastUsed(f) ? tag(lastUsed(f)) : null, value(fmtBytes(f.bytes ?? 0)),
        pr ? value(free ? '비울 수 있음 ' + fmtBytes(free) : '비울 것 없음', free ? 'ink' : 'mut') : null,
        pr && wtRemovable(pr) ? check('코드까지', withCode.has(f.folder), (on) => { if (on) withCode.add(f.folder); else withCode.delete(f.folder); draw(); }, { disabled: off || busy }) : null,
        pr ? null : button('분석', () => askAnalyze([f.folder], `${name} 폴더를 분석할까요?`), '', { disabled: off || busy, label: name + ' 분석' })] });
  };
  const bare = (l: any[]): void => {
    dialog({ title: '저장소 없는 폴더', help: '코드 저장소가 없어 정리할 파일이 없습니다.', body: group('', null,
      row('모두', null, value(`${l.length.toLocaleString('ko-KR')}개 · ${fmtBytes(l.reduce((s, f) => s + (f.bytes ?? 0), 0))}`)),
      ...clip(l.map((f) => row(f.name || f.folder, { sub: [lastUsed(f), f.orphan ? '지워진 프로젝트' : ''].filter(Boolean).join(' · ') }, value(fmtBytes(f.bytes ?? 0)))), 30)) });
  };

  const draw = (): void => {
    const list = (ws.projects || []).filter((f: any) => f.folder), work = list.filter((f: any) => f.repos > 0), rest = list.filter((f: any) => !f.repos);
    const { wtFolders, actFolders, selBytes } = planReclaimBatches(selected, withCode, analyzed);
    const rows: Kid[] = (all || work.length <= FIRST + 2 ? work : work.slice(0, FIRST)).map(line);
    if (rows.length < work.length) rows.push(el('button', { type: 'button', class: 'st-rst', text: `나머지 ${(work.length - rows.length).toLocaleString('ko-KR')}개 보기`, onclick: () => { all = true; draw(); } }) as HTMLElement);
    paint(host, group('프로젝트 폴더', {
      note: `${list.length.toLocaleString('ko-KR')}개 · ${fmtBytes(ws.total_bytes)}`,
      help: [el('p', { text: '분석하면 비울 수 있는 크기를 잽니다. node_modules, dist, build처럼 다시 만들 수 있는 파일만 지우고 소스, 커밋, .env, data 폴더는 지우지 않습니다. 작업 중인 세션이 있는 폴더는 고를 수 없습니다.' }), el('p', {}, '위치 ', mono(ws.root || ''))],
      right: [step, button('모두 분석', () => askAnalyze(work.map((f: any) => f.folder), `폴더 ${work.length}개를 분석할까요?`), '', { disabled: off || busy || !work.length })],
      foot: [rest.length ? button(`저장소 없는 폴더 ${rest.length.toLocaleString('ko-KR')}개`, () => bare(rest)) : null, el('span', { class: 'st-x-e-sp' }),
        actFolders.length ? value(`${actFolders.length}개 · ${fmtBytes(selBytes)}${wtFolders.length ? ` · 코드 폴더 ${wtFolders.length}개` : ''}`, 'mut') : null,
        button('고른 폴더 정리', reclaim, 'danger', { disabled: off || busy || !actFolders.length })],
    }, ...(rows.length ? rows : [none('정리할 코드 폴더가 없습니다')])));
  };
  void load();
}
