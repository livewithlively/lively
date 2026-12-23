/** 제목을 다듬는다. 화면과 서버가 함께 쓰는 계산의 예. */
export const cleanTitle = (v: unknown): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, 80) : "");
