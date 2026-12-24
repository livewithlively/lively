package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
)

// 가상 머신 프로그램(QEMU). 이미지와 함께 받은 파일에는 만든 곳의 이름도 서명도 없다. 그래서 은행 보안 프로그램이 처음 보는 프로그램으로 여겨
// 인터넷 접속을 허용할지 묻고, 사람이 차단하면 준비가 끝나지 않는다. 앱에는 같은 파일에 라이블리의 이름과 서명을 붙인 것이 들어 있다(desktop/guest-build.mjs).
const (
	sandboxName  = "LivelySandbox.exe"
	originalName = "qemu-system-x86_64.exe"
)

// sandboxFrom 은 앱에 든 프로그램이 어느 파일로 만든 것인지다(SHA-256). 빌드할 때 넣는다.
var sandboxFrom string

// sandboxIn 은 dir 에서 켤 프로그램의 경로다. ours 는 앱에 든 서명된 파일이고, DLL 이 있는 dir 에 놓고 쓴다.
// 받은 이미지의 원본이 sandboxFrom 과 다르면 함께 받은 DLL 과 맞지 않을 수 있다. 그때와 파일을 놓지 못할 때는 받은 원본을 그대로 쓴다. 이름만 낯설 뿐 같은 프로그램이다.
func sandboxIn(dir, ours string) string {
	original, placed := filepath.Join(dir, originalName), filepath.Join(dir, sandboxName)
	if ours == "" || sandboxFrom == "" {
		return original
	}
	if got, err := sumOf(original); err != nil || got != sandboxFrom {
		return original
	}
	want, err := sumOf(ours)
	if err != nil {
		return original
	}
	if got, err := sumOf(placed); err == nil && got == want {
		return placed
	}
	if put(ours, placed) != nil {
		return original
	}
	return placed
}

func sumOf(file string) (string, error) {
	f, err := os.Open(file)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// put 은 다 쓴 다음에 제 이름을 준다. 쓰다 끊긴 파일을 켜지 않는다.
func put(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	fresh := to + ".new"
	out, err := os.OpenFile(fresh, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o700)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if e := out.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = os.Rename(fresh, to)
	}
	if err != nil {
		os.Remove(fresh)
	}
	return err
}
