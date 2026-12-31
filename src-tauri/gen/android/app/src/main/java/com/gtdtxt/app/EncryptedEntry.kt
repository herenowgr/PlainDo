// SPDX-License-Identifier: MIT
package com.gtdtxt.app

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class EncryptedEntry(
    private val alias: String,
    private val field: String,
    private val missingKeyMessage: String = "Check failed."
) {
    private fun key(generate: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(alias, null) as? SecretKey
        if (existing != null) return existing
        check(generate) { missingKeyMessage }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build())
        }.generateKey()
    }

    fun decrypt(stored: String): JSONObject {
        val entry = JSONObject(stored)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, Base64.decode(entry.getString("iv"), Base64.NO_WRAP)))
        val bytes = cipher.doFinal(Base64.decode(entry.getString(field), Base64.NO_WRAP))
        return JSONObject(bytes.toString(Charsets.UTF_8))
    }

    fun encrypt(data: JSONObject): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        val entry = JSONObject().put("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
        val bytes = cipher.doFinal(data.toString().toByteArray(Charsets.UTF_8))
        return entry.put(field, Base64.encodeToString(bytes, Base64.NO_WRAP)).toString()
    }
}
