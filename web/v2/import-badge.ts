// v2/import-badge.ts — 레일 [가져오기] 칸의 숫자(손볼 앱 수, #6065). 부팅 때 한 번 센다. 가져오기 화면(apps/builtin/connect)을 열면 그 화면이 읽을 때마다 다시 센다.
import { api } from '../core.js';
import { type ConnectAppIn, rowView } from '../lib/connect-routes-view.js';
import { setRailImportBadge } from './rail.js';

export async function refreshImportBadge(): Promise<void> {
  const st = await api('/api/ui/org/connect-status').catch(() => null) as { apps?: ConnectAppIn[] } | null;
  if (!st) return;
  setRailImportBadge((Array.isArray(st.apps) ? st.apps : []).filter((a) => rowView(a).bucket === 'half').length);
}
