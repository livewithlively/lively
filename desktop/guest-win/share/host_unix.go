//go:build unix

package share

import (
	"errors"
	"fmt"
	"os"
	"syscall"

	"github.com/hugelgupf/p9/linux"
)

var privateFolders = func() []string { return []string{"/usr", "/etc", "/System", "/Library"} }

func identity(r *os.Root) (string, error) {
	fi, err := r.Stat(".")
	if err != nil {
		return "", err
	}
	st := fi.Sys().(*syscall.Stat_t)
	return fmt.Sprintf("%x-%x", st.Dev, st.Ino), nil
}

func space(p string) (free, total uint64, err error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(p, &st); err != nil {
		return 0, 0, err
	}
	return st.Bavail * uint64(st.Bsize), st.Blocks * uint64(st.Bsize), nil
}

func platformErrno(err error) linux.Errno {
	if errors.Is(err, syscall.ENOTEMPTY) {
		return linux.ENOTEMPTY
	}
	return 0
}
