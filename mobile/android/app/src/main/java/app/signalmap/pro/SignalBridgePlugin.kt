package app.signalmap.pro

import android.Manifest
import android.app.Activity
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Base64
import android.webkit.URLUtil
import androidx.activity.result.ActivityResult
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** הגשר בין הממשק (JavaScript) לבין נתוני הרדיו והרשת של אנדרואיד. */
@CapacitorPlugin(
    name = "SignalBridge",
    permissions = [
        Permission(alias = "location", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION]),
        Permission(alias = "phone", strings = [Manifest.permission.READ_PHONE_STATE]),
        Permission(alias = "notify", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    ],
)
class SignalBridgePlugin : Plugin() {
    // מאגר נפרד, כדי ש-ping שממתין לתשובה לא יעכב את קריאת האות
    private val pool: ExecutorService = Executors.newCachedThreadPool()
    private lateinit var reader: SignalReader
    private lateinit var probe: NetProbe
    private lateinit var updater: Updater
    @Volatile private var lastNetwork = ""
    private val main = Handler(Looper.getMainLooper())
    private val quietInstall = Runnable { pool.execute { updater.installQuietly() } }

    override fun load() {
        reader = SignalReader(context, pool)
        probe = NetProbe(context)
        updater = Updater(context)
    }

    override fun handleOnStart() {
        Updater.foreground = true
        main.removeCallbacks(quietInstall)
    }

    // דקה אחרי שיוצאים מהאפליקציה: עדכון שכבר ירד מותקן בלי להפריע
    override fun handleOnStop() {
        Updater.foreground = false
        main.postDelayed(quietInstall, 60_000)
    }

    override fun handleOnDestroy() {
        pool.shutdownNow()
    }

    private fun work(call: PluginCall, block: () -> JSObject) {
        pool.execute {
            try {
                call.resolve(block())
            } catch (e: Exception) {
                call.reject(e.message ?: "הפעולה נכשלה", e)
            }
        }
    }

    private fun host(call: PluginCall): String? {
        val host = call.getString("host")
        if (host != null && NetProbe.IPV4.matches(host)) return host
        call.reject("כתובת לא תקינה")
        return null
    }

    // ------------------------------------------------------------ מדידה

    @PluginMethod
    fun askPermissions(call: PluginCall) = requestPermissionForAliases(arrayOf("location", "phone"), call, "permissionsDone")

    @PermissionCallback
    private fun permissionsDone(call: PluginCall) = call.resolve(JSObject().put("granted", reader.hasLocation()))

    @PluginMethod
    fun snapshot(call: PluginCall) = work(call) {
        reader.snapshot().also {
            val network = it.optString("transport") + it.optString("gateway")
            if (network != lastNetwork) {
                lastNetwork = network
                probe.networkChanged()
            }
        }
    }

    @PluginMethod
    fun scan(call: PluginCall) = work(call) {
        check(reader.hasLocation()) { "חסרה הרשאת מיקום לסריקת רשתות" }
        JSObject().put("networks", reader.scan())
    }

    @PluginMethod
    fun ping(call: PluginCall) {
        val host = host(call) ?: return
        work(call) { probe.ping(host, (call.getInt("timeout") ?: 2).coerceIn(1, 5)) }
    }

    @PluginMethod
    fun mtu(call: PluginCall) {
        val host = host(call) ?: return
        work(call) { probe.mtu(host) }
    }

    @PluginMethod
    fun dns(call: PluginCall) = work(call) { JSObject().put("servers", probe.dns()) }

    @PluginMethod
    fun openSettings(call: PluginCall) {
        val app = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
        val wanted = when (call.getString("panel")) {
            "updates" -> listOf(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", context.packageName, null)), app)
            "airplane" -> listOf(Intent(Settings.ACTION_AIRPLANE_MODE_SETTINGS), Intent(Settings.ACTION_WIRELESS_SETTINGS))
            "wifi" -> listOf(Intent(Settings.ACTION_WIFI_SETTINGS))
            "location" -> listOf(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
            "cell" -> listOf(Intent(Settings.ACTION_NETWORK_OPERATOR_SETTINGS), Intent(Settings.ACTION_WIRELESS_SETTINGS))
            else -> listOf(app)
        }
        for (intent in wanted) {
            try {
                activity.startActivity(intent)
                call.resolve()
                return
            } catch (_: Exception) {
                // לא כל יצרן כולל את כל מסכי ההגדרות
            }
        }
        call.reject("מסך ההגדרות לא נמצא במכשיר הזה")
    }

    // ------------------------------------------------------------ מעקב רציף

    @PluginMethod
    fun monitorStart(call: PluginCall) {
        if (!reader.hasLocation()) return call.reject("למעקב נדרשת הרשאת מיקום, כי אנדרואיד מוסרת רק איתה את נתוני האנטנות")
        // בלי הרשאת התראות המעקב עובד, אבל לא תישמע התראה
        if (Build.VERSION.SDK_INT >= 33) requestPermissionForAliases(arrayOf("notify"), call, "notifyDone") else launchMonitor(call)
    }

    @PermissionCallback
    private fun notifyDone(call: PluginCall) = launchMonitor(call)

    private fun launchMonitor(call: PluginCall) {
        ContextCompat.startForegroundService(context, Intent(context, MonitorService::class.java))
        waitForMonitor(call, true)
    }

    @PluginMethod
    fun monitorStop(call: PluginCall) {
        context.stopService(Intent(context, MonitorService::class.java))
        waitForMonitor(call, false)
    }

    private fun waitForMonitor(call: PluginCall, on: Boolean) = work(call) {
        repeat(30) { if (MonitorService.running != on) Thread.sleep(100) }
        check(MonitorService.running == on) { "אנדרואיד לא אפשרה להפעיל את המעקב" }
        JSObject().put("on", on)
    }

    @PluginMethod
    fun monitorLog(call: PluginCall) = work(call) {
        JSObject().put("on", MonitorService.running).put("points", MonitorService.since(call.data.optLong("since", 0)))
    }

    // ------------------------------------------------------------ עדכונים

    @PluginMethod
    fun updateStatus(call: PluginCall) = work(call) { updater.status() }

    @PluginMethod
    fun updateCheck(call: PluginCall) = work(call) {
        updater.check()
        updater.status()
    }

    @PluginMethod
    fun updateInstall(call: PluginCall) = work(call) {
        updater.install()
        updater.status()
    }

    @PluginMethod
    fun updateAuto(call: PluginCall) = work(call) {
        updater.auto = call.getBoolean("on") ?: true
        updater.status()
    }

    // ------------------------------------------------------------ מגן

    private fun status() = JSObject().apply {
        put("on", ShieldVpnService.running)
        put("requests", ShieldVpnService.requests.get())
        put("blocked", ShieldVpnService.blockedCount.get())
        put("retries", ShieldVpnService.retries.get())
        put("rescued", ShieldVpnService.rescued.get())
        put("stale", ShieldVpnService.stale.get())
    }

    @PluginMethod
    fun shieldStatus(call: PluginCall) = call.resolve(status())

    @PluginMethod
    fun shieldStart(call: PluginCall) {
        val consent = VpnService.prepare(context)
        if (consent == null) launchShield(call) else startActivityForResult(call, consent, "vpnConsent")
    }

    @ActivityCallback
    private fun vpnConsent(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        if (result.resultCode == Activity.RESULT_OK) launchShield(call) else call.reject("ההפעלה בוטלה, כי אנדרואיד דורשת אישור ל-VPN מקומי")
    }

    private fun launchShield(call: PluginCall) {
        val domains = call.getArray("domains", JSArray())!!.toList<String>().map { it.lowercase() }.toSet()
        val server = call.getString("server").takeIf { it in ShieldVpnService.BACKUP } ?: "1.1.1.1"
        context.getSharedPreferences(ShieldVpnService.PREFS, Context.MODE_PRIVATE).edit()
            .putStringSet(ShieldVpnService.KEY_DOMAINS, domains)
            .putString(ShieldVpnService.KEY_SERVER, server)
            .apply()
        context.startService(Intent(context, ShieldVpnService::class.java))
        waitFor(call, true)
    }

    @PluginMethod
    fun shieldStop(call: PluginCall) {
        if (ShieldVpnService.running) context.startService(Intent(context, ShieldVpnService::class.java).setAction(ShieldVpnService.ACTION_STOP))
        waitFor(call, false)
    }

    private fun waitFor(call: PluginCall, on: Boolean) = work(call) {
        repeat(30) { if (ShieldVpnService.running != on) Thread.sleep(100) }
        check(ShieldVpnService.running == on) { "המגן לא הגיב. ייתכן ש-VPN אחר מוגדר כפעיל תמיד" }
        status()
    }

    // ------------------------------------------------------------ הורדות עמידות (DownloadManager)

    private val manager get() = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
    private val prefs get() = context.getSharedPreferences("downloads", Context.MODE_PRIVATE)
    private fun ids(): Set<String> = prefs.getStringSet("ids", null)?.toSet() ?: emptySet()

    @PluginMethod
    fun addDownload(call: PluginCall) = work(call) {
        val url = call.getString("url").orEmpty()
        require(URLUtil.isNetworkUrl(url)) { "כתובת לא תקינה" }
        val name = URLUtil.guessFileName(url, null, null)
        val request = DownloadManager.Request(Uri.parse(url))
            .setTitle(name)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        // לפני Android 10 כתיבה לתיקיית ההורדות דורשת הרשאת אחסון, ולכן נשמר בתיקיית האפליקציה
        if (Build.VERSION.SDK_INT >= 29) request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        else request.setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, name)
        val id = manager.enqueue(request).toString()
        prefs.edit().putStringSet("ids", ids() + id).apply()
        JSObject().put("id", id)
    }

    @PluginMethod
    fun downloads(call: PluginCall) = work(call) {
        val out = JSArray()
        for (id in ids()) {
            manager.query(DownloadManager.Query().setFilterById(id.toLong()))?.use { c ->
                if (!c.moveToFirst()) return@use
                fun long(column: String) = c.getLong(c.getColumnIndexOrThrow(column))
                val state = when (long(DownloadManager.COLUMN_STATUS).toInt()) {
                    DownloadManager.STATUS_PENDING -> "queued"
                    DownloadManager.STATUS_RUNNING -> "running"
                    DownloadManager.STATUS_PAUSED -> "waiting"
                    DownloadManager.STATUS_SUCCESSFUL -> "done"
                    else -> "failed"
                }
                out.put(JSObject().apply {
                    put("id", id)
                    put("name", c.getString(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TITLE)))
                    put("state", state)
                    put("received", long(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
                    put("total", long(DownloadManager.COLUMN_TOTAL_SIZE_BYTES).takeIf { it > 0 })
                })
            }
        }
        JSObject().put("items", out)
    }

    @PluginMethod
    fun removeDownload(call: PluginCall) = work(call) {
        val id = call.getString("id").orEmpty()
        require(id in ids()) { "ההורדה לא נמצאה" }
        val done = manager.query(DownloadManager.Query().setFilterById(id.toLong()))?.use { c ->
            c.moveToFirst() && c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) == DownloadManager.STATUS_SUCCESSFUL
        } ?: false
        // remove() מוחק גם את הקובץ, ולכן הורדה שהושלמה רק יורדת מהרשימה
        if (!done) manager.remove(id.toLong())
        prefs.edit().putStringSet("ids", ids() - id).apply()
        JSObject()
    }

    // ------------------------------------------------------------ ייצוא קובץ (WebView אינו תומך בהורדת blob)

    @PluginMethod
    fun exportFile(call: PluginCall) {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("mime") ?: "application/octet-stream")
            .putExtra(Intent.EXTRA_TITLE, call.getString("name") ?: "SignalMap")
        startActivityForResult(call, intent, "exportChosen")
    }

    @ActivityCallback
    private fun exportChosen(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            call.resolve(JSObject().put("saved", false))
            return
        }
        work(call) {
            val stream = context.contentResolver.openOutputStream(uri) ?: error("לא ניתן לכתוב לקובץ")
            stream.use { it.write(Base64.decode(call.getString("data").orEmpty(), Base64.DEFAULT)) }
            JSObject().put("saved", true)
        }
    }
}
