package ph.edu.evsu.performa_cos

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build

class ApkInstallReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_INSTALL_RESULT = "ph.edu.evsu.performa_cos.INSTALL_RESULT"

        @Volatile
        var listener: ((status: String, message: String?) -> Unit)? = null
    }

    override fun onReceive(context: Context, intent: Intent) {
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
                listener?.invoke("installed", null)
            }

            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                listener?.invoke("aborted", "Installation was cancelled.")
            }

            else -> {
                listener?.invoke(
                    "failed",
                    message?.takeIf { it.isNotBlank() } ?: "Installation failed (status $status)."
                )
            }
        }
    }
}
