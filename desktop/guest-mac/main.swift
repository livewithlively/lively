// 맥에서 라이블리 전용 리눅스 게스트를 켜는 작은 실행기. 앱의 자식 프로세스로만 뜬다.
// 표준 입력의 첫 줄로 구성을 받고, 그 뒤의 표준 입출력은 게스트의 관리 통로와 그대로 잇는다.
// 앱이 사라져 표준 입력이 닫히면 게스트를 끈다. 앱 없이 남아 도는 가상 머신을 만들지 않기 위해서다.
import Foundation
import Virtualization

struct Folder: Decodable { let tag: String; let path: String; let write: Bool; let identity: String? }
struct Spec: Decodable {
  let kernel: String, initrd: String, system: String, session: String, data: String
  let cpus: Int, memoryMb: UInt64
  let debug: Bool?
  let console: String?
  let append: String?
}
struct Command: Decodable { let host: String; let shares: [Folder]? }

func emit(_ o: [String: Any]) {
  guard let d = try? JSONSerialization.data(withJSONObject: ["host": o]) else { return }
  outLock.lock(); FileHandle.standardOutput.write(d + Data([10])); outLock.unlock()
}
func fail(_ why: String) -> Never { emit(["event": "failed", "reason": why]); exit(1) }
let outLock = NSLock()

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
      queue.sync { machine = VZVirtualMachine(configuration: c, queue: queue); machine.delegate = self }
    } catch { fail("configuration: \(error.localizedDescription)") }
    Thread.detachNewThread { self.relayFromGuest() }
    queue.async {
      self.machine.start { r in
        switch r {
        case .success: emit(["event": "started", "cpus": self.machine.canStop ? s.cpus : 0, "memoryMb": s.memoryMb])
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
        if !skipping && line.range(of: Data("\"host\":".utf8)) == nil {
          outLock.lock(); FileHandle.standardOutput.write(line + Data([10])); outLock.unlock()
        }
        skipping = false
        pending = Data(pending[pending.index(after: nl)...])
      }
      if pending.count > 1 << 20 { pending = Data(); skipping = true }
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
case nil: break
default: exit(64)
}
guard let first = readLine(strippingNewline: true), let spec = try? JSONDecoder().decode(Spec.self, from: Data(first.utf8)) else { fail("bad-spec") }
let runner = Runner()
runner.start(spec)
Thread.detachNewThread {
  while let line = readLine(strippingNewline: true) {
    if line.hasPrefix("{\"host\":"), let c = try? JSONDecoder().decode(Command.self, from: Data(line.utf8)) {
      switch c.host {
      case "share": runner.share(c.shares ?? [])
      case "stop": runner.stop(after: 15)
      default: emit(["event": "unknown-command"])
      }
    } else { runner.toGuest.fileHandleForWriting.write(Data((line + "\n").utf8)) }
  }
  runner.stop(after: 15)
}
RunLoop.main.run()
