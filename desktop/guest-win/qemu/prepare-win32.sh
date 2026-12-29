#!/bin/bash
# 11.2.0의 일반 discard는 madvise가 없는 윈도우에서 동작하지 않는다.
# free-page-reporting의 주소·길이 검사를 거친 한 곳에서만 윈도우 구현을 쓴다.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dir="$1/hw/virtio"
src="$dir/virtio-balloon.c"
test "$(grep -Fc 'static void virtio_balloon_handle_report(' "$src")" = 1
test "$(grep -Fxc '            ram_block_discard_range(rb, ram_offset, size);' "$src")" = 1
cp "$here/discard-win32.h" "$dir/"
sed -i -e '/^static void virtio_balloon_handle_report(/i #include "discard-win32.h"' \
  -e 's/^            ram_block_discard_range(rb, ram_offset, size);$/            discard_reported_win32(vdev, rb, addr, size);/' "$src"
test "$(sed -n '/^static void virtio_balloon_handle_report(/,/^}/p' "$src" | grep -Fc 'discard_reported_win32(vdev, rb, addr, size);')" = 1
