package app.signalmap.pro

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.telephony.CellInfo
import android.telephony.CellInfoGsm
import android.telephony.CellInfoLte
import android.telephony.CellInfoNr
import android.telephony.CellInfoWcdma
import android.telephony.CellIdentityNr
import android.telephony.CellSignalStrengthNr
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import java.net.Inet4Address
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit

/** קריאת נתוני הרדיו הגולמיים מ-TelephonyManager ומ-WifiManager. */
@SuppressLint("MissingPermission") // כל קריאה נעשית רק אחרי hasLocation()
class SignalReader(private val context: Context, private val executor: Executor) {
    private val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    private val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

    @Volatile private var cells: List<CellInfo> = emptyList()
    @Volatile private var askedAt = 0L

    fun hasLocation() = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun locationOn() = LocationManagerCompat.isLocationEnabled(context.getSystemService(Context.LOCATION_SERVICE) as LocationManager)

    fun snapshot(): JSObject = JSObject().apply {
        put("transport", transport())
        put("permission", hasLocation())
        put("location", locationOn())
        network(this)
        if (hasLocation()) {
            put("wifi", wifiNow())
            put("cell", cellNow())
        }
    }

    /** פרטים שמבדילים בין "אין קליטה" לבין "יש קליטה ואין אינטרנט". */
    private fun network(out: JSObject) {
        val active = connectivity.activeNetwork
        val c = connectivity.getNetworkCapabilities(active)
        out.put("validated", c?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true)
        out.put("portal", c?.hasCapability(NetworkCapabilities.NET_CAPABILITY_CAPTIVE_PORTAL) == true)
        out.put("airplane", Settings.Global.getInt(context.contentResolver, Settings.Global.AIRPLANE_MODE_ON, 0) == 1)
        val gateway = connectivity.getLinkProperties(active)?.routes?.firstOrNull { it.isDefaultRoute && it.gateway is Inet4Address }?.gateway
        out.put("gateway", gateway?.hostAddress)
        try {
            val tm = telephony()
            out.put("sim", tm.simState != TelephonyManager.SIM_STATE_ABSENT)
            if (Build.VERSION.SDK_INT >= 26) out.put("dataEnabled", tm.isDataEnabled)
        } catch (_: Exception) {
            // אין מודם, או שאין הרשאת טלפון: השדות פשוט חסרים
        }
    }

    private fun transport(): String {
        val c = connectivity.getNetworkCapabilities(connectivity.activeNetwork) ?: return "none"
        return when {
            c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            else -> "unknown"
        }
    }

    // ------------------------------------------------------------ Wi-Fi

    @Suppress("DEPRECATION") // החלופה (NetworkCallback) אינה מספקת RSSI לפי דרישה
    private fun wifiNow(): JSObject? {
        val info = wifi.connectionInfo ?: return null
        if (info.networkId == -1 && info.bssid == null || info.rssi <= -127) return null
        val (band, channel) = Bands.wifi(info.frequency)
        return JSObject().apply {
            put("ssid", info.ssid?.removeSurrounding("\"")?.takeIf { it != WifiManager.UNKNOWN_SSID })
            put("bssid", info.bssid)
            put("dbm", info.rssi)
            put("freq", info.frequency)
            put("band", band)
            put("channel", channel)
            put("linkMbps", info.linkSpeed)
        }
    }

    /** סריקה חדשה. אנדרואיד מגבילה ל-4 סריקות בשתי דקות; מעבר לכך מוחזרות התוצאות האחרונות. */
    @Suppress("DEPRECATION")
    fun scan(): JSArray {
        val done = CountDownLatch(1)
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context?, i: Intent?) = done.countDown()
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION), ContextCompat.RECEIVER_NOT_EXPORTED)
        try {
            if (wifi.startScan()) done.await(8, TimeUnit.SECONDS)
        } finally {
            context.unregisterReceiver(receiver)
        }
        val out = JSArray()
        for (r in wifi.scanResults) {
            val (band, channel) = Bands.wifi(r.frequency)
            out.put(JSObject().apply {
                put("ssid", r.SSID ?: "")
                put("bssid", r.BSSID)
                put("dbm", r.level)
                put("freq", r.frequency)
                put("band", band)
                put("channel", channel)
                put("open", SECURED.none { r.capabilities.orEmpty().contains(it) })
            })
        }
        return out
    }

    private companion object {
        val SECURED = listOf("WPA", "WEP", "RSN", "SAE", "EAP", "OWE")
    }

    // ------------------------------------------------------------ סלולר

    private fun telephony(): TelephonyManager {
        val base = context.getSystemService(Context.TELEPHONY_SERVICE) as TelephonyManager
        val sub = SubscriptionManager.getDefaultDataSubscriptionId()
        return if (sub == SubscriptionManager.INVALID_SUBSCRIPTION_ID) base else base.createForSubscriptionId(sub)
    }

    private fun cellNow(): JSObject? {
        if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) return null
        val tm = telephony()
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                // allCellInfo מחזיר מ-Android 10 נתונים שמורים; כאן מבקשים מדידה חדשה מהמודם
                val now = SystemClock.elapsedRealtime()
                if (now - askedAt > 1900) {
                    askedAt = now
                    tm.requestCellInfoUpdate(executor, object : TelephonyManager.CellInfoCallback() {
                        override fun onCellInfo(info: MutableList<CellInfo>) {
                            cells = info
                        }
                    })
                }
                if (cells.isEmpty()) cells = tm.allCellInfo ?: emptyList()
            } else {
                cells = tm.allCellInfo ?: emptyList()
            }
        } catch (_: SecurityException) {
            return null
        }
        val registered = cells.filter { it.isRegistered }
        val plmn = tm.networkOperator
        val cell = registered.firstOrNull { plmnOf(it) == plmn } ?: registered.firstOrNull() ?: return foreignCell()
        return describe(cell)?.apply { put("operator", tm.networkOperatorName) }
    }

    /** הטלפון לא רשום לאף תא, אבל שומע תאים של רשתות אחרות. */
    private fun foreignCell(): JSObject? {
        val strongest = cells.mapNotNull { describe(it) }.filter { it.has("dbm") }.maxByOrNull { it.optInt("dbm", -200) } ?: return null
        return JSObject().put("type", strongest.optString("type")).put("foreign", strongest.optInt("dbm"))
    }

    @Suppress("DEPRECATION")
    private fun plmnOf(c: CellInfo): String? = when {
        c is CellInfoLte -> code(c.cellIdentity.mcc, c.cellIdentity.mnc)
        c is CellInfoWcdma -> code(c.cellIdentity.mcc, c.cellIdentity.mnc)
        c is CellInfoGsm -> code(c.cellIdentity.mcc, c.cellIdentity.mnc)
        Build.VERSION.SDK_INT >= 29 && c is CellInfoNr -> (c.cellIdentity as CellIdentityNr).let { "${it.mccString}${it.mncString}" }
        else -> null
    }

    private fun code(mcc: Int, mnc: Int) = "%03d%02d".format(mcc, mnc)

    private fun describe(c: CellInfo): JSObject? = when {
        c is CellInfoLte -> {
            val id = c.cellIdentity
            val s = c.cellSignalStrength
            val bands = if (Build.VERSION.SDK_INT >= 30) id.bands.toList() else emptyList()
            cell("LTE", known(s.dbm), known(id.ci), known(id.pci), known(id.tac), known(id.earfcn),
                bands.firstOrNull() ?: known(id.earfcn)?.let { Bands.lte(it) }, if (Build.VERSION.SDK_INT >= 26) known(s.rsrq) else null,
                if (Build.VERSION.SDK_INT >= 26) known(s.rssnr) else null)
        }
        Build.VERSION.SDK_INT >= 29 && c is CellInfoNr -> {
            val id = c.cellIdentity as CellIdentityNr
            val s = c.cellSignalStrength as CellSignalStrengthNr
            val bands = if (Build.VERSION.SDK_INT >= 30) id.bands.toList() else emptyList()
            cell("NR", known(s.ssRsrp) ?: known(s.dbm), id.nci.takeIf { it != Long.MAX_VALUE }, known(id.pci), known(id.tac), known(id.nrarfcn),
                bands.firstOrNull(), known(s.ssRsrq), known(s.ssSinr))
        }
        c is CellInfoWcdma -> {
            val id = c.cellIdentity
            cell("WCDMA", known(c.cellSignalStrength.dbm), known(id.cid), known(id.psc), known(id.lac), known(id.uarfcn), null, null, null)
        }
        c is CellInfoGsm -> {
            val id = c.cellIdentity
            cell("GSM", known(c.cellSignalStrength.dbm), known(id.cid), null, known(id.lac), known(id.arfcn), null, null, null)
        }
        else -> null
    }

    /** המודם מסמן "לא ידוע" ב-MAX_VALUE; ערך כזה לא מוצג כמדידה. */
    private fun known(v: Int): Int? = v.takeIf { it != Int.MAX_VALUE }

    private fun cell(type: String, dbm: Int?, id: Number?, pci: Int?, tac: Int?, arfcn: Int?, band: Int?, rsrq: Int?, sinr: Int?) = JSObject().apply {
        put("type", type)
        put("dbm", dbm?.takeIf { it in -160..-20 })
        put("cellId", id?.toString())
        put("pci", pci)
        put("tac", tac)
        put("arfcn", arfcn)
        put("band", band?.let { if (type == "NR") "n$it" else "$it" })
        put("rsrq", rsrq)
        put("sinr", sinr)
    }
}
