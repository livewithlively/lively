// 단독 터미널과 워크스페이스, 두 휴대폰 앱의 셸이 이 모듈을 함께 빌드한다.
// 운영체제에 따라 달라지는 기능은 양쪽 동작을 정해야 한다. 웹 화면에서는 아래 공통 함수를 쓴다.
export type PhonePlatform = 'ios' | 'android';
type SaveFile = (file: File) => Promise<boolean>;
type FileHandlers = { share: (files: File[]) => Promise<void>; document: SaveFile };
type PhoneAdapter = {
  origin: string;
  shareSession: 'extension' | 'same-process';
  launchCover: 'native' | 'page';
  notifications: 'system' | 'channels';
  back: 'system' | 'activity';
  filePicker: 'batch' | 'single';
  saveFile: (handlers: FileHandlers) => SaveFile;
};

export const phones: Record<PhonePlatform, PhoneAdapter> = {
  ios: {
    origin: 'capacitor://localhost',
    shareSession: 'extension',
    launchCover: 'native',
    notifications: 'system',
    back: 'system',
    filePicker: 'batch',
    saveFile: ({ share }) => async (file) => {
      try { await share([file]); return true; }
      catch (err) { if ((err as Error)?.name === 'AbortError') return false; throw err; }
    },
  },
  android: {
    origin: 'https://localhost',
    shareSession: 'same-process',
    launchCover: 'page',
    notifications: 'channels',
    back: 'activity',
    filePicker: 'single',
    saveFile: ({ document }) => document,
  },
};

export const SAVE_MSG = 'lively:save-file';

export function phonePlatform(ua: string = navigator.userAgent): PhonePlatform | null {
  if (!/LivelyMobile\//.test(ua)) return null;
  return /Android/.test(ua) ? 'android' : 'ios';
}

export function isPhoneApp(ua?: string): boolean {
  return phonePlatform(ua) !== null;
}

export function handlesDownloads(): boolean {
  const platform = phonePlatform();
  // 옛 아이폰 앱에 공유 창이 없으면 가로채지 않는다. 옛 안드로이드에는 업데이트 방법을 알린다.
  return !!platform && (phones[platform].filePicker === 'single' || typeof navigator.share === 'function');
}

export function forwardDownload(name: string, blob: Blob): void {
  window.parent.postMessage({ type: SAVE_MSG, name, blob }, location.origin);
}
