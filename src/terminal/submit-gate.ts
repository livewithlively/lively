// 담당을 바꾸고 아직 다시 열지 않은 대화에서는 하네스가 여전히 이전 담당으로 돈다. 터미널에 직접 친 글도 보내지 않는다.
//  Enter만 빼고 나머지는 그대로 넘겨, 친 글이 하네스의 입력칸에 남게 한다. Enter를 칠 때마다 묻고, 답을 기다리는 동안 온 입력은 온 순서대로 뒤에 넘긴다.
//  답을 듣지 못하면 막지 않는다. 터미널은 데이터베이스가 멈춰도 써야 한다. 연결 워커도 쓰므로 다른 모듈을 부르지 않는다.
type Message = { t?: unknown; d?: unknown };
const WAIT_MS = 1_000;

/** 보내지 않았음을 화면에 알리는 글. 하네스의 출력은 바이너리로 가므로 글자로 온 것만 이 신호다(web/standalone/terminal.ts). */
export const HELD = JSON.stringify({ t: "held" }) + "\n";

/** 보내는 Enter를 뺀 입력. 붙여넣은 글 안의 줄바꿈과 Shift+Enter(ESC CR)는 보내기가 아니다. */
export const unsent = (d: string): string => d.split(/(\x1b\[200~[\s\S]*?(?:\x1b\[201~|$))/)
  .map((part, i) => (i % 2 ? part : part.replace(/(?<!\x1b)\r/g, ""))).join("");

/** held — 지금 이 대화에 글을 보내면 안 되는가. tell — 보내지 않았음을 화면에 알린다. */
export function submitGate<M extends Message>(pass: (m: M) => void, held: () => Promise<boolean>, tell: () => void): (m: M) => void {
  const queue: M[] = [];
  let busy = false;
  const submits = (m: M) => m?.t === "i" && typeof m.d === "string" && m.d.includes("\r") && unsent(m.d) !== m.d;
  const stopped = () => new Promise<boolean>((done) => {
    const late = setTimeout(() => done(false), WAIT_MS);
    void Promise.resolve().then(held).catch(() => false).then((v) => { clearTimeout(late); done(v); });
  });
  const drain = async () => {
    busy = true;
    while (queue.length) {
      const m = queue.shift()!;
      try {
        if (!submits(m) || !(await stopped())) { pass(m); continue; }
        const rest = unsent(m.d as string);
        if (rest) pass({ ...m, d: rest });
        tell();
      } catch { /* 그사이 소켓이 닫혔다 */ }
    }
    busy = false;
  };
  return (m) => {
    if (!busy && !submits(m)) { pass(m); return; }
    queue.push(m);
    if (!busy) void drain();
  };
}
