package com.localshare.app

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager

data class DiscoveredLanServer(
    val name: String,
    val host: String,
    val port: Int,
    val url: String
)

class LanDiscoveryHelper(
    private val context: Context,
    private val onServersChanged: (List<DiscoveredLanServer>) -> Unit
) {
    private val nsdManager = context.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val wifiManager =
        context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    private var multicastLock: WifiManager.MulticastLock? = null
    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private val servers = linkedMapOf<String, DiscoveredLanServer>()
    private var started = false

    fun start() {
        if (started) return
        started = true
        try {
            multicastLock = wifiManager.createMulticastLock("LocalShareMdns").apply {
                setReferenceCounted(true)
                acquire()
            }
        } catch (_: Exception) {
        }

        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) {}

            override fun onServiceFound(service: NsdServiceInfo) {
                if (!service.serviceType.contains("_localshare")) return
                try {
                    nsdManager.resolveService(service, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
                        override fun onServiceResolved(resolved: NsdServiceInfo) {
                            val host = resolved.host?.hostAddress ?: return
                            val port = resolved.port
                            val url = "http://$host:$port"
                            synchronized(servers) {
                                servers[resolved.serviceName] = DiscoveredLanServer(
                                    name = resolved.serviceName,
                                    host = host,
                                    port = port,
                                    url = url
                                )
                                onServersChanged(servers.values.toList())
                            }
                        }
                    })
                } catch (_: Exception) {
                }
            }

            override fun onServiceLost(service: NsdServiceInfo) {
                synchronized(servers) {
                    if (servers.remove(service.serviceName) != null) {
                        onServersChanged(servers.values.toList())
                    }
                }
            }

            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }

        discoveryListener = listener
        try {
            nsdManager.discoverServices("_localshare._tcp.", NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (_: Exception) {
        }
    }

    fun getDiscoveredServers(): List<DiscoveredLanServer> {
        synchronized(servers) {
            return servers.values.toList()
        }
    }

    fun stop() {
        if (!started) return
        started = false
        try {
            discoveryListener?.let { nsdManager.stopServiceDiscovery(it) }
        } catch (_: Exception) {
        }
        try {
            if (multicastLock?.isHeld == true) multicastLock?.release()
        } catch (_: Exception) {
        }
        discoveryListener = null
    }
}
