// v2/compose-attach.ts — 새 세션 컴포저(홈 v2/views.ts · 프로젝트 칸 v2/panes-parts.ts)의 **파일 첨부 한 곳**(#1870).
//  종전엔 프로젝트 칸(#1819)에만 붙여넣기·드롭이 있었고 홈 입력창엔 첨부 경로가 아예 없었다 — 같은
//  '새 세션 여는 말풍선'인데 한쪽만 파일을 받는 건 화면 문법이 갈라진 것이라, 붙여넣기·드래그앤드롭에
//  [＋] 버튼(파일 피커)까지 이 모듈로 합친다. 두 컴포저가 이걸 같이 쓰므로 한쪽만 고쳐질 일이 없다.
//
//  올릴 곳 — 컴포저가 선 자리에 따라 갈린다(둘 다 세션이 열리기 **전**에 존재하는 안정된 workspace다):
//   · 프로젝트가 있으면 — 그 프로젝트 공유 폴더(PUT /api/ui/v6/projects/:id/file — 자료 칸에 바로 보인다)
//   · 없으면(홈 런처·프로젝트 없는 칸) — 내 개인 폴더 uploads/ (PUT /api/ui/terminal/browse/file?root=personal)
//  꼬리에 적는 좌표(#3787): **게이트웨이 절대경로를 적지 않는다.** 그 값(`/var/lib/lvly/.../project/<id>/<name>`)은
//  게이트웨이 박스의 경로라, 세션이 **로컬 노드(멤버 노트북)에서 돌면 그 경로가 존재하지 않는다** — 그런데 지시문은
//  «첨부한 자료» 라고 단언하므로 AI 는 있다고 믿고 근처의 다른 파일을 집어 답한다(실측: 붙여넣은 스크린샷을 세 번
//  연속 다른 이미지로 설명). 그래서 **프로젝트 상대경로**만 적고, 절대경로는 세션 쪽이 자기 노드 기준으로 편다
//  (project-agents-inject 가 서버에서 받은 폴더로 펴 준다). 매니지드에선 같은 값이 나오고, 로컬에선 실제로 있는
//  경로가 나온다. 공유폴더 동기화(project-pull/pull-turn)가 그 파일을 이미 그 자리에 내려둔다.
//
//  업로드는 authUploadProgress(XHR) — 상한이 1GB 로 열려(#1870) 진행률 없는 업로드는 멈춘 것과 구분이 안 된다.
//  올리는 중 전송(Enter)은 호출자가 busy() 로 막는다 — 안 막으면 아직 안 올라간 파일이 지시에서 조용히 빠진다
//  (큰 파일에서 실제로 나는 사고).
//
//  모양(#6694, 원준 2026-12-22 — 이미지를 눌러도 볼 수 없고 칩이 보기 싫다) — 이름만 적힌 알약 대신 **내용이 보이는 타일**이다.
//   · 이미지 = 정사각 썸네일. 고른 파일에서 바로 그리므로(objectURL) 다 올라가기 전에도 보이고, 누르면 크게 뜬다(lib/image-viewer.ts).
//   · 그 밖의 파일 = 아이콘 · 이름 · 종류와 크기. 누르면 같은 창에 내용이 뜬다(PDF · 문서 · 표 · 영상 …).
//   여러 개를 넣으면 한꺼번에 서고, 진행률은 그 타일 위의 고리로 보인다. ✕ 는 올리는 중이면 취소를 겸한다.
//   타일은 한 번 만들고 고쳐 쓴다 — 진행률이 올 때마다 다시 만들면 이미지가 깜빡이고 누르던 단추가 사라진다.
//   이름은 글칸에 넣지 않는다 — 보낼 때 지시 끝에 «첨부한 자료» 로 붙는다(tail).
import { apiUrl, el, toast } from '../core.js';
import { openViewer } from '../lib/image-viewer.js';
import { fmtSize } from '../projects/files-format.js';
import { authUploadProgress, upDropZone, upIsAbort } from '../projects/files-upload.js';
import { attachName, authHeaders, pnIcon } from './panes-kit.js';

// 서버 상한과 같은 값(terminal-files.ts·project-routes.ts MAX_UPLOAD = 1GB) — 서버까지 갔다 413 으로 돌아오기 전에 거른다.
const MAX_ATTACH = 1024 * 1024 * 1024;
// 브라우저가 <img> 로 그릴 수 있는 이미지 형식. 그 밖(HEIC · PSD 등)은 파일 카드로 보인다.
const VIEWABLE = /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)$/i;

// ref = 서버가 준 **노드 무관 좌표**(`personal:<멤버>/<rel>` · `project:<id>/<rel>`). 지시문에 싣는 값이다.
//  abs = 서버가 준 절대경로 — 타일 툴팁 표시용(게이트웨이 좌표라 세션이 다른 기계면 존재하지 않는다).
//  pct = 올린 비율(null = 다 올렸다) · url = 썸네일 주소(그릴 수 있는 이미지일 때만 — 뺄 때 놓아 준다).
//  at = 올린 주소 — 앱이 쥔 파일(external)의 미리보기를 여기서 받는다.
interface Att { name: string; file: Picked; at: string; ref: string; abs: string; pct: number | null; ctl: AbortController | null; url: string; tile: HTMLElement; paint(): void }

// 붙이는 것 — 이 문서가 쥔 File, 또는 앱이 쥐고 있어 이름 · 크기만 아는 것(#6565 휴대폰 공유 시트 · 파일 카드로 보인다).
type Picked = File | { size: number; type?: string };

export interface ComposerAttach {
  /** 첨부 타일 줄 — 입력칸 위에 넣는다(비면 숨김). 자식 하나가 첨부 하나다. */
  chips: HTMLElement;
  /** [＋] 파일 첨부 버튼 — 줄 오른쪽 행동 묶음(.v2-launch-act)에서 [시키기] 왼쪽에 선다. */
  btn: HTMLElement;
  /** 숨은 파일 피커 — 카드 어딘가에 함께 붙여야 클릭이 동작한다. */
  fileIn: HTMLElement;
  /** 입력칸 붙여넣기를 건다 — **입력칸당 한 번만**(같은 ta 에 두 번 걸면 첨부가 두 벌씩 올라간다). */
  wirePaste(ta: HTMLTextAreaElement): void;
  /** 드롭존(zone 에 드롭, hi 에 .drop-active)을 건다 — 판을 새로 그릴 때마다 그 판에. */
  wireDrop(zone: HTMLElement, hi?: HTMLElement): void;
  /** 아직 올리는 중인 파일이 있다 — 전송을 막고 사람에게 말할 것. */
  busy(): boolean;
  /** 다 올라간 첨부의 프롬프트 꼬리('' 가능) — 지시 본문 뒤에 그대로 붙인다. */
  tail(): string;
  /** 전송 후 초기화(올리는 중이던 것은 취소). */
  clear(): void;
  /**
   * 바이트를 **밖에서** 올리는 파일 하나(#6565 휴대폰 공유 시트) — 공유받은 파일은 앱(iOS 공유 확장 · 안드로이드)이 쥐고 있어
   *  이 문서가 File 로 받을 수 없다. 이름과 올릴 주소는 여기서 정하고(붙여넣기와 같은 규칙 — 칩 이름 겹침 피하기 · 프로젝트면 그 자료함),
   *  io.start(주소) 로 올리기를 맡긴다. 진행 · 결과는 돌려받은 손잡이로 넣는다. 칩의 ✕ 는 io.cancel 을 부른다.
   *  null — 받지 않았다(너무 큼 · 보내는 중).
   */
  external(f: { name: string; size: number; type?: string }, io: { start(url: string): void; cancel(): void }): ExternalUpload | null;
}

/** 밖에서 올리는 파일의 손잡이 — 진행률(0~100) · 끝(서버 PUT 응답) · 실패(사람에게 보일 까닭). */
export interface ExternalUpload { progress(pct: number): void; done(j: any): void; fail(msg: string): void }

/** projectId() > 0 이면 그 프로젝트 공유 폴더로, 아니면 내 개인 폴더로 올린다. onChanged 는 성공 뒤(자료 칸 갱신용). */
export function composerAttach(opts: { projectId: () => number; onChanged?: () => void; dead?: () => boolean }): ComposerAttach {
  const items: Att[] = [];
  const chips = el('div', { class: 'pn-att att-tray', hidden: true });
  let input: HTMLTextAreaElement | null = null;   // 붙여넣기를 건 글칸 — 타일을 뺀 뒤 초점을 돌려줄 자리

  function drop(a: Att): void {
    const i = items.indexOf(a);
    if (i < 0) return;
    items.splice(i, 1);
    a.tile.remove();
    if (a.url) URL.revokeObjectURL(a.url);
    chips.hidden = !items.length;
  }

  function view(a: Att, opener: HTMLElement): void {
    openViewer(items.map((x) => (x.url ? { name: x.name, src: x.url } : { name: x.name, size: x.file.size, read: () => read(x) })), items.indexOf(a), opener);
  }

  /** 첨부의 내용 — 이 문서가 쥔 파일은 그대로(올리는 중에도), 앱이 쥔 것은 다 올라간 뒤 올린 자리에서 받는다. */
  async function read(a: Att): Promise<Response> {
    if (a.file instanceof Blob) return new Response(a.file);
    if (a.pct != null) throw new Error('아직 올리는 중이에요. 다 올라가면 볼 수 있어요.');
    return fetch(a.at, { headers: authHeaders() });
  }

  function fileCard(a: Att): HTMLElement {
    const ext = (/\.([^.]{1,8})$/.exec(a.name) || [])[1];
    const card: HTMLElement = el('button', { class: 'att-file', type: 'button', 'aria-label': '미리보기: ' + a.name, onclick: () => view(a, card) },
      el('span', { class: 'att-ic' }, pnIcon('doc', 'pn-i')),
      el('span', { class: 'att-tx' },
        el('span', { class: 'att-n', text: a.name }),
        el('span', { class: 'att-m', text: (ext ? ext.toUpperCase() + ' · ' : '') + fmtSize(a.file.size) })));
    return card;
  }

  function add(f: Picked, name: string): Att {
    const ring = el('span', { class: 'att-ring', role: 'progressbar', 'aria-label': name + ' 올리는 중', 'aria-valuemin': '0', 'aria-valuemax': '100' });
    const x = el('button', { class: 'att-x', type: 'button', glyph: '✕' });
    const tile = el('span', { class: 'att-tile' }, ring, x);
    const a: Att = {
      name, file: f, at: '', ref: '', abs: '', pct: 0, ctl: new AbortController(), url: f instanceof Blob && VIEWABLE.test(f.type) ? URL.createObjectURL(f) : '', tile,
      paint() {
        const busy = a.pct != null;
        const pct = String(Math.floor(a.pct || 0));
        tile.title = a.abs || name;
        ring.hidden = !busy;
        ring.style.setProperty('--p', pct);
        ring.setAttribute('aria-valuenow', pct);
        x.title = busy ? '올리기 취소' : '첨부 빼기';
        x.setAttribute('aria-label', x.title + ' — ' + name);
      },
    };
    x.onclick = () => {
      a.ctl?.abort(); drop(a);
      if (window.matchMedia('(hover: hover)').matches) input?.focus();   // 폰에선 자판이 튀어오르므로 옮기지 않는다
    };
    if (a.url) {
      const img = el('img', { class: 'att-img', alt: '', draggable: 'false' }) as HTMLImageElement;
      const open = el('button', { class: 'att-open', type: 'button', 'aria-label': '크게 보기: ' + name, onclick: () => view(a, open) }, img);
      //  못 그리는 파일(깨졌다 · 형식이 다르다)이면 파일 카드로 바꾼다 — 깨진 그림을 두지 않는다.
      img.onerror = () => {
        if (items.indexOf(a) < 0) return;
        URL.revokeObjectURL(a.url); a.url = '';
        tile.classList.remove('img'); open.replaceWith(fileCard(a));
      };
      img.src = a.url;
      tile.classList.add('img');
      tile.prepend(open);
    } else tile.prepend(fileCard(a));
    a.paint();
    items.push(a);
    chips.append(tile);
    chips.hidden = false;
    return a;
  }

  const urlFor = (nm: string): string => {
    const pid = opts.projectId();
    return pid > 0
      ? apiUrl('/api/ui/v6/projects/' + pid + '/file?path=' + encodeURIComponent(nm))
      : apiUrl('/api/ui/terminal/browse/file?root=personal&path=' + encodeURIComponent('uploads/' + nm));
  };

  let srcCount = 0;   // 이번 배치에서 자료(source)로 등록된 파일 수(#1881) — 서버 PUT 응답의 source_id 로 센다.
  async function attachFiles(files: File[]): Promise<void> {
    // 전송 중에는 첨부 단추 외에 붙여넣기와 드롭으로도 새 파일을 받지 않는다.
    if (!files.length || btn.inert) return;
    let ok = 0;
    // 먼저 전부 세운다 — 붙여넣거나 놓은 그 순간 모두 보인다. 올리기는 하나씩.
    const batch: Array<[Att, File]> = [];
    for (const f of files) {
      if (f.size > MAX_ATTACH) { toast(`${f.name || '파일'} 파일이 너무 큽니다. 한 번에 1GB까지 올릴 수 있습니다. 나눠서 올려 주세요.`, true); continue; }
      batch.push([add(f, attachName(f, items.map((a) => a.name))), f]);
    }
    for (const [a, f] of batch) {
      const nm = a.name;
      if (items.indexOf(a) < 0) continue;     // 차례를 기다리는 동안 뺐다
      try {
        // 순차 업로드(upSend 와 같은 이유) — 병렬로 쏘면 큰 파일 여럿이 회선을 나눠 서로 오래 걸린다.
        const j: any = await authUploadProgress(urlFor(nm), f, (pct: number) => { if (items.indexOf(a) >= 0) { a.pct = pct; a.paint(); } }, a.ctl?.signal);
        if (j && j.source_id) srcCount++;
        if (items.indexOf(a) < 0) continue;   // 올리는 중에 ✕(취소)로 이미 뺐다
        a.pct = null; a.ctl = null;
        a.abs = (j && j.path) || nm;
        // 좌표는 **서버가 준 것만** 쓴다(#3787). 여기서 지어내면 두 벌이 되고, 루트·격리 규칙이 바뀌면 조용히 어긋난다.
        //  서버가 안 주면(구 게이트웨이) 아래 tail 이 종전처럼 절대경로로 떨어진다 — 매니지드에선 그대로 되고
        //  로컬 노드에선 주입 훅이 «없다»고 크게 말한다(무음 오답은 어느 쪽에서도 안 난다).
        a.ref = (j && j.ref) || '';
        ok++; a.paint();
        opts.onChanged?.();                   // 프로젝트 자료 칸이 같은 화면에 있으면 바로 보이게
      } catch (e: any) {
        drop(a);
        if (!upIsAbort(e)) toast(nm + ' 파일을 올리지 못했습니다. ' + (e && e.message ? e.message : e), true);
      }
    }
    if (ok && !opts.dead?.()) {
      // 자료가 된 파일은 그 사실을 말한다(#1881) — 라이블리가 읽고 정리해 두는 대상임을 올린 순간 알린다.
      const n = srcCount; srcCount = 0;
      toast(n > 0 ? `${n}건을 자료함에 저장했습니다. 이 세션에 시키는 일에도 함께 전달됩니다.`
        : (opts.projectId() > 0 ? '자료에 올렸습니다. 이 세션에 시킬 때 함께 전달됩니다.' : '올렸습니다. 이 세션에 시킬 때 함께 전달됩니다.'));
    }
  }

  const fileIn = el('input', { type: 'file', multiple: '', hidden: true, 'aria-hidden': 'true', tabindex: '-1' }) as HTMLInputElement;
  fileIn.addEventListener('change', () => { void attachFiles(Array.from(fileIn.files || [])); fileIn.value = ''; });
  const btn = el('button', { class: 'v2-launch-att', type: 'button', title: '파일 첨부', 'aria-label': '파일 첨부', onclick: () => fileIn.click() },
    el('span', { 'aria-hidden': 'true', glyph: '＋' }));

  return {
    chips, btn, fileIn,
    wirePaste(ta) {
      input = ta;
      ta.addEventListener('paste', (e: ClipboardEvent) => {
        const dt = e.clipboardData; if (!dt) return;
        const files = Array.from(dt.items || []).filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean) as File[];
        if (!files.length) return;            // 글 붙여넣기는 평소대로 입력칸에 들어간다
        e.preventDefault();
        void attachFiles(files);
      });
    },
    wireDrop(zone, hi) {
      // 폴더를 떨어뜨리면 안의 파일들이 펼쳐져 온다(upDropZone 이 트리를 걷는다) — 타일은 파일 단위.
      upDropZone(zone, hi || zone, (list) => void attachFiles(list.map((u) => u.file as File)));
    },
    busy: () => items.some((a) => a.pct != null),
    tail() {
      const done = items.filter((a) => a.pct == null && (a.ref || a.abs));
      if (!done.length) return '';
      // 사람에겐 **이름**을, 기계에겐 **좌표**를 준다(#3787). 좌표는 `[lively:<ref>]` 한 꼴이라 파싱이 모호하지 않고,
      //  세션 쪽(project-agents-inject)이 이걸 그 노드의 절대경로로 펴서 보여 준다 — 사람이 읽는 줄은 그 결과다.
      //  ⚠ 절대경로를 싣지 않는 이유: 그건 게이트웨이 좌표라 세션이 멤버 PC 에서 돌면 존재하지 않는데, 지시문이
      //   «첨부한 자료» 라고 단언하므로 AI 가 있다고 믿고 근처의 다른 파일을 집는다(#3787 의 원래 사고).
      const line = (a: Att): string => (a.ref ? `- ${a.name}  [lively:${a.ref}]` : `- ${a.abs}`);
      return '\n\n첨부한 자료:\n' + done.map(line).join('\n');
    },
    clear() { for (const a of [...items]) { a.ctl?.abort(); drop(a); } },
    external(f, io) {
      if (btn.inert) return null;
      if (f.size > MAX_ATTACH) { toast(`${f.name || '파일'} 파일이 너무 큽니다. 한 번에 1GB까지 올릴 수 있습니다. 나눠서 올려 주세요.`, true); return null; }
      const a = add(f, attachName({ name: f.name, type: f.type || '' }, items.map((x) => x.name)));
      a.ctl?.signal.addEventListener('abort', () => io.cancel(), { once: true });
      a.at = urlFor(a.name);
      io.start(a.at);
      const live = (): boolean => items.indexOf(a) >= 0 && a.pct != null;   // ✕ 로 이미 뺐거나 끝난 것은 건드리지 않는다
      return {
        progress(pct) { if (live()) { a.pct = Math.max(0, Math.min(100, pct)); a.paint(); } },
        done(j) {
          if (!live()) return;
          a.pct = null; a.ctl = null;
          a.abs = (j && j.path) || a.name;
          a.ref = (j && j.ref) || '';   // 좌표는 서버가 준 것만(#3787 — attachFiles 와 같은 규칙)
          a.paint();
          opts.onChanged?.();
        },
        fail(msg) {
          if (!live()) return;
          drop(a);
          toast(a.name + ' 파일을 올리지 못했습니다. ' + msg, true);
        },
      };
    },
  };
}
