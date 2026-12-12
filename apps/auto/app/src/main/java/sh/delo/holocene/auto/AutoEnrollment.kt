package sh.delo.holocene.auto

import java.util.Base64

internal interface EnrollmentIdentity {
    /** Unpadded base64url DER SPKI P-256. Private key never leaves the implementation. */
    fun publicKey(): String
    fun sign(transcript: ByteArray): String
}

internal object EnrollmentProof {
    fun transcript(purpose: String, requestId: String, challenge: String): ByteArray {
        require(purpose == "create" || purpose == "redeem")
        require(Regex("[a-f0-9]{32}").matches(requestId))
        require(Regex("[A-Za-z0-9_-]{43}").matches(challenge))
        val decoded = Base64.getUrlDecoder().decode(challenge)
        require(decoded.size == 32 && Base64.getUrlEncoder().withoutPadding().encodeToString(decoded) == challenge)
        return "holocene-auto-enrollment-v1\n$purpose\n$requestId\n$challenge".toByteArray(Charsets.US_ASCII)
    }
}

/** Only safe fixed outcomes and the native speakable code; no server text, proofs or credentials. */
internal enum class EnrollmentPhase {
    IDLE, PENDING, COMPLETE, RETRY, DENIED, EXPIRED, UNAVAILABLE, INVALID_RESPONSE, STORAGE_UNUSABLE, RECOVERY_REQUIRED,
}

internal class EnrollmentView(val phase: EnrollmentPhase, val code: String? = null) {
    override fun toString() = "EnrollmentView(phase=$phase)"
}

internal interface EnrollmentTransport {
    fun post(action: String, fields: Map<String, String>): EnrollmentReply
}

internal class EnrollmentReply(val status: Int, val fields: Map<String, String>) {
    override fun toString() = "EnrollmentReply(status=$status, fields=<redacted>)"
}

/**
 * Explicit, synchronous native controller seam. Call start/check on a worker, never on startup/resume.
 * No PadMode gate and no JS bridge. Operator approval is OUTSIDE this API; native has no operator token.
 * Pending requests are memory-only: a process restart requires an explicit new start, not auto-network.
 */
internal class AutoEnrollmentController(
    private val identity: EnrollmentIdentity,
    private val transport: EnrollmentTransport,
    private val store: EnrolledCredentialStore,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private var requestId: String? = null
    private var challenge: String? = null
    private var expiresAt = 0L
    private var code: String? = null
    @Volatile private var view = EnrollmentView(EnrollmentPhase.IDLE)

    /** Safe to read from UI while an explicit worker operation is in flight. */
    fun state(): EnrollmentView = view
    private fun show(phase: EnrollmentPhase): EnrollmentView {
        view = EnrollmentView(phase, if (phase == EnrollmentPhase.PENDING || phase == EnrollmentPhase.RETRY) code else null)
        return view
    }

    @Synchronized fun start(): EnrollmentView {
        // Never overwrite a credential (or silently erase evidence of an invalidated one).
        when (store.read()) {
            is EnrolledCredential.Available -> return show(EnrollmentPhase.COMPLETE)
            EnrolledCredential.Unusable -> return show(EnrollmentPhase.STORAGE_UNUSABLE)
            EnrolledCredential.Absent -> Unit
        }
        if (requestId != null && view.phase in setOf(EnrollmentPhase.PENDING, EnrollmentPhase.RETRY)) return view
        requestId = null; challenge = null; code = null
        return try {
            val begin = transport.post("begin", mapOf("public_key" to identity.publicKey()))
            if (begin.status != 200) return failed(begin.status)
            val id = begin.fields.getValue("request_id")
            val first = begin.fields.getValue("challenge")
            val expiry = expiry(begin)
            val proof = identity.sign(EnrollmentProof.transcript("create", id, first))
            val confirmed = transport.post("confirm", mapOf("request_id" to id, "proof" to proof))
            // Confirm is one-shot. A lost response cannot recover its new challenge: explicitly start anew.
            if (confirmed.status != 200) return failed(confirmed.status)
            require(confirmed.fields["status"] == "pending")
            val next = confirmed.fields.getValue("challenge")
            EnrollmentProof.transcript("redeem", id, next)
            val speakable = confirmed.fields.getValue("code")
            require(Regex("[0-9]{8}").matches(speakable))
            require(expiry(confirmed) == expiry)
            requestId = id; challenge = next; expiresAt = expiry; code = speakable
            show(EnrollmentPhase.PENDING)
        } catch (_: EnrollmentNetworkFailure) { show(EnrollmentPhase.RETRY) }
        catch (_: Exception) { show(EnrollmentPhase.INVALID_RESPONSE) }
    }

    /** One deliberate status read, and (only if approved) one proof-bound redemption; no polling loop. */
    @Synchronized fun check(): EnrollmentView {
        val id = requestId ?: return view
        if (view.phase !in setOf(EnrollmentPhase.PENDING, EnrollmentPhase.RETRY)) return view
        if (clock() >= expiresAt) return show(EnrollmentPhase.EXPIRED)
        return try {
            val status = transport.post("status", mapOf("request_id" to id))
            if (status.status != 200) return failed(status.status)
            require(expiry(status) == expiresAt)
            when (status.fields["status"]) {
                "pending" -> show(EnrollmentPhase.PENDING)
                "approved" -> redeem(id)
                "expired" -> show(EnrollmentPhase.EXPIRED)
                "denied" -> show(EnrollmentPhase.DENIED)
                "issuing", "failed", "redeemed", "recovering", "recovered" -> show(EnrollmentPhase.RECOVERY_REQUIRED)
                else -> show(EnrollmentPhase.INVALID_RESPONSE)
            }
        } catch (_: EnrollmentNetworkFailure) { show(EnrollmentPhase.RETRY) }
        catch (_: Exception) { show(EnrollmentPhase.INVALID_RESPONSE) }
    }

    private fun redeem(id: String): EnrollmentView {
        val proof = identity.sign(EnrollmentProof.transcript("redeem", id, challenge!!))
        // Any ambiguous redemption must re-read status. Never blindly retry a possibly issued credential.
        val reply = transport.post("redeem", mapOf("request_id" to id, "proof" to proof))
        if (reply.status != 200) return failed(reply.status)
        require(reply.fields["status"] == "redeemed" && reply.fields["install_id"] == "auto-$id")
        val credential = DeviceCredential.orNull(reply.fields["install_id"], reply.fields["credential"])
            ?: return show(EnrollmentPhase.INVALID_RESPONSE)
        if (!store.install(credential)) return show(EnrollmentPhase.RECOVERY_REQUIRED)
        challenge = null; requestId = null; code = null
        return show(EnrollmentPhase.COMPLETE)
    }

    private fun expiry(reply: EnrollmentReply): Long = reply.fields.getValue("expires_at").toLong().also {
        require(it > 0) // expiry of terminal status may already be past
        if (requestId == null) require(it > clock() && it - clock() <= 600_000)
    }

    private fun failed(status: Int): EnrollmentView = show(when (status) {
        401, 403 -> EnrollmentPhase.DENIED
        429, 503 -> EnrollmentPhase.RETRY
        404 -> EnrollmentPhase.UNAVAILABLE
        else -> EnrollmentPhase.INVALID_RESPONSE
    })
}

/** Constant only; never attach a cause, server response, URL, proof or credential. */
internal class EnrollmentNetworkFailure : Exception("Enrollment transport unavailable")
