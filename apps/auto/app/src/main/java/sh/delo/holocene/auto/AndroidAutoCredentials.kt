package sh.delo.holocene.auto

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** One application-context owner for all native consumers and future native enrollment actions. */
internal class AutoNativeAccess private constructor(context: Context) {
    private val store = EncryptedCredentialStore(AndroidCredentialRecord(context.applicationContext), AndroidCredentialCipher())
    val credentials: CredentialResolver = AutoCredentialResolver(store) {
        DeviceCredentials.fromBuild()[DeviceCredential.AUTO_DEVICE_ID]
    }
    val enrollment = AutoEnrollmentController(AndroidEnrollmentIdentity(), AutoEnrollmentTransport.production(), store)

    companion object {
        @Volatile private var instance: AutoNativeAccess? = null
        @Synchronized fun from(context: Context): AutoNativeAccess =
            instance ?: AutoNativeAccess(context.applicationContext).also { instance = it }
    }
}

/** noBackupFilesDir avoids moving ciphertext to another install. No plaintext is written. */
internal class AndroidCredentialRecord(context: Context) : CredentialRecord {
    private val file = AtomicFile(File(context.noBackupFilesDir, "auto-native-credential-v1"))
    override fun read(): ByteArray? {
        if (!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists()) return null
        return file.openRead().use { stream ->
            val out = java.io.ByteArrayOutputStream()
            val chunk = ByteArray(1024)
            while (out.size() <= 4096) {
                val n = stream.read(chunk)
                if (n < 0) break
                out.write(chunk, 0, n)
            }
            require(out.size() <= 4096)
            out.toByteArray()
        }
    }
    override fun write(bytes: ByteArray) {
        val stream = file.startWrite()
        try { stream.write(bytes); file.finishWrite(stream) }
        catch (_: Exception) { file.failWrite(stream); throw IllegalStateException("Credential storage unavailable") }
    }
    override fun delete() {
        file.delete()
        check(!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists())
    }
}

/** Separate non-exportable keys for proof and AES-GCM at rest, with no biometric/parked requirement. */
internal class AndroidCredentialCipher : CredentialCipher {
    private val alias = "holocene.auto.credential.v1"
    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    override fun exists(): Boolean = keyStore().containsAlias(alias)
    private fun existing(): SecretKey = keyStore().getKey(alias, null) as? SecretKey
        ?: throw IllegalStateException("Credential key unavailable")
    private fun forWrite(): SecretKey {
        if (exists()) return existing()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setUserAuthenticationRequired(false).build())
            generateKey()
        }
    }
    override fun encrypt(clear: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.ENCRYPT_MODE, forWrite())
        check(iv.size == 12)
        updateAAD("holocene-auto-credential-v1".toByteArray(Charsets.US_ASCII))
        iv + doFinal(clear)
    }
    override fun decrypt(sealed: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        require(sealed.size in 28..4096)
        init(Cipher.DECRYPT_MODE, existing(), GCMParameterSpec(128, sealed.copyOfRange(0, 12)))
        updateAAD("holocene-auto-credential-v1".toByteArray(Charsets.US_ASCII))
        doFinal(sealed, 12, sealed.size - 12)
    }
    override fun delete() { keyStore().deleteEntry(alias) }
}

internal class AndroidEnrollmentIdentity : EnrollmentIdentity {
    private val alias = "holocene.auto.enrollment.v1"
    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    override fun publicKey(): String {
        val store = keyStore()
        if (!store.containsAlias(alias)) {
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").run {
                initialize(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256).setUserAuthenticationRequired(false).build())
                generateKeyPair()
            }
        }
        val encoded = keyStore().getCertificate(alias)?.publicKey?.encoded
            ?: throw IllegalStateException("Enrollment key unavailable")
        return Base64.getUrlEncoder().withoutPadding().encodeToString(encoded)
    }
    override fun sign(transcript: ByteArray): String {
        val key = keyStore().getKey(alias, null) as? PrivateKey
            ?: throw IllegalStateException("Enrollment key unavailable")
        val proof = Signature.getInstance("SHA256withECDSA").run { initSign(key); update(transcript); sign() }
        return Base64.getUrlEncoder().withoutPadding().encodeToString(proof)
    }
}
