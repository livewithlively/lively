// 외부 앱 연결을 **시작하는 문** 한 벌(#4970). 처음 설정의 [연결할게요]와 [외부 앱 연결] 화면의 [연결 도와줘]가 같이 쓴다.
//
//  · 서버에 로그인된 AI 가 있으면 가져오기 세션에 맡긴다(me_connect_open). 떠 있는 가져오기 세션이 있으면 거기 넣고, 없거나 멈췄으면
//    그 말(연결 스킬 liv-connect 를 부르는 말)로 새로 연다. (종전엔 리브 세션에 맡겼다. 리브는 2026-12-12 제품에서 걷혔다.)
//  · 없으면 «쓰는 AI 에서 하기» 세 걸음을 그 자리에 그린다(셸의 v2/own-ai-steps.ts).
import {
  api, boundElsewhere, computerBridge, prefNode, readComputerState, rememberFirstPrompt, rememberHelperSession, runPrefs,
  sessionDefaults,
} from '@lively/shell';
import { toast } from '@lively/ui';

export type ConnectOpen = { ai: true; href: string } | { ai: false };

export type ConnectRunOpen = { ai: true; sessionId: string; href: string; created: boolean; replaced: string | null; execution?: { computer: string; ai: string };
  /** clearAsks 로 서버가 내린 앞 일의 물음 id(없으면 빈 배열). */
  canceledAsks: string[] } | { ai: false; reason?: string };

/**
 * 가져오기에 일 맡기기(서버 me_connect_open — #5999 · 2026-12-12). **리브 세션을 쓰지 않는다** — 리브는 제품에서 걷혔고, 남아 있던 리브 좌표의
 *  세션이 멈춰 있으면 말이 숨은 입력칸에 묻힌 채 «가져오는 중» 만 떠 있었다(상민 실측). 서버가 이번 차례의 세션(sessionId)이나 최근 가져오기
 *  세션에 넣고, 멈췄거나 없으면 그 말을 첫 지시로 새로 연다. 넣지 못했으면 서버가 던진다 — 부르는 쪽이 사람에게 이유를 말한다.
 *  text 가 없으면 앱을 정하지 않은 가져오기(job connect).
 */
export async function openConnectRun(o: { text?: string | null; sessionId?: string | null; fromWelcome?: boolean; retryWith?: 'codex'; clearAsks?: boolean; step?: { label: string; left: string[] } | null } = {}): Promise<ConnectRunOpen> {
  const body: Record<string, unknown> = o.text ? { text: o.text } : { job: 'connect' };
  if (o.sessionId) body.session_id = o.sessionId;
  //  (상민 2026-12-17) 차례 있는 연결의 한 칸 — 서버가 그 세션에 «지금 칸 · 남은 칸» 을 적는다(턴 끝 훅 · 칸의 끝 읽기가 쓴다).
  if (o.step) body.step = o.step;
  if (o.fromWelcome) body.from = 'welcome';
  if (o.retryWith) body.retry_with = o.retryWith;
  //  (2026-12-17 상민) 새 칸(다른 앱)을 맡긴다 — 도우미에 걸린 앞 일의 물음을 말을 넣기 전에 내려 달라고 한다(서버 me_connect_open clear_asks).
  if (o.clearAsks) body.clear_asks = true;
  const ai = runPrefs().harness;
  if (ai) body.preferred_ai = ai;
  const pref = sessionDefaults().nodeDefault; if (pref) { body.node = prefNode(pref); if (pref !== body.node) body.direct = true; }   // #6707 — 직접 실행을 고른 컴퓨터
  else {
    // 이 컴퓨터는 자동 선택의 힌트다. 구 앱이나 응답 없는 다리 때문에 연결 시작이 늦어지지 않게 한다.
    let timer: number | undefined;
    try {
      const info = readComputerState(await Promise.race([computerBridge()?.state(), new Promise<undefined>((done) => {
        timer = window.setTimeout(() => done(undefined), 500);
      })]));
      if (info?.node.id && !boundElsewhere(info.gatewayUrl, location.origin)) body.local_node = info.node.id;
    } catch { /* 서버가 로그인과 세션 수로 고른다 */ }
    finally { window.clearTimeout(timer); }
  }
  const r: any = await api('/api/ui/me/connect/open', { method: 'POST', body: JSON.stringify(body) });
  if (!(r && r.ai === true && r.session_id)) return { ai: false, reason: r && r.reason ? String(r.reason) : undefined };
  const id = String(r.session_id);
  try {
    // 일반 세션의 임시 목록에는 넣지 않는다. 첫 목록이 오기 전의 브라우저 알림도 가져오기로 보낸다.
    if (r.created) {
      rememberHelperSession(id);
      if (r.initialPrompt) rememberFirstPrompt(id, String(r.initialPrompt));
      //  #6707 — 이 컴퓨터의 격리 실행을 지금 못 쓴다(앱을 껐다 등). 다른 데서 열린 까닭을 말한다.
      if (r.node_fell_back?.why === 'resting') toast(`«${r.node_fell_back.name}»을 지금 쓸 수 없어 «${r.node ? r.node.name || r.node.id : '중앙 컴퓨터'}»에서 엽니다.`);
    }
  } catch (_) { /* 비치명 — 화면은 목록이 오면 그린다 */ }
  return { ai: true, sessionId: id, href: String(r.href || `#/s/${encodeURIComponent(id)}`), created: !!r.created, replaced: r.replaced ? String(r.replaced) : null,
    canceledAsks: Array.isArray(r.canceled_asks) ? r.canceled_asks.map((x: unknown) => String(x)) : [],
    execution: r.created && r.harness && r.node !== undefined
      ? { computer: r.node ? String(r.node.name || r.node.id) : '중앙 컴퓨터', ai: String(r.harness) } : undefined };
}

/** 외부 앱 연결을 AI 세션에 맡기고 그 세션으로 갈 주소를 준다(브라우저로 연 웹 · 처음 설정의 [연결할게요]) — openConnectRun 한 벌.
 *  실패는 던진다 — 부르는 쪽이 사람에게 이유를 말한다. */
export async function openConnectSession(o: { fromWelcome?: boolean } = {}): Promise<ConnectOpen> {
  const r = await openConnectRun({ fromWelcome: !!o.fromWelcome });
  return r.ai ? { ai: true, href: r.href } : { ai: false };
}
