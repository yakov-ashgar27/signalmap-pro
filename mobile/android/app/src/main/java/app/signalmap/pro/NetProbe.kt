package app.signalmap.pro

import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import java.io.ByteArrayOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/** מדידות רשת אמיתיות: ICMP דרך ping של המערכת, MTU בנתיב ומהירות DNS. */
class NetProbe(context: Context) {
    enum class Echo { OK, LOST, TOO_BIG }

    private val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

    fun echo(host: String, payload: Int, timeoutSec: Int, dontFragment: Boolean = false): Pair<Echo, Double?> {
        require(IPV4.matches(host)) { "host" }
        val cmd = mutableListOf("/system/bin/ping", "-n", "-c", "1", "-W", "$timeoutSec", "-s", "$payload")
        if (dontFragment) cmd += listOf("-M", "do")
        cmd += host
        val p = ProcessBuilder(cmd).redirectErrorStream(true).start()
        try {
            if (!p.waitFor(timeoutSec + 2L, TimeUnit.SECONDS)) return Echo.LOST to null
            val text = p.inputStream.bufferedReader().readText()
            TIME.find(text)?.let { return Echo.OK to it.groupValues[1].toDouble() }
            return (if (TOO_LONG.containsMatchIn(text)) Echo.TOO_BIG else Echo.LOST) to null
        } finally {
            p.destroy()
        }
    }

    @Volatile private var icmpWorked = false
    @Volatile private var misses = 0

    /** ICMP. אם הוא מעולם לא נענה והרשת כן פותחת חיבורים, היא חוסמת Ping ועוברים ל-TCP. */
    fun ping(host: String, timeoutSec: Int): JSObject {
        val ms = echo(host, 32, timeoutSec).second
        if (ms != null) icmpWorked = true
        val fallback = if (ms == null && !icmpWorked && ++misses >= 3) tcp(host, timeoutSec) else null
        return JSObject().apply {
            put("ms", ms ?: fallback)
            put("method", if (fallback != null) "TCP" else "ICMP")
        }
    }

    /** מעבר לרשת אחרת: מתחילים לבדוק מחדש אם ICMP חסום. */
    fun networkChanged() {
        icmpWorked = false
        misses = 0
    }

    private fun tcp(host: String, timeoutSec: Int): Double? = try {
        Socket().use { s ->
            val t0 = System.nanoTime()
            s.connect(InetSocketAddress(host, 443), timeoutSec * 1000)
            Math.round((System.nanoTime() - t0) / 1e5) / 10.0
        }
    } catch (_: Exception) {
        null
    }

    fun mtu(host: String): JSObject = JSObject().apply {
        put("path", pathMtu { echo(host, it - 28, 2, true).first })
        put("current", linkMtu())
    }

    private fun linkMtu(): Int? {
        val link = connectivity.getLinkProperties(connectivity.activeNetwork) ?: return null
        if (Build.VERSION.SDK_INT >= 29 && link.mtu > 0) return link.mtu
        return try { NetworkInterface.getByName(link.interfaceName)?.mtu } catch (_: Exception) { null }
    }

    fun dns(): JSArray {
        val current = connectivity.getLinkProperties(connectivity.activeNetwork)?.dnsServers.orEmpty().mapNotNull { it.hostAddress }
        val servers = (current + NAMES.keys).distinct()
        val rows = servers.map { server ->
            val times = HOSTS.map { dnsTime(server, it) }
            val ok = times.filterNotNull().sorted()
            JSObject().apply {
                put("server", server.substringBefore('%'))
                put("name", NAMES[server] ?: "השרת של הרשת")
                put("current", server in current)
                if (ok.isNotEmpty()) put("ms", ok[ok.size / 2])
                put("loss", 100 * (times.size - ok.size) / times.size)
            }
        }
        return JSArray().also { out -> rows.sortedBy { it.optDouble("ms", 1e9) }.forEach { r -> out.put(r) } }
    }

    private fun dnsTime(server: String, host: String): Double? = try {
        DatagramSocket().use { s ->
            s.soTimeout = 1500
            s.connect(InetAddress.getByName(server), 53)
            val q = query(host)
            val t0 = System.nanoTime()
            s.send(DatagramPacket(q, q.size))
            val r = DatagramPacket(ByteArray(2048), 2048)
            s.receive(r)
            val code = r.data[3].toInt() and 0x0F
            if (DnsPacket.sameId(r.data, q) && (code == 0 || code == 3)) (System.nanoTime() - t0) / 1e6 else null
        }
    } catch (_: Exception) {
        null
    }

    companion object {
        val IPV4 = Regex("""\d{1,3}(\.\d{1,3}){3}""")
        private val TIME = Regex("""time[=<]([\d.]+)""")
        private val TOO_LONG = Regex("too long|frag needed", RegexOption.IGNORE_CASE)
        private val HOSTS = listOf("www.google.com", "www.wikipedia.org", "www.cloudflare.com", "www.ynet.co.il", "www.whatsapp.com")
        private val NAMES = linkedMapOf("1.1.1.1" to "Cloudflare", "8.8.8.8" to "Google", "9.9.9.9" to "Quad9", "208.67.222.222" to "OpenDNS")

        fun query(host: String): ByteArray {
            val out = ByteArrayOutputStream()
            out.write(Random.nextBytes(2))
            out.write(byteArrayOf(1, 0, 0, 1, 0, 0, 0, 0, 0, 0))
            for (label in host.split('.')) {
                out.write(label.length)
                out.write(label.toByteArray(Charsets.US_ASCII))
            }
            out.write(byteArrayOf(0, 0, 1, 0, 1))
            return out.toByteArray()
        }

        /** חיפוש בינארי; כל גודל נבדק עד שלוש פעמים כדי שאובדן אקראי לא ייראה כמו MTU נמוך. */
        fun pathMtu(send: (Int) -> Echo): Int? {
            fun passes(mtu: Int): Boolean {
                repeat(3) {
                    when (send(mtu)) {
                        Echo.OK -> return true
                        Echo.TOO_BIG -> return false
                        Echo.LOST -> Unit
                    }
                }
                return false
            }
            var low = 1200
            var high = 1500
            if (!passes(low)) return null
            if (passes(high)) return high
            while (high - low > 1) {
                val mid = (low + high) / 2
                if (passes(mid)) low = mid else high = mid
            }
            return low
        }
    }
}
