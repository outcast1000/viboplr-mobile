package com.alex.viboplr.secrets

import android.app.Activity
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class EncryptArgs {
    lateinit var plaintext: String
}

@InvokeArg
class DecryptArgs {
    lateinit var ciphertext: String
}

/**
 * AES-256-GCM with a key generated inside Android Keystore. The key cannot be
 * exported; only this app can use it, and it goes when the app's data does.
 * Output: "ks1:" + base64(12-byte IV + ciphertext + 16-byte tag).
 *
 * Public so the background sync job (app module) can decrypt a server's
 * credential with no activity, and so no webview, running.
 */
object KeystoreCipher {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "vibo-server-credentials"
    private const val PREFIX = "ks1:"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val IV_BYTES = 12
    private const val TAG_BITS = 128

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    fun encrypt(plaintext: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val iv = cipher.iv
        val sealed = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        return PREFIX + Base64.encodeToString(iv + sealed, Base64.NO_WRAP)
    }

    fun decrypt(ciphertext: String): String {
        require(ciphertext.startsWith(PREFIX)) { "not an encrypted value" }
        val raw = Base64.decode(ciphertext.substring(PREFIX.length), Base64.NO_WRAP)
        require(raw.size > IV_BYTES) { "encrypted value is too short" }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, raw, 0, IV_BYTES))
        return String(cipher.doFinal(raw, IV_BYTES, raw.size - IV_BYTES), Charsets.UTF_8)
    }
}

/** The Rust core's handle on [KeystoreCipher]. */
@TauriPlugin
class SecretsPlugin(private val activity: Activity) : Plugin(activity) {
    private companion object {
        const val TAG = "ViboSecrets"
    }

    @Command
    fun encrypt(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(EncryptArgs::class.java)
            val out = JSObject()
            out.put("ciphertext", KeystoreCipher.encrypt(args.plaintext))
            invoke.resolve(out)
        } catch (ex: Exception) {
            Log.e(TAG, "encrypt failed", ex)
            invoke.reject("encrypt failed: ${ex.message}")
        }
    }

    @Command
    fun decrypt(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(DecryptArgs::class.java)
            val out = JSObject()
            out.put("plaintext", KeystoreCipher.decrypt(args.ciphertext))
            invoke.resolve(out)
        } catch (ex: Exception) {
            Log.e(TAG, "decrypt failed", ex)
            invoke.reject("decrypt failed: ${ex.message}")
        }
    }
}
