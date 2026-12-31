// 가이드가 선 자리(#6917). 화면 파일들이 함께 읽는다.
import type { ShellHost } from '../../../../web/app-ui.js';

export interface GuideEnv {
  /** 새 셸 안인가. 아니면(클래식 화면) 새 셸에만 있는 화면으로 가는 단추를 세우지 않는다. */
  shell: boolean;
  /** 제품 안내 영상. 셸이 준다. */
  films?: ShellHost['films'];
  /** 머리줄의 [앱 속성]. 셸이 준다. */
  props?: HTMLElement;
}
export type GuideFilm = NonNullable<GuideEnv['films']>['list'][number];

/** 안내 영상 셋 가운데 하나. key 는 주소(#/film/<key>)의 이름과 같다. */
export function filmOf(env: GuideEnv, key: 'intro' | 'tour' | 'guide'): GuideFilm | null {
  const file = key === 'tour' ? 'welcome-film' : 'welcome-' + key;
  return env.films?.list.find((f) => f.src.includes(file + '.')) ?? null;
}
