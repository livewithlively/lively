package main

import (
	"bufio"
	"encoding/json"
	"io"
	"net"
	"os"
	"sync"
	"time"
)

// 앱과의 통로다. 처음에는 앱이 띄운 표준 입출력이고, 앱이 새로 떠서 다시 붙으면 appSocket 의 연결이다. 한 번에 하나만 붙는다.
//
//	앱이 업데이트로 다시 시작하거나 오류로 꺼져도 세션이 끊기지 않게 하려는 것이다. 앱이 정한 시간(Spec.Linger) 안에 돌아오지 않으면 끈다.
//	새 앱이 옛 실행기에 붙는다. 그래서 여기의 명령과 답은 더하기만 하고 뜻을 바꾸지 않는다.
const appSocket = "run/app.sock"

var (
	app   io.Writer = os.Stdout // 지금 붙은 앱. 없으면 nil
	appMu sync.Mutex
)

// write 는 앱에 한 줄을 보낸다. 앱이 없으면 버린다. 다시 붙은 앱은 지금 상태를 새로 묻는다.
func write(line []byte) {
	appMu.Lock()
	defer appMu.Unlock()
	if app != nil {
		app.Write(append(line, '\n'))
	}
}
func emit(event map[string]any) {
	b, _ := json.Marshal(map[string]any{"host": event})
	write(b)
}
func fail(reason string) {
	emit(map[string]any{"event": "failed", "reason": reason})
	os.Exit(1)
}
func attached(w io.Writer) {
	appMu.Lock()
	app = w
	appMu.Unlock()
}

type keeper struct {
	door   *net.UnixListener // 다시 붙는 자리. 만들지 못했으면 nil 이고, 그때는 앱이 떠나면 바로 끈다
	linger time.Duration     // 앱 없이 버티는 시간
	each   func(line []byte) // 앱이 보낸 줄마다
	gone   func() bool       // 격리 실행의 폴더를 지우는 중인가
	now    func() time.Time  // 벽시계. 컴퓨터가 잠든 동안에도 간다
	tick   time.Duration
}

func wallClock() time.Time { return time.Now().Round(0) }

// openDoor 는 새로 뜬 앱이 붙을 자리를 연다. 앞의 실행기가 남긴 파일은 치운다.
func openDoor() *net.UnixListener {
	os.Remove(appSocket)
	l, err := net.Listen("unix", appSocket)
	if err != nil {
		return nil
	}
	return l.(*net.UnixListener)
}

func (k *keeper) close() {
	if k.door != nil {
		k.door.Close()
	}
}

// run 은 앱이 떠날 때까지 듣고, 떠나면 다음 앱을 기다린다. 돌아오면 가상 머신을 꺼야 한다.
func (k *keeper) run(first *bufio.Reader) {
	k.hear(first)
	for {
		attached(nil)
		c := k.next()
		if c == nil {
			return
		}
		attached(c)
		k.hear(bufio.NewReaderSize(c, 1<<20))
		c.Close()
	}
}

func (k *keeper) hear(in *bufio.Reader) {
	for {
		line, err := in.ReadBytes('\n')
		if err != nil {
			return
		}
		k.each(line)
	}
}

// next 는 다시 붙은 앱이다. 정한 시간이 지났으면 nil 이다. 앱이 없는 동안 컴퓨터가 잠들었다 깨도 nil 이다. 잠들기 전에 세션의 통신을 막고 깨어난 뒤에 실행권을
// 확인하는 일을 앱이 하는데, 그것 없이 이어 돌면 같은 대화가 중앙과 두 곳에서 돌 수 있다. 폴더를 지우는 중이면(앱 삭제) 디스크를 놓아 주려고 끈다.
func (k *keeper) next() net.Conn {
	if k.door == nil || k.linger <= 0 {
		return nil
	}
	since := k.now()
	for last := since; ; {
		k.door.SetDeadline(time.Now().Add(k.tick))
		if c, err := k.door.Accept(); err == nil {
			return c
		} else if e, ok := err.(net.Error); !ok || !e.Timeout() {
			return nil
		}
		now := k.now()
		if now.Sub(since) >= k.linger || now.Sub(last) > k.tick+8*time.Second || k.gone() {
			return nil
		}
		last = now
	}
}

// attach 는 새로 뜬 앱과 이미 도는 실행기를 잇는다. 앱은 이것을 자식으로 띄우고 처음 켤 때와 같이 표준 입출력으로 말한다. 붙을 실행기가 없으면 1 로 끝난다.
func attach(in io.Reader, out io.Writer) int {
	c, err := net.Dial("unix", appSocket)
	if err != nil {
		return 1
	}
	left := make(chan struct{}, 2)
	go func() { io.Copy(c, in); left <- struct{}{} }()  // 앱이 떠났다
	go func() { io.Copy(out, c); left <- struct{}{} }() // 실행기가 끝났다
	<-left
	c.Close()
	return 0
}
