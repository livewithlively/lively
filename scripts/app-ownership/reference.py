"""이전표 2판의 공개 이름·소유 제안만 읽는다. 외부 연결과 매크로는 실행하지 않는다."""
import json
import sys
from xml.etree import ElementTree
from zipfile import ZipFile


def sheets(book):
    strings = []
    if "xl/sharedStrings.xml" in book.namelist():
        strings = ["".join(node.itertext()) for node in ElementTree.fromstring(book.read("xl/sharedStrings.xml"))]
    for index in range(1, 5):
        rows = ElementTree.fromstring(book.read(f"xl/worksheets/sheet{index}.xml")).find("{*}sheetData")
        result = []
        for row in rows:
            data = {}
            for cell in row:
                letter = cell.attrib["r"].rstrip("0123456789")
                value = cell.findtext("{*}v", "")
                if cell.get("t") == "s":
                    value = strings[int(value)]
                elif cell.get("t") == "inlineStr":
                    value = "".join(cell.itertext())
                data[letter] = value
            result.append(data)
        if not result or result[2]["A"] != ["번호", "현재 키", "기능 이름", "표 이름"][index - 1]:
            raise ValueError("이전표 2판의 열 구성이 아닙니다.")
        yield result[3:]


def load(book):
    summary, apps, features, tables = sheets(book)
    cloud = {row["A"]: {"label": row["B"], "tables": []} for row in summary if row["A"].startswith("C")}
    for row in tables:
        if row["B"] == "lvly-cloud":
            cloud[row["C"].split()[0]]["tables"].append(row["A"])
    return {
        "managed": cloud,
        "apps": [{"name": r["A"], "owner": r["D"].split()[0], "screen": r["C"] == "공통 화면 진입점"} for r in apps],
        "features": [{
            "name": r["A"], "owner": r["B"].split()[0], "visible": r["E"] == "보임",
            "mcp": None if r["F"] == "표 밖" else r["F"] == "있음",
            "mutates": r["G"] == "변경", "rest": [] if r["H"] == "주소 없음" else r["H"].splitlines(),
        } for r in features],
        "tables": [{"name": r["A"], "repo": r["B"], "owner": r["C"].split()[0]} for r in tables],
    }


if __name__ == "__main__":
    with ZipFile(sys.argv[1]) as source:
        print(json.dumps(load(source), ensure_ascii=False))
