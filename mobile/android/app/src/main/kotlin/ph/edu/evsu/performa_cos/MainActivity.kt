package ph.edu.evsu.performa_cos

import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.pm.PackageInfoCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileInputStream

class MainActivity : FlutterActivity() {
    private val channelName = "ph.edu.evsu.performa_cos/updater"
    private var updaterChannel: MethodChannel? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        val channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, channelName)
        updaterChannel = channel

        ApkInstallReceiver.listener = { status, message ->
            runOnUiThread {
                try {
                    updaterChannel?.invokeMethod(
                        "onInstallStatus",
                        mapOf("status" to status, "message" to (message ?: ""))
                    )
                } catch (_: Exception) {
                }
            }
        }

        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "getAppVersionInfo" -> {
                    try {
                        val pInfo = packageManager.getPackageInfo(packageName, 0)
                        val buildNum = PackageInfoCompat.getLongVersionCode(pInfo).toInt()
                        val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            packageManager.canRequestPackageInstalls()
                        } else {
                            true
                        }
                        cleanupStaleApks(maxInstalledOrBelow = buildNum)
                        result.success(
                            mapOf(
                                "versionName" to (pInfo.versionName ?: "1.0.0"),
                                "buildNumber" to buildNum,
                                "canInstall" to canInstall
                            )
                        )
                    } catch (e: Exception) {
                        result.error("VERSION_ERR", e.message, null)
                    }
                }

                "getApkTargetPath" -> {
                    val expectedBuild = call.argument<Int>("expectedBuild") ?: 0
                    val dir = File(cacheDir, "apk_updates")
                    if (!dir.exists()) dir.mkdirs()
                    val fileName = if (expectedBuild > 0) "PerformaCOS-b$expectedBuild.apk" else "PerformaCOS-update.apk"
                    dir.listFiles()?.forEach { f ->
                        if (f.name != fileName) {
                            try { f.delete() } catch (_: Exception) {}
                        }
                    }
                    val apkFile = File(dir, fileName)
                    result.success(apkFile.absolutePath)
                }

                "getValidCachedApkPath" -> {
                    val expectedBuild = call.argument<Int>("expectedBuild") ?: 0
                    val dir = File(cacheDir, "apk_updates")
                    if (!dir.exists() || expectedBuild <= 0) {
                        result.success(null)
                        return@setMethodCallHandler
                    }
                    val target = File(dir, "PerformaCOS-b$expectedBuild.apk")
                    if (isApkValidForBuild(target, expectedBuild)) {
                        result.success(target.absolutePath)
                    } else {
                        dir.listFiles()?.forEach { f ->
                            try { f.delete() } catch (_: Exception) {}
                        }
                        result.success(null)
                    }
                }

                "validateApkBuild" -> {
                    val path = call.argument<String>("path")
                    val expectedBuild = call.argument<Int>("expectedBuild") ?: 0
                    if (path.isNullOrBlank() || expectedBuild <= 0) {
                        result.success(false)
                        return@setMethodCallHandler
                    }
                    val file = File(path)
                    val ok = isApkValidForBuild(file, expectedBuild)
                    if (!ok && file.exists()) {
                        try { file.delete() } catch (_: Exception) {}
                    }
                    result.success(ok)
                }

                "armPresenceWatchdog" -> {
                    PresenceWatchdogReceiver.schedule(applicationContext)
                    PresenceWatchdogReceiver.ensureServiceRunning(applicationContext, forceClearManualStop = true)
                    result.success(true)
                }

                "cancelPresenceWatchdog" -> {
                    PresenceWatchdogReceiver.cancel(applicationContext)
                    result.success(true)
                }

                "installApk" -> {
                    val path = call.argument<String>("path")
                    if (path.isNullOrBlank()) {
                        result.error("ARG_ERR", "Missing APK path.", null)
                        return@setMethodCallHandler
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                        !packageManager.canRequestPackageInstalls()
                    ) {
                        val permIntent = Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:$packageName")
                        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        startActivity(permIntent)
                        result.success("needs_permission")
                        return@setMethodCallHandler
                    }

                    Thread {
                        var session: PackageInstaller.Session? = null
                        try {
                            val file = File(path)
                            if (!file.exists() || file.length() < 1024 * 1024) {
                                runOnUiThread {
                                    result.error("ARG_ERR", "Downloaded APK file is missing or incomplete.", null)
                                }
                                return@Thread
                            }

                            val packageInstaller = packageManager.packageInstaller
                            for (old in packageInstaller.mySessions) {
                                try {
                                    packageInstaller.abandonSession(old.sessionId)
                                } catch (_: Exception) {
                                }
                            }

                            val params = PackageInstaller.SessionParams(
                                PackageInstaller.SessionParams.MODE_FULL_INSTALL
                            ).apply {
                                setAppPackageName(packageName)
                                setSize(file.length())
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
                                }
                            }

                            val sessionId = packageInstaller.createSession(params)
                            session = packageInstaller.openSession(sessionId)

                            session.openWrite("performacos_update", 0, file.length()).use { out ->
                                FileInputStream(file).use { inp ->
                                    val buffer = ByteArray(64 * 1024)
                                    while (true) {
                                        val read = inp.read(buffer)
                                        if (read <= 0) break
                                        out.write(buffer, 0, read)
                                    }
                                    out.flush()
                                }
                                session.fsync(out)
                            }

                            val callbackIntent = Intent(applicationContext, ApkInstallReceiver::class.java).apply {
                                action = ApkInstallReceiver.ACTION_INSTALL_RESULT
                                putExtra("session_id", sessionId)
                            }
                            val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or
                                (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                            val pendingIntent = PendingIntent.getBroadcast(
                                applicationContext,
                                sessionId,
                                callbackIntent,
                                piFlags
                            )

                            session.commit(pendingIntent.intentSender)
                            session.close()
                            session = null

                            runOnUiThread { result.success("launched") }
                        } catch (e: Exception) {
                            try {
                                session?.abandon()
                            } catch (_: Exception) {
                            }
                            runOnUiThread { result.error("INSTALL_ERR", e.message, null) }
                        }
                    }.start()
                }

                else -> result.notImplemented()
            }
        }
    }

    private fun isApkValidForBuild(file: File, expectedBuild: Int): Boolean {
        if (!file.exists() || file.length() < 1024 * 1024) return false
        return try {
            val archiveInfo = packageManager.getPackageArchiveInfo(file.absolutePath, 0) ?: return false
            val archiveBuild = PackageInfoCompat.getLongVersionCode(archiveInfo).toInt()
            archiveInfo.packageName == packageName && archiveBuild == expectedBuild
        } catch (_: Exception) {
            false
        }
    }

    private fun cleanupStaleApks(maxInstalledOrBelow: Int) {
        try {
            val dir = File(cacheDir, "apk_updates")
            if (!dir.exists()) return
            dir.listFiles()?.forEach { file ->
                if (file.name == "PerformaCOS-update.apk") {
                    file.delete()
                } else {
                    val archiveInfo = try { packageManager.getPackageArchiveInfo(file.absolutePath, 0) } catch (_: Exception) { null }
                    val buildCode = archiveInfo?.let { PackageInfoCompat.getLongVersionCode(it).toInt() } ?: 0
                    if (archiveInfo == null || archiveInfo.packageName != packageName || buildCode <= maxInstalledOrBelow) {
                        file.delete()
                    }
                }
            }
        } catch (_: Exception) {
        }
    }

    override fun onDestroy() {
        ApkInstallReceiver.listener = null
        updaterChannel = null
        super.onDestroy()
    }
}
