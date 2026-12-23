// 증류 화면의 주소. 셸은 이 판정으로 화면 폭과 틀을 고르고, 증류 앱은 무엇을 그릴지 고른다.
/**
 * `#/context/distill/<sub2>` 가 **증류기 설정 페이지**를 가리키나(#1564).
 *  화면 키('distillers' · 옛 'ingest-policy')가 아니면 증류기 식별자로 읽는다 — 그 URL 은 맥락 관리 틀 밖의
 *  전용 페이지라 라우터도 레이아웃(전폭)을 달리 잡아야 해서, 판정을 여기 한 곳에 둔다.
 *  (증류기 key 가 하필 화면 키와 같으면 목록이 뜬다 — 실사용에서 겹칠 이름이 아니고, 겹쳐도 잃는 것은 딥링크 하나뿐.)
 */
export function isDistillerDetailPath(sub: string | null | undefined, sub2: string | null | undefined): boolean {
  if ((sub !== 'distill' && sub !== 'knowledge') || !sub2) return false;   // 'knowledge' 는 옛 주소(#1841 시절)
  return sub2 !== 'distillers' && sub2 !== 'ingest-policy';
}
