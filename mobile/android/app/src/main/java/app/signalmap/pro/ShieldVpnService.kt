package app.signalmap.pro

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.VpnService
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import android.util.Log
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * מגן קליטה חלשה: VPN מקומי שמנתב אליו רק את שרת ה-DNS הווירטואלי.
 * כל שאר התעבורה עוברת ישירות ואינה נראית לשירות. דומיינים חסומים נענים מיד,
 * ושאילתות שאבדו נשלחות שוב. אם הרשת לא עונה, מוחזרת תשובה קודמת מהזיכרון.
 */
class ShieldVpnService : VpnService() {
    private class Cached(val answer: ByteArray, val at: Long)

    private var tun: ParcelFileDescriptor? = null
    private var pool: ThreadPoolExecutor? = null
    @Volatile private var lastGood: String? = null
    private val cache = object : LinkedHashMap<String, Cached>(256, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Cached>?) = size > 1000
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            shutdown()
            return START_NOT_STICKY
        }
        val prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        blocked = prefs.getStringSet(KEY_DOMAINS, null)?.toHashSet() ?: hashSetOf()
        upstream = prefs.getString(KEY_SERVER, null) ?: "1.1.1.1"
        lastGood = null
        if (tun == null) startTunnel()
        return START_STICKY
    }

    private fun startTunnel() {
        val fd = try {
            Builder()
                .setSession("SignalMap Pro")
                .addAddress(ADDRESS, 30)
                .addDnsServer(VIRTUAL_DNS)
                .addRoute(VIRTUAL_DNS, 32)
                .allowFamily(OsConstants.AF_INET6) // בלי זה המערכת חוסמת את כל תעבורת IPv6
                .addDisallowedApplication(packageName) // המדידות שלנו עוקפות את המגן
                .setBlocking(true)
                .establish()
        } catch (e: Exception) {
            Log.e(TAG, "establish", e)
            null
        }
        if (fd == null) {
            stopSelf()
            return
        }
        for (c in arrayOf(requests, blockedCount, retries, rescued, stale)) c.set(0)
        tun = fd
        val workers = ThreadPoolExecutor(4, 16, 20, TimeUnit.SECONDS, ArrayBlockingQueue(128), ThreadPoolExecutor.DiscardOldestPolicy())
        pool = workers
        running = true
        thread(name = "shield-tun") { loop(fd, workers) }
    }

    private fun loop(fd: ParcelFileDescriptor, workers: ThreadPoolExecutor) {
        val input = FileInputStream(fd.fileDescriptor)
        val output = FileOutputStream(fd.fileDescriptor)
        val buffer = ByteArray(32767)
        val poll = StructPollfd().apply {
            this.fd = fd.fileDescriptor
            events = OsConstants.POLLIN.toShort()
        }
        try {
            // poll עם זמן קצוב: סגירת ה-tun לבדה אינה משחררת read חסום
            while (running && tun === fd) {
                if (Os.poll(arrayOf(poll), 1000) <= 0) continue
                val n = input.read(buffer)
                if (n <= 0) continue
                val query = DnsPacket.parse(buffer, n) ?: continue
                workers.execute {
                    val answer = resolve(query.dns) ?: return@execute
                    try {
                        val packet = DnsPacket.reply(query, answer)
                        synchronized(output) { output.write(packet) }
                    } catch (e: Exception) {
                        Log.d(TAG, "write", e)
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "tunnel closed", e)
        } finally {
            workers.shutdownNow()
            try { fd.close() } catch (_: Exception) { }
            if (tun === fd) shutdown()
        }
    }

    private fun resolve(dns: ByteArray): ByteArray? {
        requests.incrementAndGet()
        val name = DnsPacket.name(dns) ?: return null
        val key = DnsPacket.key(dns) ?: return null
        if (DnsPacket.isBlocked(name, blocked)) {
            blockedCount.incrementAndGet()
            return DnsPacket.nxdomain(dns)
        }
        // יש רשתות שחוסמות DNS חיצוני. שם ה-DNS של הרשת עצמה הוא היחיד שעונה,
        // ובלעדיו המגן היה מנתק את הגלישה. השרת האחרון שענה נבדק ראשון.
        val servers = (listOfNotNull(lastGood) + upstream + (BACKUP[upstream] ?: "8.8.8.8") + networkDns()).distinct().take(4)
        for ((attempt, server) in servers.withIndex()) {
            if (attempt > 0) retries.incrementAndGet()
            val answer = ask(server, dns, 1200 + attempt * 900) ?: continue
            if (attempt > 0) rescued.incrementAndGet()
            lastGood = server
            synchronized(cache) { cache[key] = Cached(answer, System.currentTimeMillis()) }
            return answer
        }
        val old = synchronized(cache) { cache[key] } ?: return null
        if (System.currentTimeMillis() - old.at > STALE_LIMIT_MS) return null
        stale.incrementAndGet()
        return DnsPacket.withId(old.answer, dns)
    }

    /** האפליקציה מוחרגת מה-VPN, ולכן הרשת הפעילה שלה היא הרשת האמיתית. */
    private fun networkDns(): List<String> = try {
        val manager = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        manager.getLinkProperties(manager.activeNetwork)?.dnsServers.orEmpty().mapNotNull { it.hostAddress }.filter { it != VIRTUAL_DNS }
    } catch (_: Exception) {
        emptyList()
    }

    private fun ask(server: String, dns: ByteArray, timeoutMs: Int): ByteArray? = try {
        DatagramSocket().use { socket ->
            protect(socket)
            socket.soTimeout = timeoutMs
            socket.connect(InetAddress.getByName(server), 53)
            socket.send(DatagramPacket(dns, dns.size))
            val packet = DatagramPacket(ByteArray(4096), 4096)
            socket.receive(packet)
            packet.data.copyOf(packet.length).takeIf { DnsPacket.sameId(it, dns) }
        }
    } catch (_: Exception) {
        null
    }

    private fun shutdown() {
        running = false
        val fd = tun
        tun = null
        pool?.shutdownNow()
        pool = null
        try { fd?.close() } catch (_: Exception) { }
        stopSelf()
    }

    override fun onRevoke() = shutdown()

    override fun onDestroy() {
        shutdown()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "SignalShield"
        private const val ADDRESS = "10.111.222.1"
        private const val VIRTUAL_DNS = "10.111.222.2"
        private const val STALE_LIMIT_MS = 6 * 60 * 60 * 1000L
        const val ACTION_STOP = "app.signalmap.pro.STOP_SHIELD"
        const val PREFS = "shield"
        const val KEY_DOMAINS = "domains"
        const val KEY_SERVER = "server"
        val BACKUP = mapOf("1.1.1.1" to "1.0.0.1", "8.8.8.8" to "8.8.4.4", "9.9.9.9" to "149.112.112.112", "208.67.222.222" to "208.67.220.220")

        @Volatile var running = false
        @Volatile private var blocked: Set<String> = emptySet()
        @Volatile private var upstream = "1.1.1.1"
        val requests = AtomicInteger()
        val blockedCount = AtomicInteger()
        val retries = AtomicInteger()
        val rescued = AtomicInteger()
        val stale = AtomicInteger()
    }
}
