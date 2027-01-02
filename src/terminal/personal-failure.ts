// 답변 실패는 확인한 원인만 안내한다. 실행기 오류나 계정 정보는 슬랙에 전달하지 않는다.
export function personalFailure(error: unknown, provider: string | null, offer: boolean) {
  const b = (error as { body?: { code?: unknown; accountIssue?: unknown } } | null)?.body;
  const code = b?.code === "account_unavailable" ? b.accountIssue ?? b.code : b?.code;
  const ai = provider === "chatgpt" ? "ChatGPT" : provider === "claude" ? "Claude" : "AI";
  const why = (() => {
    switch (code) {
      case "limit_reached": return ai + " 계정의 사용 한도에 도달했어요. 한도가 풀린 뒤 다시 시도해 주세요.";
      case "limit": return "라이블리의 실행 한도에 도달했어요. 한도가 풀린 뒤 다시 시도해 주세요.";
      case "login_required": case "no_account": case "account_unavailable":
        return ai + " 계정을 사용할 수 없어요. 라이블리의 AI 계정 설정에서 로그인과 구독 상태를 확인해 주세요.";
      case "timeout": return ai + "가 시간 안에 답변을 마치지 못했어요.";
      case "canceled": return "요청이 취소돼 결과를 만들지 않았어요.";
      case "busy": return "앞서 요청한 일이 아직 진행 중이에요. 그 일이 끝나면 다시 시도해 주세요.";
      default: return "지금은 답변을 완성하지 못했어요. 잠시 뒤 다시 시도해 주세요.";
    }
  })();
  const text = offer
    ? why + "\n제안한 지 한 시간 안에는 같은 단추를 다시 누를 수 있어요. 한 시간이 지나면 원하는 일을 글로 적어 주세요."
    : why;
  return { text, retryable:offer };
}
