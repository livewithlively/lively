// Versioned, document-scoped state shared by the phone shell and existing search.
const identityWindow = window as Window & { readonly __livelyPhoneDocumentId?: string };
export const phoneDocumentId = identityWindow.__livelyPhoneDocumentId || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
if (!identityWindow.__livelyPhoneDocumentId) Object.defineProperty(window, '__livelyPhoneDocumentId', { value: phoneDocumentId, configurable: false });
export type PhoneSearchState = { open: boolean; query: string; placeholder: string; focusSeq: number; editSeq: number };
export const phoneSearchState: PhoneSearchState = { open: false, query: '', placeholder: '검색', focusSeq: 0, editSeq: 0 };
export const phoneNative = (window as Window & { webkit?: { messageHandlers?: { livelyPhoneChrome?: { postMessage(message: unknown): void } } } }).webkit?.messageHandlers?.livelyPhoneChrome;
let headerReady = false;
export let phoneKeyboardInset = 0;
export function nativePhoneSearchAvailable(): boolean { return window.top === window && !!phoneNative && headerReady && matchMedia('(max-width: 640px)').matches && !document.querySelector('.v2-tabpane:not([hidden]) .sc-wrap.sc-mode-term'); }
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
