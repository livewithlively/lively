// agent-admin-screen.mjs가 연 시험용 웍스에서만 호출한다. 설치, 동의, 사용자 확인과 권한 변경은 실제 서버를 쓴다.
// 도구 이름과 선언만 필요하다. 이 시험이 앱 실행까지 시도하면 실패해야 한다.
import assert from 'node:assert/strict';
import { D } from '../src/v6/record/test-world.mjs';

export const grantPath = '/api/ui/record/agents/plain/app-tools';
export async function checkInstalledTools({ W1, W2, at, scopes, inW, sql, chk, page, ctx, signIn, click, confirm, waitForWrite, writes }) {
  const { registry } = await import(D + '/capabilities/index.js');
  const { registerAppMcpExecutor } = await import(D + '/apps/app-mcp-executors.js');
  const id = 'weeklynotes', tool = 'weeklynotes_read';
  const off = registerAppMcpExecutor({ kind: 'bookmarks', call: async () => { throw new Error('앱 도구를 실행하면 안 됩니다.'); } });
  const actor = { userId: 'boss', email: 'boss@example.test', scopes: [...scopes,'admin','runtime'], tokenSource: 'session' };
  const call = (name, data) => inW(W1, () => registry.get(name).handler(data, actor, { source: 'rest' }));
  const install = title => call('org_app_install', { source: { kind: 'inline', files: [
    { path: 'lively-app.json', content: JSON.stringify({ id, title, version: '1.0.0', mcp_tools: [
      { name: tool, title: '주간 공지 읽기', description: '지난주에 등록한 공지를 읽습니다.', level: 'L0', run: { kind: 'bookmarks' } },
    ] }) },
  ] } });
  const personal = () => sql(W1, "SELECT * FROM org_app_grant WHERE app_id=$1 AND member_id='boss'", [id]);
  // 이전 판은 org_app_grant만 읽는다. 담당에게는 회수한 동의까지 포함해 그 표에 행이 생기면 안 된다.
  const stored = async () => {
    const rows = await sql(W1, `SELECT a.member_id,
      EXISTS(SELECT 1 FROM org_app_grant p WHERE p.app_id=$1 AND p.member_id=a.member_id) AS personal,
      g.granted_by, g.revoked_at, g.agent_assignment->>'id' AS approval,
      g.agent_assignment->>'agent'=a.key AND g.agent_assignment->>'subject'=a.id::text AS matched
      FROM agent a LEFT JOIN org_agent_app_grant g ON g.member_id=a.member_id AND g.app_id=$1
      WHERE a.key='plain'`, [id]);
    assert.equal(rows.length, 1);
    assert.ok(rows[0].member_id, '시험 담당의 구성원 신원이 있어야 한다');
    return rows[0];
  };
  const dutyApps = async () => {
    const res = await ctx.request.get(at + '/api/ui/record/agents/plain/duties');
    assert.equal(res.status(), 200);
    return (await res.json()).app_tools;
  };
  const tile = page.locator('.ag-app-grants');
  const render = () => page.evaluate(() => ui.renderAgentsApp(document.querySelector('#detail'),
    ['agents','plain'], new URLSearchParams('tab=settings')));
  const press = async label => {
    await click(label, tile);
    const [response] = await Promise.all([waitForWrite(grantPath), click(label, confirm())]);
    assert.equal(response.status(), 200, label);
  };
  try {
    await install('주간 공지');
    await call('me_app_grant', { app_id: id });
    const before = await personal();
    assert.equal(before.length, 1);
    await signIn('u1');
    const denied = await ctx.request.get(at + grantPath);
    chk('설치 앱의 허용 현황은 일반 구성원이 직접 조회할 수 없다', denied.status() === 403);
    await signIn('boss');
    const count = writes.length;
    await render();
    await click('주간 공지 권한 확인', tile);
    await tile.getByText('주간 공지 읽기').waitFor();
    chk('설정에서 현재 앱의 도구를 미리 봐도 관리자의 앱 동의가 담당에게 넘어가지 않는다',
      writes.length === count && !(await dutyApps()).some(x => x.id === id));
    await click('허용', tile);
    await click('취소', confirm());
    const canceled = await stored();
    chk('취소하면 허용을 기록하지 않는다', writes.length === count && !canceled.personal && !canceled.approval);
    await press('허용');
    await tile.getByText('허용됨', { exact: true }).waitFor();
    const selected = (await dutyApps()).find(x => x.id === id);
    chk('관리자가 허용한 뒤 업무에서 해당 담당의 도구 한 개가 열린다',
      selected?.tools?.length === 1 && selected.tools[0].name === tool && writes.length === count + 1);
    const first = await stored();
    chk('담당의 설치 앱 배정은 별도 표에만 생기고 구판이 보는 일반 동의는 만들지 않는다',
      !first.personal && first.approval && first.matched && first.granted_by === 'boss' && !first.revoked_at);
    assert.deepEqual(await personal(), before);
    chk('관리자의 동의와 다른 웍스의 동의에는 변화가 없다',
      !(await sql(W2, 'SELECT 1 FROM org_app_grant WHERE app_id=$1 UNION ALL SELECT 1 FROM org_agent_app_grant WHERE app_id=$1', [id])).length);
    await install('다음 주간 공지');
    await render();
    await click('다음 주간 공지 권한 확인', tile);
    await tile.getByRole('button', { name: '다시 허용' }).waitFor();
    chk('버전이 바뀌면 업무에서 바로 빠지고 이전 허용을 거둘 수 있다',
      !(await dutyApps()).some(x => x.id === id) && await tile.getByRole('button', { name: '거두기' }).isVisible());
    await press('다시 허용');
    await tile.getByText('허용됨', { exact: true }).waitFor();
    chk('재검토 뒤 새 버전만 허용한다', (await dutyApps()).some(x => x.id === id && x.title === '다음 주간 공지'));
    const second = await stored();
    chk('다시 허용해도 일반 동의 없이 같은 담당의 배정 번호만 새로 발급한다',
      !second.personal && second.matched && second.member_id === first.member_id &&
      second.approval && second.approval !== first.approval && !second.revoked_at);
    await click('다음 주간 공지 권한 확인', tile);
    await press('거두기');
    await tile.getByText('미허용', { exact: true }).waitFor();
    chk('회수 뒤 업무가 해당 앱을 쓸 수 없다', !(await dutyApps()).some(x => x.id === id));
    const revoked = await stored();
    chk('회수 기록은 담당의 해당 배정에만 남고 사람의 표에는 담당 동의가 없다',
      !revoked.personal && revoked.approval === second.approval && !!revoked.revoked_at);
  } finally { off(); }
}
