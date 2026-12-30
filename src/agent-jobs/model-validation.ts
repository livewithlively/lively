/** 코덱스 실행기에 넘기는 모델 이름이다. 공급자 구분은 이름의 유효성을 보장하지 않는다. */
export const isCodexModelId = (model: string): boolean => /^gpt-[a-z0-9.-]{1,59}$/.test(model);
