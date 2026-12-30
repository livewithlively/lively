import { HttpError } from "../http-error.js";

interface Version {
  numbers: readonly string[];
  release: readonly string[];
}

function parse(value: string): Version | null {
  if (typeof value !== "string" || value.length > 256) return null;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(value);
  if (!match) return null;
  const release = match[4]?.split(".") ?? [];
  if (release.some(x => !x || /^0\d+$/.test(x)) || match[5]?.split(".").some(x => !x)) return null;
  return { numbers: match.slice(1, 4), release };
}

export const validAppVersion = (value: string): boolean => parse(value) !== null;

function compareIdentifier(a: string, b: string): number {
  const an = /^\d+$/.test(a), bn = /^\d+$/.test(b);
  if (an !== bn) return an ? -1 : 1;
  if (an && a.length !== b.length) return a.length - b.length;
  return a === b ? 0 : a < b ? -1 : 1;
}

/** 정수는 자리수부터 비교한다. 빌드 표식은 순위에 영향을 주지 않는다. */
export function meetsVersion(current: string, minimum?: string): boolean {
  const have = parse(current);
  if (!have) return false;
  if (minimum === undefined) return true;
  const need = parse(minimum);
  if (!need) return false;
  for (let i = 0; i < 3; i++) {
    const diff = compareIdentifier(have.numbers[i], need.numbers[i]);
    if (diff) return diff > 0;
  }
  if (!have.release.length || !need.release.length) return !have.release.length;
  for (let i = 0; i < Math.min(have.release.length, need.release.length); i++) {
    const diff = compareIdentifier(have.release[i], need.release[i]);
    if (diff) return diff > 0;
  }
  return have.release.length >= need.release.length;
}

export function checkCoreVersion(version: string | null, minimum?: string): void {
  if (!minimum) return;
  if (!version || !meetsVersion(version.replace(/^v/, ""), minimum)) {
    throw new HttpError(409, "설치에 필요한 코어 버전을 확인해 주세요. " + minimum + " 이상이어야 합니다.");
  }
}
