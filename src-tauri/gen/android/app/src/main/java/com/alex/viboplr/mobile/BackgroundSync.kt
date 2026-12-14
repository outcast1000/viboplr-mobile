package com.alex.viboplr.mobile

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.alex.viboplr.secrets.KeystoreCipher
import org.json.JSONArray
import java.util.concurrent.TimeUnit

/**
 * Keeps the servers synced when the app isn't open (design doc, Sync: "as an
 * Android WorkManager job on Wi-Fi while charging"). Each run syncs the
 * servers whose own auto-update interval has passed (Edit server), through the
 * Rust core over JNI (`src-tauri/src/background.rs`). While the app's core is
 * running, its own timer does this and a run does nothing.
 */
object BackgroundSync {
    private const val TAG = "ViboSync"
    private const val WORK = "vibo-background-sync"

    init {
        System.loadLibrary("viboplr_mobile_lib")
    }

    /** `[{id, name, ciphertext}]` as JSON, `"busy"`, or `"error: ..."`. */
    @JvmStatic external fun dueServers(context: Context, dataDir: String): String

    /** `""` on success, else why it failed. */
    @JvmStatic external fun syncServer(dataDir: String, id: Long, secret: String): String

    /** Ask WorkManager to run the job hourly on Wi-Fi while charging (kept if already asked). */
    fun schedule(context: Context) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.UNMETERED)
            .setRequiresCharging(true)
            .build()
        val request = PeriodicWorkRequestBuilder<Job>(1, TimeUnit.HOURS)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    class Job(context: Context, params: WorkerParameters) : Worker(context, params) {
        override fun doWork(): Result {
            val dataDir = applicationContext.dataDir.absolutePath
            val due = try {
                dueServers(applicationContext, dataDir)
            } catch (ex: Throwable) {
                Log.e(TAG, "listing the servers due failed", ex)
                return Result.retry()
            }
            if (due == "busy") {
                Log.i(TAG, "the app is running and syncs its servers itself")
                return Result.success()
            }
            if (due.startsWith("error:")) {
                Log.e(TAG, "listing the servers due failed: $due")
                return Result.retry()
            }
            val servers = JSONArray(due)
            var failed = 0
            for (i in 0 until servers.length()) {
                if (isStopped) break
                val s = servers.getJSONObject(i)
                val name = s.optString("name")
                try {
                    val secret = KeystoreCipher.decrypt(s.getString("ciphertext"))
                    val error = syncServer(dataDir, s.getLong("id"), secret)
                    if (error.isEmpty()) {
                        Log.i(TAG, "synced $name")
                    } else {
                        failed++
                        Log.e(TAG, "syncing $name failed: $error")
                    }
                } catch (ex: Throwable) {
                    failed++
                    Log.e(TAG, "syncing $name failed", ex)
                }
            }
            // A failed server is retried after its own interval (its error is
            // recorded on it), not by WorkManager.
            Log.i(TAG, "background sync done: ${servers.length()} due, $failed failed")
            return Result.success()
        }
    }
}
