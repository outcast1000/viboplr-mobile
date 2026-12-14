package com.alex.viboplr.update

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class InstallArgs {
    lateinit var path: String
}

/**
 * Installs Vibo's own update: an APK the core has downloaded and checked.
 *
 * Through a PackageInstaller session rather than an ACTION_VIEW intent, so the
 * outcome comes back: a signature that doesn't match the installed app (a debug
 * build over a release one), too little space, or the user tapping Cancel are
 * reported to the app instead of ending in the system installer's own dialog.
 * A successful install replaces the app, so Android ends this process; the
 * `installed` answer is only seen if it doesn't.
 *
 * Answers `{ status }`: `installed`, `cancelled` (the user said no in Android's
 * dialog) or `notAllowed` (the user didn't allow Vibo to install apps).
 * Failures reject with an `INSTALL_*` code.
 */
@TauriPlugin
class UpdatePlugin(private val activity: Activity) : Plugin(activity) {
    private companion object {
        const val TAG = "ViboUpdate"
        const val ACTION_STATUS = "com.alex.viboplr.update.INSTALL_STATUS"
    }

    /** One install at a time; a second request while one runs is refused. */
    private var running: BroadcastReceiver? = null

    @Command
    fun install(invoke: Invoke) {
        val args = invoke.parseArgs(InstallArgs::class.java)
        if (running != null) {
            invoke.reject("an update is already being installed", "INSTALL_BUSY")
            return
        }
        if (!File(args.path).isFile) {
            invoke.reject("the downloaded update is missing: ${args.path}", "INSTALL_MISSING")
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
            // The per-app "Install unknown apps" switch. Back from it, try again.
            try {
                val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
                startActivityForResult(invoke, intent, "afterInstallPermission")
            } catch (ex: Exception) {
                Log.e(TAG, "opening the install-apps setting failed", ex)
                invoke.reject("couldn't open Android's \"Install unknown apps\" setting: ${ex.message}", "INSTALL_SETTINGS")
            }
            return
        }
        startSession(invoke, args.path)
    }

    @ActivityCallback
    fun afterInstallPermission(invoke: Invoke, @Suppress("UNUSED_PARAMETER") result: ActivityResult) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
            Log.i(TAG, "install-apps permission not granted")
            invoke.resolve(JSObject().put("status", "notAllowed"))
            return
        }
        startSession(invoke, invoke.parseArgs(InstallArgs::class.java).path)
    }

    private fun startSession(invoke: Invoke, path: String) {
        // Writing a 50 MB file into the session is too slow for the UI thread.
        Thread {
            var sessionId = -1
            try {
                val installer = activity.packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                params.setAppPackageName(activity.packageName)
                val file = File(path)
                params.setSize(file.length())
                sessionId = installer.createSession(params)
                installer.openSession(sessionId).use { session ->
                    file.inputStream().use { input ->
                        session.openWrite("vibo.apk", 0, file.length()).use { out ->
                            input.copyTo(out, 1 shl 16)
                            session.fsync(out)
                        }
                    }
                    val receiver = statusReceiver(invoke)
                    val filter = IntentFilter(ACTION_STATUS)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        activity.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
                    } else {
                        activity.registerReceiver(receiver, filter)
                    }
                    running = receiver
                    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                    val status = Intent(ACTION_STATUS).setPackage(activity.packageName)
                    val pending = PendingIntent.getBroadcast(activity, sessionId, status, flags)
                    session.commit(pending.intentSender)
                }
                Log.i(TAG, "install session $sessionId committed")
            } catch (ex: Exception) {
                Log.e(TAG, "starting the install session failed", ex)
                finish()
                if (sessionId >= 0) {
                    try {
                        activity.packageManager.packageInstaller.abandonSession(sessionId)
                    } catch (abandon: Exception) {
                        Log.e(TAG, "abandoning install session $sessionId failed", abandon)
                    }
                }
                invoke.reject("couldn't start the install: ${ex.message}", "INSTALL_SESSION")
            }
        }.start()
    }

    private fun statusReceiver(invoke: Invoke) = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
            val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""
            Log.i(TAG, "install status $status $message")
            when (status) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    // Android's own "Do you want to update this app?" dialog.
                    @Suppress("DEPRECATION")
                    val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                    if (confirm == null) {
                        finish()
                        invoke.reject("Android didn't offer its install dialog", "INSTALL_FAILED")
                        return
                    }
                    try {
                        activity.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (ex: Exception) {
                        Log.e(TAG, "opening Android's install dialog failed", ex)
                        finish()
                        invoke.reject("couldn't open Android's install dialog: ${ex.message}", "INSTALL_FAILED")
                    }
                }
                PackageInstaller.STATUS_SUCCESS -> {
                    finish()
                    invoke.resolve(JSObject().put("status", "installed"))
                }
                PackageInstaller.STATUS_FAILURE_ABORTED -> {
                    finish()
                    invoke.resolve(JSObject().put("status", "cancelled"))
                }
                else -> {
                    finish()
                    val code = when (status) {
                        PackageInstaller.STATUS_FAILURE_CONFLICT -> "INSTALL_CONFLICT"
                        PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "INSTALL_INCOMPATIBLE"
                        PackageInstaller.STATUS_FAILURE_STORAGE -> "INSTALL_STORAGE"
                        PackageInstaller.STATUS_FAILURE_INVALID -> "INSTALL_INVALID"
                        PackageInstaller.STATUS_FAILURE_BLOCKED -> "INSTALL_BLOCKED"
                        else -> "INSTALL_FAILED"
                    }
                    invoke.reject("$code: ${message.ifEmpty { "Android didn't say why" }}", code)
                }
            }
        }
    }

    private fun finish() {
        running?.let {
            try {
                activity.unregisterReceiver(it)
            } catch (ex: Exception) {
                Log.e(TAG, "unregistering the install receiver failed", ex)
            }
        }
        running = null
    }

    // The no-argument form, as the app's other plugins: the newer one takes an
    // AppCompatActivity, which this module doesn't compile against.
    @Suppress("OVERRIDE_DEPRECATION", "DEPRECATION")
    override fun onDestroy() {
        finish()
        super.onDestroy()
    }
}
