# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
# rustls-platform-verifier's Kotlin component is only called through JNI, which
# the optimizer cannot see (src-tauri/src/android_tls.rs).
-keep, includedescriptorclasses class org.rustls.platformverifier.** { *; }

# BackgroundSync's native methods are bound by name from the Rust core
# (Java_com_alex_viboplr_mobile_BackgroundSync_*), and WorkManager builds its
# Job by reflection.
-keep class com.alex.viboplr.mobile.BackgroundSync { native <methods>; *; }
-keep class com.alex.viboplr.mobile.BackgroundSync$Job { <init>(...); }
