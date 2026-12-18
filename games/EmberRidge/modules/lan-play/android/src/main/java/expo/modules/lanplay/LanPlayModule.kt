package expo.modules.lanplay

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.concurrent.Executors

// Games are announced on the Wi-Fi with this Bonjour/NSD service type; the port is the host's UDP socket.
private const val SERVICE_TYPE = "_emberridge._udp"

// Same-Wi-Fi multiplayer: one UDP socket for the game's messages, plus NSD to announce and find games.
class LanPlayModule : Module() {
  private var socket: DatagramSocket? = null
  private val sender = Executors.newSingleThreadExecutor()
  private val nsdCallbacks = Executors.newSingleThreadExecutor()
  private var multicastLock: WifiManager.MulticastLock? = null
  private var registration: NsdManager.RegistrationListener? = null
  private var discovery: NsdManager.DiscoveryListener? = null
  // Android 14+: one ServiceInfoCallback per found game (typed Any so older Androids never load the class).
  private val infoCallbacks = mutableMapOf<String, Any>()
  // Older Androids resolve one service at a time.
  private val resolveQueue = ArrayDeque<NsdServiceInfo>()
  private var resolving = false

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("No Android context")
  private val nsd: NsdManager
    get() = context.getSystemService(Context.NSD_SERVICE) as NsdManager

  override fun definition() = ModuleDefinition {
    Name("LanPlay")

    Events("onMessage", "onFound", "onLost", "onError")

    // Opens the UDP socket on a free port and returns the port.
    AsyncFunction("open") {
      closeSocket()
      val s = DatagramSocket(null)
      s.reuseAddress = true
      s.bind(InetSocketAddress(0))
      socket = s
      Thread {
        val buffer = ByteArray(16384)
        while (!s.isClosed) {
          val packet = DatagramPacket(buffer, buffer.size)
          try {
            s.receive(packet)
          } catch (e: Exception) {
            break // closed
          }
          val host = packet.address?.hostAddress ?: continue
          sendEvent(
            "onMessage",
            mapOf("host" to host, "port" to packet.port, "data" to String(packet.data, packet.offset, packet.length, Charsets.UTF_8))
          )
        }
      }.apply {
        isDaemon = true
        name = "LanPlay-receive"
        start()
      }
      s.localPort
    }

    Function("send") { host: String, port: Int, data: String ->
      val s = socket ?: return@Function false
      sender.execute {
        try {
          val bytes = data.toByteArray(Charsets.UTF_8)
          s.send(DatagramPacket(bytes, bytes.size, InetAddress.getByName(host), port))
        } catch (e: Exception) {
          // dropped: the game resends its state many times a second
        }
      }
      true
    }

    Function("close") {
      closeSocket()
    }

    AsyncFunction("advertise") { name: String, udpPort: Int ->
      stopAdvertising()
      acquireMulticastLock()
      val info = NsdServiceInfo().apply {
        serviceName = name
        serviceType = SERVICE_TYPE
        port = udpPort
      }
      val listener = object : NsdManager.RegistrationListener {
        override fun onServiceRegistered(info: NsdServiceInfo) {}
        override fun onRegistrationFailed(info: NsdServiceInfo, code: Int) {
          sendEvent("onError", mapOf("message" to "Couldn't announce the game on the Wi-Fi ($code)"))
        }
        override fun onServiceUnregistered(info: NsdServiceInfo) {}
        override fun onUnregistrationFailed(info: NsdServiceInfo, code: Int) {}
      }
      registration = listener
      nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
    }

    AsyncFunction("stopAdvertising") {
      stopAdvertising()
    }

    AsyncFunction("browse") {
      stopBrowsing()
      acquireMulticastLock()
      val listener = object : NsdManager.DiscoveryListener {
        override fun onDiscoveryStarted(type: String) {}
        override fun onDiscoveryStopped(type: String) {}
        override fun onStartDiscoveryFailed(type: String, code: Int) {
          sendEvent("onError", mapOf("message" to "Couldn't search the Wi-Fi for games ($code)"))
        }
        override fun onStopDiscoveryFailed(type: String, code: Int) {}
        override fun onServiceFound(info: NsdServiceInfo) {
          resolve(info)
        }
        override fun onServiceLost(info: NsdServiceInfo) {
          forget(info.serviceName)
          sendEvent("onLost", mapOf("name" to info.serviceName))
        }
      }
      discovery = listener
      nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
    }

    AsyncFunction("stopBrowsing") {
      stopBrowsing()
    }

    OnDestroy {
      stopBrowsing()
      stopAdvertising()
      closeSocket()
      sender.shutdown()
      nsdCallbacks.shutdown()
    }
  }

  private fun closeSocket() {
    socket?.close()
    socket = null
  }

  private fun emitFound(name: String, addresses: List<InetAddress>, port: Int) {
    val address = addresses.firstOrNull { it is Inet4Address } ?: addresses.firstOrNull() ?: return
    val host = address.hostAddress ?: return
    sendEvent("onFound", mapOf("name" to name, "host" to host, "port" to port))
  }

  private fun resolve(info: NsdServiceInfo) {
    val name = info.serviceName
    if (Build.VERSION.SDK_INT >= 34) {
      synchronized(this) {
        if (infoCallbacks.containsKey(name)) return
      }
      val callback = object : NsdManager.ServiceInfoCallback {
        override fun onServiceInfoCallbackRegistrationFailed(code: Int) {
          synchronized(this@LanPlayModule) { infoCallbacks.remove(name) }
        }
        override fun onServiceUpdated(updated: NsdServiceInfo) {
          emitFound(name, updated.hostAddresses, updated.port)
        }
        override fun onServiceLost() {}
        override fun onServiceInfoCallbackUnregistered() {}
      }
      synchronized(this) { infoCallbacks[name] = callback }
      try {
        nsd.registerServiceInfoCallback(info, nsdCallbacks, callback)
      } catch (e: Exception) {
        synchronized(this) { infoCallbacks.remove(name) }
      }
    } else {
      synchronized(this) { resolveQueue.addLast(info) }
      resolveNext()
    }
  }

  @Suppress("DEPRECATION")
  private fun resolveNext() {
    val next = synchronized(this) {
      if (resolving || resolveQueue.isEmpty()) return
      resolving = true
      resolveQueue.removeFirst()
    }
    val done = {
      synchronized(this) { resolving = false }
      resolveNext()
    }
    try {
      nsd.resolveService(next, object : NsdManager.ResolveListener {
        override fun onResolveFailed(info: NsdServiceInfo, code: Int) {
          done()
        }
        override fun onServiceResolved(info: NsdServiceInfo) {
          info.host?.let { emitFound(info.serviceName, listOf(it), info.port) }
          done()
        }
      })
    } catch (e: Exception) {
      done()
    }
  }

  private fun forget(name: String) {
    if (Build.VERSION.SDK_INT < 34) return
    val callback = synchronized(this) { infoCallbacks.remove(name) } ?: return
    try {
      nsd.unregisterServiceInfoCallback(callback as NsdManager.ServiceInfoCallback)
    } catch (e: Exception) {
      // already gone
    }
  }

  private fun stopAdvertising() {
    registration?.let {
      try {
        nsd.unregisterService(it)
      } catch (e: Exception) {
        // never registered
      }
    }
    registration = null
    releaseMulticastLockIfIdle()
  }

  private fun stopBrowsing() {
    discovery?.let {
      try {
        nsd.stopServiceDiscovery(it)
      } catch (e: Exception) {
        // never started
      }
    }
    discovery = null
    val names = synchronized(this) {
      resolveQueue.clear()
      infoCallbacks.keys.toList()
    }
    names.forEach { forget(it) }
    releaseMulticastLockIfIdle()
  }

  // Some phones drop the Wi-Fi's discovery traffic to save battery unless an app holds this lock.
  private fun acquireMulticastLock() {
    if (multicastLock?.isHeld == true) return
    try {
      val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
      multicastLock = wifi.createMulticastLock("emberridge-lan").apply {
        setReferenceCounted(false)
        acquire()
      }
    } catch (e: Exception) {
      // discovery may still work without it
    }
  }

  private fun releaseMulticastLockIfIdle() {
    if (registration != null || discovery != null) return
    try {
      multicastLock?.release()
    } catch (e: Exception) {
      // not held
    }
    multicastLock = null
  }
}
