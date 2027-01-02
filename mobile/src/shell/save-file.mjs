// 대용량 자료를 통째로 문자열로 만들면 웹뷰와 앱 양쪽에 복사본이 생긴다.
// 384 KiB씩 읽어서 이전 조각의 쓰기가 끝난 뒤 다음 조각을 보낸다.
const CHUNK = 384 * 1024;

function readChunk(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("내려받은 파일을 읽을 수 없습니다."));
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.readAsDataURL(blob);
  });
}

export async function saveDocument(plugin, file) {
  const { id, cancelled } = await plugin.choose({ name: file.name, type: file.type });
  if (cancelled) return false;
  if (!id) throw new Error("저장할 위치를 확인하지 못했습니다.");
  try {
    // 빈 파일도 마지막 조각 한 번을 보내 문서를 닫는다.
    for (let pos = 0; ; pos += CHUNK) {
      const last = pos + CHUNK >= file.size;
      const data = await readChunk(file.slice(pos, pos + CHUNK));
      await plugin.write({ id, data, last });
      if (last) return true;
    }
  } catch (e) {
    await plugin.cancel({ id }).catch(() => {});
    throw e;
  }
}
