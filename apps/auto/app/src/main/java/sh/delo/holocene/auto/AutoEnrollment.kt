package sh.delo.holocene.auto

import java.util.Base64

internal interface EnrollmentIdentity {
    /** Unpadded base64url DER SPKI P-256. Private key never leaves the implementation. */
    fun publicKey(): String
    fun sign(transcript: ByteArray): String
}

internal object EnrollmentProof {
    fun transcript(purpose: String, requestId: String, challenge: String): ByteArray {
        require(purpose == "create" || purpose == "redeem" || purpose == "status")
        require(Regex("[a-f0-9]{32}").matches(requestId))
        require(Regex("[A-Za-z0-9_-]{43}").matches(challenge))
        val decoded = Base64.getUrlDecoder().decode(challenge)
        require(decoded.size == 32 && Base64.getUrlEncoder().withoutPadding().encodeToString(decoded) == challenge)
        return "holocene-auto-enrollment-v1\n$purpose\n$requestId\n$challenge".toByteArray(Charsets.US_ASCII)
    }
}

/** Only safe fixed outcomes and the native speakable code; no server text, proofs or credentials. */
internal enum class EnrollmentPhase {
    IDLE, PENDING, COMPLETE, RETRY, DENIED, EXPIRED, UNAVAILABLE, INVALID_RESPONSE, STORAGE_UNUSABLE, RECOVERY_REQUIRED, RESET_REQUIRED, IDENTITY_UNUSABLE,
}

internal class EnrollmentView(val phase: EnrollmentPhase, val code: String? = null) {
    override fun toString() = "EnrollmentView(phase=$phase)"
}

internal fun interface EnrollmentTransport {
    fun post(action: String, fields: Map<String, String>): EnrollmentReply
}

internal class EnrollmentReply(val status: Int, val fields: Map<String, String>) {
    override fun toString() = "EnrollmentReply(status=$status, fields=<redacted>)"
}

/** Explicit synchronous worker-only seam. Construction restores local custody, never networks. */
internal class AutoEnrollmentController(
    private val identity: EnrollmentIdentity,
    private val transport: EnrollmentTransport,
    private val store: EnrolledCredentialStore,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val custody = store as? EncryptedCredentialStore
    @Volatile private var view = restored()
    fun state(): EnrollmentView = view
    private fun show(phase: EnrollmentPhase): EnrollmentView {
        val code = if (phase in setOf(EnrollmentPhase.PENDING, EnrollmentPhase.RETRY))
            try { custody?.pending()?.code?.takeIf { it.isNotEmpty() } } catch (_: Exception) { null } else null
        return EnrollmentView(phase, code).also { view = it }
    }
    private fun restored(): EnrollmentView = try {
        val row = custody?.custody()
        val phase = when (row?.stage) {
            null, CustodyStage.READY -> EnrollmentPhase.IDLE
            CustodyStage.ENROLLED -> if (store.read() is EnrolledCredential.Available) EnrollmentPhase.COMPLETE else EnrollmentPhase.STORAGE_UNUSABLE
            CustodyStage.PENDING -> EnrollmentPhase.PENDING
            CustodyStage.UNCERTAIN, CustodyStage.RECOVERY -> EnrollmentPhase.RECOVERY_REQUIRED
            else -> EnrollmentPhase.RESET_REQUIRED
        }
        val code = if (phase == EnrollmentPhase.PENDING) custody?.pending()?.code else null
        EnrollmentView(phase, code)
    } catch (_: Exception) { EnrollmentView(EnrollmentPhase.STORAGE_UNUSABLE) }

    /** Native-only recovery handles, never a web response, log field or bearer. null means damaged custody. */
    fun recoveryHandles(): List<RecoveryHandle>? = try { custody?.handles() } catch (_: Exception) { null }

    @Synchronized fun start(): EnrollmentView {
        val durable = custody ?: return show(EnrollmentPhase.STORAGE_UNUSABLE)
        val row = try { durable.custody() } catch (_: Exception) { return show(EnrollmentPhase.STORAGE_UNUSABLE) }
        if (row != null && row.stage != CustodyStage.READY) return restored().also { view = it }
        if (try { !durable.ready() } catch (_: Exception) { true }) return show(EnrollmentPhase.STORAGE_UNUSABLE)
        return try {
            val publicKey = identity.publicKey()
            identity.sign("holocene-auto-enrollment-v1\npreflight".toByteArray(Charsets.US_ASCII))
            val begin = transport.post("begin", mapOf("public_key" to publicKey))
            if (begin.status != 200) return failed(begin.status)
            val id = begin.fields.getValue("request_id")
            val challenge = begin.fields.getValue("challenge")
            val expiry = begin.fields.getValue("expires_at").toLong()
            require(expiry > 0 && expiry - clock() in -MAX_SKEW_MS..(600_000L + MAX_SKEW_MS))
            val transcript = EnrollmentProof.transcript("create", id, challenge)
            durable.begin(id, expiry, challenge)
            val proof = identity.sign(transcript)
            durable.confirming(id) // lost/malformed confirm cannot recover its rotated challenge through status
            val confirmed = transport.post("confirm", mapOf("request_id" to id, "proof" to proof))
            if (confirmed.status != 200) return failed(confirmed.status)
            require(confirmed.fields["status"] == "pending" && confirmed.fields["expires_at"]?.toLong() == expiry)
            val next = confirmed.fields.getValue("challenge")
            EnrollmentProof.transcript("redeem", id, next)
            val code = confirmed.fields.getValue("code"); require(Regex("[0-9]{8}").matches(code))
            durable.confirmed(id, next, code)
            show(EnrollmentPhase.PENDING)
        } catch (e: EnrollmentIdentityUnavailable) {
            show(if (e.permanent) EnrollmentPhase.IDENTITY_UNUSABLE else EnrollmentPhase.RETRY)
        } catch (_: EnrollmentNetworkFailure) { show(EnrollmentPhase.RETRY) }
        catch (_: Exception) { show(EnrollmentPhase.INVALID_RESPONSE) }
    }

    /** Status is authoritative, including beyond device expiry and after process death. */
    @Synchronized fun check(): EnrollmentView {
        val durable = custody ?: return show(EnrollmentPhase.STORAGE_UNUSABLE)
        val row = try { durable.custody() } catch (_: Exception) { return show(EnrollmentPhase.STORAGE_UNUSABLE) }
            ?: return view
        if (row.stage in setOf(CustodyStage.READY, CustodyStage.RESETTING, CustodyStage.ENROLLED)) return restored().also { view = it }
        val uncertain = row.stage in setOf(CustodyStage.UNCERTAIN, CustodyStage.RECOVERY)
        return try {
            val challenge = durable.pending(row.requestId).challenge
            val proof = identity.sign(EnrollmentProof.transcript("status", row.requestId, challenge))
            val status = transport.post("status", mapOf("request_id" to row.requestId, "proof" to proof))
            if (status.status != 200) return if (uncertain) show(EnrollmentPhase.RECOVERY_REQUIRED) else failed(status.status)
            require(status.fields["expires_at"]?.toLong() == row.expiresAt)
            when (status.fields["status"]) {
                "approved" -> if (row.stage in setOf(CustodyStage.PENDING, CustodyStage.UNCERTAIN)) redeem(row)
                    else show(if (uncertain) EnrollmentPhase.RECOVERY_REQUIRED else EnrollmentPhase.RESET_REQUIRED)
                "pending", "challenged" -> show(if (uncertain) EnrollmentPhase.RECOVERY_REQUIRED
                    else if (row.stage == CustodyStage.PENDING) EnrollmentPhase.PENDING else EnrollmentPhase.RESET_REQUIRED)
                "expired", "denied" -> {
                    // Expiry is not authoritative recovery and cannot erase uncertainty.
                    if (uncertain) show(EnrollmentPhase.RECOVERY_REQUIRED) else {
                        durable.abandoned(row.requestId)
                        show(if (status.fields["status"] == "expired") EnrollmentPhase.EXPIRED else EnrollmentPhase.DENIED)
                    }
                }
                "recovered" -> { durable.abandoned(row.requestId); show(EnrollmentPhase.RESET_REQUIRED) }
                "issuing", "failed", "redeemed", "recovering" -> { durable.recovery(row.requestId); show(EnrollmentPhase.RECOVERY_REQUIRED) }
                else -> show(if (uncertain) EnrollmentPhase.RECOVERY_REQUIRED else EnrollmentPhase.INVALID_RESPONSE)
            }
        } catch (e: EnrollmentIdentityUnavailable) {
            show(if (uncertain) EnrollmentPhase.RECOVERY_REQUIRED else if (e.permanent) EnrollmentPhase.IDENTITY_UNUSABLE else EnrollmentPhase.RETRY)
        } catch (_: Exception) { show(if (uncertain) EnrollmentPhase.RECOVERY_REQUIRED else EnrollmentPhase.RETRY) }
    }

    private fun redeem(row: Custody): EnrollmentView {
        val durable = custody!!
        val proof = try { identity.sign(EnrollmentProof.transcript("redeem", row.requestId, durable.pending(row.requestId).challenge)) }
            catch (_: Exception) { return show(if (row.stage == CustodyStage.UNCERTAIN) EnrollmentPhase.RECOVERY_REQUIRED else EnrollmentPhase.IDENTITY_UNUSABLE) }
        try { durable.uncertain(row.requestId) } catch (_: Exception) { return show(EnrollmentPhase.STORAGE_UNUSABLE) }
        // EVERY failure after this point is uncertain, including parser/UTF-8/truncated/malformed HTTP 200.
        return try {
            val reply = transport.post("redeem", mapOf("request_id" to row.requestId, "proof" to proof))
            if (reply.status != 200) return show(EnrollmentPhase.RETRY)
            require(reply.fields["status"] == "redeemed" && reply.fields["install_id"] == "auto-${row.requestId}")
            val credential = DeviceCredential.orNull(reply.fields["install_id"], reply.fields["credential"])
                ?: return show(EnrollmentPhase.RETRY)
            if (!durable.installRedeemed(row.requestId, credential)) show(EnrollmentPhase.RECOVERY_REQUIRED) else show(EnrollmentPhase.COMPLETE)
        } catch (_: Exception) { show(EnrollmentPhase.RETRY) }
    }

    /** Deliberate local reset only. Never deletes a usable credential or unresolved redemption identity. */
    @Synchronized fun resetDamagedIdentity(): EnrollmentView {
        val durable = custody ?: return show(EnrollmentPhase.STORAGE_UNUSABLE)
        val row = try { durable.custody() } catch (_: Exception) { return show(EnrollmentPhase.STORAGE_UNUSABLE) }
        if (row?.stage in setOf(CustodyStage.UNCERTAIN, CustodyStage.RECOVERY)) return show(EnrollmentPhase.RECOVERY_REQUIRED)
        if (store.read() is EnrolledCredential.Available) return show(EnrollmentPhase.COMPLETE)
        val resettable = identity as? ResettableEnrollmentIdentity ?: return show(EnrollmentPhase.IDENTITY_UNUSABLE)
        return show(if (durable.reset(resettable::reset)) EnrollmentPhase.IDLE else EnrollmentPhase.RESET_REQUIRED)
    }
    private fun failed(status: Int): EnrollmentView = show(when (status) {
        401, 403 -> EnrollmentPhase.DENIED
        429, 503 -> EnrollmentPhase.RETRY
        404 -> EnrollmentPhase.UNAVAILABLE
        else -> EnrollmentPhase.INVALID_RESPONSE
    })
    companion object { const val MAX_SKEW_MS = 300_000L }
}

internal interface ResettableEnrollmentIdentity : EnrollmentIdentity { fun reset() }
internal class EnrollmentIdentityUnavailable(val permanent: Boolean) : Exception("Native signing identity unavailable")
internal class EnrollmentNetworkFailure : Exception("Enrollment transport unavailable")
