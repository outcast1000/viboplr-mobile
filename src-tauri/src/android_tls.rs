//! Android certificate verification for every HTTPS request the core makes.
//!
//! reqwest uses rustls with `rustls-platform-verifier`, which on Android asks
//! the system's `TrustManager` to check certificates. That goes through a small
//! Kotlin component (added in `gen/android/app/build.gradle.kts`), and the
//! verifier must be given the JVM and the app Context before the first
//! request, or every HTTPS call fails. Which certificates count is set by
//! `res/xml/network_security_config.xml`: the system CAs plus the ones the user
//! installed, so a home server behind its own CA works.

use jni::objects::JObject;

/// Hands the JVM and the app Context (published by Tauri through
/// `ndk-context`) to the verifier. Call once, from setup, before any request.
pub fn init() -> Result<(), String> {
    let ctx = ndk_context::android_context();
    if ctx.vm().is_null() || ctx.context().is_null() {
        return Err("the Android context is not available yet".into());
    }
    // SAFETY: ndk-context holds a live JavaVM pointer and a global reference to
    // the app Context for the lifetime of the process.
    let vm = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) };
    vm.attach_current_thread(|env| -> Result<(), jni::errors::Error> {
        // SAFETY: a global reference stays valid on any attached thread.
        let context = unsafe { JObject::from_raw(env, ctx.context().cast()) };
        rustls_platform_verifier::android::init_with_env(env, context)
    })
    .map_err(|e| format!("could not set up certificate verification: {e}"))
}
