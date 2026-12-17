// 코덱스 터미널처럼 글 사이의 연속 작업은 한 줄로 표시한다.
// exec와 wait는 실행을 감싸는 호출이다. 그 안의 실제 명령·MCP가 있으면 그것으로 제목과 개수를 센다.
import { el } from './core.js';

type Activity = { name: string; detail?: string; is_error?: boolean };
type Group = {
  summary: HTMLElement; body: HTMLElement;
  calls: number; commands: number; wrappers: number; last: string; fallback: string; failures: number;
};
const groups = new WeakMap<HTMLElement, Group>();
const calls = new WeakMap<HTMLElement, { group: Group; name: string; input: unknown; started: number; output?: string; failed?: boolean }>();

function plain(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v, null, 2);
}

const commandTools = new Set(['exec_command', 'shell', 'shell_command', 'Bash']);

function title(name: string, input: unknown): string {
  const arg = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const cmd = arg.cmd ?? arg.command;
  if (commandTools.has(name)) {
    return 'Ran ' + (Array.isArray(cmd) ? cmd.join(' ') : String(cmd || name));
  }
  if (name === 'AskUserQuestion') return 'Asked for input';
  if (name === 'wait' || name === 'wait_agent') return 'Waited' + (arg.cell_id ? ' · ' + arg.cell_id : '');
  if (name === 'apply_patch') return 'Applied patch';
  if (name === 'exec') {
    // 이전 기록에는 실행 안의 항목이 없다. 코드 자체를 실행하지 않고, 알아볼 수 있는 이름만 읽는다.
    const src = typeof input === 'string' ? input.slice(0, 4096) : '';
    const tool = /\btools\.([\w]+)/.exec(src)?.[1];
    if (tool === 'exec_command') {
      const command = /["']?cmd["']?\s*:\s*["'\x60]([^\n"'\x60]+)/.exec(src)?.[1];
      if (command) return 'Ran ' + command;
    }
    return tool ? 'Called ' + tool.replace(/^mcp__(.+?)__/, '$1.') : 'Ran script';
  }
  return 'Called ' + name.replace(/^mcp__(.+?)__/, '$1.');
}

function summary(g: Group): void {
  const n = g.calls || g.wrappers;
  const task = (g.last || g.fallback).split('\n', 1)[0].trim();
  const commandsOnly = g.commands === n;
  g.summary.replaceChildren(commandsOnly ? 'Ran ' + n + (n === 1 ? ' command' : ' commands') : n + (n === 1 ? ' tool call' : ' tool calls'));
  if (g.failures) g.summary.append(el('span', { class: 'is-error', text: ' · 실패 ' + g.failures }));
  if (task && !commandsOnly) g.summary.append(' · ' + task);
}

// ANSI 색과 OSC 링크 제어 문자만 걷고 본문과 들여쓰기는 유지한다.
// oxlint-disable-next-line no-control-regex
const terminalEscapes = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g;
function outputText(raw: string): string {
  const text = raw.replace(/^Script completed\r?\nWall time [\d.]+ seconds\r?\nOutput:\r?\n?/, '');
  if (text.length <= 200_000 && /^\s*[[{]/.test(text)) {
    try {
      const data = JSON.parse(text);
      if (typeof data?.output === 'string' && typeof data?.exit_code === 'number' && data.chunk_id) {
        return data.output + '\n' + 'Exit code ' + data.exit_code;
      }
      return plain(data);
    } catch { /* 여러 덩어리가 이어진 출력·잘린 JSON은 글 그대로 보인다. */ }
  }
  return text;
}

function paint(row: HTMLElement): void {
  const call = calls.get(row);
  if (!call || call.group.body.hidden) return;
  const args = plain(call.input);
  const result = call.output === undefined ? '' : outputText(call.output).replace(terminalEscapes, '').replace(/\r\n?/g, '\n');
  const nodes = [el('div', { class: 'cx-label', text: '• ' + title(call.name, call.input).split('\n', 1)[0] })];
  if (args && args !== '{}') nodes.push(el('pre', { class: 'cx-input', text: args }));
  if (result || call.failed) nodes.push(el('pre', { class: 'cx-output', text: result || '실패했습니다.' }));
  row.replaceChildren(...nodes);
}

export function openCodexGroup(box: HTMLElement, open: boolean): void {
  const g = groups.get(box);
  if (!g) return;
  g.body.hidden = !open;
  g.summary.setAttribute('aria-expanded', String(open));
  if (open) for (const row of Array.from(g.body.children)) {
    if (row instanceof HTMLElement && !row.hasChildNodes()) paint(row);
  }
}

export function codexGroup(previous: HTMLElement | null, expanded: boolean): HTMLElement {
  if (previous && groups.has(previous)) return previous;
  const head = el('button', { type: 'button', class: 'cx-summary', title: '도구 내역 열기·닫기 (전체 Ctrl+T)' });
  const body = el('div', { class: 'cx-body' });
  const box = el('div', { class: 'cx-group' }, head, body);
  groups.set(box, { summary: head, body, calls: 0, commands: 0, wrappers: 0, last: '', fallback: '', failures: 0 });
  head.addEventListener('click', () => openCodexGroup(box, body.hidden));
  openCodexGroup(box, expanded);
  return box;
}

export function codexActivity(box: HTMLElement, item: Activity): void {
  const g = groups.get(box)!;
  g.calls++;
  if (commandTools.has(item.name)) g.commands++;
  if (item.is_error) g.failures++;
  g.last = item.name === 'exec_command' ? 'Ran ' + (item.detail || 'command') : 'Called ' + item.name;
  g.body.append(el('div', { class: 'cx-activity' + (item.is_error ? ' is-error' : ''), text: (item.is_error ? '✗ ' : '↳ ') + g.last }));
  summary(g);
}

export function codexCall(box: HTMLElement, name: string, input: unknown): HTMLElement {
  const g = groups.get(box)!;
  const row = el('div', { class: 'cx-call', 'data-st': 'run' });
  calls.set(row, { group: g, name, input, started: g.calls });
  g.body.append(row);
  if (name === 'exec' || name === 'wait') {
    g.wrappers++;
    g.fallback = title(name, input);
  } else {
    g.calls++;
    if (commandTools.has(name)) g.commands++;
    g.last = title(name, input);
  }
  summary(g);
  paint(row);
  return row;
}

// 에이전트는 명령 수에 섞지 않는다. 실제 경로는 시작 요청 다음에 오는 결과에서 알 수 있다.
export function codexAgent(input: unknown, completed?: string): HTMLElement {
  const arg = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const name = el('span', { class: 'cx-agent-name', text: '`' + (completed || arg.description || arg.task_name || 'agent') + '`' });
  if (completed) return el('div', { class: 'cx-agent' }, el('b', { text: 'Completed' }), ' ', name);
  return el('details', { class: 'cx-agent' }, el('summary', {}, el('b', { text: 'Starting' }), ' ', name), el('pre', { text: plain(input) }));
}

export function codexResult(row: HTMLElement, output: string, error: boolean): void {
  if (row.classList.contains('cx-agent')) {
    let path: unknown;
    try { path = JSON.parse(output).task_name; } catch { /* 이전 판은 결과가 평문 */ }
    if (typeof path === 'string' && path) row.querySelector('.cx-agent-name')!.textContent = '`' + path + '`';
    row.querySelector('b')!.textContent = error ? 'Failed to start' : 'Started';
    row.classList.toggle('is-error', error);
    if (output) row.append(el('pre', { text: output.replace(terminalEscapes, '') }));
    return;
  }
  const call = calls.get(row);
  if (!call) return;
  // 첫 출력까지 내부 작업이 없으면 스크립트 자체가 한 건이다(백그라운드 실행 포함).
  // 이후 도착한 개별 작업은 별도 집계하고, wait는 결과만 이어서 보여준다.
  if (call.name === 'exec' && call.output === undefined && call.started === call.group.calls) {
    call.group.calls++;
    call.group.last = title(call.name, call.input);
  }
  const failed = error || /^(?:Process exited with (?:code|status) [1-9]\d*|Script failed\b)/m.test(output.slice(0, 500));
  if (failed !== !!call.failed) call.group.failures += failed ? 1 : -1;
  call.output = output;
  call.failed = failed;
  row.dataset.st = failed ? 'err' : 'ok';
  row.replaceChildren();
  summary(call.group);
  paint(row);
}
