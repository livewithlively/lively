package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSandboxIn(t *testing.T) {
	was := sandboxFrom
	defer func() { sandboxFrom = was }()
	write := func(file, body string) {
		if err := os.WriteFile(file, []byte(body), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	read := func(file string) string { b, _ := os.ReadFile(file); return string(b) }
	setup := func() (dir, ours, original, placed string) {
		dir = t.TempDir()
		ours, original, placed = filepath.Join(t.TempDir(), sandboxName), filepath.Join(dir, originalName), filepath.Join(dir, sandboxName)
		write(original, "원본")
		write(ours, "서명한 것")
		sandboxFrom, _ = sumOf(original)
		return
	}

	dir, ours, original, placed := setup()
	if got := sandboxIn(dir, ours); got != placed || read(placed) != "서명한 것" {
		t.Fatalf("서명된 프로그램을 놓고 써야 한다: %s", got)
	}
	info, _ := os.Stat(placed)
	if sandboxIn(dir, ours); true {
		if again, _ := os.Stat(placed); !again.ModTime().Equal(info.ModTime()) {
			t.Fatal("이미 같은 파일이 있으면 다시 쓰지 않는다")
		}
	}
	write(ours, "새 앱의 것")
	if got := sandboxIn(dir, ours); got != placed || read(placed) != "새 앱의 것" {
		t.Fatal("앱이 바뀌면 새 파일로 바꾼다")
	}
	write(placed, "쓰다 만 것")
	if sandboxIn(dir, ours); read(placed) != "새 앱의 것" {
		t.Fatal("망가진 파일을 켜지 않는다")
	}
	write(original, "다른 판의 원본")
	if got := sandboxIn(dir, ours); got != original {
		t.Fatalf("★ 이미지의 판이 다르면 받은 원본을 쓴다: %s", got)
	}

	dir, ours, original, _ = setup()
	for name, use := range map[string]func() string{
		"앱에 든 것이 없다":    func() string { return sandboxIn(dir, "") },
		"파일이 사라졌다":      func() string { return sandboxIn(dir, ours+".없음") },
		"빌드에 원본 표시가 없다": func() string { sandboxFrom = ""; return sandboxIn(dir, ours) },
	} {
		keep := sandboxFrom
		if got := use(); got != original {
			t.Errorf("%s: 받은 원본을 써야 한다: %s", name, got)
		}
		sandboxFrom = keep
	}
	if err := os.Mkdir(filepath.Join(dir, sandboxName+".new"), 0o700); err != nil {
		t.Fatal(err)
	}
	if got := sandboxIn(dir, ours); got != original {
		t.Fatalf("★ 파일을 놓지 못하면 받은 원본으로 켠다: %s", got)
	}
}

func TestSpecSandbox(t *testing.T) {
	root, _ := filepath.Abs(string(filepath.Separator) + "r")
	good := Spec{Root: root, Qemu: "q", Kernel: "k", Initrd: "i", System: "s", Session: "e", Data: "d", CPUs: 2, MemoryMB: 2048}
	for path, ok := range map[string]bool{"": true, filepath.Join(root, "앱 폴더", sandboxName): true, sandboxName: false, filepath.Join(root, "other.exe"): false} {
		s := good
		s.Sandbox = path
		if err := s.check(); (err == nil) != ok {
			t.Errorf("%q: %v", path, err)
		}
	}
}
