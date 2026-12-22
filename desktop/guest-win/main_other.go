//go:build !windows

package main

import "os"

// 윈도우 전용이다. 다른 운영체제에서는 순수한 부분만 시험한다.
func main() { os.Exit(64) }
