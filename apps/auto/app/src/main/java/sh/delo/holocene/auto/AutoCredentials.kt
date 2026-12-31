package sh.delo.holocene.auto

import okhttp3.Call
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.security.MessageDigest
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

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
internal fun interface CredentialResolver { fun resolve(): DeviceCredential? }
internal interface CredentialRecord {
    fun read(): ByteArray?
    /** Must report file sync, close, rename and directory sync failures, not merely readable cache. */
    fun write(bytes: ByteArray)
    fun delete()
}
internal interface CredentialCipher {
    fun exists(): Boolean
    fun encrypt(clear: ByteArray): ByteArray
    fun decrypt(sealed: ByteArray): ByteArray
    fun delete()
}

/**
 * Same lock for final admission and EVERY local custody transition. No lock is held during HTTP.
 * A transition cancels admitted calls (including not-yet-executed calls) and rejects their replies.
 * Already dispatched bytes cannot be recalled; an admitted call never switches identity or retries.
 */
internal class CredentialGate {
    private val lock = ReentrantLock()
    private var epoch = 0L
    private val calls = mutableSetOf<Call>()
    fun <T> locked(block: () -> T): T = lock.withLock(block)
    fun <T> change(block: () -> T): T = locked {
        epoch++
        calls.forEach { it.cancel() }; calls.clear()
        block()
    }
    fun admit(select: () -> DeviceCredential?, build: (DeviceCredential) -> Call): CredentialCall? = locked {
        val selectedEpoch = epoch
        val credential = select() ?: return@locked null
        if (epoch != selectedEpoch) return@locked null
        val call = build(credential)
        if (epoch != selectedEpoch) { call.cancel(); return@locked null }
        calls.add(call)
        CredentialCall(call, this, epoch)
    }
    fun current(mine: Long): Boolean = locked { epoch == mine }
    fun release(call: Call) { locked { calls.remove(call) } }
}
internal class CredentialCall(val call: Call, private val gate: CredentialGate? = null, private val epoch: Long = 0) {
    fun current() = !call.isCanceled() && (gate?.current(epoch) ?: true)
    fun close() { gate?.release(call) }
}
internal fun CredentialResolver.admit(current: () -> Boolean, build: (DeviceCredential) -> Call): CredentialCall? {
    // Arbitrary host callbacks run BEFORE selection, never under the credential lock.
    if (!current()) return null
    return if (this is ScopedCredentialResolver) admit(build)
        else if (this is AutoCredentialResolver) admit(build)
        else resolve()?.let { CredentialCall(build(it)) }
}

/** Keep the original custody gate while binding requests to the installed enrollment. */
internal class ScopedCredentialResolver(private val delegate: CredentialResolver, private val scope: String) : CredentialResolver {
    override fun resolve(): DeviceCredential? = delegate.resolve()?.takeIf { it.deviceId == scope }
    fun admit(build: (DeviceCredential) -> Call): CredentialCall? = try {
        delegate.admit({ true }) { credential ->
            require(credential.deviceId == scope)
            build(credential)
        }
    } catch (_: Exception) { null }
}
internal class AutoCredentialResolver(private val enrolled: EnrolledCredentialStore, private val fallback: () -> DeviceCredential?) : CredentialResolver {
    override fun resolve(): DeviceCredential? = try {
        when (val value = enrolled.read()) {
            is EnrolledCredential.Available -> value.credential
            EnrolledCredential.Absent -> fallback()
            EnrolledCredential.Unusable -> null
        }
    } catch (_: Exception) { null }
    fun admit(build: (DeviceCredential) -> Call): CredentialCall? =
        (enrolled as? EncryptedCredentialStore)?.gate?.admit(::resolve, build)
            ?: if (enrolled is EncryptedCredentialStore) null else resolve()?.let { CredentialCall(build(it)) }
}

internal enum class CustodyStage { READY, CHALLENGED, CONFIRMING, PENDING, UNCERTAIN, RECOVERY, ENROLLED, RESETTING, ABANDONED }
/** Non-secret native custody metadata. Never serialized to a web surface or log. */
internal class Custody(
    val stage: CustodyStage = CustodyStage.READY,
    val requestId: String = "",
    val expiresAt: Long = 0,
    val fallbackAllowed: Boolean = true,
    val payloadHash: String = "",
    val prior: List<String> = emptyList(),
) {
    fun next(stage: CustodyStage = this.stage, id: String = requestId, expiry: Long = expiresAt,
        fallback: Boolean = fallbackAllowed, hash: String = payloadHash, prior: List<String> = this.prior) =
        Custody(stage, id, expiry, fallback, hash, prior)
    override fun toString() = "Custody(<native-only>)"
}
internal class PendingEnrollment(val challenge: String, val code: String) {
    override fun toString() = "PendingEnrollment(<redacted>)"
}
internal class RecoveryHandle(val requestId: String, val uncertain: Boolean) {
    val installId get() = "auto-$requestId"
    override fun toString() = "RecoveryHandle(<native-only>)"
}

/** Two durable files: non-secret custody journal and encrypted payload, with hash-bound publication. */
internal class EncryptedCredentialStore(
    private val record: CredentialRecord,
    private val cipher: CredentialCipher,
    private val journal: CredentialRecord,
    private val presence: CredentialRecord = if (journal is DurableCredentialRecord) journal.presenceRecord() else FixtureJournals.forRecord(journal),
) : EnrolledCredentialStore {
    // Compatibility for old, same-process synthetic fixtures ONLY. Production supplies a durable journal.
    constructor(record: CredentialRecord, cipher: CredentialCipher) : this(record, cipher, FixtureJournals.forRecord(record))
    val gate = CredentialGate()
    private var poisoned = false

    fun custody(): Custody? = gate.locked { load() }
    private fun load(): Custody? {
        val marker = presence.read()
        require(marker == null || marker.contentEquals(PREPARING) || marker.contentEquals(ACTIVE))
        val bytes = journal.read()
        if (bytes == null) {
            check(record.read() == null && !cipher.exists()) // missing journal is NOT a fresh identity
            if (marker?.contentEquals(PREPARING) == true) return Custody(CustodyStage.RESETTING)
            check(marker == null) // even after reset/erasure, a managed install cannot become implicit fallback
            return null
        }
        require(marker != null)
        require(bytes.size in 36..4096)
        val body = bytes.copyOfRange(0, bytes.size - 32)
        require(MessageDigest.isEqual(digest(body), bytes.copyOfRange(bytes.size - 32, bytes.size)))
        val input = DataInputStream(ByteArrayInputStream(body))
        require(input.readInt() == 10702)
        val stage = CustodyStage.valueOf(input.readUTF())
        val id = input.readUTF(); require(id.isEmpty() || ID.matches(id))
        val expiry = input.readLong()
        val fallback = input.readBoolean()
        val hash = input.readUTF(); require(hash.isEmpty() || Regex("[a-f0-9]{64}").matches(hash))
        val size = input.readInt(); require(size in 0..16)
        val prior = List(size) { input.readUTF().also { require(ID.matches(it)) } }
        require(input.available() == 0)
        if (stage !in setOf(CustodyStage.READY, CustodyStage.RESETTING)) require(ID.matches(id))
        return Custody(stage, id, expiry, fallback, hash, prior)
    }
    private fun publish(row: Custody) {
        val marker = presence.read()
        require(marker == null || marker.contentEquals(PREPARING) || marker.contentEquals(ACTIVE))
        if (marker == null) presence.write(PREPARING)
        val out = ByteArrayOutputStream()
        DataOutputStream(out).apply {
            writeInt(10702); writeUTF(row.stage.name); writeUTF(row.requestId); writeLong(row.expiresAt)
            writeBoolean(row.fallbackAllowed); writeUTF(row.payloadHash); writeInt(row.prior.size)
            row.prior.forEach { writeUTF(it) }
        }
        val bytes = out.toByteArray()
        journal.write(bytes + digest(bytes))
        if (marker?.contentEquals(ACTIVE) != true) presence.write(ACTIVE)
    }
    private fun payload(row: Custody): ByteArray {
        val bytes = record.read() ?: error("Custody payload unavailable")
        require(bytes.size <= 4096 && hex(digest(bytes)) == row.payloadHash)
        return cipher.decrypt(bytes)
    }
    fun ready(): Boolean = gate.locked {
        !poisoned && (load()?.stage ?: CustodyStage.READY) == CustodyStage.READY && record.read() == null && !cipher.exists()
    }
    private fun readLocked(ignorePoison: Boolean = false): EnrolledCredential {
        if (poisoned && !ignorePoison) return EnrolledCredential.Unusable
        val row = load() ?: return EnrolledCredential.Absent
        if (row.stage == CustodyStage.RESETTING) return EnrolledCredential.Unusable
        if (row.stage == CustodyStage.READY) {
            check(record.read() == null && !cipher.exists())
            return if (row.fallbackAllowed) EnrolledCredential.Absent else EnrolledCredential.Unusable
        }
        val clear = payload(row)
        try {
            if (row.stage != CustodyStage.ENROLLED) {
                decodePending(clear)
                return if (row.fallbackAllowed) EnrolledCredential.Absent else EnrolledCredential.Unusable
            }
            val input = DataInputStream(ByteArrayInputStream(clear))
            require(input.readInt() == 1)
            val credential = DeviceCredential.orNull(input.readUTF(), input.readUTF())
            require(credential != null && credential.deviceId == "auto-${row.requestId}" && input.available() == 0)
            return EnrolledCredential.Available(credential)
        } finally { clear.fill(0) }
    }
    override fun read(): EnrolledCredential = gate.locked {
        try { readLocked() } catch (_: Exception) { EnrolledCredential.Unusable }
    }
    private fun <T> transition(block: () -> T): T = gate.change {
        try { block() } catch (conflict: CustodyConflict) { throw conflict }
        catch (_: Exception) { poisoned = true; throw IllegalStateException("Native custody unavailable") }
    }
    private fun expected(id: String, stages: Set<CustodyStage>): Custody {
        val row = load() ?: throw CustodyConflict()
        if (row.requestId != id || row.stage !in stages) throw CustodyConflict()
        return row
    }
    fun begin(id: String, expiry: Long, challenge: String) = transition {
        val old = load() ?: Custody()
        if (old.stage != CustodyStage.READY) throw CustodyConflict()
        check(!poisoned)
        val row = old.next(CustodyStage.CHALLENGED, id, expiry, hash = "")
        publish(row) // durable id BEFORE key creation, payload write or confirm
        savePendingLocked(row, challenge, "")
    }
    private fun savePendingLocked(row: Custody, challenge: String, code: String) {
        val out = ByteArrayOutputStream()
        DataOutputStream(out).apply { writeInt(2); writeUTF(challenge); writeUTF(code) }
        val clear = out.toByteArray()
        try {
            val bytes = cipher.encrypt(clear)
            record.write(bytes)
            publish(row.next(hash = hex(digest(bytes))))
        } finally { clear.fill(0) }
    }
    fun pending(expectedId: String? = null): PendingEnrollment = gate.locked {
        val row = load() ?: error("Native custody unavailable")
        if (expectedId != null && row.requestId != expectedId) throw CustodyConflict()
        val clear = payload(row)
        try { decodePending(clear) } finally { clear.fill(0) }
    }
    private fun decodePending(clear: ByteArray): PendingEnrollment {
        val input = DataInputStream(ByteArrayInputStream(clear))
        require(input.readInt() == 2)
        val challenge = input.readUTF(); val code = input.readUTF()
        require(input.available() == 0 && (code.isEmpty() || Regex("[0-9]{8}").matches(code)))
        return PendingEnrollment(challenge, code)
    }
    fun confirming(id: String) = transition { publish(expected(id, setOf(CustodyStage.CHALLENGED)).next(CustodyStage.CONFIRMING)) }
    fun confirmed(id: String, challenge: String, code: String) = transition {
        savePendingLocked(expected(id, setOf(CustodyStage.CONFIRMING)).next(CustodyStage.PENDING), challenge, code)
    }
    fun uncertain(id: String) = transition {
        val row = expected(id, setOf(CustodyStage.PENDING, CustodyStage.UNCERTAIN))
        pending(id)
        publish(row.next(CustodyStage.UNCERTAIN))
    }
    fun recovery(id: String) = transition {
        publish(expected(id, setOf(CustodyStage.CHALLENGED, CustodyStage.CONFIRMING, CustodyStage.PENDING,
            CustodyStage.UNCERTAIN, CustodyStage.RECOVERY, CustodyStage.ABANDONED)).next(CustodyStage.RECOVERY))
    }
    fun abandoned(id: String) = transition {
        publish(expected(id, setOf(CustodyStage.CHALLENGED, CustodyStage.CONFIRMING, CustodyStage.PENDING,
            CustodyStage.UNCERTAIN, CustodyStage.RECOVERY, CustodyStage.ABANDONED)).next(CustodyStage.ABANDONED))
    }
    fun handles(): List<RecoveryHandle> = gate.locked {
        val row = load() ?: return@locked emptyList()
        row.prior.map { RecoveryHandle(it, false) } +
            if (row.requestId.isEmpty()) emptyList() else listOf(RecoveryHandle(row.requestId,
                row.stage in setOf(CustodyStage.UNCERTAIN, CustodyStage.RECOVERY)))
    }

    /** Explicit recovery only. Unresolved issuance and known-valid credentials refuse reset. */
    fun reset(rotateProof: () -> Unit): Boolean = gate.change {
        try {
            val row = load() ?: Custody()
            if (row.stage in setOf(CustodyStage.UNCERTAIN, CustodyStage.RECOVERY)) return@change false
            if (try { readLocked(ignorePoison = true) is EnrolledCredential.Available }
                catch (e: NativeDurabilityUnavailable) { throw e }
                catch (_: Exception) { false }) return@change false
            val history = (row.prior + if (row.stage == CustodyStage.ENROLLED) listOf(row.requestId) else emptyList()).distinct()
            check(history.size <= 16)
            publish(row.next(CustodyStage.RESETTING, prior = history))
            record.delete(); cipher.delete(); check(!cipher.exists())
            rotateProof() // idempotent deletion; new proof key only on subsequent explicit start
            publish(Custody(fallbackAllowed = row.fallbackAllowed && row.stage != CustodyStage.ENROLLED, prior = history))
            poisoned = false
            true
        } catch (_: Exception) { poisoned = true; false }
    }
    /** Production completion is a compare-and-publish of the SAME durably recorded request. */
    fun installRedeemed(id: String, credential: DeviceCredential): Boolean =
        gate.locked {
            val row = try { load() } catch (_: Exception) { return@locked false }
            if (row?.requestId != id || row.stage != CustodyStage.UNCERTAIN || credential.deviceId != "auto-$id") return@locked false
            installLocked(credential, allowPristine = false)
        }
    /** Explicit synthetic store-test seam; production controller always uses installRedeemed. */
    override fun install(credential: DeviceCredential): Boolean = gate.locked { installLocked(credential, allowPristine = true) }
    private fun installLocked(credential: DeviceCredential, allowPristine: Boolean): Boolean = gate.change {
        try {
            var row = load() ?: Custody()
            if (read() is EnrolledCredential.Available) return@change false
            if (row.stage == CustodyStage.READY && allowPristine) {
                val id = credential.deviceId.removePrefix("auto-"); require(ID.matches(id))
                row = row.next(CustodyStage.UNCERTAIN, id)
                publish(row)
            }
            check(row.stage == CustodyStage.UNCERTAIN && credential.deviceId == "auto-${row.requestId}")
            val out = ByteArrayOutputStream()
            DataOutputStream(out).apply { writeInt(1); writeUTF(credential.deviceId); writeUTF(credential.secret) }
            val clear = out.toByteArray()
            try {
                val bytes = cipher.encrypt(clear)
                record.write(bytes)
                publish(row.next(CustodyStage.ENROLLED, fallback = false, hash = hex(digest(bytes))))
                poisoned = false
                check(readLocked() is EnrolledCredential.Available)
                true
            } finally { clear.fill(0) }
        } catch (_: Exception) { poisoned = true; false } // retain intent/id; never erase custody on failure
    }
    companion object {
        private val ID = Regex("[a-f0-9]{32}")
        private val PREPARING = "holocene-native-custody-v2:preparing".toByteArray(Charsets.US_ASCII)
        private val ACTIVE = "holocene-native-custody-v2:active".toByteArray(Charsets.US_ASCII)
        private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
        private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
    }
}

internal class CustodyConflict : Exception("Native custody changed")

/** Old reviewer/JVM fixture constructor compatibility only; NEVER used by AutoNativeAccess/Android. */
private object FixtureJournals {
    private val records = java.util.WeakHashMap<CredentialRecord, CredentialRecord>()
    @Synchronized fun forRecord(record: CredentialRecord): CredentialRecord {
        require(record !is DurableCredentialRecord) { "Durable storage requires an explicit durable custody journal" }
        return records.getOrPut(record) { object : CredentialRecord {
            private var bytes: ByteArray? = null
            override fun read() = bytes?.clone()
            override fun write(bytes: ByteArray) { this.bytes = bytes.clone() }
            override fun delete() { bytes = null }
        } }
    }
}
