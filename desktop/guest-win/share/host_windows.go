package share

import (
	"errors"
	"fmt"
	"os"
	"syscall"

	"github.com/hugelgupf/p9/linux"
	"golang.org/x/sys/windows"
)

var privateFolders = func() []string {
	return []string{os.Getenv("SystemRoot"), os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramData"), os.Getenv("APPDATA"), os.Getenv("LOCALAPPDATA")}
}

// identity 는 볼륨 번호와 폴더 번호다. 같은 드라이브 문자에 다른 장치가 꽂혀도 구별된다.
func identity(r *os.Root) (string, error) {
	d, err := r.Open(".")
	if err != nil {
		return "", err
	}
	defer d.Close()
	var i windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(windows.Handle(d.Fd()), &i); err != nil {
		return "", err
	}
	return fmt.Sprintf("%08x-%08x%08x", i.VolumeSerialNumber, i.FileIndexHigh, i.FileIndexLow), nil
}

func space(p string) (free, total uint64, err error) {
	w, err := windows.UTF16PtrFromString(p)
	if err != nil {
		return 0, 0, err
	}
	err = windows.GetDiskFreeSpaceEx(w, &free, &total, nil)
	return free, total, err
}

func platformErrno(err error) linux.Errno {
	var e syscall.Errno
	if !errors.As(err, &e) {
		return 0
	}
	switch windows.Errno(e) {
	case windows.ERROR_SHARING_VIOLATION, windows.ERROR_LOCK_VIOLATION, windows.ERROR_USER_MAPPED_FILE:
		return linux.EBUSY
	case windows.ERROR_DIR_NOT_EMPTY:
		return linux.ENOTEMPTY
	case windows.ERROR_DISK_FULL, windows.ERROR_HANDLE_DISK_FULL:
		return linux.ENOSPC
	case windows.ERROR_INVALID_NAME:
		return linux.EINVAL
	case windows.ERROR_DIRECTORY:
		return linux.ENOTDIR
	case windows.ERROR_PRIVILEGE_NOT_HELD:
		return linux.EPERM
	case windows.ERROR_FILENAME_EXCED_RANGE:
		return linux.ENAMETOOLONG
	case windows.ERROR_NOT_SAME_DEVICE:
		return linux.EXDEV
	case windows.ERROR_WRITE_PROTECT:
		return linux.EROFS
	case windows.ERROR_NOT_READY, windows.ERROR_DEVICE_NOT_CONNECTED, windows.ERROR_NO_SUCH_DEVICE, windows.ERROR_GEN_FAILURE, windows.ERROR_FILE_INVALID:
		return linux.EIO
	}
	return 0
}
