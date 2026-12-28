// Versioned, document-scoped state shared by the phone shell and existing search.
const identityWindow = window as Window & { readonly __livelyPhoneDocumentId?: string };
export const phoneDocumentId = identityWindow.__livelyPhoneDocumentId || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
if (!identityWindow.__livelyPhoneDocumentId) Object.defineProperty(window, '__livelyPhoneDocumentId', { value: phoneDocumentId, configurable: false });
export type PhoneSearchState = { open: boolean; query: string; placeholder: string; focusSeq: number; editSeq: number };
export const phoneSearchState: PhoneSearchState = { open: false, query: '', placeholder: '검색', focusSeq: 0, editSeq: 0 };
export const phoneNative = (window as Window & { webkit?: { messageHandlers?: { livelyPhoneChrome?: { postMessage(message: unknown): void } } } }).webkit?.messageHandlers?.livelyPhoneChrome;
let headerReady = false;
export let phoneKeyboardInset = 0;
export function nativePhoneSearchAvailable(): boolean { return window.top === window && !!phoneNative && headerReady && !document.documentElement.classList.contains('v2-bars-side') && matchMedia('(max-width: 640px)').matches && !document.querySelector('.v2-tabpane:not([hidden]) .sc-wrap.sc-mode-term'); }
export function setPhoneSearchState(next: Partial<PhoneSearchState>): void {
  let changed = false;
  for (const key of ['open', 'query', 'placeholder', 'focusSeq', 'editSeq'] as const) {
    if (next[key] !== undefined && next[key] !== phoneSearchState[key]) { Object.assign(phoneSearchState, { [key]: next[key] }); changed = true; }
  }
  if (changed) window.dispatchEvent(new Event('lively:phone-chrome-state'));
}
export function focusNativePhoneSearch(): void { setPhoneSearchState({ focusSeq: phoneSearchState.focusSeq + 1 }); }
window.addEventListener('lively:native-phone-ready', (event) => {
  const detail = (event as CustomEvent).detail;
  if (detail?.version !== 1 || detail.documentId !== phoneDocumentId) return;
  headerReady = detail.headerVisible === true;
  phoneKeyboardInset = typeof detail.keyboardInset === 'number' && Number.isFinite(detail.keyboardInset) ? Math.max(0, detail.keyboardInset) : 0;
  window.dispatchEvent(new Event('lively:phone-native-viewport'));
});

export type NativePhoneSearchEvent =
  | { documentId: string; action: 'open' | 'close' }
  | { documentId: string; action: 'query' | 'submit'; query: string; composing: boolean; editSeq: number }
  | { documentId: string; action: 'key'; key: string; composing: boolean; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean };
export function parseNativePhoneSearchEvent(value: unknown): NativePhoneSearchEvent | null {
  if (!value || typeof value !== 'object') return null;
  const d = value as Record<string, unknown>;
  if (typeof d.documentId !== 'string' || d.documentId !== phoneDocumentId) return null;
  if (d.action === 'open' || d.action === 'close') return { documentId: d.documentId, action: d.action };
  if (d.action === 'query' || d.action === 'submit') {
    if (typeof d.query !== 'string' || d.query.length > 4096 || typeof d.composing !== 'boolean'
        || typeof d.editSeq !== 'number' || !Number.isSafeInteger(d.editSeq) || d.editSeq < 0) return null;
    return { documentId: d.documentId, action: d.action, query: d.query, composing: d.composing, editSeq: d.editSeq };
  }
  if (d.action !== 'key' || typeof d.key !== 'string' || typeof d.composing !== 'boolean'
      || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Tab','Escape','Enter','n','p'].includes(d.key)) return null;
  for (const key of ['shiftKey','altKey','ctrlKey','metaKey']) if (d[key] !== undefined && typeof d[key] !== 'boolean') return null;
  return { documentId: d.documentId, action: 'key', key: d.key, composing: d.composing,
    shiftKey: d.shiftKey === true, altKey: d.altKey === true, ctrlKey: d.ctrlKey === true, metaKey: d.metaKey === true };
}
