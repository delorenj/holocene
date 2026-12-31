package sh.delo.holocene.auto

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.Os
import android.system.OsConstants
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
    private val store = EncryptedCredentialStore(AndroidCredentialRecord(context.applicationContext), AndroidCredentialCipher(),
        AndroidCredentialRecord(context.applicationContext, "auto-native-custody-v2"))
    val credentials: CredentialResolver = AutoCredentialResolver(store) {
        DeviceCredentials.fromBuild()[DeviceCredential.AUTO_DEVICE_ID]
    }
    val enrollment = AutoEnrollmentController(AndroidEnrollmentIdentity(), AutoEnrollmentTransport.production(), store)

    val coordinator = EnrollmentCoordinator(credentials, store, enrollment)
    val withdrawalInstaller = NativeWithdrawalInstaller(store, credentials, context.noBackupFilesDir, AndroidDurableFileOps())

    companion object {
        @Volatile private var instance: AutoNativeAccess? = null
        @Synchronized fun from(context: Context): AutoNativeAccess =
            instance ?: AutoNativeAccess(context.applicationContext).also { instance = it }
    }
}

/** noBackupFilesDir avoids moving ciphertext to another install. No plaintext is written. */
internal open class AndroidDurableFileOps : DurableFileOps() {
    override fun syncDirectory(directory: File) {
        check(directory.isDirectory)
        val fd = Os.open(directory.path, OsConstants.O_RDONLY, 0)
        try { Os.fsync(fd) } finally { Os.close(fd) }
    }
}
internal class AndroidCredentialRecord(context: Context, name: String = "auto-native-credential-v1", io: DurableFileOps = AndroidDurableFileOps()) :
    DurableCredentialRecord(File(context.noBackupFilesDir, name), io)

/** Separate non-exportable keys for proof and AES-GCM at rest, with no biometric/parked requirement. */
internal class AndroidCredentialCipher(private val alias: String = "holocene.auto.credential.v1") : CredentialCipher {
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

internal class AndroidEnrollmentIdentity(private val alias: String = "holocene.auto.enrollment.v1") : ResettableEnrollmentIdentity {
    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    override fun publicKey(): String = withIdentity {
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
        Base64.getUrlEncoder().withoutPadding().encodeToString(encoded)
    }
    override fun sign(transcript: ByteArray): String = withIdentity {
        val key = keyStore().getKey(alias, null) as? PrivateKey
            ?: throw IllegalStateException("Enrollment key unavailable")
        val proof = Signature.getInstance("SHA256withECDSA").run { initSign(key); update(transcript); sign() }
        Base64.getUrlEncoder().withoutPadding().encodeToString(proof)
    }
    override fun reset() { keyStore().deleteEntry(alias); check(!keyStore().containsAlias(alias)) }
    private fun <T> withIdentity(block: () -> T): T = try { block() } catch (e: Exception) {
        val permanent = e is android.security.keystore.KeyPermanentlyInvalidatedException ||
            e is java.security.UnrecoverableKeyException || e is IllegalStateException
        throw EnrollmentIdentityUnavailable(permanent)
    }
}
