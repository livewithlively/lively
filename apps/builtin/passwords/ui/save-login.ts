// 셸의 AI 브라우저(web/v2/browser-host.ts)가 암호 관리에 묻는 두 가지. 값은 이 화면을 지나지 않는다 — 앱 창이 받고, 여기로는 메타(값 없음)와 서명만 온다.
import { toast } from '@lively/ui';
import type { UiFunctions } from '../../../../web/app-ui.js';
import { localVault, registerLocalMeta, vaultBridge, type LocalSaveResult } from './api.js';
import { connectThisComputer } from './sync.js';   // #6211 — 사람이 저장 창에서 [저장]한 뒤 이 컴퓨터를 [연결된 컴퓨터]에

const errMsg = (e: unknown): string => (e as Error)?.message || String(e);

export const vaultComputer: UiFunctions['vaultComputer'] = async () => {
  const v = vaultBridge();
  if (!v) return null;
  const me = await v.identity().catch(() => null);
  return { ok: !!me?.ok, key_id: me?.key_id, label: me?.label, error: me?.error, saves: !!localVault() };
};

/**
 * AI 의 «이 로그인 저장할까요?»(vault_save_ask) — 데스크톱 앱이 직접 저장 창을 띄운다. 사람이 값을 그 창에 넣는다.
 *  연결은 동의가 있어야 한다: AI 의 부탁만으로는 연결하지 않는다(격리 리뷰 2026-12-14 막음 1번 — 부탁이 오자마자 연결하면
 *  사람이 아무것도 누르지 않았는데 이 컴퓨터가 [연결된 컴퓨터]에 오른다). 사람이 창에서 [저장]을 누른 **뒤에만** 연결한다.
 *  메타는 여기서도 바로 올린다(서버 도구도 같은 것을 올린다 — 같은 서명이라 한 번만 생긴다). AI 쪽이 시간 초과로 끊겨도 목록에 남게.
 */
export const saveLogin: UiFunctions['saveLogin'] = async ({ id, member, title, message, connected }) => {
  let r: LocalSaveResult | undefined;
  try { r = await localVault()?.save?.({ id, member, title, message }); }
  catch (e) { return { outcome: 'failed', reason: errMsg(e) }; }
  if (r?.outcome !== 'saved' || !r.meta || !r.sig) return { outcome: r?.outcome || 'failed', reason: r?.reason || null };
  //  사람이 [저장]했다 — 이제(이때만) 연결 전 컴퓨터를 연결한다. 못 하면 값은 이 컴퓨터에 남았고 목록에는 못 올랐다고 그대로 알린다.
  if (!connected) {
    try { await connectThisComputer(member); }
    catch (e) {
      const why = errMsg(e);
      toast(`이 컴퓨터에 저장했지만 [암호 관리] 목록에는 올리지 못했습니다 — ${why}`, true);
      return { outcome: 'failed', reason: `사람이 이 컴퓨터에 저장했지만, 이 컴퓨터를 [암호 관리]에 연결하지 못해 목록에 올리지 못했습니다 — ${why} 사람에게 [암호 관리] ▸ [연결된 컴퓨터]에서 이 컴퓨터를 연결해 달라고 하세요(연결하면 저장해 둔 로그인이 목록에 오릅니다). 그 전에는 browser_handoff.` };
    }
  }
  try { await registerLocalMeta(r.meta, r.sig); } catch { /* 서버 도구가 다시 올린다 · 암호 관리 화면을 열면 다시 올린다 */ }
  toast(r.where ? `저장했습니다 — ${r.where}` : '로그인을 저장했습니다');
  //  값은 없다 — 메타 · 서명 · 그 컴퓨터 이름만 서버 도구로 돌려보낸다(도구가 서명을 다시 확인한다).
  return { outcome: 'saved', meta: r.meta, sig: r.sig, label: r.label || null };
};
