package ph.edu.evsu.performa_cos

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.core.app.NotificationCompat
import java.io.File

class ApkInstallReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_INSTALL_RESULT = "ph.edu.evsu.performa_cos.INSTALL_RESULT"
        private const val UPDATE_CHANNEL_ID = "performacos_app_updates"
        private const val UPDATE_NOTIFICATION_ID = 8816

        @Volatile
        var listener: ((status: String, message: String?) -> Unit)? = null
    }

    private fun postUpdateNotification(context: Context, title: String, body: String) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = NotificationChannel(
                    UPDATE_CHANNEL_ID,
                    "App Updates",
                    NotificationManager.IMPORTANCE_HIGH
                )
                nm.createNotificationChannel(ch)
            }
            val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            val pendingOpen = launchIntent?.let {
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
                PendingIntent.getActivity(context, UPDATE_NOTIFICATION_ID, it, flags)
            }
            val resIcon = context.resources.getIdentifier("ic_bg_service_small", "drawable", context.packageName)
            val smallIcon = if (resIcon != 0) resIcon else context.applicationInfo.icon
            val builder = NotificationCompat.Builder(context, UPDATE_CHANNEL_ID)
                .setSmallIcon(smallIcon)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
            if (pendingOpen != null) {
                builder.setContentIntent(pendingOpen)
            }
            nm.notify(UPDATE_NOTIFICATION_ID, builder.build())
        } catch (_: Exception) {
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            try {
                File(context.cacheDir, "apk_updates").deleteRecursively()
            } catch (_: Exception) {
            }
            PresenceWatchdogReceiver.schedule(context)
            PresenceWatchdogReceiver.ensureServiceRunning(context, forceClearManualStop = true)
            postUpdateNotification(
                context,
                "PerformaCOS Updated",
                "The new version is installed and campus monitoring is active."
            )
            return
        }

        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -1)
        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)

        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirmIntent: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirmIntent != null) {
                    confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(confirmIntent)
                    listener?.invoke("pending_user_action", null)
                } else {
                    listener?.invoke("failed", "Installer confirmation dialog could not be opened.")
                }
            }

            PackageInstaller.STATUS_SUCCESS -> {
                try {
                    File(context.cacheDir, "apk_updates").deleteRecursively()
                } catch (_: Exception) {
                }
                listener?.invoke("installed", null)
            }

            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                listener?.invoke("aborted", "Installation was cancelled.")
            }

            else -> {
                val errText = message?.takeIf { it.isNotBlank() } ?: "Installation failed (status $status)."
                if (listener != null) {
                    listener?.invoke("failed", errText)
                } else {
                    postUpdateNotification(context, "PerformaCOS Update Failed", errText)
                }
            }
        }
    }
}
