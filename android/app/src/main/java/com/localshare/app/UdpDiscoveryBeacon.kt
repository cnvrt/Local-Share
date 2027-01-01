package com.localshare.app

import android.content.Context
import android.net.wifi.WifiManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.util.concurrent.ConcurrentHashMap

data class OfflinePeer(
    val id: String,
    val name: String,
    val type: String,
    val os: String,
    val ip: String,
    val httpPort: Int,
    val walkiePort: Int,
    val lastSeen: Long
)

class UdpDiscoveryBeacon(
    private val context: Context,
    private val deviceId: String,
    private var deviceName: String,
    private val httpPort: Int = 53318,
    private val walkiePort: Int = 53319,
    private val onPeersChanged: (List<OfflinePeer>) -> Unit
) {
    companion object {
        const val DISCOVERY_PORT = 53317
        const val MULTICAST_ADDR = "224.0.0.167"
    }

    private val peers = ConcurrentHashMap<String, OfflinePeer>()
    private val wifiManager =
        context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    private var multicastLock: WifiManager.MulticastLock? = null
    private var socket: DatagramSocket? = null
    @Volatile
    private var running = false
    private var recvThread: Thread? = null
    private var sendThread: Thread? = null

    fun setDeviceName(name: String) {
        if (name.isNotBlank()) deviceName = name.trim()
    }

    fun getDeviceName(): String = deviceName

    fun start() {
        if (running) return
        running = true
        try {
            multicastLock = wifiManager.createMulticastLock("LocalShareUdpMesh").apply {
                setReferenceCounted(true)
                acquire()
            }
        } catch (_: Exception) {
        }

        try {
            val sock = DatagramSocket(null).apply {
                reuseAddress = true
                broadcast = true
                bind(InetSocketAddress("0.0.0.0", DISCOVERY_PORT))
            }
            socket = sock

            recvThread = Thread {
                val buf = ByteArray(4096)
                while (running) {
                    try {
                        val pkt = DatagramPacket(buf, buf.size)
                        sock.receive(pkt)
                        val srcIp = pkt.address?.hostAddress ?: continue
                        val jsonStr = String(pkt.data, 0, pkt.length, Charsets.UTF_8)
                        handleBeacon(jsonStr, srcIp)
                    } catch (_: Exception) {
                        if (!running) break
                    }
                }
            }.apply {
                name = "UdpDiscoveryRecv"
                start()
            }

            sendThread = Thread {
                while (running) {
                    try {
                        sendBeacon("hello")
                        pruneExpired()
                        Thread.sleep(2000)
                    } catch (_: InterruptedException) {
                        break
                    } catch (_: Exception) {
                    }
                }
            }.apply {
                name = "UdpDiscoverySend"
                start()
            }
        } catch (_: Exception) {
        }
    }

    private fun sendBeacon(kind: String) {
        val sock = socket ?: return
        val json = JSONObject()
            .put("app", "localshare")
            .put("v", 2)
            .put("kind", kind)
            .put("deviceId", deviceId)
            .put("name", deviceName)
            .put("type", "mobile")
            .put("os", "Android")
            .put("httpPort", httpPort)
            .put("walkiePort", walkiePort)
            .put("walkieChannel", "ch-1")
            .toString()
        val data = json.toByteArray(Charsets.UTF_8)

        val targets = linkedSetOf(MULTICAST_ADDR, "255.255.255.255")
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val ni = interfaces.nextElement()
                if (!ni.isUp || ni.isLoopback) continue
                for (ia in ni.interfaceAddresses) {
                    val bcast = ia.broadcast
                    if (bcast is Inet4Address) {
                        bcast.hostAddress?.let { targets.add(it) }
                    }
                }
            }
        } catch (_: Exception) {
        }

        for (target in targets) {
            try {
                val addr = InetAddress.getByName(target)
                sock.send(DatagramPacket(data, data.size, addr, DISCOVERY_PORT))
            } catch (_: Exception) {
            }
        }
    }

    private fun handleBeacon(raw: String, sourceIp: String) {
        val obj = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return
        }
        if (obj.optString("app") != "localshare" || obj.optInt("v") != 2) return
        val peerId = obj.optString("deviceId")
        if (peerId.isBlank() || peerId == deviceId) return

        if (obj.optString("kind") == "bye") {
            if (peers.remove(peerId) != null) {
                onPeersChanged(getPeers())
            }
            return
        }

        val now = System.currentTimeMillis()
        val prev = peers[peerId]
        val peer = OfflinePeer(
            id = peerId,
            name = obj.optString("name", "Peer Device").take(64),
            type = obj.optString("type", "mobile"),
            os = obj.optString("os", "Unknown"),
            ip = sourceIp,
            httpPort = obj.optInt("httpPort", 53318),
            walkiePort = obj.optInt("walkiePort", 53319),
            lastSeen = now
        )
        peers[peerId] = peer
        if (prev == null || prev.name != peer.name || prev.ip != peer.ip || prev.httpPort != peer.httpPort) {
            onPeersChanged(getPeers())
        }
    }

    private fun pruneExpired() {
        val now = System.currentTimeMillis()
        var changed = false
        for ((id, peer) in peers) {
            if (now - peer.lastSeen > 8500) {
                peers.remove(id)
                changed = true
            }
        }
        if (changed) onPeersChanged(getPeers())
    }

    fun getPeers(): List<OfflinePeer> =
        peers.values.sortedBy { it.name.lowercase() }

    fun getPeersJson(): String {
        val arr = JSONArray()
        for (p in getPeers()) {
            arr.put(
                JSONObject()
                    .put("id", p.id)
                    .put("name", p.name)
                    .put("type", p.type)
                    .put("os", p.os)
                    .put("ip", p.ip)
                    .put("httpPort", p.httpPort)
                    .put("walkiePort", p.walkiePort)
            )
        }
        return arr.toString()
    }

    fun getLocalIpAddress(): String {
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val ni = interfaces.nextElement()
                if (!ni.isUp || ni.isLoopback) continue
                val addrs = ni.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        return addr.hostAddress ?: continue
                    }
                }
            }
        } catch (_: Exception) {
        }
        return "0.0.0.0"
    }

    fun stop() {
        if (!running) return
        running = false
        try {
            Thread { sendBeacon("bye") }.start()
        } catch (_: Exception) {
        }
        try {
            socket?.close()
        } catch (_: Exception) {
        }
        try {
            if (multicastLock?.isHeld == true) multicastLock?.release()
        } catch (_: Exception) {
        }
        socket = null
        peers.clear()
    }
}
