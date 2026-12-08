package com.gottaegbert.vocalflow.tv

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Finds the VocalFlow TV server on the local network: the address that worked last time, then
 * Bonjour, then a sweep of the TV's own /24 for the server's port. All calls block.
 */
class ServerFinder(private val context: Context) {
    private val prefs = context.getSharedPreferences("server", Context.MODE_PRIVATE)

    var saved: String?
        get() = prefs.getString("base", null)
        set(value) = prefs.edit().putString("base", value).apply()

    fun find(): String? {
        saved?.let { if (Api.alive(it)) return it }
        val found = discover(3000)?.takeIf(Api::alive) ?: sweep()
        if (found != null) saved = found
        return found
    }

    /** Turns what a person types ("192.168.1.10", "mac.local:8770") into a base URL. */
    fun normalize(input: String): String {
        var value = input.trim().trimEnd('/')
        if (!value.startsWith("http://") && !value.startsWith("https://")) value = "http://$value"
        if (!Regex(":\\d+$").containsMatchIn(value)) value = "$value:$DEFAULT_PORT"
        return value
    }

    private fun discover(timeoutMs: Long): String? {
        val nsd = context.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return null
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val lock = wifi?.createMulticastLock("vocalflow-tv")?.apply { setReferenceCounted(false) }
        val result = AtomicReference<String?>()
        val done = CountDownLatch(1)
        val listener = object : NsdManager.DiscoveryListener {
            override fun onServiceFound(info: NsdServiceInfo) {
                try {
                    nsd.resolveService(info, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) = Unit
                        override fun onServiceResolved(resolved: NsdServiceInfo) {
                            val host = resolved.host as? Inet4Address ?: return
                            result.set("http://${host.hostAddress}:${resolved.port}")
                            done.countDown()
                        }
                    })
                } catch (e: Exception) {
                    // A resolve is already running; the sweep covers this case.
                }
            }

            override fun onServiceLost(info: NsdServiceInfo) = Unit
            override fun onDiscoveryStarted(type: String) = Unit
            override fun onDiscoveryStopped(type: String) = Unit
            override fun onStartDiscoveryFailed(type: String, errorCode: Int) = done.countDown()
            override fun onStopDiscoveryFailed(type: String, errorCode: Int) = Unit
        }
        return try {
            lock?.acquire()
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
            done.await(timeoutMs, TimeUnit.MILLISECONDS)
            result.get()
        } catch (e: Exception) {
            null
        } finally {
            try {
                nsd.stopServiceDiscovery(listener)
            } catch (e: Exception) {
                // Discovery never started.
            }
            try {
                lock?.release()
            } catch (e: Exception) {
                // Not held.
            }
        }
    }

    private fun sweep(): String? {
        val own = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.toList() }
            .filterIsInstance<Inet4Address>()
            .filter { it.isSiteLocalAddress }
            .mapNotNull { it.hostAddress }
        if (own.isEmpty()) return null
        val hosts = own.flatMap { address ->
            val prefix = address.substringBeforeLast('.')
            (1..254).map { "$prefix.$it" }
        }.distinct() - own.toSet()
        val result = AtomicReference<String?>()
        val pool = Executors.newFixedThreadPool(48)
        for (host in hosts) {
            pool.execute {
                if (result.get() != null) return@execute
                try {
                    Socket().use { it.connect(InetSocketAddress(host, DEFAULT_PORT), 350) }
                } catch (e: Exception) {
                    return@execute
                }
                val base = "http://$host:$DEFAULT_PORT"
                if (Api.alive(base)) result.compareAndSet(null, base)
            }
        }
        pool.shutdown()
        pool.awaitTermination(8, TimeUnit.SECONDS)
        return result.get()
    }

    companion object {
        const val DEFAULT_PORT = 8770
        private const val SERVICE_TYPE = "_vocalflow-tv._tcp"
    }
}
