package sh.delo.holocene.auto

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream

/** Missing is deliberately different from lost keys, malformed records and I/O failures. */
internal sealed class EnrolledCredential {
    data object Absent : EnrolledCredential()
    data object Unusable : EnrolledCredential()
    class Available(val credential: DeviceCredential) : EnrolledCredential() {
        override fun toString() = "EnrolledCredential.Available(<redacted>)"
    }
}

internal interface EnrolledCredentialStore {
    fun read(): EnrolledCredential
    fun install(credential: DeviceCredential): Boolean
}

internal fun interface CredentialResolver {
    fun resolve(): DeviceCredential?
}

/** One policy for ALL native private clients; never fall back after corruption/invalidation. */
internal class AutoCredentialResolver(
    private val enrolled: EnrolledCredentialStore,
    private val fallback: () -> DeviceCredential?,
) : CredentialResolver {
    override fun resolve(): DeviceCredential? = try {
        when (val value = enrolled.read()) {
            is EnrolledCredential.Available -> value.credential
            EnrolledCredential.Absent -> fallback()
            EnrolledCredential.Unusable -> null
        }
    } catch (_: Exception) { null }
}

/** Ciphertext only. write must atomically replace the whole record or throw. */
internal interface CredentialRecord {
    fun read(): ByteArray?
    fun write(bytes: ByteArray)
    fun delete()
}

internal interface CredentialCipher {
    fun exists(): Boolean
    fun encrypt(clear: ByteArray): ByteArray
    fun decrypt(sealed: ByteArray): ByteArray
    fun delete()
}

/** Production and JVM fixtures run the same envelope, failure and fallback policy. */
internal class EncryptedCredentialStore(
    private val record: CredentialRecord,
    private val cipher: CredentialCipher,
) : EnrolledCredentialStore {
    @Synchronized override fun read(): EnrolledCredential = try {
        val bytes = record.read()
        if (bytes == null) {
            // An orphaned key may mean an interrupted commit or a deleted enrolled record, not a fresh install.
            if (cipher.exists()) EnrolledCredential.Unusable else EnrolledCredential.Absent
        } else {
            require(bytes.size <= 4096)
            val clear = cipher.decrypt(bytes)
            try {
                val input = DataInputStream(ByteArrayInputStream(clear))
                require(input.readInt() == 1)
                val credential = DeviceCredential.orNull(input.readUTF(), input.readUTF())
                require(input.available() == 0 && credential != null)
                EnrolledCredential.Available(credential)
            } finally { clear.fill(0) }
        }
    } catch (_: Exception) { EnrolledCredential.Unusable }

    /** No implicit replacement/reset of an enrolled or damaged identity. Explicit recovery is separate. */
    @Synchronized override fun install(credential: DeviceCredential): Boolean {
        if (read() !== EnrolledCredential.Absent) return false
        val out = ByteArrayOutputStream()
        DataOutputStream(out).apply { writeInt(1); writeUTF(credential.deviceId); writeUTF(credential.secret) }
        val clear = out.toByteArray()
        return try {
            record.write(cipher.encrypt(clear))
            val saved = read() as? EnrolledCredential.Available
            check(saved?.credential?.deviceId == credential.deviceId && saved.credential.secret == credential.secret)
            true
        } catch (_: Exception) {
            // This transaction began absent. Roll it back, never delete a previously enrolled identity.
            // If cleanup itself fails, read() stays Unusable, blocking an unsafe fallback.
            try { record.delete(); cipher.delete() } catch (_: Exception) { }
            false
        } finally { clear.fill(0) }
    }
}
