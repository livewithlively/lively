package main

import (
	"bufio"
	"bytes"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// 앱 하나를 흉내 낸다. heard 는 실행기가 이 앱에 한 말이다.
type fakeApp struct {
	net.Conn
	heard *bufio.Reader
}

func join(t *testing.T) *fakeApp {
	t.Helper()
	c, err := net.Dial("unix", appSocket)
	if err != nil {
		t.Fatalf("붙지 못한다: %v", err)
	}
	c.SetDeadline(time.Now().Add(10 * time.Second))
	t.Cleanup(func() { c.Close() })
	return &fakeApp{c, bufio.NewReader(c)}
}

type bench struct {
	k     *keeper
	first *io.PipeWriter
	lines chan string
	done  chan struct{}
	skew  atomic.Int64 // 벽시계에 더하는 시간
	wiped atomic.Bool
}

func start(t *testing.T, linger time.Duration) *bench {
	t.Helper()
	t.Chdir(t.TempDir())
	if err := os.Mkdir("run", 0o700); err != nil {
		t.Fatal(err)
	}
	b := &bench{lines: make(chan string, 16), done: make(chan struct{})}
	b.k = &keeper{door: openDoor(), linger: linger, tick: 20 * time.Millisecond, gone: b.wiped.Load,
		now:  func() time.Time { return wallClock().Add(time.Duration(b.skew.Load())) },
		each: func(line []byte) { b.lines <- strings.TrimSpace(string(line)); emit(map[string]any{"event": "ok"}) }}
	if b.k.door == nil {
		t.Fatal("문을 열지 못했다")
	}
	in, w := io.Pipe()
	b.first = w
	was := app
	attached(io.Discard)
	t.Cleanup(func() { b.k.close(); w.Close(); <-b.done; attached(was) })
	go func() { b.k.run(bufio.NewReader(in)); close(b.done) }()
	return b
}
func (b *bench) hears(t *testing.T, want string) {
	t.Helper()
	select {
	case got := <-b.lines:
		if got != want {
			t.Fatalf("%q 를 들었다. 기대: %q", got, want)
		}
	case <-time.After(10 * time.Second):
		t.Fatalf("%q 를 듣지 못했다", want)
	}
}
func (b *bench) ended(within time.Duration) bool {
	select {
	case <-b.done:
		return true
	case <-time.After(within):
		return false
	}
}

func TestAppComesBack(t *testing.T) {
	b := start(t, time.Hour)
	io.WriteString(b.first, "하나\n")
	b.hears(t, "하나")
	b.first.Close() // 앱이 업데이트하려고 꺼졌다
	for _, word := range []string{"둘", "셋"} {
		a := join(t)
		io.WriteString(a, word+"\n")
		b.hears(t, word)
		if said, err := a.heard.ReadString('\n'); err != nil || said != "{\"host\":{\"event\":\"ok\"}}\n" {
			t.Fatalf("다시 붙은 앱에 답하지 않는다: %q %v", said, err)
		}
		a.Close()
	}
	if b.ended(100 * time.Millisecond) {
		t.Fatal("기다리는 시간이 남았는데 끈다")
	}
	write([]byte("앱이 없을 때 하는 말")) // 버려지고, 멈추지 않는다
}

func TestSecondAppWaitsItsTurn(t *testing.T) {
	b := start(t, time.Hour)
	a := join(t)
	io.WriteString(a, "새 앱\n")
	select {
	case got := <-b.lines:
		t.Fatalf("앞의 앱이 있는데 뒤의 앱 말을 듣는다: %q", got)
	case <-time.After(100 * time.Millisecond):
	}
	b.first.Close()
	b.hears(t, "새 앱")
}

func TestGivesUp(t *testing.T) {
	for name, c := range map[string]struct {
		linger time.Duration
		do     func(b *bench)
		stays  bool
	}{
		"시간이 남았으면 기다린다":          {time.Hour, func(b *bench) {}, true},
		"정한 시간이 지났다":             {60 * time.Millisecond, func(b *bench) {}, false},
		"잠들었다 깼다":                {time.Hour, func(b *bench) { b.skew.Store(int64(time.Minute)) }, false},
		"시계를 조금 맞춘 것은 잠든 것이 아니다": {time.Hour, func(b *bench) { b.skew.Store(int64(2 * time.Second)) }, true},
		"폴더를 지우는 중이다":            {time.Hour, func(b *bench) { b.wiped.Store(true) }, false},
		"끄기로 했다":                 {time.Hour, func(b *bench) { b.k.close() }, false},
	} {
		t.Run(name, func(t *testing.T) {
			b := start(t, c.linger)
			b.first.Close()
			time.Sleep(50 * time.Millisecond)
			c.do(b)
			if c.stays {
				if b.ended(150 * time.Millisecond) {
					t.Fatal("기다리지 않고 끈다")
				}
			} else if !b.ended(10 * time.Second) {
				t.Fatal("끄지 않는다")
			}
		})
	}
}

// 앞의 실행기가 갑자기 죽어 소켓 파일만 남은 컴퓨터에서도 문을 연다. 열지 못하면 앱을 업데이트할 때마다 도는 작업이 끊긴다.
func TestDoorAfterCrash(t *testing.T) {
	t.Chdir(t.TempDir())
	if err := os.Mkdir("run", 0o700); err != nil {
		t.Fatal(err)
	}
	dead := openDoor()
	dead.SetUnlinkOnClose(false)
	dead.Close()
	if _, err := os.Lstat(appSocket); err != nil {
		t.Fatalf("남은 파일을 만들지 못했다: %v", err)
	}
	l := openDoor()
	if l == nil {
		t.Fatal("남은 파일 때문에 문을 열지 못한다")
	}
	l.Close()
}

// 떠난 앱에게는 말하지 않는다. 처음 앱도, 다시 붙었던 앱도 같다.
func TestSaysNothingToTheAppThatLeft(t *testing.T) {
	b := start(t, time.Minute)
	alone := func() {
		t.Helper()
		for end := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
			appMu.Lock()
			none := app == nil
			appMu.Unlock()
			if none {
				return
			}
			if time.Now().After(end) {
				t.Fatal("떠난 앱을 붙들고 있다")
			}
		}
	}
	b.first.Close()
	alone()
	emit(map[string]any{"event": "ok"}) // 들을 앱이 없어도 멈추지 않는다
	c := join(t)
	c.Write([]byte("안녕\n"))
	<-b.lines
	c.Close()
	alone()
}

// 컴퓨터가 잠든 동안에도 가는 시계여야 한다. 고의 시계는 잠든 동안 멈추는 값도 함께 들고 있어, 그대로 빼면 그 값으로 잰다.
func TestWallClockSeesSleep(t *testing.T) {
	if s := wallClock().String(); strings.Contains(s, " m=") {
		t.Fatalf("잠든 시간을 재지 못한다: %s", s)
	}
}

func TestNoDoorMeansNoWaiting(t *testing.T) {
	for _, k := range []*keeper{{linger: time.Hour}, {linger: 0, door: &net.UnixListener{}}} {
		if k.next() != nil {
			t.Fatal("기다릴 수 없는데 기다린다")
		}
	}
}

func TestAttach(t *testing.T) {
	t.Chdir(t.TempDir())
	os.Mkdir("run", 0o700)
	if code := attach(strings.NewReader(""), io.Discard); code != 1 {
		t.Fatalf("도는 실행기가 없는데 %d 로 끝난다", code)
	}
	door := openDoor()
	defer door.Close()
	var heard bytes.Buffer
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		c, _ := door.Accept()
		line, _ := bufio.NewReader(c).ReadString('\n')
		heard.WriteString(line)
		io.WriteString(c, "답\n")
		c.Close() // 실행기가 끝났다
	}()
	in, w := io.Pipe()
	defer w.Close()
	go io.WriteString(w, "물음\n")
	var out bytes.Buffer
	if code := attach(in, &out); code != 0 {
		t.Fatalf("%d 로 끝난다", code)
	}
	wg.Wait()
	if heard.String() != "물음\n" || out.String() != "답\n" {
		t.Fatalf("말이 그대로 가지 않는다: %q %q", heard.String(), out.String())
	}
}
