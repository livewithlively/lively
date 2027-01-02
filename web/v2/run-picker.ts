import { modelDefault, type LastUsedModels } from '../lib/last-used-model.js';
import { effortKo } from '../lib/effort.js';
// v2/run-picker.ts — '어디서 · 무엇으로 열까' 줄(**실행 컴퓨터 · 제공자 · 모델 · 추론강도**)과 [⚙] 새 세션 기본값(#1758·#1744·#3778).
//
//  ── 왜 제공자인가 ──
//  사람은 'Claude Code' 보다 '앤트로픽' 을 먼저 떠올린다. 그래서 화면은 **제공자**를 묻고, 그 답이 곧 어떤 CLI 가
//  뜨는지를 정한다 — 앤트로픽=Claude Code · 오픈AI=Codex · 제미나이=Antigravity · xAI=Grok Build · 그 밖=OpenCode.
//  매핑은 여기 있지 않다: 서버 카탈로그(src/terminal/catalog.ts)가 하네스마다 provider 를 들고 있고 이 모듈은 그걸
//  그대로 읽는다. 화면에 매핑을 복사해 두면 하네스가 늘 때 한쪽만 고쳐진다.
//
//  ── 줄엔 넷, 나머지는 [⚙](#3778 안 C, 원준 2026-09-09 → 2026-09-19) ──
//  라이블리 모드·실행 승인·기록 범위는 세션마다 바꿀 일이 드물어 [⚙] 「새 세션 기본값」 창(session-defaults.ts)에 있다.
//  실행 컴퓨터도 첫 판엔 그 창에 넣었다(«#2172 규칙이 알아서 정하니 드물게 바꾼다» 는 가정). 그 가정이 틀렸다 —
//  실제로 자주 바꾸는 값이라 매번 창을 여는 게 짐이었다(원준 2026-09-19 «매번 들어가기 귀찮다»). 그래서 줄 맨 앞 칸으로
//  돌아왔다: 실행 컴퓨터 · AI · 모델 · 추론강도. 값의 집은 그대로 nodeDefault 하나다(run-prefs.ts) — 창과 칸이 둘로 갈라져
//  «어느 쪽이 이기나» 가 생기지 않게, 창에서는 그 항목을 뺐다.
//
//  ── 칸 폭 = 고른 값(#3778) ──
//  <select> 의 폭은 브라우저가 **가장 긴 선택지**로 정한다. 그래서 «Opus 4.5» 를 골라도 칸은 가장 긴 선택지만큼이고,
//  글자와 ▾ 사이 빈칸이 칸마다 달라 줄이 들쭉날쭉했다(원준 2026-09-09 실측 — 여백 CSS 로는 안 고쳐진다). 그래서 고른
//  option 의 글자를 같은 글꼴의 숨은 span 으로 재서 폭을 직접 준다(fit). 칸 사이는 gap 이 아니라 가는 세로선이 경계를 말한다.
//  칸의 문구는 모두 «축 · 값» 이다(제공자 칸은 «회사 · 도구», 실행 컴퓨터 칸의 «자동» 은 «자동 · 지금 풀린 곳»).
//
//  ── 모델·추론 기본값 = 하네스별 마지막 실제 사용(#6336) ──
//  서버가 성공한 생성/전환만 회원별로 기억한다. 이 창에서 직접 고른 값은 서버 답보다 우선하고,
//  아직 실행하지 않은 선택은 다음 새 창의 기본값으로 저장하지 않는다.
//
//  ── 소비자 ──
//  홈 입력창(v2/views.ts) · 프로젝트 새 세션 자리(v2/panes-parts.ts) · 프로젝트 '클로드로 실행' 기본값(projects/selection.ts) ·
//  세션 대화창(session-chat.ts — 헬퍼만).
import { api, el, sv, toast } from '../core.js';
import { sessionAgentOptions, type AgentOptions } from './session-agent.js';
import type { SessionOptions } from './session-instructions.js';
import { sessionLaunchEditor, type AssetChoice, type SessionAssets } from './session-assets.js';
import { rememberNodePlatforms } from '../lib/node-platform.js';
import { isAiHarness, needsLoginAt, nodeAiLogin, nodeHasAi, nodeLabel, nodeOptions, nodePrefOf, nodeUsable, nodeWhere, prefOption, resolveNodeChoice, resolveNodeDefault, runPrefs, saveRunPrefs, sessionDefaults, type NodeFallback, type RunNode, type RunWant } from './run-prefs.js';
import { defaultsSummary, openSessionDefaults } from './session-defaults.js';
import type { MentionMember } from './mention-text.js';
import { refitAfterFonts, type FontSetLike } from '../lib/font-refit.js';   // #5616 글꼴 뒤 다시 재기 — 마이크로태스크로 돌지 않게
import { menuAt, modelEfforts, withModelMenu, type ModelMenus } from '../lib/model-menu.js';   // #5962 그 컴퓨터의 모델 목록
import { defaultRunAi, rememberedAi } from '../lib/run-default-ai.js';   // #6015 후속 — 고른 적 없으면 연결한 AI
import { centralLoginsNow, connectedAi, connectedAiNow } from './ai-connected.js';
import { askImportLogin, openImportLogin } from './central-login.js';
import { centralNoticeGate } from './central-notice.js';   // #6543 — 중앙 컴퓨터에서 열릴 때 크레딧 · 앱 설치 안내
import { guestNodeHere } from './me-guest.js';   // #6707 — 이 컴퓨터의 격리 실행
import { AI_BRAND } from '../lib/ai-logos.js';
import { watchShown } from '../lib/shown.js';   // #6324 — 다시 보이면 로그인 상태를 다시 잰다
// 잎 모듈로 옮긴 것들의 재수출 — 종전 import 경로(run-picker)를 그대로 쓰는 소비자를 깨지 않는다.
export { defaultNodeId, nodeCanRunAi, runPrefs, saveRunPrefs, type RunNode, type RunPrefs } from './run-prefs.js';

export interface RunFlagDef { name: string; label: string; desc?: string; type?: string; choices?: string[]; default?: string }
export interface RunHarness {
  key: string; label: string; bin?: string;
  provider?: { id: string; label: string };
  flags: RunFlagDef[];
  effortsByModel?: Record<string, string[]>;
  hasAutoApprove?: boolean;
  // (#5321) 오토모드·확인 후 실행을 argv 로 말할 수 있나(서버 catalog autoModeArgv·askModeArgv).
  hasAutoMode?: boolean; hasAskMode?: boolean;
  // 이미 떠 있는 세션에서 그 축을 바꿀 수 있나(슬래시 명령이 있는 하네스만 — 서버 catalog.ts runtimeCmd).
  runtime?: { model?: boolean; effort?: boolean; both?: boolean };   // both — 두 축을 한 줄로(#5332 codex)
}

export { EFFORT_KO, effortKo } from '../lib/effort.js';

/** 모델 id 를 읽을 만하게 — 'claude-opus-4-5-20251101' → 'Opus 4 5'. 대화창 칩이 쓰던 규칙 그대로. */
export function prettyModel(m: string): string {
  return String(m || '').replace(/^claude-/, '').replace(/-\d{8}$/, '')
    .split('-').map((w) => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
}

// 서버 카탈로그가 provider 를 안 주는 경우(옛 게이트웨이 + 새 번들이 캐시로 남은 조합)의 폴백.
//  없는 하네스는 '그 밖의 제공자' 로 접는다 — 이름을 지어내지 않는다.
const PROVIDER_FALLBACK: Record<string, string> = {
  claude: 'Anthropic', codex: 'OpenAI', antigravity: 'Google Gemini', cursor: 'Cursor', grok: 'xAI', opencode: '그 밖의 제공자', shell: 'AI 없음',
};
export const providerLabel = (h: RunHarness | null | undefined): string =>
  (h && h.provider && h.provider.label) || (h ? (PROVIDER_FALLBACK[h.key] || '그 밖의 제공자') : '');

// ── 카탈로그 — /terminal/config 를 한 번만 받아 세션 내내 나눠 쓴다(홈·프로젝트·대화창·@초대가 각자 부른다) ──
//  하네스·노드·구성원을 같은 응답에서 얻으므로 원문 config 를 캐시하고 셋을 파생한다(runCatalog 시그니처는 그대로).
interface RunConfig { harnesses: RunHarness[]; nodes: RunNode[]; members: MentionMember[]; central: ModelMenus | null; lastUsedModels: LastUsedModels }
let cached: RunConfig | null = null;
/** #6707 — 지금 앞에 있는 컴퓨터의 격리 실행에 표를 단다(자동으로 고를 때 먼저 본다 — run-prefs defaultNodeId). */
async function markHere(nodes: RunNode[]): Promise<RunNode[]> {
  const id = await guestNodeHere();
  for (const n of nodes) if (id && n.id === id) n.here = true;
  return nodes;
}
let inflight: Promise<RunConfig> | null = null;
function loadConfig(): Promise<RunConfig> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = api('/api/ui/terminal/config')
      .then(async (cfg: any) => {
        const nodes = await markHere(Array.isArray(cfg && cfg.nodes) ? cfg.nodes : []);
        cached = {
          harnesses: Array.isArray(cfg && cfg.harnesses) ? cfg.harnesses : [],
          nodes,
          members: Array.isArray(cfg && cfg.members) ? cfg.members : [],
          lastUsedModels: cfg?.lastUsedModels || {},
          //  #5962 중앙에서 열 때의 모델 목록(내 홈의 codex 캐시) — 구 게이트웨이는 안 준다 → 카탈로그.
          central: cfg && cfg.central && cfg.central.models && typeof cfg.central.models === 'object' ? cfg.central.models : null,
        };
        rememberNodePlatforms(cached.nodes);   // #6314 — 세션 제목 Windows 판정이 쓰는 실행 OS 표
        nodesAt = Date.now();
        return cached;
      })
      .catch(() => ({ harnesses: [] as RunHarness[], nodes: [] as RunNode[], members: [] as MentionMember[], central: null, lastUsedModels: {} }))   // 못 받으면 빈 목록 — 부르는 쪽이 칸을 안 그리고 지난번 설정 그대로 연다
      .finally(() => { inflight = null; });
  }
  return inflight;
}

// ── 노드 축은 «지금» 이다 (#3833) ────────────────────────────────────────────────
//  하네스·구성원은 세션 내내 안 변하지만 online 은 초 단위로 변한다. 종전엔 셋이 한 캐시에 묶여 **무효화 경로가
//  아예 없었고**, 그래서 탭을 연 순간의 스냅샷이 탭 수명 내내 남았다 — 게이트웨이가 재시작한 몇 초 사이에 그 값을
//  받은 사람은 켜져 있는 자기 맥북을 «지금 꺼짐» 으로 계속 보고, [시키기]는 딴 컴퓨터로 폴백했다(윤상민 2026-09-09).
//  세션 스트림은 다른 경로라 멀쩡히 붙어 있어서 «세션은 되는데 홈만 꺼졌다고 한다» 가 됐다.
//  그래서 이 축만 다시 읽는 문을 둔다 — 실행 컴퓨터 칸에 손이 닿을 때와 [시키기] 직전, 즉 그 값이 실제로 쓰이는 두 자리에서 부른다.
let nodesAt = 0;
let nodeReads = 0;
let nodesInflight: Promise<RunNode[]> | null = null;
/** 노드 축만 재조회. maxAgeMs 안에 이미 읽었으면 그대로 쓴다(연타·두 자리 연속 호출이 요청을 겹치지 않게). */
export async function refreshNodes(maxAgeMs = 0): Promise<RunNode[]> {
  if (!cached) return (await loadConfig()).nodes;   // 첫 로드가 곧 최신이다
  if (maxAgeMs > 0 && nodesAt && Date.now() - nodesAt < maxAgeMs) return cached.nodes;
  if (!nodesInflight) {
    nodesInflight = api('/api/ui/terminal/config?only=nodes')
      .then(async (out: any) => {
        const ns = Array.isArray(out && out.nodes) ? await markHere(out.nodes as RunNode[]) : null;
        if (!ns || !cached) return cached ? cached.nodes : [];
        nodesAt = Date.now();
        nodeReads++;
        cached.nodes = ns;
        rememberNodePlatforms(ns);   // #6314 — 갱신된 실행 OS 표(첫 렌더 뒤 도착해도 sessWork 가 읽는다)
        if (out?.lastUsedModels) cached.lastUsedModels = out.lastUsedModels;
        //  #5962 중앙 모델 목록도 같은 답에 온다 — 탭을 오래 열어 둬도 새 모델이 따라온다(구 게이트웨이는 안 준다 → 그대로).
        if (out && out.central && typeof out.central === 'object') cached.central = out.central.models && typeof out.central.models === 'object' ? out.central.models : null;
        return ns;
      })
      // 못 받으면 **지금 아는 대로** 간다 — 여기서 빈 목록을 내면 «노드가 하나도 없다» 로 읽혀 중앙으로 폴백한다.
      .catch(() => (cached ? cached.nodes : []))
      .finally(() => { nodesInflight = null; });
  }
  return nodesInflight;
}
export function runCatalog(): Promise<RunHarness[]> { return loadConfig().then((c) => c.harnesses); }
/**
 * #5962 그 컴퓨터(노드 id · '' = 중앙)에서 고를 수 있는 모델을 입힌 카탈로그 — 떠 있는 세션의 모델 칸이 쓴다(그 세션이 도는 컴퓨터).
 *  원준 «맥미니 기준 또 안뜬다 6.2sol» — 카탈로그(손으로 적는 표)엔 새 모델이 늦게 들어온다. 목록이 없으면 카탈로그 그대로.
 */
export function runCatalogAt(nodeId: string): Promise<RunHarness[]> {
  return loadConfig().then((c) => c.harnesses.map((h) => withModelMenu(h, menuAt(c.nodes, c.central, nodeId, h.key))));
}
/** #5962 중앙 컴퓨터의 모델 목록(캐시된 config) — 새 세션 칸이 «중앙에서 열 때» 쓴다. */
const centralMenus = (): ModelMenus | null => (cached ? cached.central : null);
/** 실행 노드 목록(#1744) — 내가 세션을 만들 수 있는 노드(서버가 소유·공유로 이미 필터). 온라인만 실제 생성 가능(폼이 게이트). */
export function runNodes(): Promise<RunNode[]> { return loadConfig().then((c) => c.nodes); }
/** 초대 후보(#3778 @이름) — 활성 구성원(시스템 계정 제외). 서버가 세션 생성 때 다시 검증한다(validInvites). */
export function runMembers(): Promise<MentionMember[]> { return loadConfig().then((c) => c.members); }
/** 이 하네스가 카탈로그에 있나 — 없으면 null(모르는 하네스로 다룬다, claude 로 추측하지 않는다). */
export const findHarness = (hs: RunHarness[], key: string): RunHarness | null => hs.find((h) => h.key === key) || null;
export const flagChoices = (h: RunHarness | null, name: string): string[] =>
  ((h && h.flags) || []).find((f) => f.name === name)?.choices?.filter(Boolean) ?? [];
/** 그 축의 **기본값**(서버 카탈로그가 선언한 것) — 화면은 이 값을 골라 두고 그대로 넘긴다(#3778). 없으면 ''. */
export const flagDefault = (h: RunHarness | null, name: string): string => {
  const f = ((h && h.flags) || []).find((x) => x.name === name);
  const d = String((f && f.default) || '');
  return d && (f?.choices || []).includes(d) ? d : '';
};
export const effortChoices = (h: RunHarness | null, model: string): string[] => {
  const scoped = modelEfforts(h?.effortsByModel, model);
  return Array.isArray(scoped) ? scoped : flagChoices(h, '--effort');
};

/** 줄에서 고른 값 + 기본값 창의 셋 — 생성 바디로 간다. flags 는 **빈 값을 뺀다**(빈 값 = 그 축을 안 넘긴다). node='' = 중앙 컴퓨터. */
export interface InitialAgent { key: string; options: AgentOptions }
export interface RunPick extends SessionOptions {
  harness: string; flags: Record<string, string>; node: string;
  /** 이 지시에서 직접 고른 담당. 생략하면 서버의 기본 담당을 따른다. */
  agentKey?: string;
  sessionAssets?: SessionAssets;
  mode: 'normal' | 'readonly' | 'incognito'; autoApprove: boolean; writeVis: string;
}
export interface RunPicker {
  /** 실행 설정을 담은 요소 — 줄 왼쪽(.v2-launch-ctl)에 붙인다. */
  el: HTMLElement;
  /** [⚙] 새 세션 기본값 단추 — 줄 오른쪽 행동 묶음(.v2-launch-act)에서 [＋] 왼쪽에 선다. */
  gear: HTMLElement;
  value(): RunPick;
  /**
   * [시키기] 직전의 값(#3833) — **노드 축을 다시 읽고** 정한다. value() 와 달리 비동기인 이유는 그것이 이 축의
   *  성질이기 때문이다: 어느 컴퓨터가 켜져 있나는 «지금» 을 물어야 하고, 그 답이 틀리면 세션이 딴 데서 열린다.
   *  고른 컴퓨터가 아닌 데로 가게 되면 그 사실을 한 줄로 말한다(조용히 바꾸지 않는다).
   *  null(#6237) — 보내지 않는다. 중앙 컴퓨터에서 열리는데 중앙에 그 AI 로그인이 없어 창을 띄웠고, 사람이 로그인하러 갔거나 취소했다.
   *   부르는 쪽은 쓰던 글을 그대로 두고 입력을 다시 연다.
   */
  resolve(): Promise<RunPick | null>;
  /** 세션이 열린 뒤에만 이번 담당과 도구 선택을 비운다. */
  resetAgent(): void;
  /** 입력 잠금(보내는 중). */
  disable(on: boolean): void;
  /** (#6324) 칸을 버릴 때 — 다시 보임을 지켜보던 문서 듣개 · 관찰자를 놓는다. 두 번 불러도 된다. */
  destroy(): void;
}

const GEAR_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

let closePhoneRunMenu: (() => void) | null = null;
const runMenuIcon = (path: string): SVGElement => sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: path }));

/** Keep the existing selects as the value model; phone choices render ordinary HTML text. */
function phoneRunControls(root: HTMLElement, selects: HTMLSelectElement[], onOpen: (source: HTMLSelectElement) => void): { el: HTMLElement; sync(): void } {
  const phoneMedia = matchMedia('(max-width: 640px)');
  const phone = (): boolean => phoneMedia.matches;
  const buttons = selects.map((source) => {
    const label = el('span', { class: 'v2-run-phone-label' });
    return el('button', {
      class: 'v2-run-phone-button', type: 'button', 'aria-label': source.getAttribute('aria-label'),
      'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-run-axis': source.className.split(' ').find((name) => name !== 'v2-run-sel'),
    }, label, runMenuIcon('m8 10 4 4 4-4')) as HTMLButtonElement;
  });
  const controls = el('div', { class: 'v2-run-phone' }, ...buttons);
  let open: { source: HTMLSelectElement; button: HTMLButtonElement; back: HTMLElement; list: HTMLElement; dismiss: HTMLElement; close(restore?: boolean): void } | null = null;

  function paintOptions(): void {
    if (!open) return;
    const { source, list, dismiss } = open;
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.value : undefined;
    list.replaceChildren(...[...source.options].map((option) => {
      const checked = option.selected;
      return el('button', {
        class: 'v2-run-phone-option', type: 'button', role: 'menuitemradio', 'aria-checked': String(checked), 'data-value': option.value,
        disabled: option.disabled || source.disabled,
        onclick: () => {
          if (option.disabled || source.disabled) return;
          source.selectedIndex = option.index;
          source.dispatchEvent(new Event('change', { bubbles: true }));
          open?.close();
        },
      }, el('span', { text: option.label || option.textContent || '자동' }), runMenuIcon('m5 12 4 4L19 6'));
    }));
    if (focused !== undefined) {
      const enabled = [...list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      (enabled.find((button) => button.dataset.value === focused)
        || enabled.find((button) => button.getAttribute('aria-checked') === 'true')
        || enabled[0] || dismiss).focus();
    }
  }
  function show(source: HTMLSelectElement, button: HTMLButtonElement): void {
    if (!phone() || source.hidden || source.disabled || !source.options.length) return;
    closePhoneRunMenu?.();
    const title = source.getAttribute('aria-label') || '실행 설정';
    const list: HTMLElement = el('div', { class: 'v2-run-phone-options', role: 'menu', 'aria-label': title });
    const close = (restore = true): void => {
      if (open?.back !== back) return;
      open = null; closePhoneRunMenu = null; button.setAttribute('aria-expanded', 'false');
      window.removeEventListener('resize', onResize); phoneMedia.removeEventListener('change', onResize); detached.disconnect(); back.remove();
      if (restore && root.isConnected) (phone() ? button : source).focus();
    };
    const dismiss = el('button', { class: 'v2-run-phone-close', type: 'button', 'aria-label': '실행 설정 닫기', onclick: () => close() }, runMenuIcon('m6 6 12 12M18 6 6 18'));
    const panel = el('section', { class: 'v2-run-phone-menu', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el('div', { class: 'v2-run-phone-heading' }, el('h2', { text: title }), dismiss), list);
    const back = el('div', { class: 'ov-back v2-run-phone-menu-back', onclick: (event: Event) => { if (event.target === back) close(); } }, panel);
    const onResize = (): void => { if (!phone()) close(); };
    const detached = new MutationObserver(() => { if (!root.isConnected) close(false); });
    open = { source, button, back, list, dismiss, close }; closePhoneRunMenu = close;
    button.setAttribute('aria-expanded', 'true'); document.body.append(back); paintOptions();
    const choices = (): HTMLButtonElement[] => [...list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    back.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
      const rows = choices(), index = rows.indexOf(document.activeElement as HTMLButtonElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && rows.length) {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length;
        rows[next].focus();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        const all = [dismiss, ...rows], at = all.indexOf(document.activeElement as HTMLButtonElement);
        all[(at + (event.shiftKey ? -1 : 1) + all.length) % all.length].focus();
      }
    });
    (choices().find((row) => row.getAttribute('aria-checked') === 'true') || choices()[0] || dismiss).focus();
    detached.observe(document.body, { childList: true, subtree: true }); window.addEventListener('resize', onResize); phoneMedia.addEventListener('change', onResize);
    onOpen(source);
  }
  buttons.forEach((button, index) => button.addEventListener('click', () => show(selects[index], button)));
  // A portalled menu remains part of this picker; the home wrapper must stay open as focus enters it.
  root.addEventListener('focusout', (event) => { if (open?.back.contains((event as FocusEvent).relatedTarget as Node | null)) event.stopPropagation(); }, true);
  return {
    el: controls,
    sync(): void {
      selects.forEach((source, index) => {
        const button = buttons[index], text = source.selectedOptions[0]?.label || source.selectedOptions[0]?.textContent || source.getAttribute('aria-label') || '실행 설정';
        button.hidden = source.hidden; button.disabled = source.disabled; button.title = source.title;
        button.setAttribute('aria-label', `${source.getAttribute('aria-label') || '실행 설정'}: ${text}`);
        const label = button.querySelector('.v2-run-phone-label')!;
        if (label.textContent !== text) label.textContent = text;
      });
      if (open) { if (open.source.hidden || open.source.disabled) open.close(); else paintOptions(); }
    },
  };
}

/**
 * 실행 컴퓨터·제공자·모델·추론강도 칸과 [⚙]를 만든다. 카탈로그는 비동기로 오므로 **먼저 빈 자리를 반환하고** 도착하면 채운다 —
 * 그 사이에 사람이 Enter 를 쳐도 value() 가 저장된 직전 설정을 그대로 돌려주므로 세션은 정상적으로 열린다.
 */
export function createRunPicker(opts?: { onChange?: (p: RunPick) => void; remember?: boolean; chooseAgent?: boolean; prompt?: () => string; initialAgent?: InitialAgent }): RunPicker {
  const remember = opts?.remember !== false;
  const prefs = runPrefs();
  const explicitFlags: Record<string, Record<string, string>> = {};
  const currentFlags = (): Record<string, string> => (explicitFlags[harnessKey] ||= {});
  let harnesses: RunHarness[] = [];
  let nodes: RunNode[] = cached ? cached.nodes : [];
  //  (#6015 후속, 원준 2026-12-10 «클로드는 로그인한 적도 없는데 첫 세션이 클로드로») — AI 칸의 값은 «사람의 뜻» 에서 **그릴 때마다 정한다**:
  //   chosen = 사람이 고른 AI(기억 · 이 칸에서 방금 고른 것 · 없으면 '') → 그 컴퓨터가 띄울 수 있으면 그것, 아니면 연결한 AI, 그것도 없으면 Claude
  //   (lib/run-default-ai.ts). 종전엔 고른 적이 없으면 claude 로 못 박혀, ChatGPT 만 연결한 사람의 첫 세션이 연결하지 않은 Claude 로 열렸다.
  //   고른 적 없는 사람은 연결한 AI(linked)를 알 때까지 칸이 «불러오는 중…» 이다(settled) — Claude 로 섰다가 바뀌어 보이지 않게.
  //   «연결한 것이 없다» 는 옛 답으로는 세우지 않는다(방금 연결하고 돌아온 사람 — ai-connected.ts 머리말).
  let chosen = rememberedAi(prefs);
  let linked: string[] | null = connectedAiNow();
  let settled = !!chosen || !!(linked && linked.length);
  /** 카탈로그(어떤 AI 가 있나)를 받았나 — 받기 전에는 AI 칸을 그리지 않는다. */
  let loaded = false;
  let harnessKey = defaultRunAi({ remembered: chosen, candidates: [], connected: linked });
  //  (#6237) 중앙 컴퓨터(서버의 내 홈)의 AI 로그인 — 연결한 AI 와 같은 답에서 온다(ai-connected.ts). 모르면 null.
  //   실행 컴퓨터 칸이 «그 AI 가 로그인된 곳» 을 먼저 고르고(run-prefs defaultNodeId), 로그인 전인 자리에 «(로그인 필요)» 를 붙인다.
  let central: Record<string, boolean | null> | null = centralLoginsNow();
  const aiLabel = (k: string): string => AI_BRAND[k] || findHarness(harnesses, k)?.label || k;
  const wantFor = (ai: string): RunWant => ({ ai, label: aiLabel(ai), central: central && Object.hasOwn(central, ai) ? central[ai] : null, ask: true });
  /** 자리를 고를 때 볼 AI — 사람이 고른 것 · 연결한 첫 AI · 지금 칸의 AI 순(컴퓨터를 바꿔도 흔들리지 않는 것이 먼저). */
  const want = (): RunWant => wantFor(chosen || (linked && linked[0]) || harnessKey);

  const sel = (cls: string, title: string): HTMLSelectElement =>
    el('select', { class: 'v2-run-sel ' + cls, title, 'aria-label': title }) as HTMLSelectElement;
  const nodeSel = sel('v2-run-node', '어느 컴퓨터에서 열까요');
  const provSel = sel('v2-run-prov', '어느 회사 모델로 열까요');
  const modelSel = sel('v2-run-model', '모델을 고릅니다');
  const effortSel = sel('v2-run-effort', '추론강도를 고릅니다');
  const agentSel = sel('v2-run-agent', '담당 에이전트');
  const selects = [nodeSel, provSel, modelSel, effortSel];
  if (opts?.chooseAgent) selects.push(agentSel);
  const sep0 = el('span', { class: 'v2-run-sep', 'aria-hidden': 'true' });
  const sep1 = el('span', { class: 'v2-run-sep', 'aria-hidden': 'true' });
  const sep2 = el('span', { class: 'v2-run-sep', 'aria-hidden': 'true' });
  const sep3 = el('span', { class: 'v2-run-sep', 'aria-hidden': 'true' });
  sep3.hidden = agentSel.hidden = true;
  const measure = el('span', { class: 'v2-run-measure', 'aria-hidden': 'true' });
  const root = el('div', { class: 'v2-run' }, nodeSel, sep0, provSel, sep1, modelSel, sep2, effortSel, measure);
  if (opts?.chooseAgent) measure.before(sep3, agentSel);
  const phoneControls = phoneRunControls(root, selects, (source) => { if (source === nodeSel) freshenNodes(); });
  root.append(phoneControls.el);
  let pickerDisabled = false;
  provSel.replaceChildren(el('option', { value: '' }, '불러오는 중…'));
  provSel.disabled = true; modelSel.hidden = true; effortSel.hidden = true;
  nodeSel.hidden = true;   // 노드가 하나라도 있을 때만 그린다(중앙만 있는 사람에겐 군더더기 — #1744 때와 같은 규칙)
  phoneControls.sync();

  // 실행 컴퓨터 설정 — ''=자동(규칙) · 'central' · 노드 id(run-prefs.ts). 기억하는 피커는 **매번 저장된 값을 읽는다** —
  //  홈과 프로젝트 칸이 같은 값을 보고, 한쪽에서 바꾸면 다른 쪽도 다음에 그릴 때 따라온다.
  let nodePrefLocal = sessionDefaults().nodeDefault;
  const nodePref = (): string => (remember ? sessionDefaults().nodeDefault : nodePrefLocal);

  // [⚙] — 기본값 창(모드·승인·기록 범위). 저장하면 툴팁을 다시 쓴다.
  //  아이콘은 톱니(프로젝트 화면 태그 설정과 같은 모양) — 첫 판의 «원 + 빛살 여덟» 은 해로 읽혔다(원준 2026-09-09).
  let assets: AssetChoice | undefined;
  let options: SessionOptions = {};
  const gear = el('button', { class: 'v2-launch-gear', type: 'button', 'aria-label': '새 세션 기본값' }) as HTMLButtonElement;
  gear.innerHTML = GEAR_SVG;
  gear.addEventListener('click', () => {
    const tools = opts?.chooseAgent && harnessKey ? sessionLaunchEditor(harnessKey, agentSel.value,
      assets, options, opts.prompt, (value, settings) => { assets = value; options = settings; },
      { model: visVal('--model'), effort: visVal('--effort') }) : undefined;
    void openSessionDefaults({ tools, caps: { hasAutoApprove: !!cur()?.hasAutoApprove, hasAutoMode: !!cur()?.hasAutoMode, hasAskMode: !!cur()?.hasAskMode } })
      .then((saved) => { if (saved) { paint(); opts?.onChange?.(pick()); } });
  });
  const paintGear = (): void => {
    gear.title = '새 세션 기본값: ' + defaultsSummary(sessionDefaults()) + (assets ? ' · 이번 대화의 앱과 도구 직접 선택' : '');
    if (options.session_settings || options.request_settings) gear.title += ' · 이번 대화의 답변 방식과 메모';
    gear.classList.toggle('has-assets', !!(assets || options.session_settings || options.request_settings));
  };

  //  #5962 — 고른 컴퓨터의 AI 가 실제로 고를 수 있는 모델을 입힌다(노드 = 그 PC 의 보고 · 중앙 = 내 홈의 codex 캐시 · 없으면 카탈로그).
  //   컴퓨터를 바꾸면 paint() 가 다시 부르므로 모델 칸도 그 컴퓨터의 목록으로 바뀐다.
  const cur = (): RunHarness | null => {
    const h = findHarness(harnesses, harnessKey);
    return h ? withModelMenu(h, menuAt(nodes, centralMenus(), nodeKey(), h.key)) : null;
  };
  /** 실행 노드 — 규칙(#2172 · #6237 로그인된 곳 먼저)이거나 사람이 칸에서 고른 것. 꺼졌으면 규칙으로. */
  const nodeKey = (): string => resolveNodeDefault(nodes, nodePref(), want());
  // 이 노드가 띄울 수 있는 하네스 키 집합(없거나 미보고면 null = 제한 없음 — 클래식 폼과 같은 규칙).
  const nodeAllow = (): Set<string> | null => {
    const id = nodeKey();
    const n = id ? nodes.find((x) => x.id === id) || null : null;
    return n && Array.isArray(n.harnesses) && n.harnesses.length ? new Set(n.harnesses) : null;
  };
  const AXES = ['--model', '--effort'];
  const boxOf = (name: string): HTMLSelectElement => (name === '--model' ? modelSel : effortSel);
  // 그 하네스가 안 받는 축(예: OpenCode 의 모델)은 **값을 안 낸다** — 서버가 조용히 버릴 값을 넘기면
  //  화면은 고른 대로 됐다고 믿게 된다. 대신 현재 선택(explicitFlags)에는 남겨 둬서 그 하네스로 돌아오면 되살아난다.
  const visVal = (name: string): string => (boxOf(name).hidden ? '' : boxOf(name).value);

  const refitState = { armed: false };
  /** 칸 폭 = 고른 option 의 글자 폭(머리말 참조). 카드에 붙기 전엔 잴 수 없어 ResizeObserver 가 붙는 순간 다시 잰다. */
  function fit(): void {
    if (pickerDisabled) { for (const source of selects) source.disabled = true; }
    for (const s of selects) {
      if (s.hidden) continue;
      const o = s.selectedOptions && s.selectedOptions[0];
      measure.textContent = o ? (o.textContent || '') : '';
      const w = measure.offsetWidth;
      const width = Math.min(w + 30, 240) + 'px';
      if (w > 0 && s.style.width !== width) s.style.width = width;   // 8 왼쪽 + 18 ▾ 자리 + 4 여유
    }
    sep0.hidden = nodeSel.hidden;
    sep1.hidden = modelSel.hidden || provSel.disabled;
    sep2.hidden = effortSel.hidden || modelSel.hidden;
    sep3.hidden = agentSel.hidden;
    phoneControls.sync();
    // 웹폰트(Pretendard)가 그 굵기를 아직 받는 중이면 방금 잰 폭은 **대체 글꼴의 폭**이다 — 다 받은 뒤 한 번 더 잰다.
    //  칸 폭을 style.width 로 박아 두므로 글꼴이 바뀌어도 ResizeObserver 는 안 울린다. 그래서 글꼴이 늦게 온 첫 화면에서
    //  «Anthropic · Claude C…» 처럼 잘린 채 남았다(2026-09-19 헤드리스 실측: 글자는 133px 인데 대체 글꼴로 121px 을 재 박았다).
    //  ⚠ ready 프로미스로 기다리면 iPadOS 17 에서 무한 마이크로태스크가 되어 화면 전체가 멈췄다(#5616, lib/font-refit.ts 머리말).
    refitAfterFonts((document as Document & { fonts?: FontSetLike }).fonts, refitState, fit);
  }
  // 관찰 대상의 폭을 같은 ResizeObserver 전달 중에 바꾸지 않는다.
  let fitFrame = 0;
  const fitObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
    if (!fitFrame) fitFrame = requestAnimationFrame(() => { fitFrame = 0; fit(); });
  }) : null;
  fitObserver?.observe(root);

  function paintFlag(box: HTMLSelectElement, name: string, emptyText: string, label: (v: string) => string): void {
    const choices = name === '--effort' ? effortChoices(cur(), modelSel.value) : flagChoices(cur(), name);
    box.hidden = !choices.length;
    if (!choices.length) return;
    // 현재 선택 > 서버의 실제 사용값 > 이 컴퓨터의 유효 기본값. 모델별 강도도 같은 자로 검증한다.
    const want = modelDefault(choices, flagDefault(cur(), name), name, currentFlags(), cached?.lastUsedModels[harnessKey]);
    box.replaceChildren(el('option', { value: '' }, emptyText), ...choices.map((c) => el('option', { value: c }, label(c))));
    box.value = want;
  }
  /**
   * 실행 컴퓨터 칸 — 선택지·잠금·문구는 run-prefs.ts nodeOptions 가 정하고(시험되는 자리), 여기는 그리기만 한다.
   *  title 은 «지금 이 설정이면 어디서 열리나» 한 문장이다(종전 [⚙] 창에서 그 칸 아래 적히던 줄).
   */
  function paintNode(): void {
    nodeSel.hidden = !nodes.length;
    if (!nodes.length) return;
    const choices = nodeOptions(nodes, want());
    const pref = prefOption(nodes, nodePref(), want());
    nodeSel.replaceChildren(...choices.map((o) => {
      const op = el('option', { value: o.v }, o.t) as HTMLOptionElement;
      // 못 여는 노드는 잠그되, **이미 그걸 골라 둔 사람**에게서는 칸이 빈 값으로 튀지 않게 그 한 줄은 살려 둔다
      //  (예: [⚙] 시절에 골라 둔 PC 가 지금 꺼짐 — 칸은 그대로 보여 주고, title 과 [시키기] 안내가 어디서 열리는지 말한다).
      if (o.off && o.v !== pref) op.disabled = true;
      return op;
    }));
    nodeSel.value = choices.some((o) => o.v === pref) ? pref : '';
    nodeSel.title = '실행할 컴퓨터를 고릅니다. ‘자동’은 켜져 있는 내 컴퓨터를 먼저 쓰고, 없으면 중앙 컴퓨터에서 엽니다.' + (nodes.some((n) => n.guest) ? ' 분리된 공간을 준비한 컴퓨터에서는 그 공간에서 엽니다.' : '') + '\n지금 이 설정이면: ' + nodeWhere(nodes, nodePref(), want());
  }
  function paint(): void {
    paintGear();
    paintNode();
    // 셸은 AI 가 아니라 여기 후보가 아니다 — 이 칸은 '무엇에게 시킬까'를 묻는다. 기본 노드가 정해졌으면 그 PC 가 띄울 수 있는 것만.
    //  고른 AI 를 그 컴퓨터가 못 띄우면 연결한 AI → Claude → 첫 후보(종전엔 곧장 첫 후보였다). 후보를 모르면(빈 목록) 고른 것 · 연결한 것 · Claude.
    const allow = nodeAllow();
    const list = harnesses.filter((h) => isAiHarness(h.key) && (!allow || allow.has(h.key)));
    harnessKey = defaultRunAi({ remembered: chosen, candidates: list.map((h) => h.key), connected: linked });
    provSel.disabled = !list.length;
    if (!list.length) {
      // 고를 것이 없는 두 경우는 **사람에게 다른 사실**이라 문구를 나눈다(종전엔 한 문장이 둘을 덮어, AI 가 없는
      //  PC 가 기본으로 잡혔을 때 "왜 못 고르지"가 화면에서 답을 못 얻었다 — 윤상민 2026-08-28 신고).
      //  ⚠ "없어요"라고 **단정하지 않는다**(#2172 실측) — PATH 를 못 물려받은 노드 에이전트는 깔린 AI 도 못 찾는다.
      provSel.title = harnesses.length
        ? '이 컴퓨터에서 Claude나 Codex 같은 AI 프로그램을 찾지 못했습니다. 그 컴퓨터의 터미널에서 `claude --version`이 되는지 확인하고, 라이블리 앱을 다시 시작해 보세요.'
        : '어느 AI 가 있는지 아직 못 받아서, 지난번 설정 그대로 엽니다.';
      provSel.replaceChildren(el('option', { value: '' }, harnesses.length ? 'AI 프로그램을 찾지 못했습니다' : '지난번 설정 그대로'));
      modelSel.hidden = true; effortSel.hidden = true; fit(); return;
    }
    //  연결한 AI 를 아직 모른다(고른 적 없는 사람) — 칸을 세우지 않고 기다린다. 답이 오면(늦어도 4초) 다시 그린다.
    if (!settled) {
      provSel.disabled = true;
      provSel.title = '어느 회사 모델로 열까요';
      provSel.replaceChildren(el('option', { value: '' }, '불러오는 중…'));
      modelSel.hidden = true; effortSel.hidden = true; fit(); return;
    }
    provSel.title = '어느 회사 모델로 열까요';
    provSel.replaceChildren(...list.map((h) => el('option', { value: h.key }, providerLabel(h) + ' · ' + h.label)));
    provSel.value = harnessKey;
    // 문구는 셋 다 «축 · 값». 모델은 다듬어 적는다(prettyModel) — 'claude-opus-4-5-20251101' 은 칸을 통째로 먹고도 안 보인다.
    //  빈 값('AI 설정 그대로')은 이제 **사람이 일부러 고르는 선택지**다 — 그 축을 안 넘겨 그 AI 계정의 저장된 설정을 따른다.
    paintFlag(modelSel, '--model', '모델 · AI 설정 그대로', (v) => '모델 · ' + prettyModel(v));
    paintFlag(effortSel, '--effort', '추론 · AI 설정 그대로', (v) => '추론 · ' + effortKo(v));
    fit();
  }
  const changed = (): void => {
    chosen = harnessKey;   // 이 AI 의 칸을 만졌다 = 이 AI 를 골랐다(기본값으로 서 있던 AI 의 모델만 바꿔도 그 AI 가 기억된다 — 종전과 같다)
    if (remember) saveRunPrefs({ harness: harnessKey });
    fit();
    opts?.onChange?.(pick());
  };
  // 실행 컴퓨터를 바꾸면 그 컴퓨터가 띄울 수 있는 AI 로 제공자 목록이 다시 걸러진다(paint → nodeAllow).
  nodeSel.addEventListener('change', () => {
    nodePrefLocal = nodeSel.value;
    if (remember) saveRunPrefs({ nodeDefault: nodeSel.value });
    const before = harnessKey;
    paint();
    if (harnessKey !== before) { modelSel.value = ''; effortSel.value = ''; paint(); }   // 제공자가 바뀌었으면 모델·추론은 그 AI 의 기억값으로
    opts?.onChange?.(pick());
  });
  // 칸의 «지금 꺼짐» 은 **지금** 사실이어야 한다(#3833) — 손이 칸에 닿는 순간 노드 축만 다시 읽는다. 목록이 이미 펼쳐진 뒤
  //  (포커스가 칸에 있을 때)에는 바로 다시 그리지 않고 칸을 떠날 때 그린다 — 열린 목록을 갈아 끼우면 브라우저가 닫거나
  //  엉뚱한 줄을 가리킨다. 그 사이 바뀐 사실은 [시키기] 직전 resolve() 가 다시 읽고 말한다.
  const freshenNodes = (maxAgeMs = 5000): void => {
    void refreshNodes(maxAgeMs).then((ns) => {
      nodes = ns;
      if (document.activeElement !== nodeSel) paint();
      else nodeSel.addEventListener('blur', () => paint(), { once: true });
    });
  };
  nodeSel.addEventListener('pointerenter', () => freshenNodes());
  nodeSel.addEventListener('focus', () => freshenNodes());
  provSel.addEventListener('change', () => { chosen = provSel.value; harnessKey = chosen; modelSel.value = ''; effortSel.value = ''; paint(); changed(); });
  modelSel.addEventListener('change', () => { currentFlags()['--model'] = modelSel.value; paintFlag(effortSel, '--effort', '추론 · AI 설정 그대로', (v) => '추론 · ' + effortKo(v)); changed(); });
  effortSel.addEventListener('change', () => { currentFlags()['--effort'] = effortSel.value; changed(); });
  // 담당은 이번 세션에만 적용한다. AI·노드 설정이나 브라우저의 기억값에 넣지 않는다.
  const agents = new AbortController();
  let readingAgents = false;
  const readAgents = async (): Promise<void> => {
    // 재시도를 연달아 눌러도 늦게 끝난 조회가 새로 선택한 담당을 지우지 않게 한다.
    if (readingAgents || agents.signal.aborted) return;
    readingAgents = true;
    try {
      const data = opts?.initialAgent?.options ?? await sessionAgentOptions(agents.signal);
      if (agents.signal.aborted) return;
      if (!data.agents.length) {
        agentSel.replaceChildren();
        agentSel.hidden = true;
        fit();
        return;
      }
      agentSel.replaceChildren(...data.choices.map(([value, name]) => el('option', { value }, name)));
      if (opts?.initialAgent) agentSel.value = opts.initialAgent.key === data.base?.key ? '' : opts.initialAgent.key;
      agentSel.hidden = false;
      fit();
    } catch (error: any) {
      if (agents.signal.aborted) return;
      if ([401, 403, 404].includes(error?.status)) {
        agentSel.replaceChildren();
        agentSel.hidden = true;
        fit();
        return;
      }
      const retry = el('option', { value: '' }, '담당 목록 다시 불러오기');
      agentSel.replaceChildren(el('option', { value: '' }, '기본 담당'), retry);
      agentSel.hidden = false;
      fit();
    } finally { readingAgents = false; }
  };
  if (opts?.chooseAgent) void readAgents();
  agentSel.addEventListener('change', () => {
    if (agentSel.selectedIndex > 0 && !agentSel.value) {
      agentSel.selectedIndex = 0;
      void readAgents();
    }
    fit();
    opts?.onChange?.(pick());
  });

  const pick = (): RunPick => {
    const flags: Record<string, string> = {};
    for (const n of AXES) { const v = visVal(n); if (v) flags[n] = v; }
    const d = sessionDefaults();
    const h = cur();
    //  (#5321) 실행 승인 — 오토모드·확인 후 실행도 세션 표식(@auto_mode 1/0)으로 실어 서버가 argv 로 못 박게 한다. 그 방식을 모르는 AI 엔
    //   안 싣는다: 서버는 오토모드를 모르는 하네스에서 자동 승인으로 올려 버리므로(sessions.ts), 실으면 더 넓은 권한이 된다.
    if (d.approve === 'auto' && h?.hasAutoMode) flags['@auto_mode'] = '1';
    else if (d.approve === 'ask' && h?.hasAskMode) flags['@auto_mode'] = '0';
    return {
      harness: harnessKey, flags, node: nodeKey(),
      ...(agentSel.value ? { agentKey: agentSel.value } : {}),
      ...(assets ? { sessionAssets: assets.values } : {}),
      ...options,
      mode: d.mode,
      // 자동 승인 플래그가 없는 AI 엔 안 넘긴다 — 서버가 조용히 버릴 값을 화면이 «켰다»고 믿게 두지 않는다.
      autoApprove: d.approve === 'bypass' && !!h?.hasAutoApprove,
      writeVis: d.mode === 'normal' ? d.writeVis : '',
    };
  };

  /** 폴백 사유 → 사람 말. 사유를 안 적으면 «왜 딴 데서 열렸지» 가 화면 어디에도 답을 못 얻는다. */
  const FELL_BACK: Record<NodeFallback['why'], [string, string] | string> = {
    offline: ['이', '가 지금 꺼져 있어'],
    gone: ['을', '를 지금 목록에서 못 찾아'],
    'no-ai': '에서 띄울 수 있는 AI 를 못 찾아',
    resting: ['을', '를 지금 쓸 수 없어'],
  };
  /** 이름의 받침에 맞춰 조사를 붙인다(«맥북 (격리 실행)이»). 한글로 끝나지 않으면 둘 다 적는다. */
  const fellBackText = (f: NodeFallback): string => {
    const w = FELL_BACK[f.why], c = (f.name.replace(/[)\s]+$/, '').slice(-1).charCodeAt(0) || 0) - 0xac00;
    if (typeof w === 'string') return w;
    return c < 0 || c > 11171 ? `${w[0]}(${w[1][0]})${w[1].slice(1)}` : c % 28 ? w[0] + w[1].slice(1) : w[1];
  };
  /**
   * 연결한 AI 를 받아 칸에 반영한다 — 고른 적 없는 사람의 기본값만 바뀐다. 열려 있는 목록은 갈아 끼우지 않는다(칸을 떠날 때 그린다 —
   *  [시키기] 직전(now)은 예외: 그 값으로 곧 연다).
   */
  const takeLinked = (v: string[] | null, now = false): void => {
    const before = harnessKey;
    linked = v; settled = true;
    central = centralLoginsNow();   // (#6237) 같은 답에서 온 중앙 로그인
    //  카탈로그가 아직 안 왔다 — 값만 정해 두고(그 사이 누른 [시키기] 가 쓴다) 그리기는 카탈로그가 왔을 때 한다.
    if (!loaded) { harnessKey = defaultRunAi({ remembered: chosen, candidates: [], connected: linked }); return; }
    if (!now && document.activeElement === provSel) { provSel.addEventListener('blur', () => paint(), { once: true }); return; }
    paint();
    if (harnessKey !== before) { modelSel.value = ''; effortSel.value = ''; paint(); }   // AI 가 바뀌었으면 모델 · 추론은 그 AI 의 기억값으로
  };
  const labelOf = (id: string): string => { const n = nodes.find((x) => x.id === id); return n ? nodeLabel(nodes, n) : id; };
  /** (#6237) 그 AI 가 로그인됐다고 알린 켜진 내 컴퓨터(세션이 많은 쪽) — 중앙 로그인 창의 [그 컴퓨터에서 열기]. hostNode 를 주면 그 컴퓨터만 본다. */
  const loggedPc = (ai: string, hostNode?: string | null): RunNode | null => nodes
    .filter((n) => (hostNode === undefined || n.id === hostNode) && nodeUsable(n) && (typeof n.mine === 'boolean' ? n.mine : !n.shared) && nodeHasAi(n, ai) && nodeAiLogin(n, ai) === true)
    .sort((a, b) => (b.sessions || 0) - (a.sessions || 0))[0] || null;
  const resolve = async (): Promise<RunPick | null> => {
    //  고른 적 없는 사람 — 연결한 AI 를 알고 나서 정한다(방금 읽었으면 기다리지 않는다 · 상한 4초). 칸이 «불러오는 중» 일 때 누른 [시키기] 도 여기서 기다린다.
    if (!chosen) takeLinked(await connectedAi(), true);
    const readsBeforeSend = nodeReads;
    nodes = await refreshNodes(0);
    paint();   // 칸이 말하는 곳을 방금 읽은 사실로 맞춘다
    if (assets && (assets.harness !== harnessKey || assets.agent !== agentSel.value)) {
      toast('담당이나 AI가 바뀌었습니다. 새 세션 기본값에서 이번 대화의 앱과 도구를 다시 선택하세요.', true);
      return null;
    }
    if ((assets || agentSel.value || options.session_settings || options.request_settings) && sessionDefaults().mode === 'incognito') {
      toast('인코그니토에서는 담당이나 도구를 고를 수 없습니다. 새 세션 기본값에서 모드를 확인하세요.', true);
      return null;
    }
    let ch = resolveNodeChoice(nodes, nodePref(), want());
    // 로그인 전을 이유로 전송을 멈추기 전에 최신 기기 응답을 받는다. 조회에 실패하면 실행 위치의 사본만 쓴다.
    if (ch.id && nodeReads === readsBeforeSend && needsLoginAt(nodes, ch.id, wantFor(harnessKey))) {
      nodes = await refreshNodes();
      ch = resolveNodeChoice(nodes, nodePref(), want());
    }
    paintNode(); fit();
    //  (#6237) 중앙에서 열린다 — 그때만 중앙 로그인을 기다린다(내 PC 로 가는 [시키기] 는 그 답을 기다리지 않는다 · 격리 리뷰).
    //   고른 적 있는 사람은 칸이 설 때 읽어 둔 답이 아직 없으면 여기서 읽는다(방금 읽었으면 기다리지 않는다 · 상한 4초).
    if (!ch.id && chosen && central === null) {
      await connectedAi();
      central = centralLoginsNow();
      ch = resolveNodeChoice(nodes, nodePref(), want());
      paintNode(); fit();
    }
    //  중앙에서 열리는데 중앙에 그 AI 로그인이 없다 — 묻기 전에 지금 다시 읽는다(다른 탭에서 막 로그인하고 왔을 수 있다 · 30초 묵은 답으로 묻지 않는다).
    if (!ch.id && needsLoginAt(nodes, '', wantFor(harnessKey))) {
      await connectedAi({ fresh: true });
      central = centralLoginsNow();
      ch = resolveNodeChoice(nodes, nodePref(), want());
      paintNode(); fit();
    }
    if (ch.fellBack) {
      const to = ch.id ? labelOf(ch.id) : '중앙 컴퓨터';
      toast(`${ch.fellBack.name}${fellBackText(ch.fellBack)} ${to}에서 엽니다.`);
    }
    //  (#6543) 중앙에서 열리는데 내 컴퓨터가 없다 — 크레딧 · 앱 설치 안내 창. [앱 받기] · 닫기면 보내지 않는다(쓰던 글은 남는다).
    if (!ch.id && !(await centralNoticeGate('', nodes))) return null;
    const ai = harnessKey;
    if (!ch.id && needsLoginAt(nodes, '', wantFor(ai))) {
      //  창 — [중앙 컴퓨터에 로그인] 은 가져오기를 **새 탭**으로 연다(이 탭의 쓰던 글 · 고른 칸은 그대로). 돌아올 주소로 지금 탭을 싣는다.
      const alt = loggedPc(ai);
      const choice = await askImportLogin({ label: aiLabel(ai), alt: alt ? labelOf(alt.id) : null });
      if (choice === 'alt' && alt) return { ...pick(), node: alt.id };
      if (choice === 'login') openImportLogin(ai, location.hash || '#/');
      return null;
    }
    if (ch.id && nodeReads > readsBeforeSend && needsLoginAt(nodes, ch.id, wantFor(ai))) {
      const pc = nodes.find((n) => n.id === ch.id);
      if (pc?.guest) {
        //  (#6707) 격리 실행은 중앙에 해 둔 로그인을 빌려 쓴다(#6745). 그래서 이 컴퓨터가 아니라 중앙에 한 번 로그인하게 한다. 이 컴퓨터에는 로그인해 두었으면 직접 실행도 내민다.
        const direct = loggedPc(ai, pc.guest.hostNode ?? '');
        const choice = await askImportLogin({ label: aiLabel(ai), inside: true, alt: direct ? '이 컴퓨터에서 직접 실행' : null });
        if (choice === 'login') openImportLogin(ai, location.hash || '#/');
        if (choice !== 'alt' || !direct) return null;
        //  고른 것을 기억한다. 기억하지 않으면 보낼 때마다 같은 것을 또 묻는다.
        nodePrefLocal = nodePrefOf(nodes, direct);
        if (remember) saveRunPrefs({ nodeDefault: nodePrefLocal });
        paint();
        toast('앞으로 이 컴퓨터에서 직접 실행합니다. 입력창의 실행 컴퓨터에서 바꿀 수 있습니다.');
        return { ...pick(), node: direct.id };
      }
      const choice = await askImportLogin({ label: aiLabel(ai), pc: pc?.name || ch.id });
      if (choice === 'login') openImportLogin(ai, location.hash || '#/', ch.id);
      return null;
    }
    //  (#6707) 쉬던 격리 실행은 켜고 나서 연다. 단추만 돌고 있으면 왜 기다리는지 알 수 없다.
    if (nodes.find((n) => n.id === ch.id)?.guest?.asleep) toast('세션을 실행할 준비를 하고 있습니다. 끝나면 바로 시작합니다.');
    return { ...pick(), node: ch.id };
  };

  void loadConfig().then((c) => {
    harnesses = c.harnesses; nodes = c.nodes; loaded = true; paint();
    //  #6218 — 칸이 새로 설 때도 노드 축은 «지금» 을 읽는다(5초 안에 읽었으면 요청 없음). config 는 화면이 처음 뜰 때 한 번 받아 세션 내내 쓰므로,
    //   처음 설정(AI 연결)을 지나 홈으로 온 사람의 칸이 그 전에 받은 «AI를 못 찾음» 과 «자동 · 중앙 컴퓨터» 로 남았다 — 그 PC 가 방금 AI 를 알렸어도.
    freshenNodes(0);
  });
  //  (#6237) 고른 적 있는 사람도 중앙 로그인을 읽어 둔다 — 실행 컴퓨터 칸의 «(로그인 필요)» 와 «자동» 의 자리가 그 답을 쓴다.
  if (chosen) void connectedAi().then(() => { central = centralLoginsNow(); if (loaded && document.activeElement !== nodeSel) paint(); });
  if (!chosen) {
    void connectedAi().then((v) => takeLinked(v));
    //  줄에 손이 닿을 때 다시 읽는다(방금 읽었으면 요청 없음) — 다른 자리에서 연결을 바꾸고 돌아온 사람의 칸이 옛 값으로 남지 않게.
    root.addEventListener('pointerenter', () => { if (!chosen && settled) void connectedAi().then((v) => { if (!chosen) takeLinked(v); }); });
  }

  //  (#6324) 칸이 다시 보이면 «(로그인 필요)» 를 다시 잰다. 종전엔 칸에 손이 닿거나 [시키기] 를 눌러야 다시 읽어서, 가져오기에서 로그인을 마치고
  //   쓰던 글로 돌아와도(«로그인을 마쳤어요» 창의 [확인]) 실행 컴퓨터 칸에 «(로그인 필요)» 가 남아 있었다(#6326 화면 캡처 검토).
  //   셸 탭 전환(숨김 ↔ 보임)과 브라우저 탭 복귀를 한 자리(lib/shown.ts)에서 받는다. 노드는 5초 안에 읽었으면 그대로 쓰고,
  //   중앙 로그인은 칸이 «중앙 컴퓨터 (로그인 필요)» 라고 말하고 있을 때만 30초 기억을 건너뛰고 읽는다.
  //   떼어 냈다고 지켜보기를 놓지 않는다 — 프로젝트 칸은 세션을 보는 동안 이 칸을 떼어 두었다가 새 세션 자리로 돌아오면 다시 붙인다.
  //   놓는 것은 칸을 버리는 쪽의 destroy() 다(프로젝트 칸 destroy · 홈은 다시 그릴 때 앞 칸).
  //  (#6707) 고른 자리가 쉬는 격리 실행이면, 글을 쓰기 시작할 때 미리 켜 둔다. 보낸 다음에야 켜면 첫 세션이 10초 넘게 걸린다.
  let warmedAt = 0;
  const warm = (e: Event): void => {
    if (!root.isConnected || !(e.target instanceof Node) || !root.closest('.v2-launch')?.contains(e.target)) return;
    const n = nodes.find((x) => x.id === nodeKey());
    if (!n?.guest?.asleep || needsLoginAt(nodes, n.id, want()) || Date.now() - warmedAt < 60_000) return;
    warmedAt = Date.now();
    void api(`/api/ui/nodes/${encodeURIComponent(n.id)}/guest/wake`, { method: 'POST' }).catch(() => { /* 보낼 때 다시 켠다 */ });
  };
  document.addEventListener('input', warm);
  const shownWatch = watchShown(root, (shown) => {
    if (!shown) return;
    freshenNodes(5000);
    if (!loaded || !needsLoginAt(nodes, '', want())) return;
    void connectedAi({ fresh: true }).then((v) => {
      if (!chosen) { takeLinked(v); return; }
      central = centralLoginsNow();
      if (document.activeElement !== nodeSel) paint();
    });
  });

  return {
    el: root, gear,
    value: pick, resolve,
    resetAgent() {
      assets = undefined;
      options = {};
      paintGear();
      if (!agentSel.value) return;
      agentSel.value = '';
      agentSel.dispatchEvent(new Event('change', { bubbles: true }));
    },
    destroy: () => { agents.abort(); document.removeEventListener('input', warm); shownWatch.stop(); fitObserver?.disconnect(); cancelAnimationFrame(fitFrame); },
    disable(on: boolean) {
      pickerDisabled = on;
      agentSel.disabled = on;
      nodeSel.disabled = on || !nodes.length; provSel.disabled = on || !harnesses.length; modelSel.disabled = on; effortSel.disabled = on; gear.disabled = on;
      phoneControls.sync();
    },
  };
}
