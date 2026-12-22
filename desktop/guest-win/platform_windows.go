package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	cpuVirtualization = 21 // PF_VIRT_FIRMWARE_ENABLED
	cpuSlat           = 20 // PF_SECOND_LEVEL_ADDRESS_TRANSLATION
	arm64Machine      = 0xAA64
)

var (
	kernel32                  = windows.NewLazySystemDLL("kernel32.dll")
	isProcessorFeaturePresent = kernel32.NewProc("IsProcessorFeaturePresent")
	globalMemoryStatusEx      = kernel32.NewProc("GlobalMemoryStatusEx")
	getActiveProcessorCount   = kernel32.NewProc("GetActiveProcessorCount")
	hvPlatform                = windows.NewLazySystemDLL("WinHvPlatform.dll")
)

func feature(n uintptr) bool { r, _, _ := isProcessorFeaturePresent.Call(n); return r != 0 }

func cpuid(leaf uint32) (eax, ebx, ecx, edx uint32)

// hyperV 는 이 윈도우가 이미 하이퍼바이저 위에서 주인으로 돌고 있는지 CPU 에 묻는다. 메모리 무결성, WSL2, Hyper-V 를 쓰는 컴퓨터가 그렇다.
//  가상 머신 안의 윈도우도 하이퍼바이저가 있다고 답하므로, 다른 가상 머신을 만들 권한(CreatePartitions)까지 본다.
func hyperV() bool {
	if _, _, ecx, _ := cpuid(1); ecx&(1<<31) == 0 {
		return false
	}
	if _, b, c, d := cpuid(0x40000000); b != 0x7263694d || c != 0x666f736f || d != 0x76482074 { // "Microsoft Hv"
		return false
	}
	_, privileges, _, _ := cpuid(0x40000003)
	return privileges&1 != 0
}

type memoryStatus struct {
	length, load                                                                  uint32
	total, avail, totalPage, availPage, totalVirtual, availVirtual, availExtended uint64
}

func memory() (total, free uint64) {
	m := memoryStatus{}
	m.length = uint32(unsafe.Sizeof(m))
	globalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&m)))
	return m.total >> 20, m.avail >> 20
}

// hypervisor 는 가상화 기능이 실제로 켜져 있는지 본다. 설치 목록이 아니라 지금 쓸 수 있는지를 묻는다.
func hypervisor() (bool, string) {
	if err := hvPlatform.Load(); err != nil {
		return false, "platform-missing"
	}
	query := hvPlatform.NewProc("WHvGetCapability")
	if query.Find() != nil {
		return false, "platform-missing"
	}
	var present, size uint32
	r, _, _ := query.Call(0, uintptr(unsafe.Pointer(&present)), unsafe.Sizeof(present), uintptr(unsafe.Pointer(&size)))
	if r != 0 || present == 0 {
		return false, "hypervisor-off"
	}
	// 새 윈도우에는 기능을 켜지 않아도 이 DLL 이 들어 있고 하이퍼바이저가 있다고도 답한다. 그래서 작은 가상 머신을 실제로 하나 만들어 본다.
	var partition uintptr
	if r, _, _ := hvPlatform.NewProc("WHvCreatePartition").Call(uintptr(unsafe.Pointer(&partition))); r != 0 {
		return false, fmt.Sprintf("partition-create-%08x", uint32(r))
	}
	defer hvPlatform.NewProc("WHvDeletePartition").Call(partition)
	count := uint32(1)
	if r, _, _ := hvPlatform.NewProc("WHvSetPartitionProperty").Call(partition, 0x1fff, uintptr(unsafe.Pointer(&count)), unsafe.Sizeof(count)); r != 0 { // 가상 CPU 수
		return false, fmt.Sprintf("partition-cpus-%08x", uint32(r))
	}
	if r, _, _ := hvPlatform.NewProc("WHvSetupPartition").Call(partition); r != 0 {
		return false, fmt.Sprintf("partition-setup-%08x", uint32(r))
	}
	return true, ""
}

// readiness 의 state: ready · needs-consent(윈도우 기능을 켜야 함) · needs-reboot(켰고 재시작이 필요함) · unsupported
func readiness() map[string]any {
	total, free := memory()
	cpus, _, _ := getActiveProcessorCount.Call(0xFFFF)
	v := windows.RtlGetVersion()
	out := map[string]any{"event": "readiness", "build": v.BuildNumber, "edition": edition(), "cpus": int(cpus), "memoryMb": total, "freeMemoryMb": free}
	set := func(state, reason string) map[string]any {
		out["state"] = state
		if reason != "" {
			out["reason"] = reason
		}
		return out
	}
	var process, native uint16
	if windows.IsWow64Process2(windows.CurrentProcess(), &process, &native) == nil && native == arm64Machine {
		return set("unsupported", "windows-arm64")
	}
	if v.BuildNumber < 19041 {
		return set("unsupported", "windows-too-old")
	}
	on, why := hypervisor()
	if on {
		return set("ready", "")
	}
	// 하이퍼바이저가 이미 돌고 있으면 윈도우는 이 두 값을 «없음» 으로 답한다. 그때는 묻지 않는다. 돌고 있다는 것이 곧 된다는 뜻이다.
	if !hyperV() {
		if !feature(cpuVirtualization) {
			return set("unsupported", "firmware-virtualization-off")
		}
		if !feature(cpuSlat) {
			return set("unsupported", "cpu-too-old")
		}
	}
	if rebootPending() {
		return set("needs-reboot", why)
	}
	return set("needs-consent", why)
}

func edition() string {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows NT\CurrentVersion`, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	s, _, _ := k.GetStringValue("EditionID")
	return s
}

func rebootPending() bool {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending`, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	k.Close()
	return true
}

// enablePlatform 은 관리자 권한으로 다시 뜬 자신이 부른다. 윈도우에 들어 있는 기능 하나만 켠다. 3010 은 재시작 필요다.
func enablePlatform() int {
	c := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "dism.exe"), "/online", "/enable-feature", "/featurename:HypervisorPlatform", "/all", "/norestart", "/quiet")
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	err := c.Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode()
	}
	if err != nil {
		return 1
	}
	return 0
}

type shellExecuteInfo struct {
	size                         uint32
	mask                         uint32
	hwnd                         uintptr
	verb, file, params, dir      *uint16
	show                         int32
	instApp, idList              uintptr
	class                        *uint16
	hkeyClass                    uintptr
	hotKey                       uint32
	icon, process                uintptr
}

// requestPlatform 은 윈도우의 관리자 확인 창을 띄운다. 사람이 거절하면 아무것도 바꾸지 않는다.
func requestPlatform() map[string]any {
	out := func(state, reason string) map[string]any {
		return map[string]any{"event": "platform", "state": state, "reason": reason}
	}
	exe, err := os.Executable()
	if err != nil {
		return out("failed", err.Error())
	}
	u := func(s string) *uint16 { p, _ := windows.UTF16PtrFromString(s); return p }
	i := shellExecuteInfo{mask: 0x40 | 0x400, verb: u("runas"), file: u(exe), params: u("enable-platform"), dir: u(filepath.Dir(exe))} // 프로세스 손잡이를 받고, 오류 창은 띄우지 않는다
	i.size = uint32(unsafe.Sizeof(i))
	r, _, e := windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteExW").Call(uintptr(unsafe.Pointer(&i)))
	if r == 0 {
		if errors.Is(e, windows.ERROR_CANCELLED) {
			return out("declined", "")
		}
		return out("failed", e.Error())
	}
	h := windows.Handle(i.process)
	defer windows.CloseHandle(h)
	if _, err := windows.WaitForSingleObject(h, 10*60*1000); err != nil {
		return out("failed", err.Error())
	}
	var code uint32
	windows.GetExitCodeProcess(h, &code)
	switch code {
	case 0:
		if on, _ := hypervisor(); on {
			return out("ready", "")
		}
		return out("needs-reboot", "")
	case 3010:
		return out("needs-reboot", "")
	}
	return out("failed", fmt.Sprintf("dism %d", int32(code)))
}
