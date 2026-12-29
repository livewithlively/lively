#!/bin/bash
# 앱에 담는 윈도우용 QEMU 를 빌드한다(#6837). 윈도우의 MSYS2 UCRT64 셸에서 돌린다.   bash guest/qemu/build.sh <작업 폴더> <출력 폴더>
#  MSYS2 가 배포하는 QEMU 는 윈도우에서 연결을 한 번에 64개까지만 살핀다(select 의 FD_SETSIZE 기본값). 넘친 연결은 오류 없이 빠져, 세션을 여럿 열면 이름 찾기와 오래된 연결이 멈춘다.
#  연결 수를 늘리고 리눅스가 보고한 빈 메모리를 윈도우에 반환하도록 빌드한다. 화면이나 원격 디스크처럼 다른 라이브러리가 있어야 하고 격리 실행이 쓰지 않는 기능은 뺀다.
#  출력 폴더의 source/ 는 GPL 에 따라 실행 파일과 함께 올릴 소스다.
set -euo pipefail
VER=11.2.0 SUM=baae6eac4a6dbeffaff194e23f0fe7f72514480071bb2d0f0e9b70c3b4aaded5 SOCKETS=4096
[ "${MSYSTEM:-}" = UCRT64 ] || { echo "UCRT64 셸에서 돌린다" >&2; exit 64; }
here=$(cd "$(dirname "$0")" && pwd); work=$1 out=$2; mkdir -p "$work" "$out/source"; out=$(cd "$out" && pwd); cd "$work"

#  실행할 때는 이미지의 묶음에 든 DLL 을 쓴다. 그래서 헤더도 inputs.json 에 적힌 그 판의 것으로 빌드한다. MSYS2 의 새 판이 나와도 이 판을 받는다.
P=mingw-w64-ucrt-x86_64
for lib in glib2 libslirp libwinpthread winpthreads zlib-ng-compat; do
  #  winpthreads 는 libwinpthread 의 헤더 묶음이라 inputs.json 에 없다. 같은 판을 받는다.
  want=$(grep -oE "\"$P-${lib/#winpthreads/libwinpthread}-[0-9][^\"]*-any\.pkg\.tar\.zst\"" "$here/inputs.json" | head -1 | tr -d "\"" || true)
  [ -n "$want" ] || { echo "inputs.json 에 $lib 이 없다" >&2; exit 1; }
  [ "$lib" != winpthreads ] || want=${want/libwinpthread/winpthreads}
  now="$P-$lib-$(pacman -Q "$P-$lib" | cut -d' ' -f2)-any.pkg.tar.zst"
  [ "$now" = "$want" ] || pins+=("https://repo.msys2.org/mingw/ucrt64/$want")
done
[ -z "${pins:-}" ] || pacman -U --noconfirm "${pins[@]}"
pacman -Q | grep -E "$P-(gcc|glib2|libslirp|libwinpthread|winpthreads|zlib-ng-compat) "

[ -e "qemu-$VER.tar.xz" ] || curl -fsSL --retry 5 --retry-all-errors -o "qemu-$VER.tar.xz" "https://download.qemu.org/qemu-$VER.tar.xz"
echo "$SUM  qemu-$VER.tar.xz" | sha256sum -c -
#  roms/ 는 다른 펌웨어의 소스 3만여 개다. 펌웨어는 이미지의 것을 쓰므로 풀지 않는다. 윈도우에서는 푸는 데만 오래 걸린다.
rm -rf "qemu-$VER" build; tar -xf "qemu-$VER.tar.xz" --exclude="qemu-$VER/roms/*" || true   # 윈도우에서는 묶음 안의 심볼릭 링크를 풀지 못한다. 쓰지 않는 파일이라 넘어간다(MSYS2 의 빌드도 같다)
bash "$here/prepare-win32.sh" "$work/qemu-$VER"
mkdir build; cd build
#  가상 머신 프로그램은 세션과 이 컴퓨터 사이의 경계다. MSYS2 의 빌드에 있는 방어를 빠뜨리지 않는다. --without-default-features 는 스택 보호를 끄고, 버퍼 넘침 검사(FORTIFY)는 QEMU 가 스스로 켜지 않는다.
"../qemu-$VER/configure" --target-list=x86_64-softmmu --without-default-features --enable-system --enable-tcg --enable-whpx --enable-slirp --enable-stack-protector \
  --disable-tools --disable-docs --disable-guest-agent --disable-download --disable-werror --extra-cflags="-DFD_SETSIZE=$SOCKETS -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=2"
for flag in "-DFD_SETSIZE=$SOCKETS" -D_FORTIFY_SOURCE=2 -fstack-protector-strong; do grep -q -- "$flag" build.ninja || { echo "빌드에 $flag 가 없다" >&2; exit 1; }; done
ninja qemu-system-x86_64.exe
strip -o "$out/qemu-system-x86_64.exe" qemu-system-x86_64.exe
for guard in "stack smashing detected" "buffer overflow detected"; do grep -qa "$guard" "$out/qemu-system-x86_64.exe" || { echo "방어가 들어가지 않았다: $guard" >&2; exit 1; }; done
"$out/qemu-system-x86_64.exe" --version
cp "$work/qemu-$VER.tar.xz" "$here/build.sh" "$here/inputs.json" "$here/prepare-win32.sh" "$here/discard-win32.h" "$out/source/"
