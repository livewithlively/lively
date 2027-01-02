// 화면을 열 때 로그인한 사람을 읽는다. 서버를 바꾸는 사이에는 잠깐 답하지 못한다. 로그인이 끝난 것이 아니므로 로그인 창으로 보내기 전에 다시 묻는다.
const WAITS_MS = [1000, 2000, 3000, 5000];

/** 답하지 못한 것(연결 실패 · 5xx)만 다시 묻는다. 401 처럼 서버가 판정한 답은 바로 던진다. */
export async function readUser<T>(ask: () => Promise<T>, wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); })): Promise<T> {
  for (const ms of WAITS_MS) {
    try { return await ask(); } catch (e: any) { if (e?.status && e.status < 500) throw e; }
    await wait(ms);
  }
  return ask();
}
