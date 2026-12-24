package com.alex.viboplr.mobile

import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.webkit.WebView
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

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // Text follows the system font size, as a native app's does. A change to
    // it recreates the activity (fontScale isn't in the manifest's
    // configChanges), so this runs again with the new scale.
    webView.settings.textZoom = (resources.configuration.fontScale * 100).toInt()
    // No overscroll glow or stretch at the ends of the page (#9); the page's
    // own lists don't bounce either (styles.css overscroll-behavior).
    webView.overScrollMode = View.OVER_SCROLL_NEVER
    // Dark until the page's first frame, never the webview's default white.
    webView.setBackgroundColor(getColor(R.color.vibo_bg))
  }
}
