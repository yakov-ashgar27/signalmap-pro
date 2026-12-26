package app.signalmap.pro

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import org.json.JSONObject
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/**
 * מעקב רציף גם כשהמסך כבוי: רושם את מצב החיבור בכל כמה שניות ומתריע כשהאינטרנט חוזר.
 * הנתונים נשארים בזיכרון של הטלפון בלבד. המעקב נעצר מעצמו אחרי 8 שעות.
 */
class MonitorService : Service() {
    private val pool = Executors.newCachedThreadPool()
    private var lock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        try {
            channels()
            val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
            ServiceCompat.startForeground(this, ONGOING, ongoing("מתחיל למדוד"), type)
        } catch (e: Exception) {
            Log.e(TAG, "start", e)
            stopSelf()
            return START_NOT_STICKY
        }
        if (!running) {
            running = true
            synchronized(points) { points.clear() }
            lock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "signalmap:monitor").apply { acquire(MAX_MS) }
            thread(name = "monitor") { loop() }
        }
        return START_NOT_STICKY
    }

    private fun loop() {
        val reader = SignalReader(this, pool)
        val probe = NetProbe(this)
        val end = System.currentTimeMillis() + MAX_MS
        var failures = 0
        var offlineSince = 0L
        var network = ""
        while (running && System.currentTimeMillis() < end) {
            val started = System.currentTimeMillis()
            try {
                val snap = reader.snapshot()
                val now = snap.optString("transport") + snap.optString("gateway")
                if (now != network) {
                    network = now
                    probe.networkChanged()
                }
                val ms = probe.ping("1.1.1.1", 2).let { if (it.has("ms")) it.optDouble("ms") else null }
                failures = if (ms == null) failures + 1 else 0
                // כישלון בודד אינו ניתוק; שלושה ברצף כן
                val online: Boolean? = if (ms != null) true else if (failures >= 3) false else null
                if (online == false && offlineSince == 0L) offlineSince = started
                if (online == true && offlineSince != 0L) {
                    announce(started - offlineSince)
                    offlineSince = 0L
                }
                record(started, snap, online, ms)
                notify(ongoing(if (online == false) "אין אינטרנט. תישמע התראה כשיחזור" else "יש אינטרנט"))
            } catch (e: Exception) {
                Log.w(TAG, "sample", e)
            }
            // בזמן ניתוק בודקים בתכיפות, כדי לא לפספס חלון קליטה קצר
            val pause = (if (offlineSince != 0L) 3000L else 6000L) - (System.currentTimeMillis() - started)
            if (pause > 0) try { Thread.sleep(pause) } catch (_: InterruptedException) { }
        }
        stopSelf()
    }

    private fun record(t: Long, snap: JSObject, online: Boolean?, ms: Double?) {
        val onWifi = snap.optString("transport") == "wifi"
        val radio: JSONObject? = snap.optJSONObject(if (onWifi) "wifi" else "cell")
        val p = JSObject()
        p.put("t", t)
        if (online != null) p.put("on", online)
        if (ms != null) p.put("ms", ms)
        p.put("kind", if (onWifi) "wifi" else radio?.optString("type")?.ifEmpty { null } ?: "LTE")
        if (radio != null) {
            if (radio.has("dbm")) p.put("dbm", radio.optInt("dbm"))
            if (radio.has("sinr")) p.put("sinr", radio.optInt("sinr"))
            if (radio.has("band")) p.put("band", radio.optString("band"))
            val id = radio.optString(if (onWifi) "bssid" else "cellId").ifEmpty { radio.optString("pci") }
            if (id.isNotEmpty()) p.put("id", id)
        }
        synchronized(points) {
            points.addLast(p)
            while (points.size > MAX_POINTS) points.removeFirst()
        }
    }

    // ------------------------------------------------------------ התראות

    private val manager get() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    private fun channels() {
        if (Build.VERSION.SDK_INT < 26) return
        manager.createNotificationChannel(NotificationChannel("monitor", "מעקב פעיל", NotificationManager.IMPORTANCE_LOW))
        manager.createNotificationChannel(NotificationChannel("online", "האינטרנט חזר", NotificationManager.IMPORTANCE_HIGH).apply { enableVibration(true) })
    }

    private fun openApp() = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)

    private fun ongoing(text: String) = NotificationCompat.Builder(this, "monitor")
        .setSmallIcon(R.drawable.ic_stat_signal)
        .setContentTitle("מעקב אחרי החיבור")
        .setContentText(text)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setContentIntent(openApp())
        .addAction(0, "עצירה", PendingIntent.getService(this, 1, Intent(this, MonitorService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE))
        .build()

    private fun notify(n: android.app.Notification) = manager.notify(ONGOING, n)

    private fun announce(offlineMs: Long) {
        val minutes = offlineMs / 60000
        manager.notify(ALERT, NotificationCompat.Builder(this, "online")
            .setSmallIcon(R.drawable.ic_stat_signal)
            .setContentTitle("האינטרנט חזר")
            .setContentText(if (minutes < 1) "אחרי פחות מדקה" else "אחרי $minutes דקות")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setTimeoutAfter(120_000)
            .setContentIntent(openApp())
            .build())
    }

    override fun onDestroy() {
        running = false
        lock?.let { if (it.isHeld) it.release() }
        pool.shutdownNow()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "SignalMonitor"
        private const val ONGOING = 41
        private const val ALERT = 42
        private const val MAX_MS = 8 * 60 * 60 * 1000L
        private const val MAX_POINTS = 6000
        const val ACTION_STOP = "app.signalmap.pro.STOP_MONITOR"

        @Volatile var running = false
        private val points = ArrayDeque<JSObject>()

        fun since(t: Long): JSArray {
            val out = JSArray()
            synchronized(points) { for (p in points) if (p.optLong("t") > t) out.put(p) }
            return out
        }
    }
}
