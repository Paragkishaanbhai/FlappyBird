import Darwin
import Foundation

struct LanPlayError: Error, CustomStringConvertible {
  let description: String
}

// A UDP socket bound to a free port. Messages arrive on its own queue.
final class LanUdpSocket {
  let port: Int
  private let fd: Int32
  private let queue = DispatchQueue(label: "emberridge.lan.udp")
  private let source: DispatchSourceRead
  private var closed = false

  init(onMessage: @escaping (_ host: String, _ port: Int, _ data: String) -> Void) throws {
    let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
    guard fd >= 0 else { throw LanPlayError(description: "Couldn't open a network socket") }
    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = 0
    addr.sin_addr.s_addr = 0 // any address
    let bound = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    guard bound == 0 else {
      Darwin.close(fd)
      throw LanPlayError(description: "Couldn't open a network port")
    }
    var local = sockaddr_in()
    var localLen = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &local) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &localLen) }
    }
    _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)

    let src = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    src.setEventHandler {
      var buffer = [UInt8](repeating: 0, count: 16384)
      while true {
        var from = sockaddr_in()
        var fromLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        let n = buffer.withUnsafeMutableBytes { buf in
          withUnsafeMutablePointer(to: &from) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { recvfrom(fd, buf.baseAddress, buf.count, 0, $0, &fromLen) }
          }
        }
        if n <= 0 { break }
        guard let host = ipString(from.sin_addr) else { continue }
        onMessage(host, Int(UInt16(bigEndian: from.sin_port)), String(decoding: buffer[0..<n], as: UTF8.self))
      }
    }
    src.setCancelHandler { Darwin.close(fd) }
    src.resume()

    self.fd = fd
    self.port = Int(UInt16(bigEndian: local.sin_port))
    self.source = src
  }

  func send(host: String, port: Int, text: String) {
    guard port > 0, port <= 65535 else { return }
    queue.async { [self] in
      if closed { return }
      var addr = sockaddr_in()
      addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
      addr.sin_family = sa_family_t(AF_INET)
      addr.sin_port = in_port_t(UInt16(port).bigEndian)
      guard inet_pton(AF_INET, host, &addr.sin_addr) == 1 else { return }
      let bytes = Array(text.utf8)
      _ = bytes.withUnsafeBytes { buf in
        withUnsafePointer(to: &addr) {
          $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            sendto(fd, buf.baseAddress, buf.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
          }
        }
      }
    }
  }

  func close() {
    queue.async { [self] in
      if closed { return }
      closed = true
      source.cancel() // closes the socket
    }
  }
}

private func ipString(_ address: in_addr) -> String? {
  var address = address
  var buffer = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
  guard inet_ntop(AF_INET, &address, &buffer, socklen_t(INET_ADDRSTRLEN)) != nil else { return nil }
  return buffer.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
}

// The first IPv4 address among a resolved Bonjour service's addresses.
private func firstIPv4(_ addresses: [Data]) -> String? {
  for data in addresses where data.count >= MemoryLayout<sockaddr_in>.size {
    let ip: String? = data.withUnsafeBytes { raw in
      let addr = raw.loadUnaligned(as: sockaddr_in.self)
      guard addr.sin_family == sa_family_t(AF_INET) else { return nil }
      return ipString(addr.sin_addr)
    }
    if let ip { return ip }
  }
  return nil
}

// Announces this phone's game and finds games on the Wi-Fi, with Bonjour. Use it on the main thread.
final class LanBonjour: NSObject, NetServiceDelegate, NetServiceBrowserDelegate {
  static let serviceType = "_emberridge._udp."

  var onFound: ((_ name: String, _ host: String, _ port: Int) -> Void)?
  var onLost: ((_ name: String) -> Void)?
  var onError: ((_ message: String) -> Void)?

  private var published: NetService?
  private var browser: NetServiceBrowser?
  private var found: [NetService] = [] // kept so their resolution can finish

  func advertise(name: String, port: Int) {
    stopAdvertising()
    let service = NetService(domain: "local.", type: LanBonjour.serviceType, name: name, port: Int32(port))
    service.delegate = self
    service.publish()
    published = service
  }

  func stopAdvertising() {
    published?.stop()
    published = nil
  }

  func browse() {
    stopBrowsing()
    let b = NetServiceBrowser()
    b.delegate = self
    b.searchForServices(ofType: LanBonjour.serviceType, inDomain: "local.")
    browser = b
  }

  func stopBrowsing() {
    browser?.stop()
    browser = nil
    found.forEach { $0.stop() }
    found = []
  }

  func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
    service.delegate = self
    found.append(service)
    service.resolve(withTimeout: 5)
  }

  func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
    found.removeAll { $0 == service }
    onLost?(service.name)
  }

  func netServiceBrowser(_ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
    onError?("Couldn't search the Wi-Fi for games")
  }

  func netServiceDidResolveAddress(_ sender: NetService) {
    guard let host = firstIPv4(sender.addresses ?? []) else { return }
    onFound?(sender.name, host, sender.port)
  }

  func netService(_ sender: NetService, didNotPublish errorDict: [String: NSNumber]) {
    onError?("Couldn't announce the game on the Wi-Fi")
  }
}
