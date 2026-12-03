package ph.edu.evsu.performa_cos

import android.Manifest
import android.app.ActivityManager
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import androidx.core.content.ContextCompat

/**
 * Native 15-minute repeating watchdog that revives flutter_background_service's BackgroundService
 * if Android Doze, OEM battery savers, reboot, or app updates terminated it while a COS Employee
 * remains signed in.
 */
class PresenceWatchdogReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_KEEP_ALIVE = "ph.edu.evsu.performa_cos.PRESENCE_KEEP_ALIVE"
        private const val REQUEST_CODE = 8815
        private const val BG_CLASS_NAME = "id.flutter.flutter_background_service.BackgroundService"
        private const val BG_PREFS_NAME = "id.flutter.background_service"
        private const val FLUTTER_PREFS_NAME = "FlutterSharedPreferences"

        fun schedule(context: Context) {
            val appCtx = context.applicationContext
            val alarmManager = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val pi = buildPendingIntent(appCtx, PendingIntent.FLAG_UPDATE_CURRENT)
            val triggerAt = SystemClock.elapsedRealtime() + AlarmManager.INTERVAL_FIFTEEN_MINUTES
            alarmManager.setInexactRepeating(
                AlarmManager.ELAPSED_REALTIME_WAKEUP,
                triggerAt,
                AlarmManager.INTERVAL_FIFTEEN_MINUTES,
                pi
            )
        }

        fun cancel(context: Context) {
            val appCtx = context.applicationContext
            val alarmManager = appCtx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val pi = buildPendingIntent(appCtx, PendingIntent.FLAG_UPDATE_CURRENT)
            alarmManager.cancel(pi)
        }

        private fun buildPendingIntent(context: Context, extraFlag: Int): PendingIntent {
            val intent = Intent(context, PresenceWatchdogReceiver::class.java).apply {
                action = ACTION_KEEP_ALIVE
            }
            val flags = extraFlag or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
            return PendingIntent.getBroadcast(context, REQUEST_CODE, intent, flags)
        }

        @Suppress("DEPRECATION")
        private fun isBackgroundServiceRunning(context: Context): Boolean {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
            return try {
                am.getRunningServices(Int.MAX_VALUE).any { info ->
                    info.service.className == BG_CLASS_NAME
                }
            } catch (_: Exception) {
                false
            }
        }

        private fun hasActiveCosSession(context: Context): Boolean {
            val prefs = context.getSharedPreferences(FLUTTER_PREFS_NAME, Context.MODE_PRIVATE)
            val token = prefs.getString("flutter.performa_token", null)
            val userJson = prefs.getString("flutter.performa_user", null) ?: ""
            return !token.isNullOrBlank() && userJson.contains("COS Employee")
        }

        fun ensureServiceRunning(context: Context, forceClearManualStop: Boolean = false) {
            val appCtx = context.applicationContext
            if (!hasActiveCosSession(appCtx)) {
                cancel(appCtx)
                return
            }

            val bgPrefs = appCtx.getSharedPreferences(BG_PREFS_NAME, Context.MODE_PRIVATE)
            if (bgPrefs.getLong("background_handle", 0L) == 0L) {
                return
            }

            if (forceClearManualStop && bgPrefs.getBoolean("is_manually_stopped", false)) {
                bgPrefs.edit().putBoolean("is_manually_stopped", false).apply()
            } else if (bgPrefs.getBoolean("is_manually_stopped", false)) {
                return
            }

            val fineGranted = ContextCompat.checkSelfPermission(
                appCtx,
                Manifest.permission.ACCESS_FINE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
            if (!fineGranted) return

            if (isBackgroundServiceRunning(appCtx)) return

            try {
                val bgClass = Class.forName(BG_CLASS_NAME)
                val svcIntent = Intent(appCtx, bgClass)
                if (bgPrefs.getBoolean("is_foreground", true)) {
                    ContextCompat.startForegroundService(appCtx, svcIntent)
                } else {
                    appCtx.startService(svcIntent)
                }
            } catch (_: Exception) {
                // On Android 14/15 if background/battery exemption was revoked by OEM, next alarm or app open retries cleanly.
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        when (action) {
            ACTION_KEEP_ALIVE,
            Intent.ACTION_BOOT_COMPLETED,
            "android.intent.action.QUICKBOOT_POWERON",
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                val isReplace = action == Intent.ACTION_MY_PACKAGE_REPLACED
                if (hasActiveCosSession(context)) {
                    schedule(context)
                    ensureServiceRunning(context, forceClearManualStop = isReplace)
                } else {
                    cancel(context)
                }
            }
        }
    }
}
