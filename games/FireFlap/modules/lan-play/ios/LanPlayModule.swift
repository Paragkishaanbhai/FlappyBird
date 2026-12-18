import ExpoModulesCore

// Same-Wi-Fi multiplayer: one UDP socket for the game's messages, plus Bonjour to announce and find games.
public class LanPlayModule: Module {
  private var udp: LanUdpSocket?
  private let bonjour = LanBonjour()

  public func definition() -> ModuleDefinition {
    Name("LanPlay")

    Events("onMessage", "onFound", "onLost", "onError")

    OnCreate {
      bonjour.onFound = { [weak self] name, host, port in
        self?.sendEvent("onFound", ["name": name, "host": host, "port": port])
      }
      bonjour.onLost = { [weak self] name in
        self?.sendEvent("onLost", ["name": name])
      }
      bonjour.onError = { [weak self] message in
        self?.sendEvent("onError", ["message": message])
      }
    }

    // Opens the UDP socket on a free port and returns the port.
    AsyncFunction("open") { () throws -> Int in
      self.udp?.close()
      let socket = try LanUdpSocket { [weak self] host, port, data in
        self?.sendEvent("onMessage", ["host": host, "port": port, "data": data])
      }
      self.udp = socket
      return socket.port
    }

    Function("send") { (host: String, port: Int, data: String) -> Bool in
      guard let udp = self.udp else { return false }
      udp.send(host: host, port: port, text: data)
      return true
    }

    Function("close") {
      self.udp?.close()
      self.udp = nil
    }

    AsyncFunction("advertise") { (name: String, port: Int) in
      self.bonjour.advertise(name: name, port: port)
    }.runOnQueue(.main)

    AsyncFunction("stopAdvertising") {
      self.bonjour.stopAdvertising()
    }.runOnQueue(.main)

    AsyncFunction("browse") {
      self.bonjour.browse()
    }.runOnQueue(.main)

    AsyncFunction("stopBrowsing") {
      self.bonjour.stopBrowsing()
    }.runOnQueue(.main)

    OnDestroy {
      self.udp?.close()
      self.udp = nil
      let bonjour = self.bonjour
      DispatchQueue.main.async {
        bonjour.stopBrowsing()
        bonjour.stopAdvertising()
      }
    }
  }
}
