package app.signalmap.pro

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import com.getcapacitor.JSObject
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * עדכון עצמי מ-GitHub Releases. הקובץ נבדק מול SHA-256, ואנדרואיד עצמה מסרבת
 * להתקין גרסה שאינה חתומה באותו מפתח, ולכן קובץ זר לא יכול להחליף את האפליקציה.
 */
class Updater(private val context: Context) {
    private val prefs = context.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private val installer get() = context.packageManager.packageInstaller

    private val own = context.packageManager.getPackageInfo(context.packageName, 0)
    @Suppress("DEPRECATION")
    private val ownCode: Long = if (Build.VERSION.SDK_INT >= 28) own.longVersionCode else own.versionCode.toLong()

    init {
        // קובצי עדכון שכבר הותקנו
        files().filter { codeOf(it) <= ownCode }.forEach { it.delete() }
        if (state != "working") state = if (ready() != null) "ready" else "idle"
    }

    private fun files() = context.filesDir.listFiles { f -> f.name.startsWith(PREFIX) && f.name.endsWith(".apk") }.orEmpty().toList()
    private fun codeOf(f: File) = f.name.removePrefix(PREFIX).removeSuffix(".apk").toLongOrNull() ?: 0L
    private fun ready(): File? = files().maxByOrNull { codeOf(it) }

    var auto: Boolean
        get() = prefs.getBoolean("auto", true)
        set(value) = prefs.edit().putBoolean("auto", value).apply()

    fun allowed() = Build.VERSION.SDK_INT < 26 || context.packageManager.canRequestPackageInstalls()

    fun status() = JSObject().apply {
        put("version", own.versionName)
        put("latest", latest)
        put("state", if (state == "ready" && !allowed()) "permission" else state)
        put("percent", percent)
        put("error", error)
        put("auto", auto)
    }

    /** בודק אם יש גרסה חדשה, ומוריד אותה. */
    fun check() {
        synchronized(LOCK) {
            if (state == "working") return
            state = "working"
        }
        error = null
        percent = 0
        try {
            val info = JSONObject(open(MANIFEST).use { it.inputStream.bufferedReader().readText() })
            val code = info.getLong("versionCode")
            latest = info.getString("version")
            if (code > ownCode) {
                val target = File(context.filesDir, "$PREFIX$code.apk")
                if (!target.exists()) download(info.getJSONObject("android"), target)
                files().filter { it != target }.forEach { it.delete() }
            }
            state = if (ready() != null) "ready" else "current"
        } catch (e: Exception) {
            error = if (e is SecurityException) e.message else "לא ניתן היה לבדוק עדכון. ננסה שוב מאוחר יותר"
            state = if (ready() != null) "ready" else "failed"
        }
    }

    private fun open(url: String): Http {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 15000
        c.readTimeout = 30000
        c.useCaches = false
        if (c.responseCode != 200) {
            c.disconnect()
            throw java.io.IOException("HTTP ${c.responseCode}")
        }
        return Http(c)
    }

    private class Http(val connection: HttpURLConnection) : AutoCloseable {
        val inputStream get() = connection.inputStream
        override fun close() = connection.disconnect()
    }

    private fun download(asset: JSONObject, target: File) {
        val url = asset.getString("url")
        if (!url.startsWith(RELEASES)) throw SecurityException("כתובת העדכון אינה מוכרת")
        val part = File(context.filesDir, "update.part")
        val digest = MessageDigest.getInstance("SHA-256")
        val size = asset.getLong("size")
        open(url).use { http ->
            part.outputStream().use { out ->
                val buffer = ByteArray(65536)
                var done = 0L
                while (true) {
                    val n = http.inputStream.read(buffer)
                    if (n < 0) break
                    out.write(buffer, 0, n)
                    digest.update(buffer, 0, n)
                    done += n
                    if (done > size) break
                    percent = (done * 100 / size).toInt()
                }
            }
        }
        val hash = digest.digest().joinToString("") { "%02x".format(it) }
        if (!hash.equals(asset.getString("sha256"), ignoreCase = true)) {
            part.delete()
            throw SecurityException("קובץ העדכון פגום ולכן נמחק")
        }
        check(part.renameTo(target))
    }

    /** מאנדרואיד 12 אפליקציה רשאית לעדכן את עצמה בלי חלון אישור. בגרסאות קודמות המערכת מבקשת אישור. */
    fun install() {
        val apk = ready() ?: error("אין עדכון מוכן")
        check(allowed()) { "חסר אישור להתקנת עדכונים" }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("app", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val callback = PendingIntent.getBroadcast(context, id, Intent(context, UpdateReceiver::class.java), flags)
            session.commit(callback.intentSender)
        }
    }

    /** התקנה שקטה כשהאפליקציה ברקע. */
    fun installQuietly() {
        if (!auto || Build.VERSION.SDK_INT < 31 || !allowed() || ready() == null || ShieldVpnService.running || MonitorService.running) return
        try { install() } catch (_: Exception) { }
    }

    companion object {
        private const val RELEASES = "https://github.com/yakov-ashgar27/signalmap-pro/releases/"
        private const val MANIFEST = RELEASES + "latest/download/update.json"
        private const val PREFIX = "update-"
        private val LOCK = Any()

        @Volatile var foreground = false
        @Volatile var state = "idle"
        @Volatile var error: String? = null
        @Volatile private var latest: String? = null
        @Volatile private var percent = 0
    }
}
