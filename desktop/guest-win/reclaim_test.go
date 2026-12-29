package main

import (
	"slices"
	"testing"
)

func TestFreePages(t *testing.T) {
	s := Spec{CPUs: 2, MemoryMB: 4096}
	if slices.Contains(s.args(false), "virtio-balloon-pci,free-page-reporting=on") {
		t.Fatal("원본 실행 파일에서도 페이지를 보고한다")
	}
	args := s.args(true)
	i := slices.Index(args, "virtio-balloon-pci,free-page-reporting=on")
	if i < 1 || args[i-1] != "-device" {
		t.Error("빈 메모리를 윈도우에 알릴 장치가 없다")
	}
	if i := slices.Index(args, "-m"); i < 0 || args[i+1] != "4096" {
		t.Error("다시 쓸 수 있는 최대 용량을 바꿨다")
	}
}
