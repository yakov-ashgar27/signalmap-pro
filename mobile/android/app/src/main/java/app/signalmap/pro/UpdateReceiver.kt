package app.signalmap.pro

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller

/** תוצאת ההתקנה מהמערכת. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                // ברקע אסור לפתוח חלון; העדכון נשאר מוכן ויוצע בכניסה הבאה
                if (Updater.foreground) context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> Unit
            PackageInstaller.STATUS_FAILURE_ABORTED -> Updater.error = null
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                Updater.error = "אנדרואיד סירבה לעדכון, כי הגרסה המותקנת חתומה במפתח אחר. נדרשת הסרה והתקנה חד־פעמית"
            else -> Updater.error = "ההתקנה נכשלה"
        }
    }
}
