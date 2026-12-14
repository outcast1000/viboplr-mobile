package com.alex.viboplr.mobile

import android.os.Bundle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Servers stay synced on Wi-Fi while charging, also with the app closed.
    try {
      BackgroundSync.schedule(applicationContext)
    } catch (ex: Exception) {
      android.util.Log.e("ViboSync", "scheduling the background sync failed", ex)
    }
  }
}
