// SPDX-License-Identifier: GPL-2.0-or-later
// Included only by hw/virtio/virtio-balloon.c in the Windows guest build.
// A reported free page is unavailable to Linux until the queue is acknowledged.
// DiscardVirtualMemory keeps the mapping and commit, but the next read has
// unspecified contents. Never use it for balloon inflation, migration, or
// guests negotiating page poisoning (including a request for zeroes).
static void discard_reported_win32(VirtIODevice *vdev, RAMBlock *rb,
                                   void *addr, size_t size)
{
    typedef DWORD (WINAPI *DiscardFn)(PVOID, SIZE_T);
    DiscardFn discard;

    if (rb->mr != MACHINE(qdev_get_machine())->ram ||
        qemu_ram_is_shared(rb) ||
        virtio_vdev_has_feature(vdev, VIRTIO_BALLOON_F_PAGE_POISON)) {
        return;
    }
    discard = (DiscardFn)(uintptr_t)GetProcAddress(GetModuleHandleW(L"kernel32.dll"),
                                                   "DiscardVirtualMemory");
    if (discard) {
        // A failed request simply leaves the backing pages resident.
        discard(addr, size);
    }
}
