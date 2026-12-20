import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.alex.viboplr.player"
    compileSdk = 36

    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

val media3 = "1.11.1"

dependencies {
    implementation("androidx.media3:media3-exoplayer:$media3")
    // Radio stations that stream as HLS (.m3u8).
    implementation("androidx.media3:media3-exoplayer-hls:$media3")
    implementation("androidx.media3:media3-session:$media3")
    // DataSourceBitmapLoader, wrapped by ArtworkLoader.
    implementation("androidx.media3:media3-datasource:$media3")
    // PlayerView for VideoActivity.
    implementation("androidx.media3:media3-ui:$media3")
    // Software audio decoders (AC-3, E-AC-3, DTS, TrueHD...) for the sound
    // of films that Android's own decoders can't play. Jellyfin's prebuilt
    // FFmpeg extension (the one its Android app uses); a fallback only.
    // Pinned to its own media3 line: Gradle aligns media3 to the version
    // above, and media3-decoder is pinned to match.
    implementation("org.jellyfin.media3:media3-ffmpeg-decoder:1.9.0+1")
    implementation("androidx.media3:media3-decoder:$media3")
    implementation(project(":tauri-android"))
    testImplementation("junit:junit:4.13.2")
}
