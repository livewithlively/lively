// 세션 설정을 읽는 일부 공용 모듈에는 서버에서만 쓰는 편집 함수도 있다.
// 노드 배포판은 편집 함수를 잘못 부르더라도 저장소를 받지 않는다. 그 밖의 모듈은 원래대로 검사한다.
import { join, resolve } from "node:path";

export function nodeStorage(root) {
  const server=join(root,"dist","db","data-stores.js");
  const node=join(root,"dist","node","no-store.js");
  return {
    name:"node-storage",
    setup(build) {
      build.onResolve({filter:/[/\\]db[/\\]data-stores\.js$/}, args => {
        if(resolve(args.resolveDir,args.path)===server) return {path:node};
      });
    },
  };
}
