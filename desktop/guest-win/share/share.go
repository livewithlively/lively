// share 는 사람이 고른 폴더만 게스트에 보여 주는 9P2000.L 서버다.
//
// 지키는 것
//   - 폴더마다 os.Root 하나로만 연다. 링크나 ".."로 폴더 밖에 나갈 수 없다.
//   - 연결을 끊으면 이미 열린 파일까지 바로 닫는다. 게스트가 협조하지 않아도 더는 읽거나 쓸 수 없다.
//   - 고를 때의 폴더와 지금 그 경로에 있는 폴더가 같은 것인지 확인한다. 외장 장치가 바뀌면 열지 않는다.
//   - 게스트에서 바꾼 권한, 소유자, 확장 속성은 사람의 파일에 반영하지 않는다.
package share

import (
	"errors"
	"hash/fnv"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/hugelgupf/p9/linux"
	"github.com/hugelgupf/p9/p9"
)

// Folder 는 앱이 알려 준 폴더 하나다. Identity 는 고를 때 받은 값이고, 비어 있으면 확인하지 않는다.
type Folder struct {
	Tag      string `json:"tag"`
	Path     string `json:"path"`
	Write    bool   `json:"write"`
	Identity string `json:"identity,omitempty"`
}

// State 는 폴더 하나를 연 결과다.
type State struct {
	Tag      string `json:"tag"`
	OK       bool   `json:"ok"`
	Identity string `json:"identity,omitempty"`
	Source   string `json:"source,omitempty"` // 게스트가 붙일 자리
	Reason   string `json:"reason,omitempty"`
}

type folder struct {
	Folder
	root *os.Root
	mu   sync.Mutex
	open map[*os.File]struct{}
	gone bool
}

func (f *folder) track(file *os.File) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.gone {
		file.Close()
		return linux.ESTALE
	}
	f.open[file] = struct{}{}
	return nil
}
func (f *folder) release(file *os.File) error {
	f.mu.Lock()
	delete(f.open, file)
	f.mu.Unlock()
	return file.Close()
}
func (f *folder) live() bool { f.mu.Lock(); defer f.mu.Unlock(); return !f.gone }
func (f *folder) revoke() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.gone = true
	f.root.Close()
	for file := range f.open {
		file.Close()
	}
	f.open = nil
}

// Server 는 연결된 폴더의 목록이다. 최상위에는 폴더 이름표만 보이고 아무것도 만들 수 없다.
type Server struct {
	owner   uint32
	mu      sync.RWMutex
	folders map[string]*folder
}

func New(owner uint32) *Server { return &Server{owner: owner, folders: map[string]*folder{}} }

// Attach implements p9.Attacher.
func (s *Server) Attach() (p9.File, error) { return &node{s: s}, nil }

// Handle 은 게스트와의 통로 하나를 끝까지 맡는다.
func (s *Server) Handle(c io.ReadWriteCloser) error { return p9.NewServer(s).Handle(c, c) }

// Set 은 연결할 폴더 전체를 바꾼다. 목록에 없는 폴더는 이 함수가 돌아올 때 이미 끊겨 있다.
func (s *Server) Set(list []Folder) []State {
	out := make([]State, 0, len(list))
	next := map[string]*folder{}
	s.mu.RLock()
	old := s.folders
	s.mu.RUnlock()
	for _, want := range list {
		if was := old[want.Tag]; was != nil && was.Path == want.Path && was.Write == want.Write && was.live() {
			if id, err := identity(was.root); err == nil && (want.Identity == "" || id == want.Identity) {
				next[want.Tag] = was
				out = append(out, State{Tag: want.Tag, OK: true, Identity: id, Source: "9p:" + want.Tag})
				continue
			}
		}
		f, id, err := openFolder(want)
		if err != nil {
			out = append(out, State{Tag: want.Tag, Reason: err.Error()})
			continue
		}
		next[want.Tag] = f
		out = append(out, State{Tag: want.Tag, OK: true, Identity: id, Source: "9p:" + want.Tag})
	}
	s.mu.Lock()
	s.folders = next
	s.mu.Unlock()
	for tag, f := range old {
		if next[tag] != f {
			f.revoke()
		}
	}
	return out
}

func validTag(tag string) bool {
	if len(tag) < 4 || len(tag) > 32 || !strings.HasPrefix(tag, "mnt") {
		return false
	}
	return strings.Trim(tag[3:], "0123456789") == ""
}

func openFolder(want Folder) (*folder, string, error) {
	if !validTag(want.Tag) {
		return nil, "", errors.New("bad-tag")
	}
	if err := Allowed(want.Path); err != nil {
		return nil, "", err
	}
	root, err := os.OpenRoot(want.Path)
	if err != nil {
		return nil, "", errors.New("folder-unavailable")
	}
	id, err := identity(root)
	if err != nil || (want.Identity != "" && id != want.Identity) {
		root.Close()
		return nil, "", errors.New("folder-changed")
	}
	return &folder{Folder: want, root: root, open: map[*os.File]struct{}{}}, id, nil
}

// Allowed 는 통째로 넘겨서는 안 되는 자리를 거절한다. 앱도 같은 검사를 하지만 여기서 한 번 더 본다.
func Allowed(p string) error {
	if !filepath.IsAbs(p) {
		return errors.New("bad-path")
	}
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return errors.New("folder-unavailable")
	}
	if fi, err := os.Stat(real); err != nil || !fi.IsDir() {
		return errors.New("folder-unavailable")
	}
	for _, q := range []string{filepath.Clean(p), real} {
		if err := allowedPlace(q); err != nil {
			return err
		}
	}
	return nil
}

func allowedPlace(q string) error {
	home, _ := os.UserHomeDir()
	if filepath.Dir(q) == q || (home != "" && within(q, home)) {
		return errors.New("folder-too-wide")
	}
	for _, s := range privateFolders() {
		if s != "" && (within(q, s) || within(s, q)) {
			return errors.New("folder-private")
		}
	}
	// 홈의 숨김 폴더에는 열쇠와 로그인 정보가 있다.
	if home != "" && within(home, q) {
		if rel, err := filepath.Rel(home, q); err == nil && strings.HasPrefix(rel, ".") {
			return errors.New("folder-private")
		}
	}
	return nil
}

func fold(s string) string {
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		return strings.ToLower(s)
	}
	return s
}

// within 은 outer 가 inner 와 같거나 inner 를 품는지 본다.
func within(outer, inner string) bool {
	rel, err := filepath.Rel(fold(filepath.Clean(outer)), fold(filepath.Clean(inner)))
	return err == nil && (rel == "." || filepath.IsLocal(rel))
}

type node struct {
	p9.DefaultWalkGetAttr
	s    *Server
	f    *folder // nil 이면 최상위
	rel  string
	file *os.File
	list []p9.Dirent
}

var _ p9.File = &node{}

func visible(m fs.FileMode) bool {
	t := m.Type()
	return t == 0 || t == fs.ModeDir || t == fs.ModeSymlink
}

func (n *node) child(name string) (*node, error) {
	if n.f == nil {
		n.s.mu.RLock()
		f := n.s.folders[name]
		n.s.mu.RUnlock()
		if f == nil {
			return nil, linux.ENOENT
		}
		return &node{s: n.s, f: f, rel: "."}, nil
	}
	host, err := hostName(name)
	if err != nil {
		return nil, err
	}
	return &node{s: n.s, f: n.f, rel: path.Join(n.rel, host)}, nil
}

func (n *node) stat() (fs.FileInfo, error) {
	if n.f != nil && !n.f.live() {
		return nil, linux.ESTALE
	}
	if n.file != nil {
		return n.file.Stat()
	}
	return n.f.root.Lstat(n.rel)
}

func qidType(m fs.FileMode) p9.QIDType {
	switch {
	case m.IsDir():
		return p9.TypeDir
	case m&fs.ModeSymlink != 0:
		return p9.TypeSymlink
	}
	return p9.TypeRegular
}

// 판 번호를 0으로 두면 게스트가 내용을 보관하지 않는다. 사람이 같은 파일을 고쳐도 바로 보인다.
func (n *node) qid(m fs.FileMode) p9.QID {
	h := fnv.New64a()
	if n.f != nil {
		io.WriteString(h, n.f.Tag+"/"+fold(n.rel))
	}
	return p9.QID{Type: qidType(m), Path: h.Sum64()}
}

func (n *node) info() (p9.QID, fs.FileInfo, error) {
	if n.f == nil {
		return n.qid(fs.ModeDir), nil, nil
	}
	fi, err := n.stat()
	if err != nil {
		return p9.QID{}, nil, errno(err)
	}
	if !visible(fi.Mode()) {
		return p9.QID{}, nil, linux.ENOENT
	}
	return n.qid(fi.Mode()), fi, nil
}

func (n *node) Walk(names []string) ([]p9.QID, p9.File, error) {
	if len(names) == 0 {
		return nil, &node{s: n.s, f: n.f, rel: n.rel}, nil
	}
	var qids []p9.QID
	at := n
	for _, name := range names {
		next, err := at.child(name)
		if err != nil {
			return nil, nil, err
		}
		q, _, err := next.info()
		if err != nil {
			return nil, nil, err
		}
		qids, at = append(qids, q), next
	}
	return qids, at, nil
}

func (n *node) StatFS() (p9.FSStat, error) {
	st := p9.FSStat{Type: 0x01021997, BlockSize: 4096, NameLength: 255}
	if n.f != nil {
		if free, total, err := space(n.f.Path); err == nil {
			st.Blocks, st.BlocksFree, st.BlocksAvailable = total/4096, free/4096, free/4096
		}
	}
	return st, nil
}

func (n *node) GetAttr(req p9.AttrMask) (p9.QID, p9.AttrMask, p9.Attr, error) {
	q, fi, err := n.info()
	if err != nil {
		return q, p9.AttrMask{}, p9.Attr{}, err
	}
	a := p9.Attr{UID: p9.UID(n.s.owner), GID: p9.GID(n.s.owner), NLink: 1, BlockSize: 4096}
	if fi == nil {
		a.Mode = p9.ModeDirectory | 0o555
		return q, req, a, nil
	}
	perm := p9.FileMode(0o777)
	if !n.f.Write {
		perm = 0o555
	}
	switch {
	case fi.IsDir():
		a.Mode = p9.ModeDirectory | perm
	case fi.Mode()&fs.ModeSymlink != 0:
		a.Mode = p9.ModeSymlink | 0o777
		if t, err := n.Readlink(); err == nil {
			a.Size = uint64(len(t))
		}
	default:
		a.Mode, a.Size = p9.ModeRegular|perm, uint64(fi.Size())
	}
	a.Blocks = (a.Size + 511) / 512
	sec, ns := uint64(fi.ModTime().Unix()), uint64(fi.ModTime().Nanosecond())
	a.ATimeSeconds, a.MTimeSeconds, a.CTimeSeconds = sec, sec, sec
	a.ATimeNanoSeconds, a.MTimeNanoSeconds, a.CTimeNanoSeconds = ns, ns, ns
	return q, req, a, nil
}

func (n *node) writable() error {
	if n.f == nil || !n.f.Write {
		return linux.EROFS
	}
	if !n.f.live() {
		return linux.ESTALE
	}
	return nil
}

func (n *node) SetAttr(valid p9.SetAttrMask, attr p9.SetAttr) error {
	if err := n.writable(); err != nil {
		return err
	}
	if valid.Size {
		if err := n.truncate(int64(attr.Size)); err != nil {
			return errno(err)
		}
	}
	if valid.MTime && valid.MTimeNotSystemTime {
		at := time.Unix(int64(attr.MTimeSeconds), int64(attr.MTimeNanoSeconds))
		if err := n.f.root.Chtimes(n.rel, at, at); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return errno(err)
		}
	}
	return nil
}

func (n *node) truncate(size int64) error {
	if n.file != nil && n.file.Truncate(size) == nil {
		return nil
	}
	f, err := n.f.root.OpenFile(n.rel, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Truncate(size)
}

func (n *node) Close() error {
	if n.file == nil {
		return nil
	}
	return n.f.release(n.file)
}

const linuxTruncate = 0o1000

func (n *node) Open(mode p9.OpenFlags) (p9.QID, uint32, error) {
	q, fi, err := n.info()
	if err != nil || n.f == nil {
		return q, 0, err
	}
	flags := int(mode & 3)
	if flags != 0 || uint32(mode)&linuxTruncate != 0 {
		if err := n.writable(); err != nil {
			return q, 0, err
		}
		if fi.IsDir() {
			return q, 0, linux.EISDIR
		}
	}
	goFlags := map[int]int{0: os.O_RDONLY, 1: os.O_WRONLY, 2: os.O_RDWR}[flags]
	if uint32(mode)&linuxTruncate != 0 {
		goFlags |= os.O_TRUNC
	}
	f, err := n.f.root.OpenFile(n.rel, goFlags, 0)
	if err != nil {
		return q, 0, errno(err)
	}
	if err := n.f.track(f); err != nil {
		return q, 0, err
	}
	n.file = f
	return q, 0, nil
}

func (n *node) ReadAt(p []byte, off int64) (int, error) {
	if n.file == nil {
		return 0, linux.EBADF
	}
	c, err := n.file.ReadAt(p, off)
	if err != nil && err != io.EOF {
		return c, errno(err)
	}
	return c, err
}

func (n *node) WriteAt(p []byte, off int64) (int, error) {
	if err := n.writable(); err != nil {
		return 0, err
	}
	if n.file == nil {
		return 0, linux.EBADF
	}
	c, err := n.file.WriteAt(p, off)
	return c, errno(err)
}

func (n *node) FSync() error {
	if n.file == nil || !n.f.Write {
		return nil
	}
	return errno(n.file.Sync())
}

func (n *node) Create(name string, mode p9.OpenFlags, _ p9.FileMode, _ p9.UID, _ p9.GID) (p9.File, p9.QID, uint32, error) {
	c, err := n.make(name)
	if err != nil {
		return nil, p9.QID{}, 0, err
	}
	flags := os.O_RDWR
	if mode&3 == 1 {
		flags = os.O_WRONLY
	}
	f, err := n.f.root.OpenFile(c.rel, flags|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		return nil, p9.QID{}, 0, errno(err)
	}
	if err := n.f.track(f); err != nil {
		return nil, p9.QID{}, 0, err
	}
	c.file = f
	return c, c.qid(0), 0, nil
}

// make 는 이 폴더 안에 새로 만들 자리를 돌려준다.
func (n *node) make(name string) (*node, error) {
	if err := n.writable(); err != nil {
		return nil, err
	}
	return n.child(name)
}

func (n *node) Mkdir(name string, _ p9.FileMode, _ p9.UID, _ p9.GID) (p9.QID, error) {
	c, err := n.make(name)
	if err != nil {
		return p9.QID{}, err
	}
	if err := n.f.root.Mkdir(c.rel, 0o777); err != nil {
		return p9.QID{}, errno(err)
	}
	return c.qid(fs.ModeDir), nil
}

// Symlink 는 폴더 안을 가리키는 상대 링크만 만든다. 밖을 가리키는 링크는 나중에 사람의 프로그램이 따라갈 수 있다.
func (n *node) Symlink(target, name string, _ p9.UID, _ p9.GID) (p9.QID, error) {
	c, err := n.make(name)
	if err != nil {
		return p9.QID{}, err
	}
	if path.IsAbs(target) || !filepath.IsLocal(path.Join(n.rel, target)) {
		return p9.QID{}, linux.EPERM
	}
	if err := n.f.root.Symlink(filepath.FromSlash(target), c.rel); err != nil {
		return p9.QID{}, errno(err)
	}
	return c.qid(fs.ModeSymlink), nil
}

func (n *node) Readlink() (string, error) {
	if n.f == nil {
		return "", linux.EINVAL
	}
	t, err := n.f.root.Readlink(n.rel)
	if err != nil {
		return "", errno(err)
	}
	return filepath.ToSlash(t), nil
}

func (n *node) Link(p9.File, string) error { return linux.EPERM }

// Mknod 은 보통 파일만 만든다. 리눅스는 열지 않고 파일을 만들 때 이 요청을 쓴다.
func (n *node) Mknod(name string, mode p9.FileMode, _, _ uint32, uid p9.UID, gid p9.GID) (p9.QID, error) {
	if !mode.IsRegular() {
		return p9.QID{}, linux.EPERM
	}
	f, q, _, err := n.Create(name, 1, mode, uid, gid)
	if err != nil {
		return q, err
	}
	return q, f.Close()
}

func (n *node) move(from *node, dir p9.File, name string) error {
	to, ok := dir.(*node)
	if !ok || to.f != n.f {
		return linux.EXDEV
	}
	c, err := to.make(name)
	if err != nil {
		return err
	}
	if n.escapes(from.rel, c.rel) {
		return linux.EPERM
	}
	return errno(n.f.root.Rename(from.rel, c.rel))
}

// escapes 는 옮긴 다음에 폴더 밖을 가리키게 될 링크가 있는지 본다. 만들 때는 안을 가리켰어도 얕은 자리로 옮기면 밖을 가리킬 수 있다.
func (n *node) escapes(from, to string) bool {
	if strings.Count(to, "/") >= strings.Count(from, "/") {
		return false
	}
	out := func(p string) bool {
		t, err := n.f.root.Readlink(p)
		t = filepath.ToSlash(t)
		return err != nil || path.IsAbs(t) || !filepath.IsLocal(path.Join(path.Dir(to+strings.TrimPrefix(p, from)), t))
	}
	if fi, err := n.f.root.Lstat(from); err != nil || !fi.IsDir() {
		return err == nil && fi.Mode()&fs.ModeSymlink != 0 && out(from)
	}
	bad := false
	_ = fs.WalkDir(n.f.root.FS(), from, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.Type()&fs.ModeSymlink != 0 && out(p) {
			bad = true
			return fs.SkipAll
		}
		return nil
	})
	return bad
}
func (n *node) Rename(dir p9.File, name string) error {
	if err := n.writable(); err != nil {
		return err
	}
	return n.move(n, dir, name)
}
func (n *node) RenameAt(old string, dir p9.File, name string) error {
	from, err := n.make(old)
	if err != nil {
		return err
	}
	return n.move(from, dir, name)
}
func (n *node) Renamed(dir p9.File, name string) {
	if to, ok := dir.(*node); ok && n.f != nil {
		if c, err := to.child(name); err == nil {
			n.rel = c.rel
		}
	}
}

const linuxRemoveDir = 0x200

func (n *node) UnlinkAt(name string, flags uint32) error {
	c, err := n.make(name)
	if err != nil {
		return err
	}
	_, fi, err := c.info()
	if err != nil {
		return err
	}
	if fi.IsDir() && flags&linuxRemoveDir == 0 {
		return linux.EISDIR
	}
	if !fi.IsDir() && flags&linuxRemoveDir != 0 {
		return linux.ENOTDIR
	}
	return errno(n.f.root.Remove(c.rel))
}

func (n *node) entries() ([]p9.Dirent, error) {
	var out []p9.Dirent
	add := func(name string, c *node, m fs.FileMode) {
		q := c.qid(m)
		out = append(out, p9.Dirent{QID: q, Type: q.Type, Name: name, Offset: uint64(len(out) + 1)})
	}
	if n.f == nil {
		n.s.mu.RLock()
		defer n.s.mu.RUnlock()
		tags := make([]string, 0, len(n.s.folders))
		for tag := range n.s.folders {
			tags = append(tags, tag)
		}
		sort.Strings(tags)
		for _, tag := range tags {
			add(tag, &node{s: n.s, f: n.s.folders[tag], rel: "."}, fs.ModeDir)
		}
		return out, nil
	}
	if n.file == nil {
		return nil, linux.EBADF
	}
	if _, err := n.file.Seek(0, io.SeekStart); err != nil {
		return nil, errno(err)
	}
	list, err := n.file.ReadDir(-1)
	if err != nil {
		return nil, errno(err)
	}
	for _, e := range list {
		if visible(e.Type()) {
			add(guestName(e.Name()), &node{s: n.s, f: n.f, rel: path.Join(n.rel, e.Name())}, e.Type())
		}
	}
	return out, nil
}

func (n *node) Readdir(offset uint64, count uint32) (p9.Dirents, error) {
	if n.f != nil && !n.f.live() {
		return nil, linux.ESTALE
	}
	if offset == 0 || n.list == nil {
		list, err := n.entries()
		if err != nil {
			return nil, err
		}
		n.list = list
	}
	if offset >= uint64(len(n.list)) {
		return nil, io.EOF
	}
	rest := n.list[offset:]
	// 항목 하나는 적어도 24바이트다. 실을 수 없는 만큼은 만들지 않는다.
	if most := int(count)/24 + 1; len(rest) > most {
		rest = rest[:most]
	}
	return rest, nil
}

// 게스트 안의 잠금은 리눅스가 스스로 지킨다. 사람의 프로그램이 건 잠금과는 맞추지 않는다.
func (n *node) Lock(int, p9.LockType, p9.LockFlags, uint64, uint64, string) (p9.LockStatus, error) {
	return p9.LockStatusOK, nil
}
func (n *node) SetXattr(string, []byte, p9.XattrFlags) error { return linux.EOPNOTSUPP }
func (n *node) GetXattr(string) ([]byte, error)              { return nil, linux.EOPNOTSUPP }
func (n *node) ListXattrs() ([]string, error)                { return nil, linux.EOPNOTSUPP }
func (n *node) RemoveXattr(string) error                     { return linux.EOPNOTSUPP }

const reservedChars = `\:*?"<>|`

// hostName 은 게스트의 이름을 이 컴퓨터의 이름으로 바꾼다. 윈도우 이름에 쓸 수 없는 글자는 WSL 과 같은 자리(U+F000)로 옮긴다.
func hostName(name string) (string, error) {
	if name == "" || name == "." || name == ".." || len(name) > 255 || strings.ContainsAny(name, "/\x00") {
		return "", linux.EINVAL
	}
	if runtime.GOOS != "windows" {
		return name, nil
	}
	return toWindowsName(name), nil
}
func guestName(name string) string {
	if runtime.GOOS != "windows" {
		return name
	}
	return fromWindowsName(name)
}
func toWindowsName(name string) string {
	r := []rune(name)
	for i, c := range r {
		if c < 32 || strings.ContainsRune(reservedChars, c) || (i == len(r)-1 && (c == '.' || c == ' ')) {
			r[i] = 0xF000 + c
		}
	}
	return string(r)
}
func fromWindowsName(name string) string {
	return strings.Map(func(c rune) rune {
		if o := c - 0xF000; o > 0 && o < 128 && (o < 32 || o == '.' || o == ' ' || strings.ContainsRune(reservedChars, o)) {
			return o
		}
		return c
	}, name)
}

func errno(err error) error {
	if err == nil {
		return nil
	}
	var e linux.Errno
	if errors.As(err, &e) {
		return e
	}
	if errors.Is(err, os.ErrClosed) {
		return linux.ESTALE
	}
	if e := platformErrno(err); e != 0 {
		return e
	}
	if strings.Contains(err.Error(), "escapes") {
		return linux.EACCES
	}
	return linux.ExtractErrno(err)
}
