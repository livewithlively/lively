// 맥에서 라이블리 전용 리눅스 게스트를 켜는 작은 실행기. 앱의 자식 프로세스로만 뜬다.
// 표준 입력의 첫 줄로 구성을 받고, 그 뒤의 표준 입출력은 게스트의 관리 통로와 그대로 잇는다.
// 앱이 떠나면(표준 입력이 닫히면) linger 초까지 켜 둔 채 새로 뜬 앱이 다시 붙기를 기다린다. 앱이 업데이트로 다시 시작하거나 오류로 꺼져도 세션이 끊기지 않게 하려는 것이다.
// 오지 않으면 게스트를 끈다. 돌볼 앱 없이 남아 도는 가상 머신을 만들지 않기 위해서다. 윈도우 실행기(desktop/guest-win)와 규약이 같다.
import Foundation
import Virtualization

struct Folder: Decodable { let tag: String; let path: String; let write: Bool; let identity: String? }
struct Spec: Decodable {
  let kernel: String, initrd: String, system: String, session: String, data: String
  let cpus: Int, memoryMb: UInt64
  let debug: Bool?
  let console: String?
  let append: String?
  let linger: Double?
}
struct Command: Decodable { let host: String; let shares: [Folder]?; let mb: UInt64?; let expiresAt: Double? }

// ── 앱과의 통로 ──
// 처음에는 앱이 띄운 표준 입출력이고, 앱이 새로 떠서 다시 붙으면 appSocket 의 연결이다. 한 번에 하나만 붙는다.
// 새 앱이 옛 실행기에 붙는다. 그래서 여기의 명령과 답은 더하기만 하고 뜻을 바꾸지 않는다.
let appSocket = "run/app.sock", settingsFile = "settings.json"   // 작업 폴더가 격리 실행의 폴더다. 앱을 삭제하면 설정부터 사라진다
let outLock = NSLock()
var app: Int32 = 1   // 지금 붙은 앱에게 쓰는 자리. 없으면 -1
/// 앱에 한 줄을 보낸다. 앱이 없거나 막 떠났으면 버린다. 다시 붙은 앱은 지금 상태를 새로 묻는다.
func send(_ line: Data) {
  outLock.lock(); defer { outLock.unlock() }
  if app >= 0 { _ = put(app, line + Data([10])) }
}
func put(_ fd: Int32, _ d: Data) -> Bool {
  d.withUnsafeBytes { p in
    var at = 0
    while at < p.count {
      let n = write(fd, p.baseAddress! + at, p.count - at)
      if n < 0 && errno == EINTR { continue }
      if n <= 0 { return false }
      at += n
    }
    return true
  }
}
func attached(_ fd: Int32) { outLock.lock(); app = fd; outLock.unlock() }
func emit(_ o: [String: Any]) {
  guard let d = try? JSONSerialization.data(withJSONObject: ["host": o]) else { return }
  send(d)
}
func fail(_ why: String) -> Never { emit(["event": "failed", "reason": why]); exit(1) }

/// 열린 자리 하나에서 줄을 차례로 읽는다. 끝나면 nil 이다.
final class Lines {
  let fd: Int32
  var held = Data()
  init(_ fd: Int32) { self.fd = fd }
  func next() -> Data? {
    var chunk = [UInt8](repeating: 0, count: 65536)
    while true {
      if let nl = held.firstIndex(of: 10) {
        let line = Data(held[held.startIndex..<nl])
        held = Data(held[held.index(after: nl)...])
        return line
      }
      let n = read(fd, &chunk, chunk.count)
      if n < 0 && errno == EINTR { continue }
      if n <= 0 { return nil }
      held.append(contentsOf: chunk[0..<n])
    }
  }
}
/// 유닉스 소켓을 만들어 use(bind 또는 connect)한다. 안 되면 -1.
func unixSocket(_ path: String, _ use: (Int32, UnsafePointer<sockaddr>, socklen_t) -> Int32) -> Int32 {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  var at = sockaddr_un()
  at.sun_family = sa_family_t(AF_UNIX)
  withUnsafeMutableBytes(of: &at.sun_path) { $0.copyBytes(from: path.utf8) }
  let ok = withUnsafePointer(to: &at) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { use(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
  if fd >= 0 && ok == 0 { return fd }
  close(fd); return -1
}
/// 새로 뜬 앱이 붙을 자리를 연다. 앞의 실행기가 남긴 파일은 치운다.
func openDoor() -> Int32 {
  unlink(appSocket)
  let fd = unixSocket(appSocket, bind)
  return fd >= 0 && listen(fd, 4) == 0 ? fd : -1
}
/// 다시 붙은 앱이다. 정한 시간이 지났으면 nil 이다. 앱이 없는 동안 컴퓨터가 잠들었다 깨도 nil 이다. 잠들기 전에 세션의 통신을 막고 깨어난 뒤에 실행권을 확인하는 일을
/// 앱이 하는데, 그것 없이 이어 돌면 같은 대화가 중앙과 두 곳에서 돌 수 있다. 폴더를 지우는 중이면 디스크를 놓아 주려고 끈다.
func nextApp(_ door: Int32, linger: Double) -> Int32? {
  guard door >= 0, !ending else { return nil }
  let since = Date()
  var last = since
  while true {
    var p = pollfd(fd: door, events: Int16(POLLIN), revents: 0)
    if poll(&p, 1, 2000) > 0 {
      let fd = accept(door, nil, nil)
      if fd >= 0 { return fd }
      usleep(200_000)
    }
    let now = Date()
    if now.timeIntervalSince(since) >= linger || now.timeIntervalSince(last) > 10 || !FileManager.default.fileExists(atPath: settingsFile) { return nil }
    last = now
  }
}
/// 새로 뜬 앱과 이미 도는 실행기를 잇는다. 앱은 이것을 자식으로 띄우고 처음 켤 때와 같이 표준 입출력으로 말한다. 붙을 실행기가 없으면 1 로 끝난다.
func attach() -> Never {
  let fd = unixSocket(appSocket, connect)
  if fd < 0 { exit(1) }
  func pump(_ from: Int32, _ to: Int32) {
    var chunk = [UInt8](repeating: 0, count: 65536)
    while true {
      let n = read(from, &chunk, chunk.count)
      if n < 0 && errno == EINTR { continue }
      if n <= 0 || !put(to, Data(chunk[0..<n])) { return }
    }
  }
  Thread.detachNewThread { pump(0, fd); exit(0) }   // 앱이 떠났다
  pump(fd, 1); exit(0)                              // 실행기가 끝났다
}

// 폴더 하나에 공유 장치 하나를 쓴다. 한 장치에 여럿을 실으면 폴더를 더할 때 이미 열어 둔 다른 폴더의 파일까지 끊긴다.
let slotCount = 8

// 통째로 넘겨서는 안 되는 자리를 거절한다. 앱도 같은 검사를 하지만 여기서 한 번 더 본다.
func refusal(_ path: String) -> String? {
  guard path.hasPrefix("/") else { return "bad-path" }
  let real = URL(fileURLWithPath: path).resolvingSymlinksInPath()
  var isDir: ObjCBool = false
  guard FileManager.default.fileExists(atPath: real.path, isDirectory: &isDir), isDir.boolValue else { return "folder-unavailable" }
  let home = FileManager.default.homeDirectoryForCurrentUser.resolvingSymlinksInPath().path
  func within(_ outer: String, _ inner: String) -> Bool {
    let o = outer.lowercased(), i = inner.lowercased()
    return i == o || i.hasPrefix(o.hasSuffix("/") ? o : o + "/")
  }
  if (try? real.resourceValues(forKeys: [.isVolumeKey]).isVolume) == true { return "folder-too-wide" }
  for p in [URL(fileURLWithPath: path).standardizedFileURL.path, real.path] {
    if p == "/" || p == "/Volumes" || within(p, home) { return "folder-too-wide" }
    let cloud = [home + "/Library/Mobile Documents", home + "/Library/CloudStorage"]
    let inCloud = cloud.contains { within($0, p) && p.lowercased() != $0.lowercased() }
    for s in ["/System", "/Library", "/usr", "/etc", "/private/etc", "/Applications", home + "/Library"] where !inCloud {
      if within(s, p) || within(p, s) { return "folder-private" }
    }
    // 홈의 숨김 폴더에는 열쇠와 로그인 정보가 있다.
    if within(home, p), p.dropFirst(home.count + 1).hasPrefix(".") { return "folder-private" }
  }
  return nil
}
// 볼륨과 폴더 번호. 같은 자리에 다른 장치가 붙어도 구별된다.
func identity(_ path: String) -> String? {
  let real = URL(fileURLWithPath: path).resolvingSymlinksInPath()
  var st = stat()
  guard stat(real.path, &st) == 0, let v = try? real.resourceValues(forKeys: [.volumeUUIDStringKey]).volumeUUIDString else { return nil }
  return "\(v.lowercased())-\(String(st.st_ino, radix: 16))"
}

final class Runner: NSObject, VZVirtualMachineDelegate {
  let queue = DispatchQueue(label: "io.lvly.guest")
  var machine: VZVirtualMachine!
  private var fullMemory: UInt64 = 0
  let toGuest = Pipe(), fromGuest = Pipe()
  var stopping = false

  func disk(_ path: String, _ id: String, readOnly: Bool) throws -> VZVirtioBlockDeviceConfiguration {
    let a = try VZDiskImageStorageDeviceAttachment(url: URL(fileURLWithPath: path), readOnly: readOnly,
      cachingMode: .cached, synchronizationMode: readOnly ? .none : .fsync)
    let d = VZVirtioBlockDeviceConfiguration(attachment: a)
    d.blockDeviceIdentifier = id
    return d
  }

  func configure(_ s: Spec) throws -> VZVirtualMachineConfiguration {
    let c = VZVirtualMachineConfiguration()
    let boot = VZLinuxBootLoader(kernelURL: URL(fileURLWithPath: s.kernel))
    boot.initialRamdiskURL = URL(fileURLWithPath: s.initrd)
    boot.commandLine = "root=/dev/disk/by-id/virtio-livsystem rootfstype=squashfs ro quiet loglevel=3 systemd.show_status=false panic=5 "
      + (s.console != nil ? "console=hvc0 " : "") + (s.debug == true ? "lively.debug=1 " + (s.append ?? "") : "")
    c.bootLoader = boot
    c.platform = VZGenericPlatformConfiguration()
    c.cpuCount = max(VZVirtualMachineConfiguration.minimumAllowedCPUCount, min(s.cpus, VZVirtualMachineConfiguration.maximumAllowedCPUCount))
    c.memorySize = max(VZVirtualMachineConfiguration.minimumAllowedMemorySize, min(s.memoryMb << 20, VZVirtualMachineConfiguration.maximumAllowedMemorySize))
    c.memoryBalloonDevices = [VZVirtioTraditionalMemoryBalloonDeviceConfiguration()]
    c.storageDevices = [try disk(s.system, "livsystem", readOnly: true), try disk(s.data, "livdata", readOnly: false), try disk(s.session, "livsession", readOnly: true)]
    let net = VZVirtioNetworkDeviceConfiguration()
    net.attachment = VZNATNetworkDeviceAttachment()
    c.networkDevices = [net]
    c.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
    c.directorySharingDevices = (0..<slotCount).map { i in
      let fs = VZVirtioFileSystemDeviceConfiguration(tag: "slot\(i)")
      fs.share = VZMultipleDirectoryShare(directories: [:])
      return fs
    }
    if let log = s.console {
      let serial = VZVirtioConsoleDeviceSerialPortConfiguration()
      serial.attachment = try VZFileSerialPortAttachment(url: URL(fileURLWithPath: log), append: false)
      c.serialPorts = [serial]
    }
    let console = VZVirtioConsoleDeviceConfiguration()
    let port = VZVirtioConsolePortConfiguration()
    port.name = "io.lvly.guest"
    port.attachment = VZFileHandleSerialPortAttachment(fileHandleForReading: toGuest.fileHandleForReading, fileHandleForWriting: fromGuest.fileHandleForWriting)
    console.ports[0] = port
    c.consoleDevices = [console]
    try c.validate()
    return c
  }

  func start(_ s: Spec) {
    do {
      let c = try configure(s)
      queue.sync {
        fullMemory = c.memorySize
        machine = VZVirtualMachine(configuration: c, queue: queue)
        machine.delegate = self
      }
    } catch { fail("configuration: \(error.localizedDescription)") }
    Thread.detachNewThread { self.relayFromGuest() }
    queue.async {
      self.machine.start { r in
        switch r {
        // stays 는 앱이 떠나도 켜 둔 채 기다릴 수 있다는 뜻이다. 앱은 이것을 보고 세션을 둔 채 업데이트한다.
        case .success: emit(["event": "started", "cpus": self.machine.canStop ? s.cpus : 0, "memoryMb": s.memoryMb, "stays": door >= 0, "reclaim": true])
        case .failure(let e): fail("start: \((e as NSError).domain) \((e as NSError).code) \(e.localizedDescription)")
        }
      }
    }
  }

  // 게스트가 보낸 줄은 그대로 넘긴다. 이 실행기의 알림을 흉내 내는 줄과 지나치게 긴 줄은 버린다.
  func relayFromGuest() {
    var pending = Data(), skipping = false
    let fd = fromGuest.fileHandleForReading.fileDescriptor
    var chunk = [UInt8](repeating: 0, count: 65536)
    while true {
      let n = read(fd, &chunk, chunk.count)
      if n < 0 && errno == EINTR { continue }
      if n <= 0 { return }
      pending.append(contentsOf: chunk[0..<n])
      while let nl = pending.firstIndex(of: 10) {
        let line = pending[pending.startIndex..<nl]
        if !skipping && line.range(of: Data("\"host\":".utf8)) == nil { send(Data(line)) }
        skipping = false
        pending = Data(pending[pending.index(after: nl)...])
      }
      if pending.count > 1 << 20 { pending = Data(); skipping = true }
    }
  }

  // 일시적으로 비운 쪽은 다시 수요가 생길 때 바로 쓸 수 있게 한다.
  // 앱과의 연결이 끊어져도 실행기 자체가 원래 크기로 되돌린다.
  private var reclaiming = false
  func reclaim(_ mb: UInt64, before expiresAt: Double) {
    queue.async {
      let remaining = expiresAt - Date().timeIntervalSince1970 * 1000
      guard remaining > 0, remaining <= 3000, !self.stopping, !self.reclaiming, self.machine.state == .running,
            let balloon = self.machine.memoryBalloonDevices.first as? VZVirtioTraditionalMemoryBalloonDevice,
            mb >= 256, mb <= 1024 else { return }
      let full = self.fullMemory
      guard (mb << 20) <= full / 3 else { return }
      self.reclaiming = true
      balloon.targetVirtualMachineMemorySize = full - (mb << 20)
      self.queue.asyncAfter(deadline: .now() + 2) {
        if !self.stopping { balloon.targetVirtualMachineMemorySize = full }
        self.reclaiming = false
      }
    }
  }

  var slots: [Int: Folder] = [:]
  var lastUsed = [Int](repeating: 0, count: slotCount), turn = 0
  func share(_ list: [Folder]) {
    queue.async {
      let devices = self.machine.directorySharingDevices.compactMap { $0 as? VZVirtioFileSystemDevice }
      let same = { (a: Folder, b: Folder) in a.tag == b.tag && a.path == b.path && a.write == b.write }
      // 끊을 것부터 끊는다. 이 줄이 끝나면 게스트가 열어 둔 파일도 더는 읽거나 쓸 수 없다.
      for (i, f) in self.slots where !list.contains(where: { same($0, f) }) || identity(f.path) == nil || (f.identity != nil && f.identity != identity(f.path)) {
        devices[i].share = VZMultipleDirectoryShare(directories: [:]); self.slots[i] = nil
      }
      var out: [[String: Any]] = []
      for f in list {
        if let i = self.slots.first(where: { same($0.value, f) })?.key {
          out.append(["tag": f.tag, "ok": true, "identity": identity(f.path) ?? "", "source": "virtiofs:slot\(i)"]); continue
        }
        // 경로는 한 번만 푼다. 확인한 자리와 여는 자리가 같아야 한다.
        let real = URL(fileURLWithPath: f.path).resolvingSymlinksInPath().path
        let id = identity(real)
        let why = refusal(real) ?? (id == nil ? "folder-unavailable" : (f.identity != nil && f.identity != id ? "folder-changed" : nil))
        let free = (0..<devices.count).filter { self.slots[$0] == nil }.min { self.lastUsed[$0] < self.lastUsed[$1] }
        guard why == nil, let i = free else { out.append(["tag": f.tag, "ok": false, "reason": why ?? "too-many-folders"]); continue }
        self.turn += 1; self.lastUsed[i] = self.turn
        devices[i].share = VZSingleDirectoryShare(directory: VZSharedDirectory(url: URL(fileURLWithPath: real), readOnly: !f.write))
        if identity(real) != id || refusal(real) != nil { // 여는 사이에 다른 폴더로 바뀌었다
          devices[i].share = VZMultipleDirectoryShare(directories: [:])
          out.append(["tag": f.tag, "ok": false, "reason": "folder-changed"]); continue
        }
        self.slots[i] = f
        out.append(["tag": f.tag, "ok": true, "identity": id!, "source": "virtiofs:slot\(i)"])
      }
      emit(["event": "shared", "folders": out])
    }
  }
  // 게스트가 스스로 끝낼 시간을 준 다음에만 강제로 멈춘다.
  func stop(after seconds: Double) {
    queue.async {
      if self.stopping { return }
      self.stopping = true
      self.toGuest.fileHandleForWriting.write(Data("{\"id\":0,\"op\":\"shutdown\"}\n".utf8))
      self.queue.asyncAfter(deadline: .now() + seconds) {
        emit(["event": "forced-stop"])
        self.machine.stop { _ in exit(0) }
        self.queue.asyncAfter(deadline: .now() + 5) { exit(1) }
      }
    }
  }
  func guestDidStop(_ m: VZVirtualMachine) { emit(["event": "stopped"]); exit(0) }
  func virtualMachine(_ m: VZVirtualMachine, didStopWithError e: Error) { emit(["event": "stopped", "error": e.localizedDescription]); exit(1) }
}

setvbuf(stdout, nil, _IONBF, 0)
signal(SIGPIPE, SIG_IGN)
switch CommandLine.arguments.dropFirst().first {
case "readiness":
  let info = ProcessInfo.processInfo, ok = VZVirtualMachine.isSupported
  var out: [String: Any] = ["event": "readiness", "state": ok ? "ready" : "unsupported", "cpus": info.activeProcessorCount, "memoryMb": info.physicalMemory >> 20]
  if !ok { out["reason"] = "virtualization-unavailable" }
  emit(out); exit(0)
case "folder":
  struct Ask: Decodable { let path: String }
  guard let line = readLine(strippingNewline: true), let ask = try? JSONDecoder().decode(Ask.self, from: Data(line.utf8)) else { exit(64) }
  // 읽어 보는 것까지 해야 운영체제의 폴더 접근 확인이 이때 뜬다.
  let id = identity(ask.path), why = refusal(ask.path) ?? (id == nil || (try? FileManager.default.contentsOfDirectory(atPath: ask.path)) == nil ? "folder-unavailable" : nil)
  emit(why == nil ? ["event": "folder", "ok": true, "identity": id!] : ["event": "folder", "ok": false, "reason": why!]); exit(0)
case "attach": attach()
case nil: break
default: exit(64)
}
let first = Lines(0)
guard let head = first.next(), let spec = try? JSONDecoder().decode(Spec.self, from: head) else { fail("bad-spec") }
let linger = spec.linger ?? 0, door = linger > 0 ? openDoor() : -1
let runner = Runner()
var ending = false
/// 끄는 중인 가상 머신에 새 앱이 붙지 않게 자리부터 치운다.
func stopGuest() { if door >= 0 && !ending { unlink(appSocket) }; ending = true; runner.stop(after: 15) }
/// 앱 하나가 떠날 때까지 듣는다.
func hear(_ app: Lines) {
  while let line = app.next() {
    if line.starts(with: Data("{\"host\":".utf8)), let c = try? JSONDecoder().decode(Command.self, from: line) {
      switch c.host {
      case "reclaim": if let mb = c.mb, let end = c.expiresAt { runner.reclaim(mb, before: end) }
      case "share": runner.share(c.shares ?? [])
      // 다시 붙은 앱이 무엇이 도는지 묻는다. 앞의 앱이 준 구성을 그대로 돌려준다.
      case "hello": emit(["event": "hello", "v": 1, "reclaim": true, "pid": getpid(), "spec": (try? JSONSerialization.jsonObject(with: head)) ?? [:]])
      case "stop": stopGuest()
      default: emit(["event": "unknown-command"])
      }
    } else { _ = put(runner.toGuest.fileHandleForWriting.fileDescriptor, line + Data([10])) }
  }
}
runner.start(spec)
Thread.detachNewThread {
  hear(first)
  while true {
    attached(-1)
    guard let fd = nextApp(door, linger: linger) else { break }
    attached(fd); hear(Lines(fd)); attached(-1); close(fd)
  }
  stopGuest()
}
RunLoop.main.run()
