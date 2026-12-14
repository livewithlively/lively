// admin-node-storage.ts — 컴퓨터(노드)의 [저장 공간] 창(#6097). [내 설정 ▸ 내 컴퓨터] 와 [운영·감사 ▸ 컴퓨터(노드)] 가 함께 쓴다.
//
//  무엇을 하나
//   · 자동 정리 켜기/끄기 · 기준(남은 공간이 얼마 아래면 시작 · 얼마까지 비우기 · 며칠 안 쓴 프로젝트만) — 30분마다 그 컴퓨터가 스스로 본다.
//   · [지울 것 미리 보기] → 목록 확인 → [이대로 정리] — 사람이 고른 계획만 지운다(30분 안에).
//   · [저장 공간 보기] — 라이블리 폴더 · 세션 임시 폴더 · AI 도구 캐시 · 그 밖 합계.
//   · 최근 기록 — 확보한 양 · 목표까지 모자란 양 · 실패 사유.
//  지우는 것은 다시 만들 수 있는 파일뿐이다(node_modules · 빌드 결과물 — git 이 무시하는 것 중 이름이 알려진 것). 워크트리 · .env · 데이터는
//   지우지 않는다. 정리 규칙은 그 컴퓨터의 kit(kit/cli/node-action-core.mjs)이 정본이다 — 이 화면은 서버가 준 사실만 그린다.
//  권한은 서버가 가른다(개인 컴퓨터 = 주인만 켜고 정리 · 끄기는 관리자도 · 공유 컴퓨터 = 주인과 관리자). 화면은 서버가 준 can 으로 버튼을 가린다.
import { api, el, toast } from './core.js';
import { field, overlay, skeleton } from './ui-primitives.js';
import { psInputStyle } from './admin-widgets.js';

const GBV = 1e9;
const gb = (b) => (typeof b === 'number' && isFinite(b) ? (b / GBV).toFixed(1) + 'GB' : '?');
const when = (iso) => { try { return iso ? new Date(iso).toLocaleString() : ''; } catch { return ''; } };

const OUTCOME_TEXT = {
  done: '끝남', no_pressure: '공간이 넉넉해 건너뜀', locked: '다른 정리가 돌고 있어 건너뜀', activity_unknown: '작업 중인지 확인하지 못해 멈춤',
  disk_unknown: '디스크를 재지 못함', plan_stale: '미리보기가 30분을 넘겨 적용하지 않음', plan_missing: '미리보기를 찾지 못함',
  bad_params: '잘못된 요청', kit_outdated: 'lively 가 옛 버전(lively update 필요)', disk_full: '디스크가 가득 차 시작 못 함',
};
const MODE_TEXT = { auto: '자동', preview: '미리 보기', apply_plan: '정리', report: '저장 공간 보기' };

function runLine(r) {
  const res = r.result || {};
  const bits = [MODE_TEXT[r.mode] || r.mode || '작업', when(r.finished_at || r.created_at)];
  if (r.status === 'queued' || r.status === 'running') bits.push(r.status === 'queued' ? '대기 중' : '도는 중');
  else if (res.outcome) bits.push(OUTCOME_TEXT[res.outcome] || res.outcome);
  else if (r.status === 'failed') bits.push('실패' + (r.error ? ' — ' + r.error : ''));
  if (typeof res.freed_bytes === 'number' && res.freed_bytes > 0) bits.push('확보 ' + gb(res.freed_bytes));
  if (typeof res.picked_bytes === 'number' && r.mode === 'preview') bits.push('지울 수 있는 것 ' + gb(res.picked_bytes));
  if (typeof res.shortfall_bytes === 'number' && res.shortfall_bytes > 0) bits.push('목표까지 ' + gb(res.shortfall_bytes) + ' 모자람');
  return bits.filter(Boolean).join(' · ');
}

export function openNodeStorage(n, reload) {
  const body = el('div', {}, skeleton('저장 공간 정보를 불러오는 중'));
  const back = overlay('저장 공간 — ' + (n.name || n.id), body);
  const base = '/api/ui/nodes/' + encodeURIComponent(n.id) + '/storage';
  let poll: ReturnType<typeof setInterval> | null = null;
  const stopPoll = () => { if (poll) { clearInterval(poll); poll = null; } };
  const alive = () => document.body.contains(back);

  //  사람이 띄운 작업(미리보기 · 보고)이 끝나기를 기다려 그 결과를 연다. 창을 닫으면 멈춘다.
  function waitFor(taskId, onDone) {
    stopPoll();
    let n2 = 0;
    poll = setInterval(async () => {
      if (!alive() || ++n2 > 300) { stopPoll(); return; }
      try {
        const v = await api(base);
        const r = (v.runs || []).find((x) => x.task_id === taskId);
        if (r && (r.status === 'done' || r.status === 'failed' || r.status === 'canceled')) { stopPoll(); render(v); onDone(r, v); }
      } catch { /* 다음 회차 */ }
    }, 3000);
  }

  async function run(kind, extra, label) {
    try {
      const r = await api(base + '/run', { method: 'POST', body: JSON.stringify({ kind, ...(extra || {}) }) });
      toast(label + ' — 그 컴퓨터에서 시작했습니다');
      return r.task_id;
    } catch (e) { toast(label + ' 실패 — ' + e.message, true); return null; }
  }

  async function showArtifact(taskId, name, into) {
    try {
      const r = await api(base + '/artifact?task=' + encodeURIComponent(taskId) + '&name=' + encodeURIComponent(name));
      return r.content;
    } catch (e) { into.replaceChildren(el('p', { class: 'admin-hint storage-warn', text: '자세한 내용을 읽지 못했습니다 — ' + e.message })); return null; }
  }

  function planView(v, run0, plan) {
    const box = el('div', { class: 'card', style: 'margin-top:10px' });
    const picks = (plan && plan.picks) || [];
    if (!picks.length) { box.append(el('p', { class: 'admin-hint', text: '지금 지울 것이 없습니다 — 쉬는 프로젝트에 다시 만들 수 있는 파일이 없거나, 모두 최근에 쓰였습니다.' })); return box; }
    const total = picks.reduce((s, p) => s + (p.bytes || 0), 0);
    box.append(el('p', { class: 'admin-hint', text: '쉬는 프로젝트 ' + picks.length + '곳에서 ' + gb(total) + ' 를 지울 수 있습니다. 지운 것은 그 폴더에서 다시 설치·빌드하면 돌아옵니다.' }));
    const list = el('div', { class: 'wikicat-rows' });
    for (const p of picks) {
      list.append(el('div', { class: 'wikicat-row' }, el('div', { class: 'wikicat-row-main' },
        el('span', { class: 'wikicat-key mono', text: p.worktree }),
        el('span', { class: 'wikicat-should' }, el('span', { class: 'wikicat-should-label', text: gb(p.bytes) }),
          (p.rels || []).map((x) => x.rel).join(', ') + (p.last_used ? ' · 마지막 사용 ' + when(new Date(p.last_used).toISOString()) : '')))));
    }
    box.append(list);
    if (v.can && v.can.widen) {
      const go = el('button', { class: 'btn btn-primary', text: '이대로 정리' });
      go.onclick = async () => {
        go.disabled = true;
        const id = await run('apply_plan', { plan_task_id: run0.task_id }, '정리');
        if (id) waitFor(id, (r) => toast('정리 ' + (OUTCOME_TEXT[(r.result || {}).outcome] || r.status) + ((r.result || {}).freed_bytes ? ' — 확보 ' + gb(r.result.freed_bytes) : '')));
        else go.disabled = false;
      };
      box.append(el('div', { class: 'admin-actions' }, go,
        el('span', { class: 'admin-hint', text: ' 미리 본 뒤 30분 안에 눌러야 합니다. 지우기 직전에 다시 확인해, 그 사이 쓰기 시작한 프로젝트는 건너뜁니다.' })));
    }
    return box;
  }

  function reportView(rep) {
    const box = el('div', { class: 'card', style: 'margin-top:10px' });
    if (!rep || !rep.categories) { box.append(el('p', { class: 'admin-hint', text: '보고를 읽지 못했습니다.' })); return box; }
    const label = { lively_roots: '라이블리 프로젝트 폴더', session_scratch: 'AI 세션 임시 폴더', harness_caches: 'AI 도구 캐시(.claude · .codex · .cache · .npm)', other: '그 밖(라이블리 바깥)' };
    box.append(el('p', { class: 'admin-hint', text: '전체 ' + gb(rep.total_bytes) + ' 중 남은 공간 ' + gb(rep.free_bytes) }));
    for (const [k, v] of Object.entries(rep.categories)) {
      box.append(el('div', { class: 'wikicat-should' }, el('span', { class: 'wikicat-should-label', text: label[k] || k }), v == null ? '재지 못함' : gb(v)));
    }
    box.append(el('p', { class: 'admin-hint', text: '«그 밖» 이 크면 라이블리 바깥의 파일(사진 · 영상 · 다운로드 · 다른 앱)이 공간을 쓰고 있는 것입니다 — 자동 정리는 그것을 지우지 않습니다.' }));
    return box;
  }

  function render(v) {
    const job = v.job;
    const can = v.can || {};
    const def = v.defaults || {};
    const out: any[] = [];
    if (v.disk && v.disk.total_mb) {
      out.push(el('p', { class: 'admin-hint', text: '남은 공간 ' + gb(v.disk.free_mb * 1048576) + ' / 전체 ' + gb(v.disk.total_mb * 1048576) + (v.online ? '' : ' (마지막으로 본 값 — 지금 꺼져 있음)') }));
    }
    if (!v.supports || !v.supports.evict) {
      out.push(el('p', { class: 'admin-hint storage-warn', text: '⚠ 이 컴퓨터의 lively 가 옛 버전이라 저장 공간 정리를 모릅니다. 그 컴퓨터에서 `lively update` 를 실행하면 자동 정리가 켜집니다.' }));
    }
    const last = job && job.last_node_action;
    if (last && typeof last.shortfall_bytes === 'number' && last.shortfall_bytes > 0) {
      out.push(el('p', { class: 'admin-hint storage-warn', text: '⚠ 지난 자동 정리로 ' + gb(last.freed_bytes || 0) + ' 를 비웠지만 목표까지 ' + gb(last.shortfall_bytes) + ' 모자랍니다. 다시 만들 수 있는 파일만으로는 부족하다는 뜻입니다 — [저장 공간 보기] 로 무엇이 큰지 확인하세요.' }));
    }
    //  자동 정리
    const onSel = el('select', { style: psInputStyle });
    for (const [val, label] of [['on', '켜기 — 30분마다 이 컴퓨터가 스스로 확인'], ['off', '끄기']]) onSel.append(el('option', { value: val, text: label }));
    onSel.value = job && job.enabled ? 'on' : 'off';
    const numIn = (val, ph) => { const i = el('input', { type: 'number', min: '1', step: '1', style: psInputStyle, placeholder: ph }); i.value = typeof val === 'number' ? String(val) : ''; return i; };
    const pIn = numIn(job && job.pressure_free_gb, '비우면 ' + (def.pressure_free_gb ?? 20) + ' (디스크 크기 비례)');
    const tIn = numIn(job && job.target_free_gb, '비우면 ' + (def.target_free_gb ?? 40) + ' (디스크 크기 비례)');
    const iIn = numIn(job && job.idle_days, '비우면 남은 공간에 따라 — ' + (def.pressure_free_gb ?? 20) + 'GB 아래 1일 · ' + (def.critical_free_gb ?? 10) + 'GB 아래 6시간');
    if (!can.widen) { pIn.disabled = true; tIn.disabled = true; iIn.disabled = true; }
    const msg = el('p', { class: 'admin-hint' });
    const save = el('button', { class: 'btn btn-primary', text: '저장' });
    save.onclick = async () => {
      const enabled = onSel.value === 'on';
      const body2 = { enabled };
      if (can.widen) {
        for (const [k, inp] of [['pressure_free_gb', pIn], ['target_free_gb', tIn], ['idle_days', iIn]]) {
          const raw = inp.value.trim();
          body2[k] = raw === '' ? null : Number(raw);
        }
      } else if (enabled) { msg.textContent = '이 컴퓨터의 정리를 켜는 것은 주인만 할 수 있습니다.'; return; }
      save.disabled = true;
      try { await api(base + '/auto', { method: 'POST', body: JSON.stringify(body2) }); toast(enabled ? '자동 정리를 켰습니다' : '자동 정리를 껐습니다'); load(); reload && reload(); }
      catch (e) { save.disabled = false; msg.textContent = '저장 실패 — ' + e.message; }
    };
    out.push(el('div', { class: 'card' },
      el('p', { class: 'admin-hint', text: '쉬는 프로젝트의 다시 만들 수 있는 파일(node_modules · 빌드 결과물)만 지웁니다. 프로젝트 폴더 · 커밋하지 않은 작업 · .env 같은 개인 파일은 지우지 않습니다.' }),
      field('자동 정리', onSel),
      field('남은 공간이 이 아래면 시작 (GB)', pIn),
      field('이만큼 남을 때까지 비우기 (GB)', tIn),
      field('며칠 안 쓴 프로젝트만 (일)', iIn),
      job && job.auto_disabled_at ? el('p', { class: 'admin-hint storage-warn', text: '⚠ 연달아 실패해 자동으로 멈췄습니다(' + when(job.auto_disabled_at) + '). 켜기로 저장하면 다시 돕니다.' }) : null,
      msg, el('div', { class: 'admin-actions' }, save)));

    //  지금 하기
    const result = el('div', {});
    const acts = el('div', { class: 'admin-actions', style: 'margin:12px 0' });
    const busyRun = !!v.active;
    if (can.widen && v.supports && v.supports.evict) {
      const pv = el('button', { class: 'btn btn-ghost', text: '지울 것 미리 보기', disabled: busyRun || !v.online });
      pv.onclick = async () => {
        pv.disabled = true;
        const id = await run('preview', null, '미리 보기');
        if (!id) { pv.disabled = false; return; }
        result.replaceChildren(skeleton('그 컴퓨터가 지울 것을 고르는 중'));
        waitFor(id, async (r, v2) => {
          if (r.status !== 'done') { result.replaceChildren(el('p', { class: 'admin-hint storage-warn', text: '미리 보기 실패 — ' + (OUTCOME_TEXT[(r.result || {}).outcome] || r.error || r.status) })); return; }
          if (!(v2.can && v2.can.read_paths)) { result.replaceChildren(el('p', { class: 'admin-hint', text: '지울 수 있는 것 ' + gb((r.result || {}).picked_bytes) })); return; }
          const plan = await showArtifact(id, 'plan', result);
          if (plan !== null) result.replaceChildren(planView(v2, r, plan));
        });
      };
      acts.append(pv);
    }
    if ((can.narrow || can.widen) && v.supports && v.supports.report) {
      const rp = el('button', { class: 'btn btn-ghost', text: '저장 공간 보기', disabled: busyRun || !v.online });
      rp.onclick = async () => {
        rp.disabled = true;
        const id = await run('report', null, '저장 공간 보기');
        if (!id) { rp.disabled = false; return; }
        result.replaceChildren(skeleton('그 컴퓨터가 폴더 크기를 재는 중(1~2분)'));
        waitFor(id, async (r) => {
          if (r.status !== 'done') { result.replaceChildren(el('p', { class: 'admin-hint storage-warn', text: '보기 실패 — ' + (r.error || r.status) })); return; }
          const rep = await showArtifact(id, 'report', result);
          if (rep !== null) result.replaceChildren(reportView(rep));
        });
      };
      acts.append(rp);
    }
    if (busyRun) acts.append(el('span', { class: 'admin-hint', text: ' 이 컴퓨터에서 작업이 ' + (v.active.status === 'queued' ? '대기 중' : '도는 중') + '입니다 — 끝나면 다시 누를 수 있습니다.' }));
    else if (!v.online) acts.append(el('span', { class: 'admin-hint', text: ' 컴퓨터가 꺼져 있어 지금은 할 수 없습니다.' }));
    out.push(acts, result);

    //  최근 기록
    const runs = v.runs || [];
    const rows = el('div', { class: 'wikicat-rows' });
    if (!runs.length) rows.append(el('div', { class: 'wikicat-empty', text: '아직 기록이 없습니다.' }));
    for (const r of runs.slice(0, 10)) {
      const detail = el('div', {});
      const more = (can.read_paths && r.status === 'done' && (r.mode === 'auto' || r.mode === 'apply_plan') && (r.result || {}).freed_bytes > 0)
        ? el('button', { class: 'btn btn-ghost btn-sm', text: '지운 것', onclick: async () => {
          const ev = await showArtifact(r.task_id, 'evicted', detail);
          if (ev === null) return;
          const items = (ev && ev.evicted) || [];
          detail.replaceChildren(...items.map((x) => el('div', { class: 'wikicat-should' },
            el('span', { class: 'wikicat-should-label', text: gb(x.bytes) }),
            x.worktree + ' — ' + (x.removed || []).join(', ') + ' · 되살리려면 그 폴더에서 ' + x.restore)));
        } }) : null;
      rows.append(el('div', { class: 'wikicat-row' }, el('div', { class: 'wikicat-row-main' }, el('span', { class: 'wikicat-should', text: runLine(r) }), detail), more));
    }
    out.push(el('div', { class: 'wikicat' }, el('div', { class: 'wikicat-group-head', text: '최근 기록' }), rows));
    body.replaceChildren(...out.filter(Boolean));
  }

  async function load() {
    try { render(await api(base)); }
    catch (e) { body.replaceChildren(el('p', { class: 'admin-hint storage-warn', text: '불러오지 못했습니다 — ' + e.message })); }
  }
  void load();
  return back;
}
