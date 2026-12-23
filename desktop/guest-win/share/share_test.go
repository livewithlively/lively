package share

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/hugelgupf/p9/linux"
	"github.com/hugelgupf/p9/p9"
)

func init() { privateFolders = func() []string { return nil } } // 시험 폴더가 임시 폴더(앱 데이터 안)에 있다

func connect(t *testing.T, list ...Folder) (*Server, p9.File) {
	t.Helper()
	s := New(200000)
	for _, st := range s.Set(list) {
		if !st.OK {
			t.Fatalf("연결 실패: %+v", st)
		}
	}
	a, b := net.Pipe()
	go s.Handle(a)
	c, err := p9.NewClient(b)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { b.Close(); s.Set(nil) })
	root, err := c.Attach("")
	if err != nil {
		t.Fatal(err)
	}
	return s, root
}
func walk(t *testing.T, f p9.File, names ...string) p9.File {
	t.Helper()
	_, g, err := f.Walk(names)
	if err != nil {
		t.Fatalf("walk %v: %v", names, err)
	}
	return g
}
func want(t *testing.T, err error, e linux.Errno, what string) {
	t.Helper()
	if !errors.Is(err, e) {
		t.Fatalf("%s: %v (기대 %v)", what, err, e)
	}
}
func put(t *testing.T, dir, name, body string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}
func read(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestWritableFolderRoundTrip(t *testing.T) {
	dir := t.TempDir()
	put(t, dir, "a.txt", "사람이 쓴 글")
	_, root := connect(t, Folder{Tag: "mnt0", Path: dir, Write: true})
	d := walk(t, root, "mnt0")

	f := walk(t, d, "a.txt")
	if _, _, err := f.Open(p9.ReadWrite); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 100)
	n, err := f.ReadAt(buf, 0)
	if (err != nil && err != io.EOF) || string(buf[:n]) != "사람이 쓴 글" {
		t.Fatalf("%q %v", buf[:n], err)
	}
	if _, err := f.WriteAt([]byte("고침"), 0); err != nil {
		t.Fatal(err)
	}
	if err := f.SetAttr(p9.SetAttrMask{Size: true}, p9.SetAttr{Size: uint64(len("고침"))}); err != nil {
		t.Fatal(err)
	}
	f.Close()
	if got := read(t, filepath.Join(dir, "a.txt")); got != "고침" {
		t.Fatalf("%q", got)
	}

	nf, _, _, err := walk(t, d).Create("새 글.md", p9.WriteOnly, 0o644, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := nf.WriteAt([]byte("x"), 3); err != nil {
		t.Fatal(err)
	}
	nf.Close()
	if got := read(t, filepath.Join(dir, "새 글.md")); got != "\x00\x00\x00x" {
		t.Fatalf("%q", got)
	}
	// 이미 있는 파일을 덮는 이름 바꾸기. 편집기와 git 이 저장할 때 쓴다.
	if err := d.RenameAt("새 글.md", d, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "a.txt")); got != "\x00\x00\x00x" {
		t.Fatalf("%q", got)
	}
	if _, err := d.Mkdir("하위", 0o755, 0, 0); err != nil {
		t.Fatal(err)
	}
	want(t, d.UnlinkAt("하위", 0), linux.EISDIR, "폴더를 파일로 삭제")
	put(t, filepath.Join(dir, "하위"), "b", "")
	want(t, d.UnlinkAt("하위", linuxRemoveDir), linux.ENOTEMPTY, "빈 폴더가 아님")
	if err := walk(t, d, "하위").UnlinkAt("b", 0); err != nil {
		t.Fatal(err)
	}
	if err := d.UnlinkAt("하위", linuxRemoveDir); err != nil {
		t.Fatal(err)
	}
	_, _, _, err = walk(t, d).Create("a.txt", p9.ReadWrite, 0, 0, 0)
	want(t, err, linux.EEXIST, "있는 파일을 새로 만들기")
}

func TestReadOnlyFolderNeverChanges(t *testing.T) {
	dir := t.TempDir()
	p := put(t, dir, "a.txt", "원본")
	_, root := connect(t, Folder{Tag: "mnt0", Path: dir})
	d := walk(t, root, "mnt0")
	_, _, err := walk(t, d, "a.txt").Open(p9.WriteOnly)
	want(t, err, linux.EROFS, "쓰기로 열기")
	_, _, err = walk(t, d, "a.txt").Open(p9.OpenFlags(linuxTruncate))
	want(t, err, linux.EROFS, "읽기로 열면서 비우기")
	want(t, walk(t, d, "a.txt").SetAttr(p9.SetAttrMask{Size: true}, p9.SetAttr{}), linux.EROFS, "크기 바꾸기")
	_, _, _, err = walk(t, d).Create("b", p9.ReadWrite, 0, 0, 0)
	want(t, err, linux.EROFS, "만들기")
	_, err = d.Mkdir("c", 0, 0, 0)
	want(t, err, linux.EROFS, "폴더 만들기")
	want(t, d.UnlinkAt("a.txt", 0), linux.EROFS, "삭제")
	want(t, d.RenameAt("a.txt", d, "b"), linux.EROFS, "이름 바꾸기")
	if read(t, p) != "원본" {
		t.Fatal("읽기 전용 폴더의 파일이 바뀌었다")
	}
	if l, _ := os.ReadDir(dir); len(l) != 1 {
		t.Fatalf("항목 수 %d", len(l))
	}
}

func TestRevokeClosesOpenFiles(t *testing.T) {
	keep, drop := t.TempDir(), t.TempDir()
	put(t, keep, "k", "1")
	p := put(t, drop, "d", "1")
	s, root := connect(t, Folder{Tag: "mnt0", Path: keep, Write: true}, Folder{Tag: "mnt1", Path: drop, Write: true})
	k, d, dir := walk(t, root, "mnt0", "k"), walk(t, root, "mnt1", "d"), walk(t, root, "mnt1")
	for _, f := range []p9.File{k, d} {
		if _, _, err := f.Open(p9.ReadWrite); err != nil {
			t.Fatal(err)
		}
	}
	s.Set([]Folder{{Tag: "mnt0", Path: keep, Write: true}})
	if _, err := d.WriteAt([]byte("2"), 0); err == nil {
		t.Fatal("끊은 폴더에 써졌다")
	}
	if _, err := d.ReadAt(make([]byte, 1), 0); err == nil || err == io.EOF {
		t.Fatalf("끊은 폴더가 읽혔다: %v", err)
	}
	if _, _, err := dir.Walk([]string{"d"}); err == nil {
		t.Fatal("끊은 폴더 안을 찾았다")
	}
	if _, _, err := root.Walk([]string{"mnt1"}); !errors.Is(err, linux.ENOENT) {
		t.Fatalf("끊은 폴더가 목록에 있다: %v", err)
	}
	if read(t, p) != "1" {
		t.Fatal("끊은 뒤 내용이 바뀌었다")
	}
	if _, err := k.WriteAt([]byte("2"), 0); err != nil {
		t.Fatalf("그대로 둔 폴더의 열린 파일이 끊겼다: %v", err)
	}
	// 쓰기에서 읽기로 바꿀 때도 열려 있던 쓰기 손잡이는 끊긴다.
	s.Set([]Folder{{Tag: "mnt0", Path: keep}})
	if _, err := k.WriteAt([]byte("3"), 0); err == nil {
		t.Fatal("읽기 전용으로 바꾼 뒤에도 써졌다")
	}
}

func TestLinksCannotLeaveTheFolder(t *testing.T) {
	outside, dir := t.TempDir(), t.TempDir()
	secret := put(t, outside, "secret", "비밀")
	if err := os.Symlink(outside, filepath.Join(dir, "out")); err != nil {
		t.Skipf("이 계정은 링크를 만들 수 없다: %v", err)
	}
	if err := os.Symlink(secret, filepath.Join(dir, "file")); err != nil {
		t.Fatal(err)
	}
	_, root := connect(t, Folder{Tag: "mnt0", Path: dir, Write: true})
	d := walk(t, root, "mnt0")
	if _, _, err := d.Walk([]string{"out", "secret"}); err == nil {
		t.Fatal("폴더 링크를 따라 밖으로 나갔다")
	}
	if _, _, err := walk(t, d, "file").Open(p9.ReadOnly); err == nil {
		t.Fatal("파일 링크를 따라 밖을 열었다")
	}
	if _, _, _, err := walk(t, d, "out").Create("x", p9.ReadWrite, 0, 0, 0); err == nil {
		t.Fatal("링크 너머에 파일을 만들었다")
	}
	if _, _, err := d.Walk([]string{".."}); err == nil {
		t.Fatal("상위 폴더로 나갔다")
	}
	for _, target := range []string{outside, "../x", "a/../../x"} {
		if _, err := d.Symlink(target, "new", 0, 0); !errors.Is(err, linux.EPERM) {
			t.Fatalf("밖을 가리키는 링크 %q: %v", target, err)
		}
	}
	if l, _ := os.ReadDir(outside); len(l) != 1 {
		t.Fatal("밖의 폴더가 바뀌었다")
	}
}

// 만들 때는 안을 가리키던 링크도 얕은 자리로 옮기면 밖을 가리킬 수 있다. 링크 하나를 옮기든 그 링크가 든 폴더를 옮기든 막는다.
func TestMovedLinksCannotLeaveTheFolder(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "a", "b"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("x", filepath.Join(dir, "try")); err != nil {
		t.Skip("이 컴퓨터에서는 링크를 만들 수 없다")
	}
	_, root := connect(t, Folder{Tag: "mnt0", Path: dir, Write: true})
	d, a, b := walk(t, root, "mnt0"), walk(t, root, "mnt0", "a"), walk(t, root, "mnt0", "a", "b")
	for name, target := range map[string]string{"up": "../../outside", "side": "../c", "near": "c"} {
		if _, err := b.Symlink(target, name, 0, 0); err != nil {
			t.Fatal(name, err)
		}
	}
	want(t, b.RenameAt("up", a, "up"), linux.EPERM, "링크를 한 칸 위로")
	want(t, a.RenameAt("b", d, "b"), linux.EPERM, "링크가 든 폴더를 위로")
	for _, name := range []string{"side", "near"} {
		if err := b.RenameAt(name, a, name); err != nil {
			t.Fatal(name, "안을 가리키는 링크는 옮길 수 있어야 한다", err)
		}
	}
	if err := b.UnlinkAt("up", 0); err != nil {
		t.Fatal(err)
	}
	if err := a.RenameAt("b", d, "b"); err != nil {
		t.Fatal("링크가 없는 폴더", err)
	}
}

func TestTopLevelShowsOnlyFolders(t *testing.T) {
	a, b := t.TempDir(), t.TempDir()
	_, root := connect(t, Folder{Tag: "mnt0", Path: a, Write: true}, Folder{Tag: "mnt7", Path: b, Write: true})
	top := walk(t, root)
	if _, _, err := top.Open(p9.ReadOnly); err != nil {
		t.Fatal(err)
	}
	l, err := top.Readdir(0, 8192)
	if err != nil || len(l) != 2 || l[0].Name != "mnt0" || l[1].Name != "mnt7" {
		t.Fatalf("%v %v", l, err)
	}
	_, _, _, err = walk(t, root).Create("x", p9.ReadWrite, 0, 0, 0)
	want(t, err, linux.EROFS, "최상위에 만들기")
	put(t, a, "f", "1")
	want(t, walk(t, root, "mnt0").RenameAt("f", walk(t, root, "mnt7"), "f"), linux.EXDEV, "다른 폴더로 옮기기")
}

func TestFolderIdentity(t *testing.T) {
	base := t.TempDir()
	dir := filepath.Join(base, "장치")
	os.Mkdir(dir, 0o755)
	s := New(1)
	first := s.Set([]Folder{{Tag: "mnt0", Path: dir}})[0]
	if !first.OK || first.Identity == "" {
		t.Fatalf("%+v", first)
	}
	s.Set(nil)
	again := Folder{Tag: "mnt0", Path: dir, Identity: first.Identity}
	if st := s.Set([]Folder{again})[0]; !st.OK {
		t.Fatalf("같은 폴더를 거절했다: %+v", st)
	}
	s.Set(nil)
	// 같은 경로에 다른 폴더가 놓인다. 외장 장치를 바꿔 꽂은 것과 같다.
	if err := os.Rename(dir, dir+"-old"); err != nil {
		t.Fatal(err)
	}
	os.Mkdir(dir, 0o755)
	if st := s.Set([]Folder{again})[0]; st.OK || st.Reason != "folder-changed" {
		t.Fatalf("바뀐 폴더를 열었다: %+v", st)
	}
	os.Remove(dir)
	if st := s.Set([]Folder{again})[0]; st.OK || st.Reason != "folder-unavailable" {
		t.Fatalf("없는 폴더: %+v", st)
	}
}

func TestWideAndPrivatePlacesAreRefused(t *testing.T) {
	home := t.TempDir()
	home, _ = filepath.EvalSymlinks(home)
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for _, d := range []string{".ssh", "work", "sys/inner"} {
		os.MkdirAll(filepath.Join(home, d), 0o755)
	}
	old := privateFolders
	privateFolders = func() []string { return []string{filepath.Join(home, "sys")} }
	defer func() { privateFolders = old }()
	root := filepath.VolumeName(home) + string(filepath.Separator)
	for p, reason := range map[string]string{
		home: "folder-too-wide", filepath.Dir(home): "folder-too-wide", root: "folder-too-wide",
		filepath.Join(home, ".ssh"): "folder-private", filepath.Join(home, "sys"): "folder-private", filepath.Join(home, "sys", "inner"): "folder-private",
		filepath.Join(home, "work"): "", filepath.Join(home, "none"): "folder-unavailable", "work": "bad-path",
	} {
		got := ""
		if err := Allowed(p); err != nil {
			got = err.Error()
		}
		if got != reason {
			t.Errorf("%s: %q (기대 %q)", p, got, reason)
		}
	}
	if os.Symlink(home, filepath.Join(home, "work", "loop")) == nil {
		if err := Allowed(filepath.Join(home, "work", "loop")); err == nil || err.Error() != "folder-too-wide" {
			t.Errorf("홈을 가리키는 링크: %v", err)
		}
	}
}

func TestLargeFolderListing(t *testing.T) {
	dir := t.TempDir()
	const count = 3000
	for i := range count {
		put(t, dir, fmt.Sprintf("파일-%04d-%s", i, strings.Repeat("x", i%40)), "")
	}
	_, root := connect(t, Folder{Tag: "mnt0", Path: dir})
	d := walk(t, root, "mnt0")
	if _, _, err := d.Open(p9.ReadOnly); err != nil {
		t.Fatal(err)
	}
	seen, at := map[string]bool{}, uint64(0)
	for {
		l, err := d.Readdir(at, 8000)
		if err == io.EOF || (err == nil && len(l) == 0) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range l {
			if seen[e.Name] {
				t.Fatalf("두 번 나온 이름 %s", e.Name)
			}
			seen[e.Name], at = true, e.Offset
		}
	}
	if len(seen) != count {
		t.Fatalf("%d개만 보인다", len(seen))
	}
}

func TestWindowsNames(t *testing.T) {
	for _, n := range []string{"보통 이름.md", "a:b", `quote"x`, "끝점.", "끝칸 ", "a\\b", "\x01", "...", "x?*|<>"} {
		w := toWindowsName(n)
		if strings.ContainsAny(w, reservedChars) || strings.HasSuffix(w, ".") || strings.HasSuffix(w, " ") {
			t.Errorf("%q → %q 는 윈도우 이름이 될 수 없다", n, w)
		}
		if back := fromWindowsName(w); back != n {
			t.Errorf("%q → %q", n, back)
		}
	}
	for _, n := range []string{"", ".", "..", "a/b", "a\x00", strings.Repeat("x", 256)} {
		if _, err := hostName(n); err == nil {
			t.Errorf("%q 를 받아들였다", n)
		}
	}
}

func TestSpecialFilesStayHidden(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("유닉스 전용")
	}
	dir := t.TempDir()
	l, err := net.Listen("unix", filepath.Join(dir, "s"))
	if err != nil {
		t.Skip(err)
	}
	defer l.Close()
	_, root := connect(t, Folder{Tag: "mnt0", Path: dir, Write: true})
	if _, _, err := root.Walk([]string{"mnt0", "s"}); !errors.Is(err, linux.ENOENT) {
		t.Fatalf("소켓이 보인다: %v", err)
	}
}
