// lively-guest-win 은 윈도우에서 라이블리 전용 리눅스 게스트를 켜는 작은 실행기다. 앱의 자식 프로세스로만 뜬다.
// 맥 실행기(desktop/guest-mac)와 표준 입출력 규약이 같다.
//   - 첫 줄로 구성을 받는다. 그 뒤의 줄은 게스트의 관리 통로로 보낸다.
//   - {"host":...} 줄은 이 실행기에 대한 명령이고, 이 실행기가 알리는 일도 {"host":...} 로 나간다.
//   - 앱이 떠나면(표준 입력이 닫히면) Linger 초까지 켜 둔 채 새로 뜬 앱이 다시 붙기를 기다린다(link.go). 오지 않으면 게스트를 끈다. 돌볼 앱 없이 남아 도는 가상 머신을 만들지 않기 위해서다.
package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"lvly.io/guest-win/share"
)

// Spec 의 경로는 모두 Root 아래의 상대 경로다. QEMU 는 유니코드 경로를 열지 못할 수 있어 작업 폴더를 Root 로 두고 상대 경로로 연다.
type Spec struct {
	Root     string `json:"root"`
	Qemu     string `json:"qemu"`
	Sandbox  string `json:"sandbox"` // 앱에 든 서명된 가상 머신 프로그램. 이것만 절대 경로다
	Kernel   string `json:"kernel"`
	Initrd   string `json:"initrd"`
	System   string `json:"system"`
	Session  string `json:"session"`
	Data     string `json:"data"`
	CPUs     int    `json:"cpus"`
	MemoryMB int    `json:"memoryMb"`
	Debug    bool   `json:"debug"`
	Append   string `json:"append"`
	Console  string `json:"console"`
	Linger   int    `json:"linger"` // 앱이 떠난 뒤 켜 둔 채 기다리는 시간(초). 0 이면 바로 끈다
}

type Command struct {
	Host   string         `json:"host"`
	Shares []share.Folder `json:"shares"`
}

const (
	controlSocket = "run/ctl.sock"
	filesSocket   = "run/files.sock"
	settingsFile  = "settings.json" // 앱의 설정. 앱을 삭제하면 이것부터 사라진다
)

func (s Spec) check() error {
	if !filepath.IsAbs(s.Root) {
		return errors.New("bad-spec: root")
	}
	for name, p := range map[string]string{"qemu": s.Qemu, "kernel": s.Kernel, "initrd": s.Initrd, "system": s.System, "session": s.Session, "data": s.Data, "console": s.Console} {
		// QEMU 옵션에서 쉼표는 다음 항목의 시작이다. 우리가 정한 이름만 받는다.
		if name == "console" && p == "" {
			continue
		}
		if !filepath.IsLocal(filepath.FromSlash(p)) || strings.Trim(p, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-/") != "" {
			return fmt.Errorf("bad-spec: %s", name)
		}
	}
	if s.Sandbox != "" && (!filepath.IsAbs(s.Sandbox) || filepath.Base(s.Sandbox) != sandboxName) {
		return errors.New("bad-spec: sandbox")
	}
	if s.CPUs < 1 || s.CPUs > 255 || s.MemoryMB < 1024 {
		return errors.New("bad-spec: size")
	}
	return nil
}

func (s Spec) args(reportFreePages bool) []string {
	line := "root=/dev/disk/by-id/virtio-livsystem rootfstype=squashfs ro quiet loglevel=3 systemd.show_status=false panic=5"
	if s.Console != "" {
		line += " console=ttyS0"
	}
	if s.Debug {
		line = strings.TrimSpace(line + " lively.debug=1 " + s.Append)
	}
	disk := func(id, file, format string, readOnly bool) []string {
		drive := fmt.Sprintf("if=none,id=%s,file=%s,format=%s", id, file, format)
		if readOnly {
			drive += ",readonly=on"
		} else {
			drive += ",discard=unmap,detect-zeroes=unmap"
		}
		return []string{"-drive", drive, "-device", "virtio-blk-pci,drive=" + id + ",serial=liv" + id}
	}
	port := func(id, socket, name string) []string {
		return []string{"-chardev", "socket,id=" + id + ",path=" + socket + ",server=off", "-device", "virtserialport,chardev=" + id + ",name=" + name}
	}
	a := []string{"-no-user-config", "-nodefaults", "-no-reboot", "-display", "none", "-monitor", "none",
		"-machine", "q35,vmport=off,smm=off", "-accel", "whpx", "-cpu", "max",
		"-smp", fmt.Sprint(s.CPUs), "-m", fmt.Sprint(s.MemoryMB), "-L", s.Qemu, "-bios", s.Qemu + "/bios-256k.bin", "-rtc", "base=utc,clock=host",
		"-kernel", s.Kernel, "-initrd", s.Initrd, "-append", line}
	// 리눅스가 쓰지 않는 쪽만 보고한다. 고정 상한은 그대로 두므로 다시 쓸 때는 할당을 기다리지 않는다.
	if reportFreePages {
		a = append(a, "-device", "virtio-balloon-pci,free-page-reporting=on")
	}
	if s.Console != "" {
		a = append(a, "-serial", "file:"+s.Console)
	}
	a = append(a, disk("system", s.System, "raw", true)...)
	a = append(a, disk("data", s.Data, "qcow2", false)...)
	a = append(a, disk("session", s.Session, "raw", true)...)
	// 게스트가 쓰는 가상 네트워크. QEMU 기본값(10.0.2.0/24)은 회사 망과 겹칠 수 있고, 겹치면 그 주소의 서버 대신 이 컴퓨터로 접속한다.
	// 192.0.2.0/24 는 문서용으로 정해 둔 대역이라 실제 망에 쓰이지 않는다.
	a = append(a, "-netdev", "user,id=n0,ipv6=off,net=192.0.2.0/24", "-device", "virtio-net-pci,netdev=n0,romfile=", "-device", "virtio-rng-pci", "-device", "virtio-serial-pci")
	a = append(a, port("ctl", controlSocket, "io.lvly.guest")...)
	return append(a, port("files", filesSocket, "io.lvly.files")...)
}
