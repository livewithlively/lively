#!/usr/bin/env node
import { checkScreen } from './product-ui-runtime.mjs';

await checkScreen('단일 화면과 브라우저 설정', [
  "export { state } from './web/core.ts'",
  "export { getAppInstance, listAppInstances, ensureSingletonAppInstance, ensureSessionAppInstance } from './web/v2/app-instance.ts'",
  "export { browserSurface } from './web/v2/browser-surface.ts'",
  "export { appFrame } from './web/v2/apps.ts'",
].join(';'), async ({ click, check, reply, wait }) => {
  const product_apps = ['company-brain', 'projects', 'agent-record', 'browser'].map(id => ({ id, enabled: true, modules: {} }));
  UI.state.me = { userId: 'demo', agent_record: true, vault: true, scopes: [], product_apps };
  const starts = [];
  window.fetch = async (url, options) => {
    const path = new URL(url, location.href).pathname;
    const instances = ['browser', 'previews', 'projects'].map(app_id => ({
      id: app_id, app_id, app: { id: app_id, source: { kind: 'builtin' } },
    })).concat([{ id: 'custom', app_id: 'browser', app: { id: 'browser', source: { kind: 'installed' } } }]);
    if (path === '/api/ui/app-instances' && options?.method !== 'POST') return reply({ instances });
    if (path.startsWith('/api/ui/app-instances/')) return reply({ instance: instances.find(i => i.id === path.split('/').at(-1)) });
    if (new URL(url, location.href).pathname !== '/api/ui/app-instances' || options?.method !== 'POST') throw new Error(url);
    const req = JSON.parse(options.body);
    starts.push(req);
    return reply({ instance: { id: req.app_id + '-new', app_id: req.app_id, app: { id: req.app_id } } });
  };
  for (const [key, id] of [['sources','company-brain'],['taxonomy','company-brain'],['context','company-brain'],
    ['archive','agent-record'],['automation','agent-record'],['agile','projects'],['projects2','projects']]) {
    const opened = await UI.ensureSingletonAppInstance(key, '부분 화면');
    check(opened?.app_id === id && starts.at(-1)?.title !== '부분 화면', key + ' 단일 인스턴스는 제품 앱에 속함');
  }
  const old = { id: 'old', app_id: 'sources', owner_member: 'other', state: { project_id: 77 } };
  const reused = await UI.ensureSingletonAppInstance('sources', '공유 자료', old);
  check(reused === old && starts.length === 7, '기존 공유 인스턴스의 소유자와 상태를 유지하고 새로 등록하지 않음');
  await UI.ensureSingletonAppInstance('passwords', '암호 관리');
  check(starts.length === 7, '브라우저 설정만 열 때 별도 앱이 생기지 않음');
  await UI.ensureSessionAppInstance('ai-session', 'chat');
  check(starts.length === 8 && starts[7].subject_kind === 'session' && starts[7].subject_ref === 'chat' &&
    starts[7].app_id === 'ai-session', '진행 중인 세션은 주인의 개별 인스턴스를 유지');
  const browser = UI.browserSurface({ url: 'https://example.org/' });
  document.body.append(browser.root);
  check(browser.root.querySelector('.v2-bs-strip [aria-label="웹 브라우저 앱 속성"]'), '브라우저 머리줄에서 앱 속성을 연다');
  check(UI.appFrame('#/dashboard', '대시보드').querySelector('.v2-frame-h [aria-label="대시보드 앱 속성"]')
    && !UI.appFrame('#/previews', '미리보기').querySelector('[aria-label$="앱 속성"]'), '대시보드 머리줄에서 앱 속성을 열고 앱이 아닌 화면에는 달지 않음');
  click(browser.root, '암호 관리');
  await wait();
  const settings = browser.root.querySelector('[aria-label="암호 관리 설정"]');
  check(settings && !settings.hidden && browser.root.querySelector('.v2-bs-panel').hidden, '브라우저 내부에서 암호 관리 열기');
  check(!location.hash.includes('passwords') && starts.length === 8, '암호 관리를 위해 별도 탭이나 인스턴스로 이동하지 않음');
  click(browser.root, '암호 관리');
  check(!browser.root.querySelector('.v2-bs-panel').hidden && !browser.root.querySelector('[aria-label="암호 관리 설정"]'),
    '원래 열던 브라우저로 복귀하고 잠금 정보를 남기지 않음');
  browser.destroy();
  UI.state.me.vault = false;
  const restricted = UI.browserSurface({ url: 'https://example.org/' });
  check(!restricted.root.textContent.includes('암호 관리'), '브라우저를 쓰더라도 암호 사용 허용은 별도');
  restricted.destroy();
  product_apps.find(p => p.id === 'browser').enabled = false;
  check((await UI.listAppInstances()).map(i => i.id).join() === 'projects,custom', '꺼진 브라우저·미리보기만 숨기고 같은 이름의 설치 앱 유지');
  for (const id of ['browser', 'previews']) {
    const denied = await UI.getAppInstance(id).then(() => false, e => e.status === 403);
    check(denied, '공유 주소에서 사용할 수 없는 기본 앱 열기 차단 ' + id);
  }
  check((await UI.getAppInstance('custom')).id === 'custom', '설치 앱의 기존 링크 유지');
  delete UI.state.me.product_apps;
  const legacy = await UI.ensureSingletonAppInstance('taxonomy', '분류');
  check(legacy?.app_id === 'taxonomy', '옛 서버의 화면 등록 유지');
});
