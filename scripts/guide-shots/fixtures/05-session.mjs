// 세션 화면(#/s/<세션 id>)의 응답: 터미널에 흐르는 글자, 대화 기록, 우측 사이드바의 「콘솔」과 「요청」, 「이 세션 설정」 창.
//  세션 목록과 세션 한 줄(상태 점, 이름, AI와 모델)은 00-shell.mjs 가 답한다.
//  프로젝트 하나(GET /api/ui/v6/projects/<id>)와 그 폴더의 파일, 추천 지식은 10-projects.mjs 가 답한다.
//   우측 사이드바의 「프로젝트」「자료」「지식」 탭은 그 응답을 그대로 읽는다. 같은 경로를 여기서 또 답하면 프로젝트 화면의 값이 가려지므로 답하지 않는다.
//  world.mjs 에 없는 값(두 세션의 대화, 질문에 답한 뒤 AI 가 하는 말, 세션이 남긴 작업 기록)은 같은 이야기(온도커피, 가을 메뉴 출시)로 지어 두었다.
//
//  구역
//   1. 대화 (world.transcripts 를 터미널과 대화 기록이 함께 쓰는 꼴로)
//   2. 터미널 화면 (ANSI 글자) : term(world), TERM_FLOW
//   3. 대화 기록 (콘솔 탭과 대화 화면이 읽는 ndjson)
//   4. 처리기: 세션에 딸린 것 (대화 기록, 질문 목록, 붙은 앱, 상태 통로, 컴퓨터, 사양)
//   5. 처리기: 요청 (AI 가 사람에게 묻는 것)
//   6. 처리기: 터미널 연결, 작업 기록, 파일의 머리
//   7. 처리기: 세션 이력 화면의 대화록과 작업 일지
import { world as WORLD } from '../world.mjs';
import { convId, runtime, EXTRA_PROMPTS } from '../shapes.mjs';

/** 홈에서 지시를 보내면 열리는 세션(00-shell.mjs 의 NEW_SESSION_ID 와 같다). 터미널은 지시만 보이는 채로 시작하고, 나머지는 TERM_FLOW 로 흘려보낸다. */
const NEW_SESSION_ID = 'box-haneul-kim-a1b2c3d4';

/**
 * 가짜 게이트웨이가 떠 있는 동안 세션 화면에서 벌어진 일. 다른 fixtures 파일이 같이 볼 수 있게 내보낸다(shapes.mjs 의 runtime 과 같은 쓰임).
 *  answered: 세션 id 마다 { choice, label, index, at }. 「요청」에 답한 세션이다. 그 뒤로 그 세션은 「확인 필요」가 아니라 「작업 중」이다.
 *  POST /__session/reset 을 보내면 처음으로 돌아간다.
 */
export const sessionRuntime = { answered: {} };

// ══ 1. 대화 ═══════════════════════════════════════════════════════════════════════════
//  한 줄의 꼴은 world.transcripts 와 같다: { who: 'user' | 'tool' | 'ai' | 'ask', ... }.
//  여기서 보태는 것은 둘이다. 파일을 쓴 도구 줄(who 'tool', file), 턴이 끝났다는 표시(who 'end').

const FILE_SAVED = '프로젝트 폴더에 저장했습니다.';

/** world.mjs 에 대화가 없는 두 세션. 첫 지시는 shapes.mjs EXTRA_PROMPTS, 쿠폰 문구는 10-projects.mjs 의 쿠폰_문구_3안.md 와 같은 글이다. */
const EXTRA_TALKS = {
  'box-haneul-kim-d4e5f6a7': [
    { who: 'user', text: EXTRA_PROMPTS['box-haneul-kim-d4e5f6a7'] },
    { who: 'tool', name: 'knowledge_search', label: '지식 찾기', detail: '쿠폰 할인율 규칙', result: '지식 2건을 찾았습니다.' },
    { who: 'ai', text: '「할인은 정가의 20%까지」 규칙 안에서 15% 쿠폰 문구를 세 가지로 썼습니다.\n\n1. 가을 메뉴 첫 주, 15% 쿠폰을 드립니다.\n2. 밤 라떼가 나왔습니다. 첫 주에는 15% 할인합니다.\n3. 가을 한 잔, 이번 주에는 15% 가볍게.' },
    { who: 'tool', name: 'write', label: '파일 쓰기', detail: '쿠폰_문구_3안.md', result: FILE_SAVED, file: '쿠폰_문구_3안.md' },
    { who: 'ai', text: '세 가지 안을 `쿠폰_문구_3안.md`로 저장했습니다. 우측 사이드바의 「자료」에서 열어 보세요.' },
    { who: 'end' },
  ],
  'box-seojun-park-e5f6a7b8': [
    { who: 'user', text: EXTRA_PROMPTS['box-seojun-park-e5f6a7b8'] },
    { who: 'tool', name: 'knowledge_search', label: '지식 찾기', detail: '매장 오픈 체크리스트', result: '지식 1건을 찾았습니다.' },
    { who: 'ai', text: '「매장 오픈 체크리스트」를 기준으로 매장마다 다른 항목을 비교하고 있습니다. 다 맞춘 뒤 한 문서로 정리하겠습니다.' },
  ],
};

/** 「요청」에 답한 뒤 AI 가 잇는 말. 선택지 차례대로다(world.transcripts 의 ask.choices 와 같은 차례). status 는 터미널 맨 아래의 진행 글. */
const AFTER_ANSWER = {
  'box-haneul-kim-c3d4e5f6': [
    { text: '알겠습니다. 「시식 후기에서 자주 나온 의견」 문서를 위키에 저장하겠습니다.', status: '문서를 쓰는 중…' },
    { text: '알겠습니다. 위키에는 저장하지 않고 요약만 이 세션에 남기겠습니다.', status: '요약을 정리하는 중…' },
  ],
};
/** 「요청」 카드에서 질문 아래에 서는 한 줄(왜 묻는지). */
const ASK_WHY = { 'box-haneul-kim-c3d4e5f6': '저장하면 팀 모두가 위키에서 찾아 읽을 수 있습니다.' };

/** 터미널 맨 아래 진행 글. 일하고 있는 세션에만 선다. */
const STATUS = {
  [NEW_SESSION_ID]: '생각하는 중…',
  'box-haneul-kim-b2c3d4e5': '「브랜드 말투 안내」를 읽는 중…',
  'box-haneul-kim-c3d4e5f6': '답을 기다리는 중…',
  'box-seojun-park-e5f6a7b8': '매장별 체크리스트를 비교하는 중…',
};

/**
 * 세션의 대화. world.transcripts 를 그대로 쓰되, 「출시 일정 정리」는 답 가운데에 파일을 쓴 도구 줄을 끼운다
 * (world 의 답이 "같은 내용을 파일로도 저장했습니다" 라고 말한다. 그 파일이 콘솔의 「남긴 것」에 서려면 도구 줄이 있어야 한다).
 */
function talkOf(world, sid) {
  const turns = world.transcripts?.[sid];
  if (!turns) return EXTRA_TALKS[sid] || null;
  if (sid === NEW_SESSION_ID) {
    const [user, tool, ai] = turns;
    const cut = ai.text.indexOf('\n\n참고한 지식');
    const file = world.sources.find((x) => x.from === 'ai' && x.session === sid)?.title || '';
    return [
      user, tool,
      { who: 'ai', text: ai.text.slice(0, cut) },
      { who: 'tool', name: 'write', label: '파일 쓰기', detail: file, result: FILE_SAVED, file },
      { who: 'ai', text: ai.text.slice(cut).trim() },
      { who: 'end' },
    ];
  }
  //  질문을 걸고 기다리는 세션은 턴이 끝난 것이다(그래야 머리줄의 점이 「작업 중」이 아니라 「확인 필요」로 선다).
  return turns.some((t) => t.who === 'ask') ? [...turns, { who: 'end' }] : turns;
}
const promptOf = (world, sid) => (talkOf(world, sid) || []).find((t) => t.who === 'user')?.text || '';
const projectOfSession = (world, sid) => world.sessions.find((s) => s.id === sid)?.project ?? null;

// ══ 2. 터미널 화면 ════════════════════════════════════════════════════════════════════
//  화면(web/standalone/terminal.ts)은 받은 글자를 그대로 터미널에 쓴다. 줄바꿈은 \r\n 이어야 한다.
//  폭: 1280 화면에서 66칸, 1100 화면에서 52칸쯤이다. 좁은 쪽에 맞춰 모든 줄을 52칸 안에서 끊는다(한글은 2칸).
//  색: 터미널의 16색만 쓴다. 밝은 바탕과 어두운 바탕 모두에서 읽히게 맞춰진 색이다(terminal.ts ANSI_LIGHT, ANSI_DARK). 바탕색과 흐림(SGR 2)은 쓰지 않는다.
//  생김새는 여느 AI 코딩 도구의 터미널을 따랐다: 지시는 "> ", 도구 호출과 답은 "● ", 맨 아래에 입력 줄.

const COLS = 52;
const NL = '\r\n';
const CLEAR = '\x1b[H\x1b[2J\x1b[3J';
const sgr = (n, s) => `\x1b[${n}m${s}\x1b[0m`;
const gray = (s) => sgr(90, s), bold = (s) => sgr(1, s), green = (s) => sgr(32, s), yellow = (s) => sgr(33, s);

/** 터미널에서 2칸을 차지하는 글자(한글, 한자, 전각 기호와 「」). */
const isWide = (ch) => {
  const c = ch.codePointAt(0);
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6);
};
const cells = (s) => [...String(s)].reduce((n, ch) => n + (isWide(ch) ? 2 : 1), 0);
const pad = (s, width) => s + ' '.repeat(Math.max(0, width - cells(s)));
/** 낱말 사이에서 끊어 width 칸 안의 줄들로. */
function wrap(text, width) {
  const out = [];
  let line = '';
  for (const word of String(text).split(' ')) {
    const next = line ? line + ' ' + word : word;
    if (cells(next) <= width || !line) { line = next; continue; }
    out.push(line);
    line = word;
  }
  if (line) out.push(line);
  return out;
}

// ── 덩어리: 저마다 화면의 줄들을 돌려준다 ──
const headLines = (world, pid) => [
  ' ' + bold(world.ai.harness),
  ' ' + gray(`${world.ai.model} · 추론 ${world.ai.effort} · /work/project/${pid}`),
];
const userLines = (text) => wrap(text, COLS - 2).map((l, i) => (i ? '  ' : gray('> ')) + bold(l));
const toolCallLines = (t) => [green('●') + ' ' + bold(t.label) + gray(`(${t.detail})`)];
const toolResultLines = (t) => wrap(t.result, COLS - 5).map((l, i) => gray((i ? '     ' : '  ⎿  ') + l));
/** 마크다운 표를 선으로 그린 표로 바꾼다. */
function tableLines(rows) {
  const data = rows.filter((r) => !/^\|[\s|:-]+\|$/.test(r.trim())).map((r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  const widths = data[0].map((_, i) => Math.max(...data.map((r) => cells(r[i] || ''))));
  const edge = (l, m, r) => '  ' + gray(l + widths.map((w) => '─'.repeat(w + 2)).join(m) + r);
  const line = (r, head) => '  ' + gray('│') + r.map((c, i) => ' ' + (head ? bold(pad(c, widths[i])) : pad(c, widths[i])) + ' ').join(gray('│')) + gray('│');
  return [edge('┌', '┬', '┐'), line(data[0], true), edge('├', '┼', '┤'), ...data.slice(1).map((r) => line(r, false)), edge('└', '┴', '┘')];
}
/** AI 의 답을 문단마다 한 덩어리로 나눈다(표는 표로). 첫 줄 앞에만 "● " 를 단다. */
function sayBlocks(text) {
  let first = true;
  return String(text).split(/\n\n+/).map((para) => {
    const rows = para.split('\n');
    if (rows.every((r) => r.trim().startsWith('|'))) return tableLines(rows);
    return rows.flatMap((row) => wrap(row.replace(/`/g, ''), COLS - 2)).map((l) => { const mark = first ? '● ' : '  '; first = false; return mark + l; });
  });
}
/** AI 가 사람에게 묻는 줄. 답은 우측 사이드바의 「요청」에서 고른다. */
const askLines = (t) => [
  green('●') + ' ' + bold('요청 보내기') + gray('(고르기)'),
  ...wrap(t.text, COLS - 5).map((l, i) => gray(i ? '     ' : '  ⎿  ') + l),
  ...t.choices.map((c, i) => `     ${i + 1}. ${c}`),
];
/** 대화 한 줄을 덩어리들로 바꾼다. gap 이 false 인 덩어리는 앞 덩어리에 붙여 쓴다(도구의 결과 줄). */
function blocksOf(turn) {
  if (turn.who === 'user') return [{ lines: userLines(turn.text) }];
  if (turn.who === 'tool') return [{ lines: toolCallLines(turn) }, { lines: toolResultLines(turn), gap: false }];
  if (turn.who === 'ai') return sayBlocks(turn.text).map((lines) => ({ lines }));
  if (turn.who === 'ask') return [{ lines: askLines(turn) }];
  return [];
}
const paint = (blocks) => blocks.map((b) => (b.gap === false ? '' : NL) + b.lines.join(NL) + NL).join('');

// ── 맨 아래: 빈 줄, (진행 글), 입력 줄. 커서는 입력 줄에 둔다 ──
const RULE = gray('─'.repeat(COLS));
function tail(status, note = '') {
  const working = status ? yellow('*') + ' ' + status + (note ? ' ' + gray(note) : '') + NL : '';
  return NL + working + RULE + NL + gray('> ') + NL + RULE + NL + gray('  Enter 보내기 · Esc 멈추기 · / 명령') + '\x1b[2A\r\x1b[2C';
}
/** 앞에 그린 맨 아래(tail)를 지우고 대화의 끝으로 돌아간다. hadStatus: 앞의 tail 에 진행 글이 있었나. */
const eraseTail = (hadStatus) => `\x1b[${hadStatus ? 3 : 2}A\r\x1b[J`;
const tailOf = (sid) => (sid === 'box-haneul-kim-c3d4e5f6' ? tail(STATUS[sid], '「요청」 탭에서 골라 주세요') : tail(STATUS[sid] || ''));

/** 세션의 처음 화면. only 가 있으면 대화에서 그 줄들만 그린다. */
function screenOf(world, sid, turns) {
  const pid = projectOfSession(world, sid);
  return headLines(world, pid).join(NL) + NL + paint(turns.flatMap(blocksOf)) + tailOf(sid);
}

/**
 * 세션마다 처음 화면에 쓸 글자. 가짜 게이트웨이가 띄울 때 한 번 읽는다(mock-gateway.mjs).
 *  「출시 일정 정리」(홈에서 지시를 보내면 열리는 세션)는 지시만 보인다. 나머지는 TERM_FLOW 를 POST /__term/<세션 id> 로 차례로 보내 흘린다.
 *  다른 세션은 대화 전체가 보인다.
 */
export function term(world) {
  const out = {};
  for (const s of world.sessions) {
    const talk = talkOf(world, s.id);
    if (!talk) continue;
    out[s.id] = screenOf(world, s.id, s.id === NEW_SESSION_ID ? talk.slice(0, 1) : talk);
  }
  return out;
}

/**
 * 「출시 일정 정리」 터미널에 차례로 흘려보낼 조각. 조각 하나는 앞의 맨 아래(입력 줄)를 지우고, 새 줄을 쓰고, 맨 아래를 다시 그린다.
 *  차례: 도구 호출, 그 결과, 답의 첫 문단, 표, 파일 쓰기, 그 결과, 맺는 말. 마지막 조각에서 진행 글이 사라진다.
 */
function flowOf(world, sid) {
  const blocks = talkOf(world, sid).slice(1).flatMap(blocksOf);
  //  한 조각에 한 덩어리. 맺는 말(마지막 답)의 두 문단은 한 조각으로 묶는다.
  const steps = [
    { blocks: [blocks[0]], status: '지식을 찾는 중…' },
    { blocks: [blocks[1]], status: '찾은 지식을 읽는 중…' },
    { blocks: [blocks[2]], status: '표로 정리하는 중…' },
    { blocks: [blocks[3]], status: '파일로 저장하는 중…' },
    { blocks: [blocks[4]], status: '파일로 저장하는 중…' },
    { blocks: [blocks[5]], status: '마무리하는 중…' },
    { blocks: blocks.slice(6), status: '' },
  ];
  return steps.map((st) => eraseTail(true) + paint(st.blocks) + tail(st.status));
}
export const TERM_FLOW = { [NEW_SESSION_ID]: flowOf(WORLD, NEW_SESSION_ID) };

// ══ 3. 대화 기록 ══════════════════════════════════════════════════════════════════════
//  GET /api/ui/terminal/sessions/<id>/transcript 는 ndjson 이다. 한 줄의 꼴: src/terminal/harness-io/chat-line.ts ChatLine.
//  콘솔 탭은 여기서 "처음 시킨 것, 알려 준 것, 남긴 것"을 뽑는다(web/session-trail.ts classifyToolUse: Write 는 파일, 찾기는 남기지 않는다).

/** 도구 줄에서 도구 이름과 입력을 만든다. 파일 경로는 세션의 작업 폴더(프로젝트 폴더)에서 본 것이다(콘솔의 「남긴 것」에 파일 이름만 서고, 누르면 프로젝트 자료로 열린다). */
function toolUseOf(turn) {
  if (turn.name === 'write') return { name: 'Write', input: { file_path: turn.file } };
  return { name: 'mcp__lively__' + turn.name, input: { q: turn.detail } };
}
/**
 * 대화를 ChatLine 들로 바꾼다. 줄마다 after(초)를 단다: 첫 지시에서 몇 초 뒤에 생긴 줄인가.
 *  홈에서 방금 보낸 세션은 이 값만큼 시간이 지나야 그 줄이 기록에 나타난다(터미널에 흘려보내는 조각과 비슷한 박자).
 */
function chatLinesOf(turns, { sid, start }) {
  const tailId = String(sid).split('-').pop();
  const lines = [];
  let sec = 0;
  const push = (line) => lines.push({ after: sec, line: { uuid: `${tailId}-0000-4000-8000-${String(lines.length + 1).padStart(12, '0')}`, timestamp: new Date(start + sec * 1000).toISOString(), ...line } });
  const said = (role, content) => ({ type: role, message: { role, content } });
  for (const t of turns) {
    if (t.who === 'user') { push(said('user', t.text)); sec += 5; }
    else if (t.who === 'tool') {
      const id = `toolu_${tailId}_${lines.length + 1}`;
      push(said('assistant', [{ type: 'tool_use', id, ...toolUseOf(t) }])); sec += 1;
      push(said('user', [{ type: 'tool_result', tool_use_id: id, content: t.result }])); sec += 1;
    } else if (t.who === 'ai') { push(said('assistant', [{ type: 'text', text: t.text }])); sec += 1.5; }
    else if (t.who === 'ask') {
      const id = `toolu_${tailId}_${lines.length + 1}`;
      push(said('assistant', [{ type: 'tool_use', id, name: 'mcp__lively__session_ask_choice', input: { question: t.text, options: t.choices.map((label, i) => ({ id: 'choice-' + (i + 1), label })) } }]));
      push(said('user', [{ type: 'tool_result', tool_use_id: id, content: '요청을 보냈습니다. 답을 기다립니다.' }])); sec += 1;
    } else if (t.who === 'end') push({ type: 'system', subtype: 'turn_duration', durationMs: Math.round(sec * 1000) });
  }
  return lines;
}

export default function routes(world) {
  const at = world.at;
  const sessionOf = (id) => world.sessions.find((s) => s.id === id || convId(s) === id) || null;

  // 가짜 게이트웨이가 떠 있는 동안만 기억하는 것(POST /__session/reset 이나 다시 띄우면 처음으로 돌아간다).
  const mem = {
    said: new Map(),       // 세션 id 마다, 화면에서 그 세션에 넣은 말 [{ text, at(ms), follow }]
    askState: new Map(),   // 요청 id 마다 { status, result, resolved }
    tailStatus: new Map(), // 세션 id 마다, 터미널 맨 아래에 진행 글이 서 있나(지울 줄 수가 달라진다)
    events: new Map(),     // 세션 id 마다, 열려 있는 상태 통로들
    mirroredAt: 0,         // 홈에서 보낸 지시를 터미널 첫 화면에 옮겨 적은 때(runtime.sentAt)
  };

  /** 이 게이트웨이의 터미널에 글자를 더 쓴다(POST /__term/<세션 id>. 붙어 있는 화면에 바로 쓰이고, 다시 붙어도 남는다). */
  const PORT = (() => { const i = process.argv.indexOf('--port'); return i < 0 ? 4400 : Number(process.argv[i + 1]) || 4400; })();
  const self = (pathAndQuery, init) => fetch(`http://127.0.0.1:${PORT}${pathAndQuery}`, init);
  const termPost = (sid, body) => self(`/__term/${encodeURIComponent(sid)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  /** 그 세션 화면에 "대화 기록이 자랐다" 고 알린다(web/session-chat.ts onSessEvent 가 곧바로 다시 읽는다). */
  const grew = (sid) => { for (const res of mem.events.get(sid) || []) { try { res.write('data: {"t":"transcript.grew"}\n\n'); } catch { /* 닫힌 통로 */ } } };

  // ── 대화 기록 한 벌 ──
  /** 홈에서 방금 보낸 세션인가. 그러면 첫 지시는 보낸 글이고, 뒤의 줄은 시간이 지나며 나타난다. */
  const justSent = (sid) => sid === NEW_SESSION_ID && runtime.sent;
  function transcriptOf(s) {
    const talk = talkOf(world, s.id);
    if (!talk) return '';
    const sent = justSent(s.id);
    const turns = sent && runtime.prompt ? [{ who: 'user', text: runtime.prompt }, ...talk.slice(1)] : talk;
    const start = sent ? new Date(at(0)).getTime() : new Date(s.created).getTime();
    const elapsed = sent ? (Date.now() - runtime.sentAt) / 1000 : Infinity;
    const lines = chatLinesOf(turns, { sid: s.id, start }).filter((x) => x.after <= elapsed).map((x) => x.line);
    //  화면에서 그 세션에 넣은 말(「요청」에 답한 것)과 AI 가 이은 말. 턴이 끝난 표시가 없어 「작업 중」으로 읽힌다.
    (mem.said.get(s.id) || []).forEach((x, i) => {
      const stamp = new Date(new Date(at(0)).getTime() + i * 2000).toISOString();
      lines.push({ type: 'user', uuid: `said-${i}-u`, timestamp: stamp, message: { role: 'user', content: x.text } });
      if (x.follow) lines.push({ type: 'assistant', uuid: `said-${i}-a`, timestamp: stamp, message: { role: 'assistant', content: [{ type: 'text', text: x.follow.text }] } });
    });
    return lines.map((l) => JSON.stringify(l) + '\n').join('');
  }

  /**
   * 세션에 말을 넣는다: 터미널에 지시 줄과 AI 가 잇는 말을 쓰고, 대화 기록에 보탠다.
   *  「요청」에 답하면 화면이 고른 말을 이 길로 넣는다(web/asks/registry.ts submitAndTell). 같은 말이 두 길(prompt, tell)로 와도 한 번만 쓴다.
   */
  async function deliver(sid, text) {
    const list = mem.said.get(sid) || [];
    if (!text || list.some((x) => x.text === text && Date.now() - x.at < 5000)) return;
    const answered = sessionRuntime.answered[sid];
    const follow = answered && answered.label === text ? (AFTER_ANSWER[sid] || [])[answered.index] || null : null;
    mem.said.set(sid, [...list, { text, at: Date.now(), follow }]);
    const hadStatus = mem.tailStatus.has(sid) ? mem.tailStatus.get(sid) : !!STATUS[sid];
    const blocks = [{ lines: userLines(text) }, ...(follow ? sayBlocks(follow.text).map((lines) => ({ lines })) : [])];
    mem.tailStatus.set(sid, true);
    await termPost(sid, { text: eraseTail(hadStatus) + paint(blocks) + tail(follow?.status || '생각하는 중…') });
    grew(sid);
  }

  // ── 요청 ──
  /** world.transcripts 의 ask 한 줄을 요청 한 건으로 바꾼다. 꼴: web/asks/api.ts Ask (서버 src/asks/kinds/choice.ts 의 payload). */
  const asks = () => world.sessions.flatMap((s) => (world.transcripts?.[s.id] || []).filter((t) => t.who === 'ask').map((t, i) => {
    const id = `ask-${String(s.id).split('-').pop()}-${i + 1}`;
    const st = mem.askState.get(id) || { status: 'open', result: null, resolved: null };
    return {
      id, kind: 'choice', kind_label: '고르기', title: t.text, session_id: s.id, owner: s.owner,
      status: st.status, created_at: s.updated, resolved_at: st.resolved,
      payload: { question: t.text, ...(ASK_WHY[s.id] ? { why: ASK_WHY[s.id] } : {}), multi: false, allow_other: false, options: t.choices.map((label, n) => ({ id: 'choice-' + (n + 1), label })) },
      result: st.result,
    };
  }));
  const askView = ({ owner, ...ask }) => ask;
  const askOf = (id) => asks().find((a) => a.id === id) || null;

  return [
    // ══ 4. 세션에 딸린 것 ═══════════════════════════════════════════════════════════════
    //  세션 화면(web/session-chat.ts)과 그 안의 터미널(web/standalone/terminal.ts), 우측 사이드바의 콘솔(web/v2/panes-console.ts)이 부른다.

    // 대화 기록. 꼴: src/terminal/chat-routes.ts 의 transcript (ndjson + X-Log-* 머리. web/session-chat.ts rawGet, web/session-trail.ts loadThinTrail 이 읽는다).
    //  ?fmt=thin 은 콘솔이 세션 전체를 한 번에 읽는 것, ?tail= 은 대화 화면의 첫 읽기, ?from=<바이트> 는 그 뒤에 자란 만큼만 읽는 것이다.
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/transcript$/, (req, m, res) => {
      const s = sessionOf(decodeURIComponent(m[1]));
      if (!s) return { __status: 404, __body: { error: '세션을 찾을 수 없습니다' } };
      const all = Buffer.from(transcriptOf(s), 'utf8');
      const from = Math.min(Math.max(0, Number(req.query.get('from')) || 0), all.length);
      const body = all.subarray(from);
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': body.length,
        'X-Log-Bytes': all.length, 'X-Log-From': from, 'X-Log-To': all.length, 'X-Session-Uuid': convId(s), 'X-Harness': world.ai.harnessKey,
        ...(req.query.get('fmt') === 'thin' ? { 'X-Log-Head-Cut': '0' } : {}),
      }).end(body);
      return null;
    }],
    // 이 세션에서 사람이 한 질문 목록(터미널의 「질문 목록」). 꼴: src/terminal/terminal-transcript.ts Prompt.
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/prompts$/, (_req, m) => {
      const s = sessionOf(decodeURIComponent(m[1]));
      const first = s && (justSent(s.id) && runtime.prompt ? runtime.prompt : promptOf(world, s.id));
      const prompts = s ? [...(first ? [{ text: first, ts: justSent(s.id) ? at(0) : s.created }] : []), ...(mem.said.get(s.id) || []).map((x) => ({ text: x.text, ts: at(0) }))] : [];
      return { prompts, total: prompts.length, found: !!s };
    }],
    // 세션에 붙여 둔 앱. 없다. 꼴: web/v2/session-app-pane.ts watchSessionApps.
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/apps$/, (_req, m) => ({ session_id: decodeURIComponent(m[1]), apps: [] })],
    // 보내려고 줄 세운 말. 없다(web/session-chat.ts syncOutbox).
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/outbox$/, () => ({ items: [] })],
    // 올린 파일이 놓이는 폴더. 프로젝트 세션은 프로젝트 폴더다(shapes.mjs terminalSessionRow 의 dir 과 같다).
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/upload-root$/, (_req, m) => {
      const s = sessionOf(decodeURIComponent(m[1]));
      return { dir: s ? `/work/project/${s.project}` : '/work' };
    }],
    // 세션 상태 통로(web/session-events.ts). 열어 두고 25초마다 숨만 쉰다. 대화 기록이 자라면 그때 알린다(위 grew).
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/events$/, (_req, m, res) => {
      const sid = decodeURIComponent(m[1]);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(': ok\n\n');
      if (!mem.events.has(sid)) mem.events.set(sid, new Set());
      mem.events.get(sid).add(res);
      const beat = setInterval(() => { try { res.write(': hb\n\n'); } catch { /* 닫힌 통로 */ } }, 25000);
      beat.unref?.();
      res.on('close', () => { clearInterval(beat); mem.events.get(sid)?.delete(res); });
      return null;
    }],
    // 세션이 도는 컴퓨터(「이 세션 설정」의 「사용하는 컴퓨터」). 꼴: web/v2/session-place.ts SessionPlace. 세션은 모두 중앙 컴퓨터에서 돈다.
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/place$/, () => ({
      place: { kind: 'central' }, name: world.computers.find((c) => c.kind === 'central')?.name || '', attempt: '1',
      choices: world.computers.map((c) => (c.kind === 'central'
        ? { place: { kind: 'central' }, name: c.name, here: true, fit: true, why: 'here', os: 'linux', isolated: true, cpus: 4, memMb: 8192, asleep: false }
        : { place: { kind: 'node', id: c.id }, name: c.name, here: false, fit: !!c.online, why: c.online ? null : 'offline', os: 'darwin', isolated: false, cpus: 8, memMb: 16384, asleep: false })),
      move: null, last: null, guard: null,
    })],
    // 세션의 CPU와 메모리(「이 세션 설정」의 한 줄). 꼴: web/lib/session-spec.ts SpecReport.
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/resources$/, () => ({
      status: 'ok', enforced: true, version: '1', cpus: 2, memMb: 4096, usedMb: 1331, heldMb: 1228,
      base: { cpus: 2, memMb: 4096 }, available: { cpus: 4, memMb: 8192 },
    })],
    // 세션의 작업 폴더와 그 안의 파일(콘솔의 「남긴 것」에서 파일의 [열기] 를 누르면 뷰어가 이 길로 읽는다. web/v2/panes-parts.ts).
    //  프로젝트 세션의 작업 폴더는 프로젝트 폴더다. 그래서 프로젝트의 파일 응답(10-projects.mjs)을 이 게이트웨이에 되물어 그대로 옮긴다.
    //  꼴: src/terminal/terminal-files.ts 의 목록({ path, parent, items, shareRoot, sharePath }).
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/ls$/, async (req, m) => {
      const s = sessionOf(decodeURIComponent(m[1]));
      if (!s) return { __status: 404, __body: { error: '세션을 찾을 수 없습니다' } };
      const dir = String(req.query.get('path') || '').replace(/^\/+|\/+$/g, '');
      const list = await self(`/api/ui/v6/projects/${s.project}/files?path=${encodeURIComponent(dir)}`).then((r) => r.json()).catch(() => null);
      return {
        path: dir, parent: dir ? dir.split('/').slice(0, -1).join('/') : null,
        items: (list?.items || []).map((f) => ({ name: f.name, type: f.type, size: f.size, mtime: f.mtime })),
        shareRoot: 'shared', sharePath: `project/${s.project}` + (dir ? '/' + dir : ''),
      };
    }],
    ['GET', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/file$/, async (req, m, res) => {
      const s = sessionOf(decodeURIComponent(m[1]));
      if (!s) return { __status: 404, __body: { error: '세션을 찾을 수 없습니다' } };
      const r = await self(`/api/ui/v6/projects/${s.project}/file?path=${encodeURIComponent(req.query.get('path') || '')}`);
      const body = Buffer.from(await r.arrayBuffer());
      res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': body.length }).end(body);
      return null;
    }],
    // 세션에 말 넣기. 「요청」에 답하면 화면이 고른 말을 이 길로 넣는다. 터미널에 그 말과 AI 가 잇는 말이 쓰인다.
    ['POST', /^\/api\/ui\/terminal\/sessions\/([^/]+)\/prompt$/, async (req, m) => {
      const s = sessionOf(decodeURIComponent(m[1]));
      if (s) await deliver(s.id, String(req.body?.text || '').trim());
      return { ok: true };
    }],

    // ══ 5. 요청 ═══════════════════════════════════════════════════════════════════════
    //  AI 가 사람에게 화면으로 묻는 것이다. 요청이 열려 있는 세션은 우측 사이드바 맨 앞에 「요청」 탭이 선다(web/v2/panes.ts watchAsks, web/v2/session-ask-pane.ts).
    //  카드는 web/asks/kind-choice.ts 가 그린다. 선택지 하나를 누르면 곧바로 답이 간다.

    // 내 열린 요청. ?session= 이 있으면 그 세션 것만.
    ['GET', '/api/ui/me/asks', (req) => {
      const sid = req.query.get('session');
      const s = sid ? sessionOf(sid) : null;
      return { asks: asks().filter((a) => a.status === 'open' && a.owner === world.me.id && (!sid || (s && a.session_id === s.id))).map(askView) };
    }],
    ['GET', /^\/api\/ui\/me\/asks\/item\/([^/]+)$/, (_req, m) => {
      const ask = askOf(decodeURIComponent(m[1]));
      return ask ? { ask: askView(ask) } : { __status: 404, __body: { error: '요청을 찾을 수 없습니다' } };
    }],
    // 답 보내기. 몸: { choices: [선택지 id] }. say 는 그 세션에 넣을 한 마디다(화면이 POST .../prompt 로 넣는다. 못 넣으면 아래 tell).
    ['POST', /^\/api\/ui\/me\/asks\/item\/([^/]+)\/submit$/, (req, m) => {
      const ask = askOf(decodeURIComponent(m[1]));
      if (!ask) return { __status: 404, __body: { error: '요청을 찾을 수 없습니다' } };
      const picked = (req.body?.choices || []).map(String);
      const options = ask.payload.options.filter((o) => picked.includes(o.id));
      if (!options.length) return { __status: 400, __body: { error: '선택지를 골라 주세요' } };
      const labels = options.map((o) => o.label);
      mem.askState.set(ask.id, { status: 'done', result: { choices: options.map((o) => o.id), labels }, resolved: at(0) });
      sessionRuntime.answered[ask.session_id] = { choice: options[0].id, label: labels[0], index: ask.payload.options.indexOf(options[0]), at: Date.now() };
      return { ask: askView(askOf(ask.id)), say: labels.join(', ') };
    }],
    // 「나중에」. 목록에서 빠진다.
    ['POST', /^\/api\/ui\/me\/asks\/item\/([^/]+)\/dismiss$/, (_req, m) => {
      const ask = askOf(decodeURIComponent(m[1]));
      if (ask) mem.askState.set(ask.id, { status: 'dismissed', result: null, resolved: at(0) });
      return { ok: true };
    }],
    // 끝난 요청의 한 마디를 그 세션에 넣어 달라는 부탁. 몸이 { told: true } 면 화면이 이미 넣었다는 뜻이다.
    ['POST', /^\/api\/ui\/me\/asks\/item\/([^/]+)\/tell$/, async (req, m) => {
      const ask = askOf(decodeURIComponent(m[1]));
      const say = ask?.result?.labels?.join(', ') || '';
      if (ask && say && !req.body?.told) await deliver(ask.session_id, say);
      return { delivered: true, say };
    }],
    // (찍는 사람이 쓰는 것) 세션 화면에서 벌어진 일을 처음으로 돌린다: 답한 요청, 세션에 넣은 말, 그 세션들의 터미널.
    ['POST', '/__session/reset', async () => {
      const touched = [...mem.said.keys()];
      mem.said.clear(); mem.askState.clear(); mem.tailStatus.clear(); mem.mirroredAt = 0;
      for (const k of Object.keys(sessionRuntime.answered)) delete sessionRuntime.answered[k];
      for (const sid of touched) await termPost(sid, { reset: true });
      return { ok: true, reset: touched };
    }],

    // ══ 6. 터미널 연결, 작업 기록, 파일의 머리 ══════════════════════════════════════════════════

    // 터미널이 웹소켓을 열기 전에 받는 표(web/standalone/terminal.ts). 꼴: src/terminal/routes.ts.
    //  홈에서 지시를 보낸 뒤 처음 붙는 터미널이면, 「출시 일정 정리」의 첫 화면을 방금 보낸 글로 다시 쓴다(입력창에 친 글과 터미널의 지시 줄이 같게).
    ['POST', '/api/ui/terminal/ticket', async () => {
      if (runtime.sent && runtime.sentAt !== mem.mirroredAt) {
        mem.mirroredAt = runtime.sentAt;
        const talk = talkOf(world, NEW_SESSION_ID);
        await termPost(NEW_SESSION_ID, { text: CLEAR + screenOf(world, NEW_SESSION_ID, [{ who: 'user', text: runtime.prompt || talk[0].text }]) });
      }
      return { ok: true };
    }],

    // 이 세션이 남긴 작업 기록(콘솔 탭의 타임라인. web/timeline-sources.ts loadSessionActivities). ?session_id= 가 없는 물음은 다른 화면 것이라 넘긴다.
    //  꼴: src/capabilities/delivery/activity.ts 의 한 줄. 글은 10-projects.mjs 의 프로젝트 작업 기록과 같은 일을 말한다.
    ['GET', '/api/ui/activity/list', (req) => {
      const sid = req.query.get('session_id');
      if (!sid) return undefined;
      const s = sessionOf(sid);
      //  홈에서 방금 보낸 세션은 일을 마친 뒤(대화 기록이 다 나타난 뒤)에야 기록이 남는다. 남는 때도 「방금」이다.
      const fresh = !!s && justSent(s.id);
      if (fresh && Date.now() - runtime.sentAt < 13000) return [];
      return (s ? SESSION_ACTIVITIES[s.id] || [] : []).filter((a) => !fresh || a.afterSend).map((a) => (fresh ? { ...a, minutesAgo: 0 } : a)).map((a) => ({
        id: a.id, type: a.type, title: a.summary.split(' - ').pop(), summary: a.summary, body: null,
        author_person: s.owner, author_agent: world.ai.harnessKey, session_id: convId(s),
        commit_sha: null, committed_at: null, should_review: 'na', is_review: 'na', created_at: at(a.minutesAgo),
        project_id: s.project, external_system: null, external_url: null, repo: null,
        tasks: world.tasks.filter((t) => t.id === s.task).map((t) => ({ id: t.id, title: t.name, level: 'task', status: t.status, kind: 'task' })),
        refs: a.refs.map((name) => ({ name, title: world.knowledge.find((k) => k.name === name)?.title || name, relation: 'required' })),
        touchCount: 0,
      }));
    }],

    // 프로젝트 폴더의 파일 하나가 바뀌었나(뷰어가 연 파일의 크기와 고친 때를 HEAD 로 묻는다. web/v2/panes-parts.ts).
    //  파일 목록은 10-projects.mjs 가 답한다. 여기서는 그 목록(GET .../files)을 이 게이트웨이에 되물어 머리만 만든다. 꼴: src/project/project-routes.ts 의 X-File-Mtime, X-File-Size.
    ['HEAD', /^\/api\/ui\/v6\/projects\/(\d+)\/file$/, async (req, m, res) => {
      const rel = String(req.query.get('path') || '').replace(/^\/+/, '');
      const cut = rel.lastIndexOf('/');
      const list = await self(`/api/ui/v6/projects/${m[1]}/files?path=${encodeURIComponent(cut < 0 ? '' : rel.slice(0, cut))}`).then((r) => r.json()).catch(() => null);
      const file = (list?.items || []).find((f) => f.type !== 'dir' && f.name === rel.slice(cut + 1));
      res.writeHead(file ? 200 : 404, file ? { 'X-File-Mtime': String(Math.floor(file.mtime)), 'X-File-Size': String(file.size), 'Cache-Control': 'no-store' } : {}).end();
      return null;
    }],

    // ══ 7. 세션 이력 화면(#/app/sessions)에서 줄을 눌렀을 때 ═══════════════════════════════════════
    //  오른쪽에 그 세션의 대화록과 「이 세션이 남긴 것」이 선다(web/sessions.ts, web/sessions-kit.ts leftPanel). 주소의 id 는 대화 id(shapes.mjs convId)다.

    // 대화록. ?view=render 는 사람이 읽을 항목만 추린 것이다. 꼴: src/terminal/terminal-transcript.ts renderTranscript (role: user, assistant, tool).
    ['GET', /^\/api\/ui\/v6\/sessions\/([^/]+)\/log$/, (req, m) => {
      if (req.query.get('view') !== 'render') return undefined;
      const s = sessionOf(decodeURIComponent(m[1]));
      if (!s) return { __status: 404, __body: { error: '세션 기록을 찾을 수 없습니다' } };
      const text = transcriptOf(s);
      const items = [];
      for (const o of text.split('\n').filter(Boolean).map((l) => JSON.parse(l))) {
        const c = o.message?.content;
        if (o.type === 'user' && typeof c === 'string') items.push({ role: 'user', text: c, ts: o.timestamp });
        if (o.type !== 'assistant' || !Array.isArray(c)) continue;
        for (const b of c) {
          if (b.type === 'text') items.push({ role: 'assistant', text: b.text, ts: o.timestamp });
          else if (b.type === 'tool_use') items.push({ role: 'tool', tool: b.name, text: String(b.input?.file_path || b.input?.q || b.input?.question || ''), ts: o.timestamp });
        }
      }
      return { from: 0, bytes: Buffer.byteLength(text), isOwner: s.owner === world.me.id, items };
    }],
    // 이 세션이 따로 띄운 보조 AI 의 대화록. 없다(web/sessions.ts).
    ['GET', /^\/api\/ui\/v6\/sessions\/([^/]+)\/subagents$/, () => ({ subagents: [] })],
    // 작업 일지. ?session_id= 가 있으면 그 세션 한 줄({ row }), 없으면 기간 안의 내 세션들({ rows }). 꼴: web/session-history.ts JRow.
    ['GET', '/api/ui/v6/session-journal', (req) => {
      const row = (s) => ({
        node_id: '', session_id: convId(s), name: s.name, title: promptOf(world, s.id) || s.name, harness: world.ai.harnessKey,
        first_seen: s.created, last_seen: s.updated, bytes: Buffer.byteLength(transcriptOf(s)),
        project_id: s.project, project_name: world.projects.find((p) => p.id === s.project)?.name || null, box_id: s.id,
        asks: 1 + (mem.said.get(s.id) || []).length, edits: (talkOf(world, s.id) || []).filter((t) => t.file).length,
        activities: (SESSION_ACTIVITIES[s.id] || []).map((a) => ({ id: a.id, type: a.type, title: a.summary.split(' - ').pop(), summary: a.summary, at: at(a.minutesAgo), commit: false, knowledge: [] })),
        knowledge: [],
        tasks: world.tasks.filter((t) => t.id === s.task).map((t) => ({ id: t.id, name: t.name, status: t.status, project_id: t.project })),
      });
      const sid = req.query.get('session_id');
      if (sid) {
        const s = sessionOf(sid);
        return s && s.owner === world.me.id ? { row: row(s) } : { __status: 404, __body: { error: '세션을 찾을 수 없습니다' } };
      }
      const since = Date.parse(req.query.get('since') || '') || 0, until = Date.parse(req.query.get('until') || '') || Infinity;
      const inRange = (s) => { const t = new Date(s.updated).getTime(); return t >= since && t < until; };
      return { rows: world.sessions.filter((s) => s.owner === world.me.id && inRange(s)).map(row), truncated: false };
    }],
  ];
}

/**
 * 세션이 남긴 작업 기록. type: feature, research, decision 등(src/capabilities/delivery/activity.ts). summary 는 「중분류 - 내용」 꼴이다.
 *  번호와 글은 10-projects.mjs 의 PROJECT_ACTIVITIES 와 같게 맞춘다(프로젝트의 「작업 기록」과 세션의 「남긴 것」이 같은 기록이다). 7201 은 여기에만 있다.
 *  afterSend: 홈에서 지시를 방금 보낸 세션에도 남는 기록(그 흐름에서 한 일은 표를 만들어 파일로 저장한 것 하나다).
 */
const SESSION_ACTIVITIES = {
  'box-haneul-kim-a1b2c3d4': [
    { id: 7105, type: 'feature', minutesAgo: 2 * 1440, summary: '일정 - 지난주 회의에서 정한 출시 일정을 표로 정리하고 파일로 저장', refs: ['weekly-meeting-1006'], afterSend: true },
    { id: 7106, type: 'decision', minutesAgo: 2 * 1440 + 20, summary: '일정 - 소개 문구는 10월 14일, 공지문은 10월 16일까지로 확정', refs: ['weekly-meeting-1006'] },
  ],
  'box-haneul-kim-b2c3d4e5': [
    { id: 7101, type: 'research', minutesAgo: 30, summary: '소개 문구 - 브랜드 말투 안내와 가격 정책을 읽고 메뉴 4종의 재료를 확인', refs: ['brand-voice', 'autumn-menu-pricing'] },
  ],
  'box-haneul-kim-c3d4e5f6': [
    { id: 7102, type: 'research', minutesAgo: 50, summary: '시식 후기 - 설문 응답 128건을 읽고 자주 나온 의견을 메뉴별로 묶음', refs: [] },
  ],
  'box-haneul-kim-d4e5f6a7': [
    { id: 7201, type: 'feature', minutesAgo: 120, summary: '쿠폰 - 할인 쿠폰 문구를 세 가지 안으로 쓰고 파일로 저장', refs: ['discount-cap-20'] },
  ],
};
