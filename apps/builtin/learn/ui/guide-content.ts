// 사용 가이드의 윗층 원고(#6917): 시작하기의 걸음, 원리, 앱 한눈에 보기, 하고 싶은 일.
//  설명서(docs-content.ts)는 화면마다 전부 적은 문서이고, 이 파일은 처음 온 사람이 순서대로 넘겨 보는 짧은 글이다.
//  단계는 영상 한 편을 장면마다 한 문장으로 넘겨 본다(문장은 clip-slides.ts). 원리는 그림 한 장을 한 부분씩 짚으며 넘겨 본다(slides).
//  md 는 「글로 보기」를 펼친 사람에게만 보인다.
//  자세한 내용은 여기 다시 적지 않고 설명서의 절로 잇는다. 같은 사실을 두 곳에 적으면 한쪽이 낡는다.
//  문법은 설명서와 같다([단추] · 「이름」 · :::steps · :::callout · :::prompt · {{fig:이름}} · {{ic:이름}}).
//  ⚠ 화면의 이름과 단추 글자는 지금 제품의 것만 적는다. 화면이 바뀌면 이 파일과 설명서를 함께 고친다(scripts/guide-docs.test.mjs 가 링크를 잰다).

export interface GuideLink { label: string; href: string }
/** 짧은 영상. 파일은 public/media/guide/<name>.mp4 와 .jpg 다(scripts/guide-shots 로 다시 찍는다). */
export interface GuideClip { name: string; label: string; seconds: number }

export interface Lesson {
  id: string;
  title: string;
  /** 이 걸음을 마치면 할 수 있는 것. 한 문장. */
  goal: string;
  minutes: number;
  clip: GuideClip;
  md: string;
  /** 실제 화면을 여는 단추. */
  tryIt?: GuideLink;
  more: GuideLink[];
}
export interface Track { id: string; title: string; lead: string; lessons: string[] }

/** 원리 그림의 한 장면. on 은 그 장면에서 짚는 부분의 이름이다(scenes.ts 의 data-part). */
export interface ConceptSlide { say: string; on: string[] }

export interface Concept {
  id: string;
  title: string;
  /** 한 문장 정의. */
  one: string;
  icon: string;
  /** 그림을 넘겨 보는 장면들. 그림은 scenes.ts 에서 id 로 찾는다. */
  slides: ConceptSlide[];
  md: string;
  /** 끝 장에 세우는 안내 영상(셸의 films 가운데 주소가 이 값으로 끝나는 것). */
  film?: string;
  more: GuideLink[];
}

export interface AppCard {
  id: string;
  title: string;
  icon: string;
  group: string;
  /** 무엇을 하는 화면인가. */
  what: string;
  /** 언제 여는가. */
  when: string;
  /** 여는 주소. 없으면 [열기] 단추를 두지 않는다. */
  open?: string;
  /** 여는 길을 글로 적을 때(주소가 없는 화면). */
  door?: string;
  /** 설명서 문서와 그 안의 절. */
  doc?: string;
  sec?: string;
  /** 보이는 조건이 있을 때. */
  note?: string;
}

export interface TaskGroup { title: string; icon: string; links: GuideLink[] }

const doc = (slug: string, sec?: string): string => '#/learn/docs/' + slug + (sec ? '?h=' + sec : '');

// ════════════════════════ 시작하기 ════════════════════════
export const TRACKS: Track[] = [
  { id: 'basics', title: '처음 해 보기', lead: '브라우저에서 바로 따라 합니다. 설치는 필요 없습니다.', lessons: ['look', 'ask', 'follow', 'result'] },
  { id: 'team', title: '일을 이어 가기', lead: '일을 프로젝트로 묶고, 팀의 자료를 가져와 지식으로 정리합니다.', lessons: ['project', 'bring', 'wiki', 'find'] },
];

export const LESSONS: Lesson[] = [
  { id: 'look', title: '화면을 익힙니다', minutes: 2,
    goal: '화면의 다섯 구역이 어디에 있고 무엇을 하는지 압니다.',
    clip: { name: 'look', label: '화면의 다섯 구역', seconds: 22 },
    md: `어느 화면에서든 같은 위치에 같은 것이 있습니다. 위에서 아래로, 왼쪽에서 오른쪽으로 차례로 봅니다.

:::steps
:::step 맨 윗줄에서 찾고 앞뒤로 이동합니다
맨 윗줄에 {{ic:search}} 검색과 앞뒤로 가는 단추가 있습니다. 검색은 어느 화면에서든 ⌘K로 엽니다. Windows에서는 Alt+K입니다.
:::
:::step 레일에서 갈 곳을 고릅니다
화면 왼쪽 끝의 세로 줄이 레일입니다. 「홈」과 「가져오기」가 있고, 그 아래에 최근에 연 앱이 보입니다. [앱]을 누르면 나머지 앱이 모두 보입니다.
:::
:::step 사이드바에서 목록을 봅니다
레일 바로 옆이 사이드바입니다. 홈에서는 열어 둔 세션이 프로젝트별로 묶여 보입니다.
:::
:::step 가운데 화면에서 일합니다
고른 세션이나 앱이 가운데에 열립니다. AI가 일하는 모습이 여기에 보입니다.
:::
:::step 우측 사이드바에서 함께 봅니다
세션을 열면 오른쪽에 우측 사이드바가 함께 열립니다. 「콘솔」, 「자료」, 「프로젝트」, 「지식」 탭이 있어 세션 옆에서 파일과 기록을 봅니다.
:::
:::

:::callout
화면이 좁게 느껴지면 ⌘B로 사이드바를 접습니다. Windows에서는 Ctrl+B입니다.
:::
`,
    tryIt: { label: '홈 열기', href: '#/' },
    more: [{ label: '화면 구성 전체', href: doc('screen-map') }, { label: '폰과 좁은 화면', href: doc('screen-map', 'mobile') }, { label: '화면 단축키', href: doc('commands', 'keys') }] },

  { id: 'ask', title: '첫 지시를 보냅니다', minutes: 3,
    goal: 'AI에게 일을 시키고, 그 일을 맡은 세션이 열리는 것을 봅니다.',
    clip: { name: 'ask', label: '홈에서 지시 보내기', seconds: 30 },
    md: `:::steps
:::step 레일에서 「홈」을 누릅니다
가운데에 입력창이 있는 화면이 열립니다.
:::
:::step 입력창에 할 일을 적습니다
사람에게 부탁하듯 적습니다. 우리 팀의 지식은 라이블리가 AI에게 함께 전달하므로 배경을 길게 설명하지 않아도 됩니다.
:::
:::step [시키기]를 누릅니다
Enter를 눌러도 보내집니다. 줄을 바꾸려면 Shift+Enter를 누릅니다.
:::
:::step 창이 나오면 [중앙 컴퓨터로 시작]을 누릅니다
연결한 내 컴퓨터 없이 브라우저로 보내면 「이 세션은 중앙 컴퓨터에서 열려요」 창이 나옵니다. 단추를 누르면 지시가 보내지고 세션 화면으로 바뀝니다.
:::
:::

처음에는 이런 지시가 좋습니다.

:::prompt
지난주 회의록에서 결정된 것만 골라 표로 정리해 줘.
:::
:::prompt
방금 올린 파일 세 개를 읽고 공통으로 나오는 요청을 정리해 줘.
:::

:::callout
「프로젝트」 칸을 비워 두면 새 프로젝트가 자동으로 만들어지고 세션이 그 프로젝트에 연결됩니다. AI 계정을 아직 연결하지 않았다면 레일의 「가져오기」에서 「AI」 칸의 [로그인]을 먼저 누릅니다.
:::
`,
    tryIt: { label: '홈에서 해 보기', href: '#/' },
    more: [{ label: '지시를 보낼 때 고르는 것', href: doc('new-work') }, { label: 'AI 계정 연결', href: doc('ai-account', 'login') }, { label: '중앙 컴퓨터와 내 컴퓨터', href: '#/learn/how/where' }] },

  { id: 'follow', title: '진행을 보고 답합니다', minutes: 3,
    goal: '세션이 지금 무엇을 하는지 읽고, AI가 물으면 답합니다.',
    clip: { name: 'follow', label: '세션 상태와 확인 요청', seconds: 22 },
    md: `지시를 보내면 세션 화면으로 바뀝니다. 사이드바의 세션 줄에는 상태가 표시됩니다.

{{fig:dots}}

:::steps
:::step 주황 점이 보이면 세션을 엽니다
AI가 승인이나 선택을 기다리고 있습니다. 화면에 나온 질문의 선택지에서 고르면 AI가 일을 계속합니다. 값을 적거나 파일을 올려 달라는 요청은 우측 사이드바의 「요청」 탭에 나옵니다.
:::
:::step 이어서 시킬 일을 적습니다
같은 세션 안에서는 앞에서 나눈 내용을 AI가 알고 있습니다. AI가 일하는 중에 보내도 됩니다.
:::
:::step 멈추려면 Esc를 누릅니다
AI가 하던 일을 바로 멈춥니다.
:::
:::

:::callout
화면을 닫아도 세션은 계속 실행됩니다. 세션은 중앙 컴퓨터나 연결한 내 컴퓨터에서 실행되기 때문입니다.
:::
`,
    tryIt: { label: '세션 목록 열기', href: '#/app/terminal' },
    more: [{ label: '확인 요청에 답하기', href: doc('sessions', 'approve') }, { label: 'AI가 덜 묻게 하기', href: doc('new-work', 'defaults') }, { label: '상태 읽기', href: doc('session-list', 'states') }, { label: '알림이 오는 곳', href: doc('inbox') }] },

  { id: 'result', title: '결과를 찾습니다', minutes: 2,
    goal: '세션이 만든 파일과 기록이 어디에 남는지 압니다.',
    clip: { name: 'result', label: '결과가 남는 세 곳', seconds: 21 },
    md: `세션이 한 일은 세 곳에 남습니다. 앞의 둘은 세션 화면의 우측 사이드바에 있습니다.

| 결과 | 보는 곳 |
|---|---|
| 프로젝트의 파일 | 우측 사이드바의 「자료」 탭 |
| 세션이 맡은 태스크와 상태 | 우측 사이드바의 「프로젝트」 탭 |
| 세션이 쓰고 고친 지식 | 우측 사이드바의 「지식」 탭과 「컴퍼니 브레인」의 「지식」 |

:::steps
:::step 「자료」 탭을 엽니다
이 프로젝트의 세션들이 함께 쓰는 파일이 목록으로 보입니다. 파일을 두 번 누르면 바로 내용이 열립니다.
:::
:::step 「프로젝트」 탭에서 태스크를 봅니다
「이 세션의 태스크」에 이 세션이 지금 하는 일과 끝낸 일이 보입니다.
:::
:::step 「지식」 탭에서 문서를 봅니다
세션이 쓰거나 고친 지식 문서가 목록으로 보입니다. 이 문서는 다음 세션이 일할 때 다시 쓰입니다.
:::
:::
`,
    tryIt: { label: '지식 열기', href: '#/app/knowledge' },
    more: [{ label: '우측 사이드바', href: doc('side-panel') }, { label: '세션과 태스크', href: doc('session-task', 'pane') }, { label: '지식', href: doc('wiki') }] },

  { id: 'project', title: '프로젝트로 일을 묶습니다', minutes: 3,
    goal: '하나의 일에 필요한 세션과 기록을 프로젝트 한 곳에서 봅니다.',
    clip: { name: 'project', label: '프로젝트와 태스크', seconds: 19 },
    md: `프로젝트는 하려는 일 하나와 그 기록입니다. 본문, 태스크, 세션, 연결된 지식, 파일이 프로젝트에 모입니다. 홈에서 지시만 보내도 프로젝트가 자동으로 생기고 「초안」으로 표시됩니다.

:::steps
:::step 같은 프로젝트에서 새 세션을 엽니다
세션 화면 맨 위의 프로젝트 이름 줄에서 [새 세션]을 누릅니다. 새 세션은 그 프로젝트의 본문을 읽고 시작하고, 프로젝트의 파일을 함께 씁니다.
:::
:::step 프로젝트 전체 화면을 엽니다
세션 화면에서 프로젝트 이름을 누릅니다. 본문, 태스크, 세션, 연결된 지식이 한 화면에 보이고, 「내 차례」 칸에 내 답을 기다리는 세션이 모입니다.
:::
:::step 함께 볼 사람을 정합니다
새 프로젝트는 만든 사람만 봅니다. 프로젝트 전체 화면 오른쪽 위의 [공유]에서 사람을 초대하거나 [전체 공개로 바꾸기]를 누릅니다.
:::
:::

:::callout
세션 하나에는 일 하나를 시키는 것을 권합니다. 세션이 길어지면 AI가 앞에서 나눈 내용을 빠뜨리기 쉽습니다. 큰 일은 태스크로 나누고 태스크마다 세션을 엽니다.
:::
`,
    tryIt: { label: '프로젝트 열기', href: '#/app/projects2' },
    more: [{ label: '프로젝트', href: doc('projects') }, { label: '세션과 태스크', href: doc('session-task') }, { label: '누가 보는지 정하기', href: doc('projects', 'access') }, { label: '목록과 보드로 보기', href: doc('project-board') }] },

  { id: 'bring', title: '쓰던 앱과 파일을 가져옵니다', minutes: 3,
    goal: '팀이 이미 쓰는 앱의 대화와 문서를 라이블리가 읽게 합니다.',
    clip: { name: 'bring', label: '가져오기 화면', seconds: 20 },
    md: `AI가 우리 팀의 일을 알려면 팀의 자료가 라이블리에 있어야 합니다. 「가져오기」 화면 한 곳에서 합니다.

:::steps
:::step 레일에서 「가져오기」를 누릅니다
홈 바로 아래에 있습니다. 화면은 위에서부터 「AI」, 「파일」, 「쓰던 앱」 순서입니다.
:::
:::step 「AI」에서 쓰던 AI 계정에 로그인합니다
앱을 가져오는 일도 AI가 하므로 AI 계정을 먼저 연결합니다.
:::
:::step 「파일」에 파일을 끌어다 놓습니다
[파일 고르기]나 [폴더째 올리기]를 눌러도 됩니다.
:::
:::step 「쓰던 앱」에서 앱을 고릅니다
슬랙, 노션, 구글 드라이브 같은 앱을 골라 연결합니다. 로그인은 직접 하고 나머지는 AI가 진행합니다.
:::
:::

가져온 원문은 「자료」에 그대로 남고, 라이블리가 그 안에서 사실과 결정을 골라 「지식」으로 만듭니다.
`,
    tryIt: { label: '가져오기 열기', href: '#/connect' },
    more: [{ label: '가져오기', href: doc('connect') }, { label: '연결할 수 있는 앱', href: doc('connect', 'apps') }, { label: '자료를 올립니다', href: doc('sources', 'upload') }, { label: '자료가 지식이 되는 과정', href: '#/learn/how/context' }] },

  { id: 'wiki', title: '지식을 찾고 고칩니다', minutes: 3,
    goal: 'AI가 읽는 지식이 어디에 있는지 알고, 틀린 내용을 고칩니다.',
    clip: { name: 'wiki', label: '지식 문서 보기', seconds: 27 },
    md: `지식은 컴퍼니 브레인에 저장된 문서 한 건입니다. 오래 두고 쓸 사실, 결정, 절차가 적혀 있고, AI는 일할 때 이 문서를 찾아 읽습니다.

:::steps
:::step 「컴퍼니 브레인」에서 「지식」을 엽니다
레일의 [앱]을 누르고 「컴퍼니 브레인」을 고른 뒤 「지식」을 누릅니다. 사이드바에 「전체 문서」, 「인덱스」, 분류 목록이 보입니다. 분류를 누르면 그 주제의 문서만 보입니다.
:::
:::step 문서를 열어 읽습니다
문서 줄을 한 번 누르면 오른쪽에 미리 보기가 열리고, 두 번 누르면 문서 화면이 열립니다.
:::
:::step 틀린 내용은 고칩니다
미리 보기의 [편집]으로 직접 고치거나, 세션에서 AI에게 고쳐 달라고 시킵니다. 고친 내용은 다음 세션부터 쓰입니다.
:::
:::

:::callout
모든 세션이 꼭 알아야 하는 문서는 문서 화면의 [핀]을 누릅니다. 고정한 문서의 제목은 세션이 시작할 때마다 AI에게 전달됩니다.
:::
`,
    tryIt: { label: '지식 열기', href: '#/app/knowledge' },
    more: [{ label: '지식', href: doc('wiki') }, { label: '분류', href: doc('taxonomy') }, { label: '자료와 지식의 차이', href: doc('sources', 'vs') }] },

  { id: 'find', title: '무엇이든 찾습니다', minutes: 1,
    goal: '세션, 프로젝트, 지식, 화면을 한 칸에서 찾습니다.',
    clip: { name: 'find', label: '검색', seconds: 17 },
    md: `:::steps
:::step 검색을 엽니다
맨 윗줄의 {{ic:search}} 검색을 누릅니다. 단축키는 Mac에서 ⌘K, Windows에서 Alt+K입니다.
:::
:::step 찾는 말을 적습니다
세션, 프로젝트, 지식, 화면이 종류별로 묶여 나옵니다. 세션은 이름으로도 찾고, 그 안에서 주고받은 글로도 찾습니다.
:::
:::step 결과를 고릅니다
위아래 화살표로 옮기고 Enter로 엽니다. 종류를 좁히려면 칸 아래의 탭을 누릅니다.
:::
:::

:::callout
수집한 원문과 올린 파일은 「자료」 탭을 눌렀을 때만 찾습니다.
:::
`,
    more: [{ label: '검색', href: doc('search') }, { label: '찾는 범위', href: doc('search', 'scope') }, { label: '예전 대화 찾기', href: doc('session-list', 'history') }] },
];

// ════════════════════════ 원리 ════════════════════════
export const CONCEPTS: Concept[] = [
  { id: 'context', title: '자료가 지식이 되어 AI에게 전달되는 과정', icon: 'ctx', film: 'guide',
    one: '라이블리는 팀의 자료를 모아 지식으로 정리하고, AI가 일할 때 그 지식을 함께 전달합니다.',
    slides: [
      { say: 'AI는 우리 팀의 제품과 지난주의 결정을 모릅니다. 그대로 시키면 매번 배경을 설명해야 합니다.', on: ['sess'] },
      { say: '라이블리는 팀이 쓰는 앱의 대화와 문서, 올린 파일을 자료로 가져옵니다.', on: ['src'] },
      { say: '자료에서 사실과 결정을 골라 지식으로 정리합니다.', on: ['a1', 'wiki'] },
      { say: 'AI는 일할 때 이 지식을 찾아 읽습니다.', on: ['wiki', 'a2', 'sess', 'reads'] },
      { say: '세션이 일하면서 정한 것은 다시 지식으로 남습니다. 다음 세션이 이어서 읽습니다.', on: ['sess', 'reads', 'back', 'wiki'] },
    ],
    md: `## 왜 필요한가요 {#why}

AI 모델은 일반 지식은 알지만 우리 팀의 제품, 지난주의 결정, 지금 진행 중인 일은 모릅니다. 라이블리는 이런 정보를 「맥락」이라고 부릅니다.

맥락이 없으면 일을 시킬 때마다 배경을 처음부터 설명해야 합니다. 사람마다 설명이 다르면 AI의 답도 달라집니다. 라이블리는 맥락을 한 곳에 모아 두고 누가 시키든 같은 맥락을 AI에게 전달합니다.

## 네 단계로 진행됩니다 {#steps}

- **수집**: 연결한 외부 앱의 대화와 문서, 직접 올린 파일을 「자료」로 가져옵니다. 원문은 그대로 둡니다.
- **증류**: 자료에서 사실과 결정을 골라 「지식」으로 만들고, 분류에 맞춰 저장합니다.
- **전달**: 세션이 시작될 때 워크스페이스의 규칙과 그 프로젝트의 본문을 AI에게 전달합니다. 고정한 지식의 제목도 함께 전달하고, AI는 일하는 중에 필요한 문서를 직접 검색해 읽습니다.
- **다시 저장**: 세션이 일하면서 내린 결정과 만든 문서를 지식과 프로젝트 기록으로 남깁니다. 다음 세션은 이 기록을 읽고 시작합니다.

## 사람이 하는 일 {#you}

사람은 AI에게 지시를 보냅니다. 자료를 모으고 지식으로 정리하는 일은 라이블리가 자동으로 합니다.

처음에 한 번 해 둘 일은 「가져오기」에서 팀이 쓰는 앱을 연결하는 것입니다. 지식을 나누는 분류는 「컴퍼니 브레인」의 「분류」에서 보고 고칩니다.

## 화면에서 확인합니다 {#see}

| 보고 싶은 것 | 여는 화면 |
|---|---|
| 가져온 원문 | 「컴퍼니 브레인」의 「자료」 |
| 만들어진 지식 | 「컴퍼니 브레인」의 「지식」 |
| 수집과 증류가 지금 실행 중인지 | 「컴퍼니 브레인」의 「수집 · 증류」 |
`,
    more: [{ label: '수집 · 증류', href: doc('context') }, { label: '자료', href: doc('sources') }, { label: '분류', href: doc('taxonomy') }] },

  { id: 'units', title: '세션, 프로젝트, 태스크', icon: 'proj',
    one: '세션은 AI와 일하는 대화창 하나이고, 프로젝트는 하려는 일 하나와 그 기록입니다.',
    slides: [
      { say: '세션은 AI와 일하는 대화창 하나입니다.', on: ['s1'] },
      { say: '프로젝트는 하려는 일 하나와 그 기록입니다. 본문과 태스크, 세션이 여기에 모입니다.', on: ['phead', 'body', 'tasks'] },
      { say: '태스크는 프로젝트를 나눈 작은 일입니다. 세션 하나가 태스크 하나를 맡습니다.', on: ['tasks', 'links', 's1', 's2', 's3'] },
      { say: '새 세션은 프로젝트의 본문을 읽고 시작합니다. 앞에서 정한 것을 다시 설명하지 않아도 됩니다.', on: ['body', 's3'] },
    ],
    md: `## 세션 {#session}

세션은 AI와 일하는 대화창 하나입니다. 지시를 보내면 세션이 열리고, 그 세션 안에서 이어서 지시합니다. 세션 이름은 처음 보낸 지시로 자동으로 정해지고, 직접 바꿀 수 있습니다.

## 프로젝트와 태스크 {#project}

프로젝트는 하려는 일 하나와 그 기록입니다. 본문, 태스크, 세션, 연결된 지식, 파일이 프로젝트에 모입니다.

태스크는 프로젝트를 나눈 작은 일입니다. 세션 하나가 태스크 하나를 맡습니다. 프로젝트에서 세션을 열면 그 세션이 맡을 태스크가 자동으로 만들어지고, 담당자는 세션을 연 사람이 됩니다.

## 왜 나누나요 {#why}

세션 하나에 여러 일을 길게 시키면 AI가 앞에서 나눈 내용을 빠뜨리기 쉽습니다. 일을 태스크로 나누고 태스크마다 세션을 열면, 세션은 짧게 끝나고 기록은 프로젝트에 남습니다.

새 세션은 같은 프로젝트의 본문을 읽고 시작하고, 프로젝트의 파일을 함께 씁니다. 앞 세션에서 정한 것을 다시 설명하지 않아도 됩니다.
`,
    more: [{ label: '세션과 태스크', href: doc('session-task') }, { label: '프로젝트', href: doc('projects') }, { label: '태스크', href: doc('tasks') }] },

  { id: 'where', title: 'AI가 일하는 컴퓨터', icon: 'layers',
    one: '세션은 중앙 컴퓨터나 연결한 내 컴퓨터에서 실행됩니다.',
    slides: [
      { say: '세션은 고른 컴퓨터에서 실행되고, 내 화면은 그 진행 상황을 보여 줍니다.', on: ['screen', 'wire', 'central', 'mine'] },
      { say: '그래서 브라우저를 닫아도 세션은 멈추지 않습니다.', on: ['central', 'mine'] },
      { say: '중앙 컴퓨터는 라이블리가 운영합니다. 설치 없이 브라우저만 있으면 씁니다.', on: ['screen', 'wire', 'central'] },
      { say: '내 컴퓨터는 데스크톱 앱을 설치해 연결한 내 PC입니다. 내 PC의 파일과 프로그램을 AI가 씁니다.', on: ['screen', 'wire', 'mine'] },
      { say: '내 컴퓨터가 꺼지면, AI가 일하던 세션은 1분에서 2분 뒤에 중앙 컴퓨터가 이어서 실행합니다.', on: ['mine', 'move', 'central'] },
    ],
    md: `## 화면을 닫아도 계속됩니다 {#keeps}

세션은 고른 컴퓨터에서 실행되고, 내 화면은 그 진행 상황을 보여 줍니다. 그래서 브라우저를 닫아도 세션은 멈추지 않습니다. 다시 열면 그동안 진행된 내용이 보입니다.

## 두 가지 컴퓨터 {#two}

| 컴퓨터 | 설명 |
|---|---|
| 중앙 컴퓨터 | 라이블리가 운영합니다. 설치 없이 브라우저만 있으면 씁니다. 라이블리 클라우드에서는 1시간에 컴퓨팅 크레딧 1을 씁니다. |
| 내 컴퓨터 | 데스크톱 앱을 설치해 연결한 내 PC입니다. 내 PC의 파일과 프로그램을 AI가 씁니다. 컴퓨팅 크레딧을 쓰지 않습니다. |

세션이 실행되는 컴퓨터는 홈 입력창의 컴퓨터 칸에서 고릅니다. 「자동」으로 두면 켜져 있는 내 컴퓨터를 먼저 쓰고, 없으면 중앙 컴퓨터에서 엽니다.

## 내 컴퓨터가 꺼지면 {#off}

연결한 PC가 꺼지거나 잠들면 그 PC의 세션은 「오프라인」으로 표시됩니다. AI가 일하던 중이었으면 1분에서 2분 뒤에 중앙 컴퓨터가 이어서 실행합니다. AI가 일하지 않던 세션은 PC가 다시 연결되면 그대로 이어서 씁니다.

## 어디서든 같은 세션을 봅니다 {#same}

브라우저, 데스크톱 앱, 폰 어디에서 열어도 같은 세션이 보입니다.
`,
    more: [{ label: '내 컴퓨터 연결', href: doc('nodes') }, { label: '컴퓨터가 꺼지거나 끊기면', href: doc('nodes', 'offline') }, { label: '실행 조건', href: doc('new-work', 'run') }] },

  { id: 'who', title: '누가 무엇을 보나', icon: 'people',
    one: '세션과 새 프로젝트는 만든 사람에게만 보이고, 초대하거나 공개해야 다른 사람이 봅니다.',
    slides: [
      { say: '세션은 만든 사람과 초대받은 사람만 봅니다.', on: ['r1'] },
      { say: '새 프로젝트는 만든 사람만 봅니다. 초대하거나 전체 공개로 바꾸면 함께 봅니다.', on: ['r2'] },
      { say: '지식과 자료는 워크스페이스 구성원이 함께 씁니다. 누가 볼지는 관리자가 정합니다.', on: ['r3'] },
    ],
    md: `## 세션 {#session}

세션은 만든 사람과 초대받은 사람만 봅니다. 프로젝트를 볼 수 있어도 그 안의 세션이 모두 보이는 것은 아닙니다.

## 프로젝트 {#project}

새 프로젝트는 만든 사람만 봅니다. 「공유」 창에서 초대한 사람이 함께 보고, 만든 사람이 [전체 공개로 바꾸기]를 누르면 워크스페이스 구성원 모두가 봅니다.

## 지식과 자료 {#knowledge}

지식, 프로젝트, 자료는 워크스페이스 단위로 저장되고 구성원이 같은 저장소를 씁니다. 「자료 가져오기」로 모은 앱의 자료는 구성원이 함께 보고, 「내 계정으로 직접 사용」으로 AI가 읽는 것은 나만 봅니다. 지식과 자료를 누가 볼지는 관리자가 「수집 · 증류」의 「공개범위」에서 정합니다.

## 워크스페이스 {#workspace}

워크스페이스는 한 팀이 함께 쓰는 라이블리 공간입니다. 지식, 프로젝트, 자료, 구성원, 연결한 외부 앱이 워크스페이스마다 따로 있습니다. 한 사람이 여러 워크스페이스에 속할 수 있고, 레일 맨 위의 워크스페이스 단추를 눌러 바꿉니다.
`,
    more: [{ label: '누가 보는지 정하기', href: doc('projects', 'access') }, { label: '다른 사람과 함께 보기', href: doc('sessions', 'share') }, { label: '자료 가져오기와 직접 사용', href: doc('connect', 'two') }, { label: '역할', href: doc('workspace', 'roles') }] },

  { id: 'ai', title: 'AI는 세션마다 고릅니다', icon: 'spark',
    one: '맥락은 라이블리에 저장되므로, AI를 바꿔도 같은 맥락을 전달받습니다.',
    slides: [
      { say: '세션을 열 때 어떤 AI로 실행할지 고릅니다.', on: ['ais', 'sess'] },
      { say: '지식, 프로젝트, 자료는 라이블리에 저장됩니다. AI를 바꿔도 같은 맥락을 받고 시작합니다.', on: ['sess', 'base'] },
      { say: 'AI를 쓰려면 그 AI의 계정이 필요합니다. 「가져오기」의 「AI」 칸에서 로그인합니다.', on: ['ais', 'acct'] },
    ],
    md: `## 고를 수 있는 AI {#list}

세션을 열 때 어떤 AI로 실행할지 고릅니다. 고를 수 있는 AI는 Claude Code(Anthropic), Codex(OpenAI), Antigravity(Google), Cursor, Grok Build(xAI), OpenCode입니다.

## AI를 바꿔도 이어집니다 {#same}

지식, 프로젝트, 자료는 라이블리에 저장됩니다. 그래서 오늘은 한 AI로, 내일은 다른 AI로 일해도 같은 맥락을 받고 시작합니다.

## 계정이 필요합니다 {#account}

AI를 쓰려면 그 AI의 계정이 필요합니다. 레일의 「가져오기」에서 「AI」 칸의 [로그인]으로 연결합니다. 연결한 계정은 내 프로필 창의 「AI 계정」에서 봅니다.
`,
    more: [{ label: 'AI 계정', href: doc('ai-account') }, { label: 'AI, 모델, 추론 바꾸기', href: doc('sessions', 'switch') }] },
];

// ════════════════════════ 앱 한눈에 보기 ════════════════════════
// 사용 가이드 첫 화면은 현재 제품을 보여 준다. 예전 안내 주소와 검색 결과는 각 기능 설명으로 연결한다.
export const APP_GROUPS = ['필수 앱', '기본 앱', '선택 앱', '에이전트의 기능', '컴퍼니 브레인의 기능', '프로젝트의 기능', '웹 브라우저의 기능', '화면과 설정'];

export const PRODUCT_CARDS: AppCard[] = [
  { id: 'knowledge', title: '컴퍼니 브레인', icon: 'wiki', group: '필수 앱', open: '#/app/knowledge', doc: 'wiki',
    what: '지식과 원문 자료를 분류하고 수집과 증류를 관리합니다.', when: '지식을 찾거나 대화에 어떤 지식을 불러왔는지 확인할 때 엽니다.' },
  { id: 'agents', title: '에이전트', icon: 'agent', group: '필수 앱', open: '#/agents', doc: 'apps', sec: 'agents',
    what: '담당을 정하고 업무와 호출 규칙을 관리합니다.', when: '에이전트에게 일을 맡기거나 대화와 실행 이력을 확인할 때 엽니다.' },
  { id: 'projects2', title: '프로젝트', icon: 'proj', group: '필수 앱', open: '#/app/projects2', doc: 'project-board',
    what: '프로젝트와 태스크를 여러 보기로 확인하고 주기별로 계획합니다.', when: '일의 진행 상황과 담당을 볼 때 엽니다.' },
  { id: 'connect', title: '가져오기', icon: 'import', group: '기본 앱', open: '#/connect', doc: 'connect',
    what: '쓰던 AI 계정이나 외부 앱을 연결하고 파일을 가져옵니다.', when: '팀의 자료를 처음 가져오거나 새 앱을 연결할 때 엽니다.' },
  { id: 'dashboard', title: '대시보드', icon: 'home', group: '기본 앱', open: '#/app/dashboard', doc: 'apps', sec: 'dashboard',
    what: '내 프로젝트, 알림, 세션과 팀 작업 로그를 한 화면에 모아 봅니다.', when: '오늘 볼 것을 한 화면에서 훑을 때 엽니다.' },
  { id: 'browser', title: '웹 브라우저', icon: 'web', group: '기본 앱', open: '#/open/browser', doc: 'apps', sec: 'browser',
    what: '웹 페이지를 엽니다. 사이트의 아이디와 비밀번호는 「암호 관리」에 저장합니다.', when: '작업하던 곳에서 웹 페이지를 볼 때 엽니다.' },
  { id: 'builder', title: '앱빌더', icon: 'builder', group: '선택 앱', open: '#/builder', doc: 'apps', sec: 'builder',
    what: '워크스페이스에서 쓸 앱을 AI와 대화하며 만들고 고칩니다.', when: '팀에 맞는 화면이나 도구가 필요할 때 엽니다.', note: '관리자가 앱빌더를 켜면 쓸 수 있습니다.' },
];

export const APP_CARDS: AppCard[] = [
  ...PRODUCT_CARDS,
  { id: 'learn', title: '사용 가이드', icon: 'info', group: '화면과 설정', door: '내 프로필 사진을 누르고 「사용 가이드」를 엽니다.', open: '#/learn', doc: 'settings',
    what: '라이블리 사용법을 순서대로 따라 하거나 설명서를 찾습니다.', when: '처음 쓰는 기능의 사용법을 볼 때 엽니다.' },
  { id: 'home', title: '홈', icon: 'home', group: '화면과 설정', open: '#/', doc: 'new-work',
    what: '새 작업을 시키는 입력창과 열어 둔 세션 목록이 있습니다.', when: 'AI에게 새 일을 시킬 때 엽니다.' },
  { id: 'terminal', title: '세션 목록', icon: 'chat', group: '에이전트의 기능', open: '#/app/terminal', doc: 'session-list',
    what: '지금까지 만든 세션 전체를 묶고, 정렬하고, 찾습니다.', when: '세션이 많아져 한눈에 보고 싶을 때 엽니다.' },
  { id: 'agile', title: '계획', icon: 'agile', group: '프로젝트의 기능', open: '#/agile', doc: 'project-board', sec: 'agile',
    what: '이번 주기에 끝내기로 한 일, 날마다의 스크럼, 주기 끝의 회고를 적습니다.', when: '주기 단위로 계획하고 돌아볼 때 엽니다.', note: '관리자가 끈 워크스페이스에서는 보이지 않습니다.' },
  { id: 'sources', title: '자료', icon: 'src', group: '컴퍼니 브레인의 기능', open: '#/sources', doc: 'sources',
    what: '가져온 원문을 출처별로 봅니다. 대화, 파일, 이슈, 직접 적은 글이 있습니다.', when: '원문을 확인하거나 파일을 찾을 때 엽니다.' },
  { id: 'context', title: '수집 · 증류', icon: 'ctx', group: '컴퍼니 브레인의 기능', open: '#/app/context', doc: 'context',
    what: '자료가 모이고 지식으로 정리되는 과정을 실시간으로 보고 설정합니다.', when: '자료가 잘 수집되는지, 지식이 만들어지는지 확인할 때 엽니다.' },
  { id: 'sessions', title: '세션 이력', icon: 'sess', group: '에이전트의 기능', open: '#/app/sessions', doc: 'session-list', sec: 'history',
    what: '지난 대화에서 글을 찾고, 한 일의 기록을 봅니다.', when: '예전에 시킨 일이나 주고받은 글을 찾을 때 엽니다.' },
  { id: 'archive', title: '지난 세션', icon: 'archive', group: '에이전트의 기능', open: '#/archive', doc: 'cleanup', sec: 'past',
    what: '멈춘 세션과 목록에서 숨긴 세션이 있습니다. 그대로 이어서 열 수 있습니다.', when: '숨긴 세션을 다시 열 때 엽니다.' },
  { id: 'trash', title: '휴지통', icon: 'trash', group: '화면과 설정', open: '#/trash', doc: 'cleanup', sec: 'trash',
    what: '지운 세션, 프로젝트, 자료, 지식을 되돌리거나 완전히 지웁니다. 지운 분류도 되돌립니다.', when: '지운 것을 되돌릴 때 엽니다.' },
  { id: 'automation', title: '자동화', icon: 'clock', group: '에이전트의 기능', open: '#/automation', doc: 'apps', sec: 'automation',
    what: '정해진 시각이나 간격에 맞춰 실행되는 예약을 만듭니다.', when: '같은 일을 주기적으로 시키고 싶을 때 엽니다.' },
  { id: 'previews', title: '미리보기', icon: 'preview', group: '화면과 설정', door: '앱 찾기에서 [미리보기]를 엽니다.', doc: 'apps', sec: 'preview',
    what: '아직 반영하지 않은 화면을 시험용으로 띄워 봅니다.', when: '고친 화면을 반영하기 전에 확인할 때 엽니다.', note: '직접 설치한 워크스페이스와 라이블리 내부 워크스페이스에서 미리보기를 켜고 코드 권한이나 관리자 권한이 있어야 쓸 수 있습니다.' },
  { id: 'passwords', title: '암호 관리', icon: 'lock', group: '웹 브라우저의 기능', open: '#/passwords', doc: 'apps', sec: 'passwords',
    what: '사이트 로그인 정보를 저장해 두고, AI가 값을 보지 않고 입력하게 합니다.', when: 'AI에게 로그인이 필요한 사이트 일을 시킬 때 엽니다.', note: '관리자가 끈 워크스페이스에서는 보이지 않습니다.' },
  { id: 'system', title: '설정', icon: 'sys', group: '화면과 설정', door: '레일 맨 아래의 내 프로필 사진을 누르고, 열린 창 아래쪽의 [고급 설정]을 누릅니다.', doc: 'settings',
    what: '내 프로필, 워크스페이스, 구성원, AI 계정을 설정합니다.', when: '사람을 초대하거나 권한을 바꿀 때 엽니다.' },
];

// ════════════════════════ 하고 싶은 일로 찾기 ════════════════════════
export const TASK_GROUPS: TaskGroup[] = [
  { title: 'AI에게 일 시키기', icon: 'chat', links: [
    { label: '파일을 첨부해서 시키고 싶어요', href: doc('new-work', 'write') },
    { label: 'AI나 모델을 바꾸고 싶어요', href: doc('sessions', 'switch') },
    { label: '하던 세션을 이어서 하고 싶어요', href: doc('sessions', 'resume') },
    { label: '세션을 다른 사람과 함께 보고 싶어요', href: doc('sessions', 'share') },
  ] },
  { title: '프로젝트와 태스크', icon: 'proj', links: [
    { label: '프로젝트를 새로 만들고 싶어요', href: doc('projects', 'create') },
    { label: '프로젝트에 사람을 초대하고 싶어요', href: doc('projects', 'access') },
    { label: '태스크를 만들고 세션에 맡기고 싶어요', href: doc('tasks', 'session') },
    { label: '큰 일을 나눠서 시키고 싶어요', href: doc('session-task', 'split') },
  ] },
  { title: '자료와 지식', icon: 'wiki', links: [
    { label: '슬랙이나 노션을 연결하고 싶어요', href: doc('connect', 'do') },
    { label: '파일을 올리고 싶어요', href: doc('sources', 'upload') },
    { label: '지식 문서를 직접 쓰고 싶어요', href: doc('wiki', 'write') },
    { label: '분류를 만들거나 고치고 싶어요', href: doc('taxonomy', 'create') },
  ] },
  { title: '내 환경', icon: 'sys', links: [
    { label: '내 PC에서 AI를 실행하고 싶어요', href: doc('nodes') },
    { label: 'AI 계정을 연결하고 싶어요', href: doc('ai-account', 'login') },
    { label: '팀원을 초대하고 싶어요', href: doc('workspace', 'invite') },
    { label: '어두운 화면으로 바꾸고 싶어요', href: doc('screen-map', 'theme') },
  ] },
  { title: '정리하기', icon: 'archive', links: [
    { label: '끝난 세션을 목록에서 숨기고 싶어요', href: doc('session-list', 'dismiss') },
    { label: '지운 것을 되돌리고 싶어요', href: doc('cleanup', 'trash') },
    { label: '예전에 나눈 대화를 찾고 싶어요', href: doc('session-list', 'history') },
  ] },
  { title: '문제가 생겼을 때', icon: 'info', links: [
    { label: '세션에서 로그인 오류가 나요', href: doc('ai-account', 'error') },
    { label: '내 컴퓨터가 오프라인으로 보여요', href: doc('nodes', 'offline') },
    { label: '자주 묻는 질문', href: doc('faq') },
    { label: '용어', href: doc('glossary') },
  ] },
];

export const lessonOf = (id: string): Lesson | null => LESSONS.find((l) => l.id === id) || null;
export const conceptOf = (id: string): Concept | null => CONCEPTS.find((c) => c.id === id) || null;
export const trackOf = (lessonId: string): Track | null => TRACKS.find((t) => t.lessons.includes(lessonId)) || null;
/** 걸음을 두 묶음의 순서대로 늘어놓은 것. 이전과 다음이 이 순서를 따른다. */
export const lessonOrder = (): string[] => TRACKS.flatMap((t) => t.lessons);
