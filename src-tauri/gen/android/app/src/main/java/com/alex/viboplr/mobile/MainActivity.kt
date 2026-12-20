package com.alex.viboplr.mobile

import android.graphics.Color
import android.os.Bundle
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Vibo is always dark, so the system bars' icons are always light, also when
    // the phone is in light mode. The scrims are enableEdgeToEdge's defaults.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.auto(
        Color.argb(0xe6, 0xff, 0xff, 0xff),
        Color.argb(0x80, 0x1b, 0x1b, 0x1b),
      ) { true },
    )
    super.onCreate(savedInstanceState)
    // Servers stay synced on Wi-Fi while charging, also with the app closed.
    try {
      BackgroundSync.schedule(applicationContext)
    } catch (ex: Exception) {
      android.util.Log.e("ViboSync", "scheduling the background sync failed", ex)
    }
  }
}
