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
//  진행률은 그 파일의 칩에 % 로 얹고, 올리는 중엔 ✕ 가 취소를 겸한다. 올리는 중 전송(Enter)은 호출자가
//  busy() 로 막는다 — 안 막으면 아직 안 올라간 파일이 지시에서 조용히 빠진다(큰 파일에서 실제로 나는 사고).
import { apiUrl, el, toast } from '../core.js';
import { authUploadProgress, upDropZone, upIsAbort } from '../projects/files-upload.js';
import { attachName, pnIcon } from './panes-kit.js';

// 서버 상한과 같은 값(terminal-files.ts·project-routes.ts MAX_UPLOAD = 1GB) — 서버까지 갔다 413 으로 돌아오기 전에 거른다.
const MAX_ATTACH = 1024 * 1024 * 1024;

// rel = 프로젝트(또는 개인 폴더) **상대경로** — 지시 꼬리에 적는 값(노드 무관). abs = 서버가 준 절대경로, 칩 툴팁 표시용.
// ref = 서버가 준 **노드 무관 좌표**(`personal:<멤버>/<rel>` · `project:<id>/<rel>`). 지시문에 싣는 값이다.
//  abs = 서버가 준 절대경로 — 칩 툴팁 표시용(게이트웨이 좌표라 세션이 다른 기계면 존재하지 않는다).
interface Att { name: string; ref: string; abs: string; pct: number | null; ctl: AbortController | null }

export interface ComposerAttach {
  /** 첨부 칩 줄 — 입력칸과 버튼 줄 사이에 넣는다(비면 숨김). */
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
  const chips = el('div', { class: 'pn-att', hidden: true });

  function paint(): void {
    chips.hidden = !items.length;
    chips.replaceChildren(...items.map((a) => el('span', { class: 'pn-att-c', title: a.abs || a.name },
      pnIcon('doc', 'pn-i sm'),
      el('span', { class: 'n', text: a.pct == null ? a.name : `${a.name} · ${Math.floor(a.pct)}%` }),
      el('button', { class: 'pn-att-x', type: 'button', title: a.pct == null ? '첨부 빼기' : '올리기 취소', 'aria-label': a.pct == null ? '첨부 빼기' : '올리기 취소', text: '✕',
        onclick: () => { a.ctl?.abort(); const i = items.indexOf(a); if (i >= 0) items.splice(i, 1); paint(); } }))));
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
    for (const f of files) {
      if (f.size > MAX_ATTACH) { toast(`${f.name || '파일'} — 파일이 너무 커요(상한 1GB). 나눠서 올려주세요.`, true); continue; }
      const nm = attachName(f, items.map((a) => a.name));
      const ctl = new AbortController();
      const a: Att = { name: nm, ref: '', abs: '', pct: 0, ctl };
      items.push(a); paint();
      try {
        // 순차 업로드(upSend 와 같은 이유) — 병렬로 쏘면 큰 파일 여럿이 회선을 나눠 서로 오래 걸린다.
        const j: any = await authUploadProgress(urlFor(nm), f, (pct: number) => { if (items.indexOf(a) >= 0) { a.pct = pct; paint(); } }, ctl.signal);
        if (j && j.source_id) srcCount++;
        if (items.indexOf(a) < 0) continue;   // 올리는 중에 ✕(취소)로 이미 뺐다
        a.pct = null; a.ctl = null;
        a.abs = (j && j.path) || nm;
        // 좌표는 **서버가 준 것만** 쓴다(#3787). 여기서 지어내면 두 벌이 되고, 루트·격리 규칙이 바뀌면 조용히 어긋난다.
        //  서버가 안 주면(구 게이트웨이) 아래 tail 이 종전처럼 절대경로로 떨어진다 — 매니지드에선 그대로 되고
        //  로컬 노드에선 주입 훅이 «없다»고 크게 말한다(무음 오답은 어느 쪽에서도 안 난다).
        a.ref = (j && j.ref) || '';
        ok++; paint();
        opts.onChanged?.();                   // 프로젝트 자료 칸이 같은 화면에 있으면 바로 보이게
      } catch (e: any) {
        const i = items.indexOf(a); if (i >= 0) { items.splice(i, 1); paint(); }
        if (!upIsAbort(e)) toast(nm + ' 올리기 실패 — ' + (e && e.message ? e.message : e), true);
      }
    }
    if (ok && !opts.dead?.()) {
      // 자료가 된 파일은 그 사실을 말한다(#1881) — 라이블리가 읽고 정리해 두는 대상임을 올린 순간 알린다.
      const n = srcCount; srcCount = 0;
      toast(n > 0 ? `올렸어요 — 자료함에 ${n}건 담았고, 라이블리가 읽어 둡니다. 이 세션에 시킬 때도 함께 넘어갑니다.`
        : (opts.projectId() > 0 ? '자료에 올렸어요 — 이 세션에 시킬 때 함께 넘어갑니다.' : '올렸어요 — 이 세션에 시킬 때 함께 넘어갑니다.'));
    }
  }

  const fileIn = el('input', { type: 'file', multiple: '', hidden: true, 'aria-hidden': 'true', tabindex: '-1' }) as HTMLInputElement;
  fileIn.addEventListener('change', () => { void attachFiles(Array.from(fileIn.files || [])); fileIn.value = ''; });
  const btn = el('button', { class: 'v2-launch-att', type: 'button', title: '파일 첨부', 'aria-label': '파일 첨부', onclick: () => fileIn.click() },
    el('span', { 'aria-hidden': 'true', text: '＋' }));

  return {
    chips, btn, fileIn,
    wirePaste(ta) {
      ta.addEventListener('paste', (e: ClipboardEvent) => {
        const dt = e.clipboardData; if (!dt) return;
        const files = Array.from(dt.items || []).filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean) as File[];
        if (!files.length) return;            // 글 붙여넣기는 평소대로 입력칸에 들어간다
        e.preventDefault();
        void attachFiles(files);
      });
    },
    wireDrop(zone, hi) {
      // 폴더를 떨어뜨리면 안의 파일들이 펼쳐져 온다(upDropZone 이 트리를 걷는다) — 칩은 파일 단위.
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
    clear() { for (const a of items) a.ctl?.abort(); items.length = 0; paint(); },
    external(f, io) {
      if (btn.inert) return null;
      if (f.size > MAX_ATTACH) { toast(`${f.name || '파일'} — 파일이 너무 커요(상한 1GB). 나눠서 올려주세요.`, true); return null; }
      const nm = attachName({ name: f.name, type: f.type || '' }, items.map((a) => a.name));
      const ctl = new AbortController();
      ctl.signal.addEventListener('abort', () => io.cancel(), { once: true });
      const a: Att = { name: nm, ref: '', abs: '', pct: 0, ctl };
      items.push(a); paint();
      io.start(urlFor(nm));
      const live = (): boolean => items.indexOf(a) >= 0 && a.pct != null;
      return {
        progress(pct) { if (live()) { a.pct = Math.max(0, Math.min(100, pct)); paint(); } },
        done(j) {
          if (!live()) return;   // ✕ 로 이미 뺐다
          a.pct = null; a.ctl = null;
          a.abs = (j && j.path) || nm;
          a.ref = (j && j.ref) || '';   // 좌표는 서버가 준 것만(#3787 — attachFiles 와 같은 규칙)
          paint();
          opts.onChanged?.();
        },
        fail(msg) {
          const i = items.indexOf(a); if (i < 0) return;
          items.splice(i, 1); paint();
          toast(nm + ' 올리기 실패 — ' + msg, true);
        },
      };
    },
  };
}
