package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"lvly.io/guest-win/share"
)

const guestOwner = 200000 // 게스트에서 세션이 쓰는 사용자 번호

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "readiness":
			emit(readiness())
		case "folder":
			emit(checkFolder(os.Stdin))
		case "warm":
			emit(warm(os.Stdin))
		case "attach":
			os.Exit(attach(os.Stdin, os.Stdout))
		case "enable-platform":
			os.Exit(enablePlatform())
		case "request-platform":
			emit(requestPlatform())
		default:
			os.Exit(64)
		}
		return
	}
	run()
}

// checkFolder 는 사람이 방금 고른 폴더를 연결해도 되는지 보고, 나중에 같은 폴더인지 확인할 값을 돌려준다.
func checkFolder(in io.Reader) map[string]any {
	var ask struct {
		Path string `json:"path"`
	}
	line, _ := bufio.NewReader(in).ReadBytes('\n')
	if json.Unmarshal(line, &ask) != nil {
		return map[string]any{"event": "folder", "ok": false, "reason": "bad-path"}
	}
	st := share.New(guestOwner).Set([]share.Folder{{Tag: "mnt0", Path: ask.Path}})[0]
	out := map[string]any{"event": "folder", "ok": st.OK}
	if st.OK {
		out["identity"] = st.Identity
	} else {
		out["reason"] = st.Reason
	}
	return out
}

// childEnv 는 가상 머신 프로그램에 줄 환경이다. 앱의 환경을 그대로 넘기지 않는다. SystemDrive 가 없으면 Windows 가 «%SystemDrive%» 라는 이름의 폴더를 만든다.
func childEnv() (env []string) {
	for _, k := range []string{"SystemRoot", "SystemDrive", "ProgramData", "TEMP", "TMP"} {
		env = append(env, k+"="+os.Getenv(k))
	}
	return
}

// warm 은 방금 받은 프로그램을 한 번 불러 둔다. 백신은 처음 여는 파일을 검사한다. 미리 해 두지 않으면 세션을 열려고 켤 때 그 시간을 기다린다(느린 컴퓨터에서 30초를 넘긴다).
func warm(in io.Reader) map[string]any {
	var ask struct {
		Dir     string `json:"dir"`
		Sandbox string `json:"sandbox"`
	}
	line, _ := bufio.NewReader(in).ReadBytes('\n')
	if json.Unmarshal(line, &ask) != nil || !filepath.IsAbs(ask.Dir) {
		return map[string]any{"event": "warm", "ok": false, "reason": "bad-path"}
	}
	_ = tieChildren() // 앱이 도중에 멈추면(끄기, 지우기) 부른 프로그램도 함께 끝난다. 남으면 그 폴더를 지우지 못한다
	c := exec.Command(sandboxIn(ask.Dir, ask.Sandbox), "--version")
	c.Dir, c.Env, c.SysProcAttr = ask.Dir, childEnv(), &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	if err := c.Run(); err != nil {
		return map[string]any{"event": "warm", "ok": false, "reason": err.Error()}
	}
	return map[string]any{"event": "warm", "ok": true, "program": filepath.Base(c.Path)}
}

// 이 실행기가 어떤 이유로 끝나도 QEMU 가 남지 않게 한다. 자식은 같은 작업 묶음에 자동으로 들어간다.
func tieChildren() error {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		return err
	}
	return windows.AssignProcessToJobObject(job, windows.CurrentProcess())
}

// startLimit 은 QEMU 가 떠서 통로에 붙기까지 기다리는 시간이다. 느린 컴퓨터에서는 백신이 새 실행 파일을 검사하느라 30초를 넘긴다.
// 앱이 켜기 전체를 기다리는 시간(guest.mjs 의 BOOT_MS, 120초)보다 짧아야 QEMU 가 남긴 까닭이 앱까지 간다.
const startLimit = 110 * time.Second

// accept 는 QEMU 의 연결 하나만 받고 자리를 치운다.
func accept(l net.Listener, file string) (net.Conn, error) {
	defer os.Remove(file)
	defer l.Close()
	l.(*net.UnixListener).SetDeadline(time.Now().Add(startLimit))
	return l.Accept()
}

func run() {
	in := bufio.NewReaderSize(os.Stdin, 1<<20)
	first, err := in.ReadBytes('\n')
	if err != nil {
		fail("bad-spec")
	}
	var spec Spec
	if json.Unmarshal(first, &spec) != nil {
		fail("bad-spec")
	}
	if err := spec.check(); err != nil {
		fail(err.Error())
	}
	if err := os.Chdir(spec.Root); err != nil {
		fail("root-unavailable")
	}
	if err := tieChildren(); err != nil {
		fail("job: " + err.Error())
	}
	os.MkdirAll("run", 0o700)
	listen := func(file string) net.Listener {
		os.Remove(file)
		l, err := net.Listen("unix", file)
		if err != nil {
			fail("socket: " + err.Error())
		}
		return l
	}
	ctlListener, filesListener := listen(controlSocket), listen(filesSocket)

	// 이미지의 원본으로 켜게 되면 빈 쪽을 반환할 윈도우 구현이 없다.
	exe := sandboxIn(filepath.Join(spec.Root, filepath.FromSlash(spec.Qemu)), spec.Sandbox)
	qemu := exec.Command(exe, spec.args(filepath.Base(exe) == sandboxName)...)
	qemu.Dir, qemu.Env = spec.Root, childEnv()
	qemu.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW | windows.BELOW_NORMAL_PRIORITY_CLASS}
	tail := &lastLines{}
	qemu.Stderr = tail
	if err := qemu.Start(); err != nil {
		fail("start: " + err.Error())
	}
	exited := make(chan error, 1)
	go func() { exited <- qemu.Wait() }()

	folders := share.New(guestOwner)
	ready := make(chan net.Conn, 1)
	go func() {
		ctl, err := accept(ctlListener, controlSocket)
		if err != nil {
			return
		}
		files, err := accept(filesListener, filesSocket)
		if err != nil {
			return
		}
		go folders.Handle(files)
		ready <- ctl
	}()
	var ctl net.Conn
	select {
	case ctl = <-ready:
	case err := <-exited:
		fail(fmt.Sprintf("start: %v %s", err, tail))
	case <-time.After(startLimit):
		qemu.Process.Kill()
		fail("start: timeout " + tail.String())
	}
	apps := &keeper{linger: time.Duration(spec.Linger) * time.Second, now: wallClock, tick: 2 * time.Second, gone: func() bool { _, err := os.Stat(settingsFile); return os.IsNotExist(err) }}
	if spec.Linger > 0 {
		apps.door = openDoor()
	}
	stop := make(chan struct{})
	var once sync.Once
	stopGuest := func() { once.Do(func() { apps.close(); close(stop) }) } // 끄는 중인 가상 머신에 새 앱이 붙지 않게 문부터 닫는다
	apps.each = func(line []byte) {
		if !strings.HasPrefix(string(line), `{"host":`) {
			ctl.Write(line)
			return
		}
		var c Command
		if json.Unmarshal(line, &c) != nil {
			return
		}
		switch c.Host {
		case "share":
			emit(map[string]any{"event": "shared", "folders": folders.Set(c.Shares)})
		case "hello": // 다시 붙은 앱이 무엇이 도는지 묻는다. 앞의 앱이 준 구성을 그대로 돌려준다
			emit(map[string]any{"event": "hello", "v": 1, "pid": os.Getpid(), "spec": json.RawMessage(first)})
		case "stop":
			stopGuest()
		default:
			emit(map[string]any{"event": "unknown-command"})
		}
	}
	// stays 는 앱이 떠나도 켜 둔 채 기다릴 수 있다는 뜻이다. 앱은 이것을 보고 세션을 둔 채 업데이트한다.
	emit(map[string]any{"event": "started", "cpus": spec.CPUs, "memoryMb": spec.MemoryMB, "pid": qemu.Process.Pid, "stays": apps.door != nil})
	go fromGuest(ctl)
	go func() { apps.run(in); stopGuest() }()

	select {
	case err := <-exited:
		done(err, tail)
	case <-stop:
	}
	// 게스트가 스스로 끝낼 시간을 준 다음에만 강제로 멈춘다.
	ctl.Write([]byte("{\"id\":0,\"op\":\"shutdown\"}\n"))
	select {
	case err := <-exited:
		done(err, tail)
	case <-time.After(15 * time.Second):
		emit(map[string]any{"event": "forced-stop"})
		qemu.Process.Kill()
		<-exited
		os.Exit(0)
	}
}

func done(err error, tail *lastLines) {
	e := map[string]any{"event": "stopped"}
	if err != nil {
		e["error"] = strings.TrimSpace(err.Error() + " " + tail.String())
	}
	emit(e)
	if err != nil {
		os.Exit(1)
	}
	os.Exit(0)
}

// 게스트가 보낸 줄은 그대로 넘긴다. 이 실행기의 알림을 흉내 내는 줄과 지나치게 긴 줄은 버린다.
func fromGuest(r io.Reader) {
	in := bufio.NewReaderSize(r, 1<<20)
	for {
		line, err := in.ReadSlice('\n')
		if err == bufio.ErrBufferFull {
			for err == bufio.ErrBufferFull {
				_, err = in.ReadSlice('\n')
			}
			if err != nil {
				return
			}
			continue
		}
		if err != nil {
			return
		}
		if !strings.Contains(string(line), `"host":`) {
			write([]byte(strings.TrimRight(string(line), "\r\n")))
		}
	}
}

type lastLines struct {
	mu sync.Mutex
	b  []byte
}

func (l *lastLines) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.b = append(l.b, p...)
	if len(l.b) > 2000 {
		l.b = l.b[len(l.b)-2000:]
	}
	return len(p), nil
}
func (l *lastLines) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Join(strings.Fields(string(l.b)), " ")
}
