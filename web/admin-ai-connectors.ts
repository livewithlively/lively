// admin-ai-connectors.ts — [AI 도구 ▸ Claude 커넥터] (#4213 T6 #4427 · 화면은 #6702).
//  ① 워크스페이스 정책 스위치(관리자) — 구성원이 자기 Claude 계정에 연결한 앱을 AI 세션과 자료 수집에 쓰나.
//  ② 구성원 × 앱 기록(보기만) — 앱마다 «Claude 로 이어 둔 구성원» 의 정식 자리는 [외부 앱 연결] ▸ 그 앱 상세의 Claude 길 칸이다(#4970). 여기는 관리자가 정책을
//     바꾸기 전후로 «누가 무엇을 연결해 쓰고 있나» 를 보는 자리다.
//  ③ 내 것 새로 확인 — 화면을 보는 사람 자신의 기록만 다시 잰다(남의 계정은 재지 않는다 — 서버 표면 머리말).
import { api, toast } from './core.js';
import { CLAUDE_CONNECTOR_STATUS_LABEL, scanErrorText } from './lib/claude-connectors.js';
import { button, failed, group, loading, none, notice, paint, row, status, tag, toggle, when } from './settings-ui.js';

//  상태 이름·확인 실패 사유는 처음 설정·[외부 앱 연결] 현황판과 한 벌이다(#4213 T13 — lib/claude-connectors.ts).
export { scanErrorText };

export async function memberAiConnectorsPanel(host: HTMLElement, data: any): Promise<void> {
  const canEdit = !!data?.canEdit, again = () => memberAiConnectorsPanel(host, data);
  const names = new Map<string, string>((data?.members || []).map((m: any) => [String(m.id), String(m.display_name || m.id)]));
  if (!host.childNodes.length) paint(host, loading());
  let r: any;
  try { r = await api('/api/ui/member-ai-connectors'); }
  catch (e) { paint(host, failed(e, '구성원이 연결한 앱을 불러오지 못했습니다', () => void again())); return; }
  //  state 가 unknown 이면 서버가 정책을 못 읽은 것이다 — 스위치를 그 값으로 그리면 «꺼짐» 으로 보인다(거짓). 잠그고 안내만 한다.
  const policy = String(r?.policy?.state || (r?.policy?.allowed === false ? 'blocked' : 'allowed')), allowed = policy === 'allowed';
  const turn = async (on: boolean): Promise<void> => {
    await api('/api/ui/member-ai-connectors/policy', { method: 'POST', body: JSON.stringify({ allowed: on }) });
    toast(on ? '켰습니다. 새로 여는 세션부터 적용됩니다.' : '껐습니다. 새로 여는 세션부터 적용됩니다.');
    void again();
  };
  const refresh = async (): Promise<void> => {
    const out: any = await api('/api/ui/me/ai-connectors/refresh', { method: 'POST', body: '{}' }), s = out?.record?.scan;
    toast(out?.skipped === 'recent' ? '조금 전에 확인한 결과입니다.'
      : out?.skipped === 'policy-unknown' ? '설정을 읽지 못해 확인하지 않았습니다. 잠시 뒤 다시 해 주세요.'
        : s && s.ok === false ? scanErrorText(s.error) : '내 연결을 다시 확인했습니다.', s?.ok === false);
    void again();
  };
  const line = (m: any): HTMLElement => {
    const scan = m.scan, apps = (m.connectors || []).filter((c: any) => c.status !== 'removed'), on = apps.filter((c: any) => c.status === 'connected');
    return row(names.get(String(m.member_id)) || String(m.member_id),
      { sub: [on.map((c: any) => c.app).join(', ') || (scan?.ok ? '연결한 앱 없음' : ''), scan?.ok === false ? scanErrorText(scan.error) : ''].filter(Boolean).join('. ') },
      apps.filter((c: any) => c.status !== 'connected').map((c: any) => status(c.app + ' ' + (CLAUDE_CONNECTOR_STATUS_LABEL[c.status] || c.status), 'warn')),
      scan?.origin === 'collect' ? tag('자료 수집 때') : null, when(scan?.scanned_at, '확인 전'));
  };
  const members: any[] = Array.isArray(r?.members) ? r.members : [];
  paint(host,
    policy === 'unknown' ? notice('warn', '지금 설정을 읽지 못했습니다. 그동안 새 세션에서는 Claude에 연결한 앱을 쓰지 않습니다. ', button('다시 불러오기', again, 'link')) : null,
    group('', null, row('구성원이 Claude에 연결한 앱 쓰기', { sub: canEdit ? null : '관리자만 바꿀 수 있습니다',
      help: '새로 여는 세션부터 적용됩니다. 같은 서비스가 라이블리에도 연결돼 있으면 라이블리 연결을 먼저 씁니다. 끄면 구성원의 Claude 계정으로 하는 자료 수집도 멈춥니다. Codex 세션에서는 ChatGPT에 연결한 앱을 쓰지 않습니다. 구성원이 자기 컴퓨터에서 직접 연 Claude에는 쓰지 말라는 안내만 전합니다.' },
      toggle(allowed, turn, { disabled: !canEdit || policy === 'unknown' }))),
    group('구성원별 연결', { right: button('내 연결 새로 확인', refresh, '', { disabled: !allowed }) }, members.length ? members.map(line) : none('아직 확인한 구성원이 없습니다')));
}
