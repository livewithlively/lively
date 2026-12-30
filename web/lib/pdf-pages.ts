//  PDF 를 우리가 그린다(pdf.js). 두 자리가 쓴다: 자료 격자의 첫 장 그림(#762) · 휴대폰 뷰어의 문서 전체(#7089).
//
//  컴퓨터의 뷰어는 브라우저의 PDF 액자를 그대로 쓴다. 휴대폰은 그 액자가 문서를 읽는 자리가 못 된다 —
//   아이폰의 웹 화면(WebKit)은 액자 속 PDF 를 첫 장만 그림으로 보여 주고, 안드로이드의 웹 화면은 아예 그리지 못한다.
//   그래서 손가락 기기에서는 모든 장을 세로로 이어 그린다. 무대(스크롤 상자)가 굴리므로 배율 · 넘기기 · 크게 보기가 그림과 똑같이 듣는다.
//
//  pdf.js 는 **필요할 때만** 받는다(1.7MB). 일꾼(worker)과 글자표까지 같은 벤더 폴더로 못박는다: 기본값은 CDN 을 보는데 이 제품은 제 오리진만 쓴다.
import { el } from '../core.js';
import { touchOnly } from './touch-only.js';

const vendor = (): string => new URL('../vendor/pdfjs/', import.meta.url).href;
let libP: Promise<any> | null = null;
export function pdfLib(): Promise<any> {
  if (!libP) {
    libP = import(/* @vite-ignore */ vendor() + 'pdf.min.mjs').then((m: any) => {
      m.GlobalWorkerOptions.workerSrc = vendor() + 'pdf.worker.min.mjs';
      return m;
    }).catch((e) => { libP = null; throw e; });
  }
  return libP;
}
/** getDocument 에 늘 주는 값. 글자표(cmaps)가 없으면 글꼴을 넣지 않은 한글 PDF 의 글자가 비고, wasm 이 없으면 스캔본의 JPEG 2000 · JBIG2 그림이 빈다. */
export const pdfOpts = (): Record<string, unknown> => ({
  disableAutoFetch: true, disableStream: true, isEvalSupported: false,
  cMapUrl: vendor() + 'cmaps/', cMapPacked: true, standardFontDataUrl: vendor() + 'standard_fonts/', wasmUrl: vendor() + 'wasm/', iccUrl: vendor() + 'iccs/',
});

/** 이 기기에서는 브라우저의 PDF 액자 대신 우리가 그리나. */
export const drawsPdfPages = (): boolean => touchOnly() || (navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled === false;

export type PdfPages = { node: HTMLElement; /** 종이 한 장의 제 가로(px, 96dpi) */ width: number; destroy: () => void };
const DPI = 96 / 72;             // PDF 의 단위는 1/72인치다
const MAX_AREA = 12_000_000;     // 캔버스 하나의 상한(px²) — 아이폰은 약 1,670만에서 그리기를 멈춘다. 한 화면에 두세 장이 함께 서므로 더 낮게 잡는다

/** 모든 장을 세로로 이은 한 덩어리. 가까이 온 장만 그리고 멀어지면 비운다 — 수백 장짜리도 메모리가 쌓이지 않는다.
 *  scroller = 이것이 서서 구를 상자. 못 여는 파일(암호 · 깨짐)이면 던진다 — 부른 쪽이 브라우저의 액자로 떨어진다. */
export async function pdfPages(data: ArrayBuffer, scroller: HTMLElement, name: string): Promise<PdfPages> {
  const lib = await pdfLib();
  const task = lib.getDocument({ data, ...pdfOpts() });
  let doc: any, first: { width: number; height: number };
  try {
    doc = await task.promise;
    const page = await doc.getPage(1);
    first = page.getViewport({ scale: 1 });
    //  첫 장을 아주 작게 한 번 그려 본다. 문서는 열리는데 그리기만 실패하는 브라우저가 있다 — 여기서 걸러야 흰 종이만 서지 않고 액자로 떨어진다.
    const viewport = page.getViewport({ scale: 32 / Math.max(first.width, first.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width)); canvas.height = Math.max(1, Math.floor(viewport.height));
    await page.render({ canvas, viewport }).promise;
    canvas.width = 0; canvas.height = 0;
  } catch (e) { void task.destroy(); throw e; }   // 문서마다 일꾼이 하나다 — 못 연 문서의 것도 거둔다
  const node = el('div', { class: 'pn-pdf', role: 'document', 'aria-label': name }) as HTMLElement;
  type Page = { box: HTMLElement; near: boolean; drawn: number; run: { cancel: () => void } | null };
  const pages: Page[] = Array.from({ length: doc.numPages as number }, (_, i) => {
    //  장마다 크기가 다를 수 있다 — 그 장을 그릴 때 제 비율로 고친다. 그 전에는 첫 장의 비율로 자리를 잡아 둔다.
    const box = el('div', { class: 'pn-pdf-p', role: 'img', 'aria-label': `${i + 1}쪽`, style: `aspect-ratio: ${first.width} / ${first.height}` }) as HTMLElement;
    return { box, near: false, drawn: 0, run: null };
  });
  node.append(...pages.map((p) => p.box));

  let dead = false;
  const drop = (p: Page): void => {
    p.run?.cancel(); p.run = null; p.drawn = 0;
    const cv = p.box.querySelector('canvas');
    if (cv) { cv.width = 0; cv.height = 0; cv.remove(); }   // 크기를 0 으로 — 사파리는 떼어 낸 캔버스의 메모리를 바로 돌려주지 않는다
  };
  const draw = async (p: Page, i: number): Promise<void> => {
    const w = p.box.clientWidth;
    if (!w || p.drawn === w) return;
    p.run?.cancel(); p.run = null;
    p.drawn = w;
    try {
      const page = await doc.getPage(i + 1);
      const base = page.getViewport({ scale: 1 });
      if (dead || !p.near || p.drawn !== w) return;
      p.box.style.aspectRatio = `${base.width} / ${base.height}`;
      const want = (w / base.width) * Math.min(3, window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale: Math.min(want, Math.sqrt(MAX_AREA / (base.width * base.height))) });
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.floor(vp.width)); cv.height = Math.max(1, Math.floor(vp.height));
      const run = page.render({ canvas: cv, viewport: vp });
      p.run = run;
      await run.promise;
      if (dead || p.run !== run) { cv.width = 0; return; }
      p.run = null;
      const old = p.box.querySelector('canvas');
      p.box.replaceChildren(cv);                            // 다 그린 뒤에 갈아 끼운다 — 배율을 바꿀 때 흰 종이가 번쩍이지 않게
      if (old) { old.width = 0; old.height = 0; }
    } catch (_) { if (p.drawn === w && !p.run) p.drawn = 0; }   // 멀어져서 멈춘 것이다. 다시 가까이 오면 다시 그린다
  };
  const io = new IntersectionObserver((es) => {
    for (const e of es) {
      const i = pages.findIndex((p) => p.box === e.target), p = pages[i];
      if (!p) continue;
      p.near = e.isIntersecting;
      if (p.near) void draw(p, i); else drop(p);
    }
  }, { root: scroller, rootMargin: '100% 0px' });
  for (const p of pages) io.observe(p.box);
  //  폭이 바뀌면(배율 · 크게 보기 · 기기를 폄) 보이는 장을 그 폭으로 다시 그린다. 그동안은 앞 그림이 늘어나 서 있다.
  let wait = 0;
  const ro = new ResizeObserver(() => {
    window.clearTimeout(wait);
    wait = window.setTimeout(() => pages.forEach((p, i) => { if (p.near) void draw(p, i); }), 120);
  });
  ro.observe(node);
  return {
    node, width: Math.round(first.width * DPI),
    destroy: () => { dead = true; window.clearTimeout(wait); io.disconnect(); ro.disconnect(); for (const p of pages) drop(p); void task.destroy(); },
  };
}
