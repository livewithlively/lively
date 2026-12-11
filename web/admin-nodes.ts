// admin-nodes.ts — 컴퓨터(노드) 관리 패널 **두 개**. 축이 다른 두 일을 한 화면에 두지 않는다:
//
//   ① [내 설정 ▸ 내 컴퓨터] (myNodesPanel)  — 전 구성원. "내가 연결한 컴퓨터를 내가 관리한다."
//   ② [운영·감사 ▸ 컴퓨터(노드)] (orgNodesPanel) — 관리자. "조직의 컴퓨터를 보고, 무엇을 함께 쓸지 정한다."
//
//  왜 갈랐나: 처음엔 한 섹션이었는데, 거기서 하는 일이 **개인 행위**(내 노트북 붙이기·끊기)와 **조직 정책**
//  (#1540 공유 지정 — 남의 컴퓨터를 전체에 여는 것)으로 갈린다. 둘을 한 화면에 두면 개인이 자기 컴퓨터를
//  관리하러 왔다가 관리자 기능을 보고, 관리자는 조직 현황을 보러 왔다가 개인 설정을 지난다. 사이드바 그룹이
//  이미 그 축을 갖고 있으므로(내 설정 / 운영·감사) 거기에 각각 얹는다.
//
//  ⚠ '노드가 무엇인가'·'연결하는 법'은 여기 두지 않는다 — 사용가이드(#/learn/docs/nodes)가 원고의 집이다.
//   설정 화면은 **지금 상태를 보고 바꾸는 곳**이고, 배우는 곳은 문서다. 두 곳에 같은 설명을 두면 갈라진다.
import { api, busy, el, errorNote, state, toast } from './core.js';
import { confirmDialog, copyText, field, overlay, skeleton } from './ui-primitives.js';
import { psInputStyle, sectionHead } from './admin-widgets.js';
import { openNodeStorage } from './admin-node-storage.js';   // #6097 — 저장 공간(자동 정리 · 미리 보기 · 보고)

const GUIDE = '#/learn/docs/nodes';   // 사용가이드 '컴퓨터 연결(노드)' — 설명·연결 명령의 단일 출처

const meId = (): string => String((state.me && (state.me.userId || state.me.email)) || '');

// 연결 상태 배지 — 세 상태를 한 어휘로 고정한다. '연결 차단됨'은 사람이 끈 것이고 '꺼져 있음'은 그 컴퓨터가
//  안 켜져 있는 것 — 원인이 달라 사람이 할 일도 다르므로 문구를 나눈다.
function statusBadge(n) {
  if (n.enabled === false) return el('span', { class: 'tsess-badge danger', text: '연결 차단됨' });
  if (n.online) return el('span', { class: 'tsess-badge live', text: '연결됨' + (n.sessions ? ' · 세션 ' + n.sessions : '') });
  return el('span', { class: 'tsess-badge', text: '꺼져 있음' });
}

// 프로그램 최신 여부(#1713) — 서버는 이미 3상으로 판정해 보내고 있었는데(agent_latest) 화면이 안 보여줬다.
//  그 사이 노드들은 **옛 프로그램으로 계속 돌았고**, 새로 추가된 AI 를 그 컴퓨터에서만 못 골랐다(실측 4대 전부).
//  ⚠ null(판정 불가 — 옛 프로그램이라 버전을 안 보냄)을 '구버전'으로 뭉개지 않는다. 대신 그 사실 그대로 적는다.
function versionBadge(n) {
  if (!n.online) return null;                     // 꺼져 있으면 버전 이야기는 소음이다
  if (n.agent_latest === true) return null;       // 최신이면 조용한 게 맞다
  return el('span', { class: 'tsess-badge warn', title: '그 컴퓨터에서 lively node 를 다시 켜면 최신으로 받습니다.',
    text: n.agent_latest === false ? '프로그램 구버전' : '프로그램 버전 확인 불가' });
}

// 잠자기 진단(#1849) — 서버가 최근 24시간 연결 이력으로 판정한 결과를 **그대로** 보여준다(문구도 서버가 만든다).
//  왜 화면에 두나: 종전엔 "꺼져 있음" 배지가 끝이었다. 그런데 사용자의 PC 는 **켜져 있었고**, 자고 있었을 뿐이다
//  (실측 2026-08-23). 사람은 "전원도 인터넷도 멀쩡한데 왜?" 에서 막혔다 — 그 답을 여기서 한다.
function sleepBadge(n) {
  if (n.link_note) return el('span', { class: 'tsess-badge warn', title: n.link_note, text: '잠자기로 끊김' });
  // 정상 억제 중은 **배지 한 칸**으로 족하다 — 상세(못 막는 구멍)는 툴팁에.
  if (n.online && n.keep_awake && n.keep_awake.active) {
    return el('span', { class: 'tsess-badge', title: n.keep_awake_note || '', text: '잠자기 막는 중' });
  }
  return null;
}
// 억제 상태 한 줄 — **말할 게 있을 때만** 쓴다.
//  ⚠ 화면 실측(프리뷰, 2026-08-23): 모든 노드에 "…보고하지 않습니다" 를 깔았더니 6대 전부에 같은 문장이
//   잘린 채 반복돼 읽히지도, 구분되지도 않았다. 구 번들이 흔한 동안엔 그게 기본 상태라 정보가 아니라 소음이다.
//   그래서 ① 모름(구 번들)은 말하지 않고 ② 정상은 배지로만 ③ **못 걸렸을 때만** 문장으로 말한다.
//   (versionBadge 가 "최신이면 조용한 게 맞다" 고 한 것과 같은 규율.)
function keepAwakeLine(n) {
  if (!n.keep_awake || n.keep_awake.active) return null;
  return el('span', { class: 'wikicat-should' },
    el('span', { class: 'wikicat-should-label', text: '잠자기' }), n.keep_awake_note || '');
}

// 이 노드에서 열 수 있는 AI(#1713) — 노드가 스스로 보고한 목록(그 PC 에 실제로 깔린 것). 세션 만들기 폼이
//  같은 값으로 선택지를 거르므로, 여기 보이는 것과 거기 고를 수 있는 것이 항상 같다.
function harnessLine(n) {
  const hs = (n.harnesses || []).filter((h) => h && h !== 'shell');
  if (!hs.length) return null;
  return el('span', { class: 'wikicat-should' },
    el('span', { class: 'wikicat-should-label', text: '쓸 수 있는 AI' }), hs.join(' · '));
}

// 게이트웨이 자신(#2108) — `lively node --daemon` 을 **게이트웨이가 도는 그 컴퓨터에서** 돌린 경우.
//  숨기지 않는다: 데몬이 돌고 있다는 사실 자체를 보여줘야 내릴지 말지 사람이 정할 수 있다. 대신 세션 만들기
//  선택지에서는 빠지고(같은 박스라 '중앙 컴퓨터(기본)'가 이미 그 자리다), 여기서 왜 그런지·무엇을 하면 되는지 말한다.
function selfBadge(n) {
  if (!n.self) return null;
  return el('span', { class: 'tsess-badge warn', title: n.self_note || '', text: '게이트웨이 자신' });
}
// #2127·#2128 — 낡은 인스턴스. 온라인인데 잠자기 억제 보고가 한 번도 없으면 그 PC 의 노드 프로그램이 굳은 것이다.
//  버전 축(versionBadge)으로는 절대 안 잡힌다 — 실측에서 agent_ver 은 최신이었다. 그래서 별도 배지가 필요하다.
function staleBadge(n) {
  if (!n.stale_note) return null;
  return el('span', { class: 'tsess-badge warn', title: n.stale_note, text: '프로그램 굳음' });
}
function staleLine(n) {
  if (!n.stale_note) return null;
  return el('span', { class: 'wikicat-should', title: n.stale_note },
    el('span', { class: 'wikicat-should-label', text: '노드 프로그램' }),
    '낡은 채로 굳어 있을 수 있습니다 — 그 PC 에서 `lively node --daemon` 을 다시 실행하세요.');
}

function selfLine(n) {
  if (!n.self) return null;
  return el('span', { class: 'wikicat-should', title: n.self_note || '' },
    el('span', { class: 'wikicat-should-label', text: '이 컴퓨터' }),
    "게이트웨이가 도는 바로 그 컴퓨터입니다 — 세션은 '중앙 컴퓨터(기본)'로 여세요.");
}

// #5043 — 분을 사람이 읽는 말로(0 = 그 상태는 끄지 않음 · 60의 배수는 시간).
const fmtStopMin = (m) => (m === 0 ? '끄지 않음' : m % 60 === 0 ? (m / 60) + '시간' : m + '분');

// #5043 — 이 컴퓨터의 하네스 자동 종료(실제로 적용되는 값). 서버가 값을 안 주면(옛 서버·정책을 못 읽음) 줄을 안 그린다 — 모르는 것을 말하지 않는다.
function stopRuleLine(n) {
  const e = n.stop_rule_effective;
  if (!e) return null;
  //  켰어도 이 컴퓨터를 판정하지 않으면(윈도우 · 옛 연결 프로그램 · 중앙 자리) «켬» 이라 하지 않고 그 까닭을 말한다 — 서버가 준 말 그대로.
  const text = !e.enabled ? '꺼짐'
    : n.stop_rule_note ? '켰지만 이 컴퓨터엔 적용 안 됨 — ' + n.stop_rule_note
    : '켬 · 끝난 뒤 ' + fmtStopMin(e.doneMin) + ' · 답 대기 ' + fmtStopMin(e.askingMin) + ' · 상태 모름 ' + fmtStopMin(e.unknownMin)
      + (typeof e.staleMin === 'number' ? ' · 오래 남은 세션 확인 ' + fmtStopMin(e.staleMin) : '');
  const allWorkspace = e.source && Object.values(e.source).every((s) => s === 'workspace');
  return el('span', { class: 'wikicat-should', title: '아무도 보지 않는 세션의 AI 를 이 시간이 지나면 끕니다. 대화는 남아 다시 열면 이어집니다.' },
    el('span', { class: 'wikicat-should-label', text: '자동 종료' }), text + (allWorkspace ? ' (워크스페이스 기본값)' : ''));
}

// #5043 — 이 컴퓨터의 하네스 자동 종료 설정 창. 칸을 비우면 워크스페이스 기본값을 따른다(자리표시에 그 값을 보여 준다).
//  주인과 관리자만 바꿀 수 있다(서버가 같은 문으로 막는다 — «연결 차단» 과 같다).
function openStopRuleForm(n, reload) {
  const ws = n.stop_rule_workspace || {};
  const own = n.stop_rule || {};
  const onSel = el('select', { style: psInputStyle });
  for (const [v, label] of [
    ['', '워크스페이스 기본값 따름 (지금: ' + (ws.enabled ? '켬' : '꺼짐') + ')'],
    ['on', '켜기'],
    ['off', '끄기'],
  ]) onSel.append(el('option', { value: v, text: label }));
  onSel.value = own.enabled === true ? 'on' : own.enabled === false ? 'off' : '';
  const minIn = (val, base) => {
    const i = el('input', { type: 'number', min: '0', max: '43200', step: '1', style: psInputStyle,
      placeholder: base === undefined ? '' : '비우면 ' + base + ' (' + fmtStopMin(base) + ')' });
    i.value = typeof val === 'number' ? String(val) : '';
    return i;
  };
  const doneIn = minIn(own.done_minutes, ws.doneMin);
  const askingIn = minIn(own.asking_minutes, ws.askingMin);
  const unknownIn = minIn(own.unknown_minutes, ws.unknownMin);
  const staleIn = minIn(own.stale_minutes, ws.staleMin);   // #5623
  const msg = el('p', { class: 'admin-hint' });
  const save = el('button', { class: 'btn btn-primary', text: '저장' });
  const body = el('div', {},
    el('p', { class: 'admin-hint' },
      '이 컴퓨터에서 아무도 보지 않는 세션의 AI(하네스)를 시간이 지나면 끕니다. 대화는 남아, 그 세션을 열거나 말을 걸면 이어집니다. '
      + '웹에서 보고 있거나 이 컴퓨터의 터미널에서 직접 붙어 있는 세션, 작업 중이거나 다시 깨우기·사용량 한도 자동 이어감을 기다리는 세션은 끄지 않습니다.'),
    n.stop_rule_note ? el('p', { class: 'admin-hint storage-warn', text: '⚠ ' + n.stop_rule_note }) : null,
    field('사용', onSel),
    field('작업이 끝난 뒤 끄기 (분)', doneIn),
    field('답을 기다린 뒤 끄기 (분)', askingIn),
    field('상태를 모를 때 끄기 (분)', unknownIn),
    field('오래 남은 세션 확인 (분)', staleIn),
    el('p', { class: 'admin-hint', style: 'margin:-8px 0 12px' },
      '칸을 비우면 워크스페이스 기본값을 따릅니다. 0 이면 그 상태의 세션은 끄지 않습니다. “상태를 모를 때”는 AI 가 작업을 마쳤는지 알리지 않은 세션에 걸리는 안전망입니다. '
      + '“오래 남은 세션 확인”은 백그라운드 작업이 있다고 알린 채 남은 세션과 대화 기록이 연결되지 않은 세션에 걸립니다. 아무도 안 본 지 이 시간이 지나면, 실제로 도는 작업이 없는 세션은 끄고, 도는 작업이 있거나 대화 기록이 연결되지 않은 세션에는 «아직 필요한지 확인해 달라» 는 글을 자동으로 보냅니다(그 세션에서 AI 가 한 번 답합니다).'),
    msg,
    el('div', { class: 'admin-actions' }, save));
  const back = overlay('하네스 자동 종료 — ' + (n.name || n.id), body);
  const minOf = (i) => {
    const raw = i.value.trim();
    if (raw === '') return null;
    const v = Number(raw);
    return Number.isInteger(v) && v >= 0 && v <= 43200 ? v : NaN;
  };
  save.onclick = async () => {
    const mins = { done_minutes: minOf(doneIn), asking_minutes: minOf(askingIn), unknown_minutes: minOf(unknownIn), stale_minutes: minOf(staleIn) };
    if (Object.values(mins).some((v) => Number.isNaN(v))) { msg.textContent = '분은 0~43200 사이의 정수로 적거나 비워 두세요.'; return; }
    save.disabled = true;
    try {
      const r = await api('/api/ui/nodes/' + encodeURIComponent(n.id) + '/stop-rule', { method: 'POST', body: JSON.stringify({
        enabled: onSel.value === '' ? null : onSel.value === 'on', ...mins,
      }) });
      back.remove();
      toast(r && r.stop_rule_note ? '저장했습니다 — 단, ' + r.stop_rule_note : '저장했습니다 — 1분 안에 적용됩니다');
      reload();
    } catch (e) { save.disabled = false; msg.textContent = '저장 실패 — ' + e.message; }
  };
  return back;
}

// 노드 한 행. acts 는 호출부가 정한다 — 같은 노드라도 '내 화면'과 '관리자 화면'에서 할 수 있는 일이 다르다.
function nodeRow(n, ownerLabel, acts) {
  const main = el('div', { class: 'wikicat-row-main' },
    el('span', { class: 'wikicat-name', text: n.name || n.id }),
    el('span', { class: 'wikicat-key mono', text: n.id }),
    n.shared ? el('span', { class: 'dm-tag', text: '공유' }) : null,
    ownerLabel ? el('span', { class: 'wikicat-should' },
      el('span', { class: 'wikicat-should-label', text: '연결한 사람' }), ownerLabel) : null,
    harnessLine(n),
    selfLine(n),
    staleLine(n),
    keepAwakeLine(n),
    stopRuleLine(n),
    // #1849 — 좁은 열이라 **한 줄 요약**만 싣는다(전문은 배지 툴팁). 실측: 전문을 넣었더니 세로로 흘렀다.
    n.link_note_short ? el('span', { class: 'wikicat-should', title: n.link_note || '' },
      el('span', { class: 'wikicat-should-label', text: '잠자기' }), n.link_note_short) : null,
  );
  return el('div', { class: 'wikicat-row' }, main, selfBadge(n), staleBadge(n), sleepBadge(n), versionBadge(n), statusBadge(n), acts || null);
}

// 그룹(제목·개수·한 줄 설명 + 행들). 빈 그룹도 '사실 + 다음에 할 일'로 말한다.
function nodeGroup(title, hint, nodes, rowFn, empty) {
  const rows = el('div', { class: 'wikicat-rows' });
  if (!nodes.length) rows.append(el('div', { class: 'wikicat-empty' }, empty));
  else for (const n of nodes) rows.append(rowFn(n));
  return el('div', { class: 'wikicat-group' },
    el('div', { class: 'wikicat-grouphead' },
      el('span', { class: 'wikicat-grouptitle', text: title }),
      el('span', { class: 'wikicat-groupcount', text: String(nodes.length) + '대' })),
    hint ? el('p', { class: 'admin-hint', style: 'margin:-4px 0 8px' }, hint) : null,
    rows);
}

// 노드 목록 — 두 API 를 합친다. 기본 목록은 '내가 관리하는 것'(admin 이면 전체), usable=1 은 '내가 쓸 수 있는 것'
//  (내 것 ∪ 공유). 기본만 쓰면 비관리자에게 공유 컴퓨터가 안 보이고, usable 만 쓰면 내가 **차단해 둔 내 컴퓨터가
//  사라져** 다시 켤 방법이 없어진다(usable 은 enabled 만 준다).
async function loadNodes() {
  const [own, usable] = await Promise.all([api('/api/ui/nodes'), api('/api/ui/nodes?usable=1')]);
  const byId = new Map();
  for (const n of [...((own && own.nodes) || []), ...((usable && usable.nodes) || [])]) byId.set(n.id, n);
  return [...byId.values()];
}

// 노드에 거는 동작들 — 두 패널이 같은 것을 쓴다(문구·확인 규칙이 화면마다 달라지면 사용자가 헷갈린다).
//  확인(confirmDialog)은 **넓히는 방향·되돌리기 어려운 것에만** 받는다: 공유 켜기·열쇠 재발급·지우기.
//  공유 해제·연결 차단은 좁히는 방향이라 즉시 적용한다.
function nodeActions(reload) {
  return {
    // 공유 **켜기**(#4004) — 내 컴퓨터를 조직 전체에 여는 일이다. 넓히는 방향이라 확인을 받는다.
    //  서버는 주인 본인에게만 허용한다(남의 노드는 관리자라도 400) — 그래서 이 동작은 [내 컴퓨터] 목록에만 붙는다.
    async share(n) {
      const okd = await confirmDialog({
        title: '이 컴퓨터를 공유 컴퓨터로 전환할까요?',
        message: (n.name || n.id) + ' 를 구성원 누구나 쓸 수 있게 됩니다.',
        lines: [
          '구성원이 이 컴퓨터에 AI 세션을 열고 오래 걸리는 작업을 맡길 수 있습니다.',
          '그 사람들이 이 컴퓨터의 파일과 도구를 그대로 쓰게 되니, 개인 자료가 있는 노트북에는 권하지 않습니다.',
        ],
        note: '언제든 [공유 해제]로 되돌릴 수 있습니다. 아이디가 그대로라 열려 있던 세션은 끊기지 않습니다.',
        confirmText: '공유로 전환',
      });
      if (!okd) return;
      try {
        await api('/api/ui/nodes/' + encodeURIComponent(n.id) + '/share', { method: 'POST', body: JSON.stringify({ shared: true }) });
        toast('공유 컴퓨터로 전환했습니다 — 이제 구성원 누구나 씁니다');
        reload();
      } catch (e) { toast('변경 실패 — ' + e.message, true); }
    },
    // 해제는 좁히는 방향이라 확인 없이 즉시. 주인 본인 또는 관리자가 누른다.
    async unshare(n) {
      try {
        await api('/api/ui/nodes/' + encodeURIComponent(n.id) + '/share', { method: 'POST', body: JSON.stringify({ shared: false }) });
        toast('공유를 해제했습니다 — 이제 등록한 사람만 씁니다');
        reload();
      } catch (e) { toast('변경 실패 — ' + e.message, true); }
    },
    // #5043 — 하네스 자동 종료 설정 창(주인·관리자). 저장하면 목록을 다시 그린다.
    stopRule(n) { return openStopRuleForm(n, reload); },
    // #6097 — 저장 공간 창(자동 정리 · 미리 보기 · 보고). 권한은 서버가 가르고 창은 서버가 준 can 으로 버튼을 가린다.
    storage(n) { return openNodeStorage(n, reload); },
    async setEnabled(n, on) {
      try {
        await api('/api/ui/nodes/' + encodeURIComponent(n.id) + '/enable', { method: 'POST', body: JSON.stringify({ enabled: on }) });
        toast(on ? '연결을 다시 허용했습니다' : '연결을 차단했습니다');
        reload();
      } catch (e) { toast('변경 실패 — ' + e.message, true); }
    },
    async rotate(n) {
      const ok = await confirmDialog({
        title: '접속 열쇠를 다시 발급할까요?',
        message: (n.name || n.id) + ' 의 현재 열쇠가 즉시 무효가 됩니다.',
        lines: ['그 컴퓨터에서 lively node --daemon 을 다시 실행해야 연결이 돌아옵니다.'],
        note: '열쇠가 유출됐을 때 쓰는 기능입니다.',
        confirmText: '다시 발급',
      });
      if (!ok) return;
      try {
        await api('/api/ui/nodes/' + encodeURIComponent(n.id) + '/rotate', { method: 'POST', body: '{}' });
        toast('접속 열쇠를 다시 발급했습니다 — 그 컴퓨터에서 lively node --daemon 을 다시 실행하세요');
        reload();
      } catch (e) { toast('재발급 실패 — ' + e.message, true); }
    },
    async remove(n) {
      const ok = await confirmDialog({
        title: '이 컴퓨터를 목록에서 지울까요?',
        message: (n.name || n.id) + ' 의 연결을 끊고 등록을 지웁니다.',
        lines: ['그 컴퓨터의 파일은 아무것도 지우지 않습니다 — 라이블리와의 연결만 끊깁니다.'],
        note: '다시 붙이려면 그 컴퓨터에서 lively node --daemon 을 실행하면 됩니다.',
        confirmText: '지우기', danger: true,
      });
      if (!ok) return;
      try { await api('/api/ui/nodes/' + encodeURIComponent(n.id), { method: 'DELETE' }); toast('목록에서 지웠습니다'); reload(); }
      catch (e) { toast('삭제 실패 — ' + e.message, true); }
    },
  };
}

// 소유자 액션 — 내 컴퓨터에 내가 하는 일 전부. 공유 토글도 여기 있다(#4004): 내 컴퓨터를 조직에 열지 말지는
//  그 컴퓨터 주인이 정한다(관리자가 아니어도 된다). 남의 컴퓨터엔 이 줄이 뜨지 않는다.
const ownerActs = (act, n) => el('div', { class: 'wikicat-row-acts' },
  el('button', { class: 'btn btn-ghost btn-sm', text: n.enabled === false ? '연결 허용' : '연결 차단',
    title: n.enabled === false ? '이 컴퓨터가 다시 연결되도록 허용합니다.' : '이 컴퓨터의 연결을 막습니다(작업은 못 들어오고, 등록은 남습니다).',
    onclick: () => act.setEnabled(n, n.enabled === false) }),
  el('button', { class: 'btn btn-ghost btn-sm', text: n.shared ? '공유 해제' : '공유 컴퓨터로 전환',
    title: n.shared
      ? '공유를 거두고 나만 쓰도록 되돌립니다.'
      : '구성원 누구나 이 컴퓨터를 쓸 수 있게 합니다. 아이디가 그대로라 열려 있던 세션은 끊기지 않습니다.',
    onclick: () => (n.shared ? act.unshare(n) : act.share(n)) }),
  el('button', { class: 'btn btn-ghost btn-sm', text: '하네스 자동 종료',
    title: '아무도 보지 않는 세션의 AI 를 이 컴퓨터에서 언제 끌지 정합니다.',
    onclick: () => act.stopRule(n) }),
  el('button', { class: 'btn btn-ghost btn-sm', text: '저장 공간',
    title: '쉬는 프로젝트의 다시 만들 수 있는 파일(node_modules · 빌드 결과물)을 자동으로 정리합니다. 미리 보고 직접 정리할 수도 있습니다.',
    onclick: () => act.storage(n) }),
  el('button', { class: 'btn btn-ghost btn-sm', text: '접속 열쇠 재발급', onclick: () => act.rotate(n) }),
  el('button', { class: 'btn btn-ghost btn-sm', text: '지우기', onclick: () => act.remove(n) }));

// 사용가이드로 보내는 한 줄 — 설명은 문서가 갖고, 화면은 링크만 준다.
const guideLine = (text) => el('p', { class: 'admin-hint' },
  document.createTextNode(text + ' '),
  el('a', { href: GUIDE, text: '사용가이드에서 연결하는 법 보기 →' }));

// ─────────────────────────────────────────────────────────────────────────────
// ① [내 설정 ▸ 내 컴퓨터] — 전 구성원. 관리자 전용이 아니다: 자기 컴퓨터를 연결하고 관리하는 건 누구나 하는 일이다.
//   공유 토글도 여기 있다(#4004) — 내 컴퓨터를 조직에 열지 말지는 그 컴퓨터 주인이 정한다(관리자가 아니어도 된다).
//   남의 컴퓨터를 공유로 올리는 경로는 여전히 없다(서버가 400).
// ─────────────────────────────────────────────────────────────────────────────
export async function myNodesPanel(detail, data) {
  const me = meId();
  const reload = () => myNodesPanel(detail, data);
  const act = nodeActions(reload);
  busy(detail, el('div', { class: 'card' }, skeleton('연결된 컴퓨터를 불러오는 중')));

  let nodes;
  try { nodes = await loadNodes(); }
  catch (e) { detail.replaceChildren(el('div', { class: 'card' }, errorNote(e, '연결된 컴퓨터를 불러오지 못했습니다'))); return; }

  const mine = nodes.filter((n) => n.owner_member === me);
  const sharedOthers = nodes.filter((n) => n.owner_member !== me && n.shared);
  const sharedMine = mine.filter((n) => n.shared).length;

  detail.replaceChildren(...[
    sectionHead('내 컴퓨터 · ' + mine.length + '대',
      '내 노트북이나 서버를 라이블리에 연결하면, 웹에서 그 컴퓨터의 AI 세션을 열고 오래 걸리는 작업을 맡길 수 있습니다.'),
    el('div', { class: 'card' }, ...[
      el('div', { class: 'wikicat' }, ...[
        nodeGroup('내가 연결한 컴퓨터', '기본적으로 나만 쓸 수 있습니다.',
          mine, (n) => nodeRow(n, null, ownerActs(act, n)),
          el('span', {}, document.createTextNode('아직 연결한 컴퓨터가 없습니다 — '),
            el('a', { href: GUIDE, text: '연결하는 법을 보세요' }), document.createTextNode('.'))),
        nodeGroup('함께 쓸 수 있는 공유 컴퓨터', '관리자가 조직 전체에 열어 둔 컴퓨터입니다. 여기에도 작업을 맡길 수 있습니다.',
          sharedOthers, (n) => nodeRow(n, null, null),
          '아직 공유로 지정된 컴퓨터가 없습니다.'),
      ]),
      // 내 목록에 공유 컴퓨터가 섞여 있으면 반드시 알린다 — 내 이름으로 등록돼 있지만 남의 작업이 도는 기계다.
      sharedMine ? el('p', { class: 'admin-hint' },
        document.createTextNode('내 목록 중 ' + sharedMine
          + '대가 공유 컴퓨터입니다 — 구성원 누구나 그 컴퓨터를 씁니다. 되돌리려면 그 줄의 [공유 해제]를 누르세요.')) : null,
      guideLine('컴퓨터를 새로 연결하려면 그 컴퓨터에서 명령 세 줄을 실행하면 됩니다.'),
    ].filter(Boolean)),
  ].filter(Boolean));
}

// 공유 컴퓨터 등록 폼 — **아직 연결되지 않은 공용 서버의 자리를 미리 만드는** 경로(관리자). 순서가 뒤집혀
//  있는 게 요점이다: **먼저 여기서 등록해 자리를 만들고**, 그 자리에 그 컴퓨터를 연결한다.
//  이미 연결된 **자기** 컴퓨터를 공유로 바꾸는 것은 [내 설정 ▸ 내 컴퓨터]의 [공유 컴퓨터로 전환](#4004) —
//  아이디가 그대로라 열려 있던 세션이 끊기지 않는다. 남의 컴퓨터는 어느 경로로도 올릴 수 없다.
function openSharedNodeForm(reload) {
  const idInp = el('input', { type: 'text', style: psInputStyle, placeholder: 'build-server-1' });
  const nameInp = el('input', { type: 'text', style: psInputStyle, placeholder: '빌드 서버 1호' });
  const msg = el('p', { class: 'admin-hint' });
  const save = el('button', { class: 'btn btn-primary', text: '공유 컴퓨터로 등록' });
  // ⚠ 저장 버튼도 **body 안에** 둔다 — overlay 의 별도 인자로 넘기면 성공 후 body 를 갈아끼워도 버튼이 남아
  //  다시 눌리고(409 "이미 존재하는 노드"), 다 끝난 화면에 primary 버튼이 떠 있어 무엇을 할 차례인지 흐려진다.
  const body = el('div', {},
    el('p', { class: 'admin-hint' },
      '여럿이 함께 쓸 컴퓨터의 자리를 먼저 만듭니다. 등록한 뒤 그 컴퓨터에서 연결 명령을 실행하면 목록에 나타납니다. '
      + '구성원 누구나 여기에 AI 세션을 열고 작업을 맡길 수 있게 되니, 개인 노트북이 아니라 공용 서버에만 쓰세요.'),
    field('아이디', idInp),
    el('p', { class: 'admin-hint', style: 'margin:-8px 0 12px' }, '영문 소문자·숫자·하이픈. 연결 명령에 그대로 들어갑니다.'),
    field('이름 (선택)', nameInp),
    msg,
    el('div', { class: 'admin-actions' }, save));
  const back = overlay('공유 컴퓨터 등록', body);

  save.onclick = async () => {
    const id = idInp.value.trim();
    if (!id) { msg.textContent = '아이디를 입력하세요.'; return; }
    save.disabled = true;
    try {
      const r = await api('/api/ui/nodes', { method: 'POST', body: JSON.stringify({ id, name: nameInp.value.trim() || id, shared: true }) });
      // 등록은 '자리'를 만든 것뿐 — 실제 연결은 그 컴퓨터에서 해야 한다. 그래서 폼을 닫지 않고 다음 할 일을 준다.
      //  접속 열쇠는 화면에 띄우지 않는다: 아래 명령이 관리자 로그인으로 자기 열쇠를 받아 간다(비밀을 눈에 안 띄우는 게 낫다).
      const cmd = 'lively login\nlively node --daemon --id ' + (r && r.node ? r.node.id : id);
      body.replaceChildren(
        el('p', { class: 'install-ok', text: '✓ 자리를 만들었습니다. 이제 그 컴퓨터에서 연결하세요.' }),
        el('p', { class: 'admin-hint' }, '공유할 컴퓨터에서 관리자 계정으로 로그인한 뒤 아래를 실행합니다.'),
        el('pre', { class: 'admin-preview', text: cmd }),
        el('div', { class: 'admin-actions' },
          el('button', { class: 'btn btn-primary', text: '명령 복사',
            onclick: async () => { const ok = await copyText(cmd); toast(ok ? '복사했습니다' : '복사 실패 — 직접 선택해 복사하세요', !ok); } }),
          // 닫기는 overlay 자체에도 있지만, 이건 **목록을 다시 그리는** 마무리 동작이라 이름을 달리 준다.
          el('button', { class: 'btn btn-ghost', text: '완료 — 목록으로', onclick: () => { back.remove(); reload(); } })),
        el('p', { class: 'admin-hint' },
          document.createTextNode('라이블리 CLI 가 그 컴퓨터에 아직 없다면 '),
          el('a', { href: '#/start', text: '시작하기' }),
          document.createTextNode('의 한 줄 설치를 먼저 실행하세요. 연결되면 이 목록에 나타납니다.')));
      toast('공유 컴퓨터로 등록했습니다');
    } catch (e) { save.disabled = false; msg.textContent = '등록 실패 — ' + e.message; }
  };
  return back;
}

// ─────────────────────────────────────────────────────────────────────────────
// ② [운영·감사 ▸ 컴퓨터(노드)] — 관리자. **조직이 함께 쓰는 컴퓨터**만 다룬다.
//   ⚠ 구성원 개인 컴퓨터는 **여기 안 보인다.** 관리자가 볼 이유가 없기 때문이다 — 남의 것을 공유로 올리는
//    동작이 없으므로(#1558·#4004: 자기 것은 주인이 [내 컴퓨터]에서 직접 켠다) 늘어놓을 목적이 사라졌다.
//    각자의 컴퓨터는 각자 [내 설정 ▸ 내 컴퓨터]에서 관리한다. ADMIN_ONLY 인 이유는 공유 컴퓨터를 만들고 없애는 화면이라서다.
// ─────────────────────────────────────────────────────────────────────────────
export async function orgNodesPanel(detail, data) {
  const reload = () => orgNodesPanel(detail, data);
  const act = nodeActions(reload);
  busy(detail, el('div', { class: 'card' }, skeleton('공유 컴퓨터를 불러오는 중')));

  let nodes;
  try { const r = await api('/api/ui/nodes'); nodes = (r && r.nodes) || []; }
  catch (e) { detail.replaceChildren(el('div', { class: 'card' }, errorNote(e, '공유 컴퓨터를 불러오지 못했습니다'))); return; }

  const memberName = (id) => {
    const m = ((data && data.members) || []).find((x) => x.id === id);
    return (m && (m.display_name || m.id)) || id || '알 수 없음';
  };
  const shared = nodes.filter((n) => n.shared);

  const adminActs = (n) => el('div', { class: 'wikicat-row-acts' },
    el('button', { class: 'btn btn-ghost btn-sm', text: n.enabled === false ? '연결 허용' : '연결 차단',
      title: n.enabled === false ? '이 컴퓨터가 다시 연결되도록 허용합니다.' : '이 컴퓨터의 연결을 막습니다(작업은 못 들어오고, 등록은 남습니다).',
      onclick: () => act.setEnabled(n, n.enabled === false) }),
    el('button', { class: 'btn btn-ghost btn-sm', text: '하네스 자동 종료',
      title: '아무도 보지 않는 세션의 AI 를 이 컴퓨터에서 언제 끌지 정합니다.',
      onclick: () => act.stopRule(n) }),
    el('button', { class: 'btn btn-ghost btn-sm', text: '저장 공간',
      title: '이 공유 컴퓨터의 자동 정리 · 미리 보기 · 저장 공간 보기.',
      onclick: () => act.storage(n) }),
    el('button', { class: 'btn btn-ghost btn-sm', text: '접속 열쇠 재발급', onclick: () => act.rotate(n) }),
    el('button', { class: 'btn btn-ghost btn-sm', text: '공유 해제',
      title: '공유를 거두고 등록한 사람 전용으로 되돌립니다. 그 사람이 [내 설정 ▸ 내 컴퓨터]에서 다시 켤 수 있습니다.',
      onclick: () => act.unshare(n) }),
    el('button', { class: 'btn btn-ghost btn-sm', text: '지우기', onclick: () => act.remove(n) }));

  detail.replaceChildren(...[
    sectionHead('컴퓨터(노드) · 공유 ' + shared.length + '대',
      '조직이 함께 쓰는 컴퓨터입니다. 구성원 누구나 여기에 AI 세션을 열고 오래 걸리는 작업을 맡길 수 있습니다.'),
    el('div', { class: 'admin-actions', style: 'margin:0 0 14px' },
      el('button', { class: 'btn btn-primary', text: '+ 공유 컴퓨터 등록', onclick: () => openSharedNodeForm(reload) })),
    el('div', { class: 'card' }, ...[
      el('div', { class: 'wikicat' },
        nodeGroup('공유 컴퓨터', null,
          shared, (n) => nodeRow(n, memberName(n.owner_member), adminActs(n)),
          '아직 공유 컴퓨터가 없습니다 — [+ 공유 컴퓨터 등록]으로 공용 서버의 자리를 먼저 만드세요.')),
      // 이 화면이 '조직 전체 컴퓨터 목록'이 아니라는 걸 분명히 한다 — 안 보이는 게 결함이 아니라 설계다.
      el('p', { class: 'admin-hint' },
        '구성원이 각자 연결한 개인 컴퓨터는 여기 보이지 않습니다. 그 컴퓨터들은 연결한 본인만 쓰고, 각자 [내 설정 ▸ 내 컴퓨터]에서 관리합니다. '
        + '남의 컴퓨터를 공유로 올릴 수는 없습니다 — 각자 자기 컴퓨터를 [내 컴퓨터]에서 공유로 전환하고, 아직 연결되지 않은 공용 서버는 위에서 새로 등록합니다.'),
      guideLine('구성원은 각자 자기 컴퓨터를 연결합니다.'),
    ].filter(Boolean)),
  ].filter(Boolean));
}
