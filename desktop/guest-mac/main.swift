// 맥에서 라이블리 전용 리눅스 게스트를 켜는 작은 실행기. 앱의 자식 프로세스로만 뜬다.
// 표준 입력의 첫 줄로 구성을 받고, 그 뒤의 표준 입출력은 게스트의 관리 통로와 그대로 잇는다.
// 앱이 사라져 표준 입력이 닫히면 게스트를 끈다. 앱 없이 남아 도는 가상 머신을 만들지 않기 위해서다.
import Foundation
import Virtualization

struct Share: Decodable { let tag: String; let path: String; let write: Bool }
struct Spec: Decodable {
  let kernel: String, initrd: String, system: String, session: String, data: String
  let cpus: Int, memoryMb: UInt64
  let debug: Bool?
  let console: String?
  let append: String?
}
struct Command: Decodable { let host: String; let shares: [Share]?; let targetMb: UInt64? }

func emit(_ o: [String: Any]) {
  guard let d = try? JSONSerialization.data(withJSONObject: ["host": o]) else { return }
  outLock.lock(); FileHandle.standardOutput.write(d + Data([10])); outLock.unlock()
}
func fail(_ why: String) -> Never { emit(["event": "failed", "reason": why]); exit(1) }
let outLock = NSLock()

final class Runner: NSObject, VZVirtualMachineDelegate {
  let queue = DispatchQueue(label: "io.lvly.guest")
  var machine: VZVirtualMachine!
  let toGuest = Pipe(), fromGuest = Pipe()
  var stopping = false

  func disk(_ path: String, _ id: String, readOnly: Bool) throws -> VZVirtioBlockDeviceConfiguration {
    let a = try VZDiskImageStorageDeviceAttachment(url: URL(fileURLWithPath: path), readOnly: readOnly,
      cachingMode: readOnly ? .cached : .automatic, synchronizationMode: readOnly ? .none : .fsync)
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
    c.memoryBalloonDevices = [VZVirtioTraditionalMemoryBalloonDeviceConfiguration()]
    let fs = VZVirtioFileSystemDeviceConfiguration(tag: "work")
    fs.share = VZMultipleDirectoryShare(directories: [:])
    c.directorySharingDevices = [fs]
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
    fromGuest.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; return }
      outLock.lock(); FileHandle.standardOutput.write(d); outLock.unlock()
    }
    queue.async {
      self.machine.start { r in
        switch r {
        case .success: emit(["event": "started", "cpus": self.machine.canStop ? s.cpus : 0, "memoryMb": s.memoryMb])
        case .failure(let e): fail("start: \((e as NSError).domain) \((e as NSError).code) \(e.localizedDescription)")
        }
      }
    }
  }

  func share(_ list: [Share]) {
    queue.async {
      guard let dev = self.machine.directorySharingDevices.first as? VZVirtioFileSystemDevice else { return emit(["event": "share-failed"]) }
      var dirs: [String: VZSharedDirectory] = [:]
      for s in list { dirs[s.tag] = VZSharedDirectory(url: URL(fileURLWithPath: s.path), readOnly: !s.write) }
      dev.share = VZMultipleDirectoryShare(directories: dirs)
      emit(["event": "shared", "tags": Array(dirs.keys).sorted()])
    }
  }
  func balloon(_ mb: UInt64) {
    queue.async {
      guard let b = self.machine.memoryBalloonDevices.first as? VZVirtioTraditionalMemoryBalloonDevice else { return }
      b.targetVirtualMachineMemorySize = mb << 20
      emit(["event": "balloon", "targetMb": mb])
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
if CommandLine.arguments.dropFirst().first == "readiness" {
  let os = ProcessInfo.processInfo.operatingSystemVersion
  emit(["supported": VZVirtualMachine.isSupported, "macos": "\(os.majorVersion).\(os.minorVersion)", "maxCpus": VZVirtualMachineConfiguration.maximumAllowedCPUCount,
        "maxMemoryMb": VZVirtualMachineConfiguration.maximumAllowedMemorySize >> 20])
  exit(VZVirtualMachine.isSupported ? 0 : 1)
}
guard let first = readLine(strippingNewline: true), let spec = try? JSONDecoder().decode(Spec.self, from: Data(first.utf8)) else { fail("bad-spec") }
let runner = Runner()
runner.start(spec)
Thread.detachNewThread {
  while let line = readLine(strippingNewline: true) {
    if line.hasPrefix("{\"host\":"), let c = try? JSONDecoder().decode(Command.self, from: Data(line.utf8)) {
      switch c.host {
      case "share": runner.share(c.shares ?? [])
      case "balloon": if let mb = c.targetMb { runner.balloon(mb) }
      case "stop": runner.stop(after: 15)
      default: emit(["event": "unknown-command"])
      }
    } else { runner.toGuest.fileHandleForWriting.write(Data((line + "\n").utf8)) }
  }
  runner.stop(after: 15)
}
RunLoop.main.run()
