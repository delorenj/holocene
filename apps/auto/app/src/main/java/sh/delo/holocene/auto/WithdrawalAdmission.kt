package sh.delo.holocene.auto

import java.security.MessageDigest
import java.time.OffsetDateTime

/** The adapter is installed by native enrollment, never by the WebView. It must return the
 * authenticated complete snapshot for its independently established route and enrollment. */
interface WithdrawalAuthority {
    val routeId: String
    val enrollmentId: String
    val wireVersion: String get() = "earshot-withdrawal.v1"
    /** Process-local fetch evidence, never reconstructed from journal/page data. */
    fun readTimedSnapshot(): TimedWithdrawalSnapshot? = null
    /** V2 requires an independently configured installation, not page metadata. */
    val installationId: String? get() = null
    /** Nonblocking read of the latest authenticated complete snapshot; null means unavailable. */
    fun readSnapshot(): String?
}

data class AudioGeneration(val generationId: String, val key: String, val sha256: String,
                           val size: Long, val routeId: String, val enrollmentId: String, val revision: Long)

/** A process-local admission fence. This does not issue receipts or claim durable suppression. */
class WithdrawalAdmission(private val authority: WithdrawalAuthority? = null, private val wireVersion: String = authority?.wireVersion ?: "earshot-withdrawal.v1") {
    init { require(wireVersion == "earshot-withdrawal.v1" || wireVersion == "earshot-withdrawal.v2") }
    private data class Identity(val channel: String, val key: String, val generation: String)
    private data class Active(val id: Identity, val sha: String, val size: Long, val published: String, val expiresAt: Long?)
    private data class Request(val id: Identity, val request: String)
    private var revision = -1L
    private var scopeRoute: String? = null
    private var scopeEnrollment: String? = null
    private var raw = ""
    private var contentAtRevision: Map<String, Any>? = null
    private var lastIssued = -1L
    private var currentUntil = -1L
    private var valid = false
    private var active = emptyMap<String, Active>()
    private val known = mutableMapOf<String, Identity>()
    private val bindings = mutableMapOf<String, Active>()
    private val retired = mutableSetOf<String>()
    private val requests = mutableMapOf<String, Request>()
    private val revoked = mutableSetOf<String>()

    @Synchronized fun snapshot(candidate: String): Boolean {
        try {
            val a = authority ?: error("unconfigured")
            require(candidate.toByteArray(Charsets.UTF_8).size in 1..1024 * 1024)
            require(a.readSnapshot() == candidate)
            val fields = setOf("version", "route_id", "enrollment_id", "revision", "active", "withdrawals")
            val v2 = wireVersion == "earshot-withdrawal.v2"
            val obj = StrictJson.parse(candidate).obj(if (v2) fields + setOf("installation_id", "issued_at", "current_until") else fields)
            require(obj.str("version") == wireVersion)
            val route = a.routeId; val enrollment = a.enrollmentId
            require(obj.str("route_id") == route && obj.str("enrollment_id") == enrollment)
            require(id(route) && id(enrollment))
            if (v2) {
                val installation = a.installationId ?: error("installation unconfigured")
                require(id(installation) && obj.str("installation_id") == installation)
                val issued = obj.num("issued_at"); val until = obj.num("current_until")
                require(issued >= lastIssued && issued <= 9007199254735991L && until > issued && until - issued <= 5000)
                require(issued != lastIssued || until == currentUntil)
            }
            require(scopeRoute == null || (scopeRoute == route && scopeEnrollment == enrollment))
            val nextRevision = obj.num("revision")
            require(nextRevision in 0..9007199254740991L && nextRevision >= revision)
            val content = if (v2) obj - setOf("issued_at", "current_until") else obj
            if (nextRevision == revision) {
                require(if (v2) content == contentAtRevision else candidate == raw)
                if (v2) { lastIssued = obj.num("issued_at"); currentUntil = obj.num("current_until") }
                raw = candidate; valid = true; return true
            }
            val nextActive = mutableMapOf<String, Active>()
            val keys = mutableSetOf<Pair<String, String>>()
            val array = obj.array("active"); require(array.size <= 10000)
            for (entry in array) {
                val fields = setOf("channel", "key", "generation", "sha256", "size", "published_at")
                @Suppress("UNCHECKED_CAST") val values = entry as Map<String, Any>
                val summaryV2 = wireVersion == "earshot-withdrawal.v2" && values["channel"] == "summary"
                val o = entry.obj(if (summaryV2) fields + "expires_at" else fields)
                val ident = identity(o); val sha = o.str("sha256"); val size = o.num("size"); val published = o.str("published_at")
                require(Regex("[0-9a-f]{64}").matches(sha) && size <= 50L * 1024 * 1024)
                OffsetDateTime.parse(published)
                val expiry = if (summaryV2) o.num("expires_at").also { require(it in 1..9007199254740991L) } else null
                val value = Active(ident, sha, size, published, expiry)
                require(nextActive.put(ident.generation, value) == null && keys.add(ident.channel to ident.key))
            }
            val nextKnown = known.toMutableMap(); val nextBindings = bindings.toMutableMap()
            val nextRetired = retired.toMutableSet(); val nextRequests = requests.toMutableMap()
            nextRetired.addAll(active.keys - nextActive.keys)
            val withdrawals = obj.array("withdrawals"); require(withdrawals.size <= 10000)
            val seenRequests = mutableSetOf<String>()
            for (entry in withdrawals) {
                val o = entry.obj(setOf("request_id", "channel", "key", "generation")); val ident = identity(o)
                val request = o.str("request_id"); require(id(request) && seenRequests.add(request) && ident.generation !in nextActive)
                val value = Request(ident, request)
                require(nextRequests[request] == null || nextRequests[request] == value)
                require(nextKnown[ident.generation] == null || nextKnown[ident.generation] == ident)
                nextKnown[ident.generation] = ident; nextRetired.add(ident.generation); nextRequests[request] = value
            }
            for ((generation, value) in nextActive) {
                require(generation !in nextRetired)
                require(nextKnown[generation] == null || nextKnown[generation] == value.id)
                require(nextBindings[generation] == null || nextBindings[generation] == value)
                nextKnown[generation] = value.id; nextBindings[generation] = value
            }
            known.clear(); known.putAll(nextKnown); bindings.clear(); bindings.putAll(nextBindings)
            retired.clear(); retired.addAll(nextRetired); requests.clear(); requests.putAll(nextRequests)
            scopeRoute = route; scopeEnrollment = enrollment
            active = nextActive; revision = nextRevision; raw = candidate; contentAtRevision = content
            if (v2) { lastIssued = obj.num("issued_at"); currentUntil = obj.num("current_until") }
            valid = true
            return true
        } catch (_: Exception) { valid = false; return false }
    }

    @Synchronized fun revoke(ids: Collection<String>) { revoked.addAll(ids) }
    @Synchronized fun invalidate() { valid = false }
    @Synchronized fun isAvailable(): Boolean = valid &&
        (wireVersion != "earshot-withdrawal.v2" || remaining() > 0)

    private fun remaining(expiry: Long? = null): Long {
        val timed = authority?.readTimedSnapshot() ?: return 0
        if (timed.raw != raw) return 0
        return timed.timing.remaining(lastIssued, currentUntil, expiry)
    }

    @Synchronized internal fun leaseIdentity(): Pair<Long, Long>? =
        if (wireVersion == "earshot-withdrawal.v2" && revision >= 0) lastIssued to currentUntil else null

    /** What is left of the authenticated lease itself, whatever single clips expire sooner. Null when it never ends. */
    @Synchronized internal fun leaseMillis(): Long? =
        if (wireVersion != "earshot-withdrawal.v2" || !valid) null else remaining()

    /** Next one-shot wake-up: expired generations are excluded, but an expired lease returns zero. */
    @Synchronized internal fun nextCheckMillis(): Long? {
        if (wireVersion != "earshot-withdrawal.v2" || !valid) return null
        val lease = remaining()
        if (lease == 0L) return 0
        return active.values.mapNotNull { it.expiresAt?.let { expiry -> remaining(expiry).takeIf { n -> n > 0 } } }
            .fold(lease) { a, b -> minOf(a, b) }
    }

    /** Every audio admission rechecks native authority, not just the last page-delivered snapshot. */
    @Synchronized fun refresh(): Boolean {
        if (!valid) return false
        val latest = try { authority?.readSnapshot() } catch (_: Exception) { null }
        if (latest == null) { valid = false; return false }
        return snapshot(latest)
    }

    /** Only after refresh/snapshot on the serialized caller. This never reads the adapter. */
    @Synchronized fun permitsCurrent(generation: AudioGeneration?, bytes: ByteArray, channel: String? = null): Boolean {
        if (!isAvailable() || generation == null || generation.generationId in revoked) return false
        val a = authority ?: return false
        val current = active[generation.generationId] ?: return false
        val inferred = generation.key.substringBefore('/', "")
        val channels = if (wireVersion == "earshot-withdrawal.v2") setOf("replies", "progress", "summary") else setOf("replies", "progress")
        if (inferred == "summary" && (current.expiresAt == null || remaining(current.expiresAt) == 0L)) return false
        if (inferred !in channels || current.id.channel != inferred ||
            (channel != null && inferred != channel) ||
            a.routeId != scopeRoute || a.enrollmentId != scopeEnrollment ||
            scopeRoute != generation.routeId || scopeEnrollment != generation.enrollmentId ||
            generation.revision < 0 || generation.revision > revision || current.id.key != generation.key ||
            current.sha != generation.sha256 || current.size != generation.size || bytes.size.toLong() != generation.size) return false
        return sha(bytes) == generation.sha256
    }

    /** Authenticated generation-bound UTC deadline, milliseconds. Never accepts a page deadline. */
    @Synchronized internal fun expiryMillis(generation: AudioGeneration?): Long? =
        active[generation?.generationId]?.expiresAt?.takeIf { it <= Long.MAX_VALUE / 1000 }?.times(1000)

    @Synchronized fun allows(generation: AudioGeneration?, bytes: ByteArray, channel: String? = null): Boolean =
        refresh() && permitsCurrent(generation, bytes, channel)

    companion object {
        fun allows(): Boolean = false // legacy callers without trusted context
        fun metadata(raw: String?): AudioGeneration? = try {
            val o = StrictJson.parse(raw ?: return null).obj(setOf("generation_id", "key", "sha256", "size", "route_id", "enrollment_id", "revision"))
            AudioGeneration(o.str("generation_id"), o.str("key"), o.str("sha256"), o.num("size"), o.str("route_id"), o.str("enrollment_id"), o.num("revision"))
        } catch (_: Exception) { null }
        fun revokedIds(raw: String): List<String>? = try {
            val list = StrictJson.parse(raw) as List<*>; require(list.size <= 10000)
            list.map { (it as String).also { s -> require(id(s)) } }
        } catch (_: Exception) { null }
        private fun id(s: String) = Regex("[A-Za-z0-9_-]{1,128}").matches(s)
        private fun identity(o: Map<String, Any>): Identity {
            val channel = o.str("channel"); val key = o.str("key"); val generation = o.str("generation")
            require(Regex("[a-z0-9][a-z0-9_-]{0,31}").matches(channel) && id(generation))
            require(key.length <= 512 && key.startsWith("$channel/") && key.all { it.code in 33..126 } && key.split('/').all { it.isNotEmpty() && it != "." && it != ".." })
            return Identity(channel, key, generation)
        }
        private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
    }
}

private fun Any?.obj(fields: Set<String>): Map<String, Any> {
    @Suppress("UNCHECKED_CAST") val value = this as Map<String, Any>
    require(value.keys == fields); return value
}
private fun Map<String, Any>.str(key: String) = getValue(key) as String
private fun Map<String, Any>.num(key: String) = (getValue(key) as JsonNumber).value.toLong().also { require(it >= 0) }
private fun Map<String, Any>.array(key: String) = getValue(key) as List<*>
private data class JsonNumber(val value: String)

/** Small strict JSON reader: rejects duplicate members, non-integer numbers and trailing input. */
internal class StrictJson(private val s: String) {
    private var i = 0
    private fun ws() { while (i < s.length && s[i] in " \n\r\t") i++ }
    private fun take(c: Char): Boolean { ws(); if (i < s.length && s[i] == c) { i++; return true }; return false }
    private fun value(): Any { ws(); require(i < s.length); return when (s[i]) {
        '{' -> { i++; val m = linkedMapOf<String, Any>(); if (!take('}')) { do { val k = string(); require(take(':')); require(!m.containsKey(k)); m[k] = value() } while (take(',')); require(take('}')) }; m }
        '[' -> { i++; val a = mutableListOf<Any>(); if (!take(']')) { do { require(a.size < 10000); a.add(value()) } while (take(',')); require(take(']')) }; a }
        '"' -> string()
        in '0'..'9' -> { val start = i; while (i < s.length && s[i] in '0'..'9') i++; val n = s.substring(start, i); require(Regex("0|[1-9][0-9]{0,18}").matches(n)); JsonNumber(n) }
        else -> error("invalid JSON")
    } }
    private fun string(): String { require(take('"')); val b = StringBuilder(); while (i < s.length) { val c = s[i++]; if (c == '"') return b.toString(); require(c.code >= 32); if (c != '\\') b.append(c) else { require(i < s.length); when (val e = s[i++]) { '"', '\\', '/' -> b.append(e); 'b' -> b.append('\b'); 'f' -> b.append('\u000c'); 'n' -> b.append('\n'); 'r' -> b.append('\r'); 't' -> b.append('\t'); 'u' -> { require(i + 4 <= s.length); b.append(s.substring(i, i + 4).toInt(16).toChar()); i += 4 }; else -> error("escape") } } }; error("unterminated") }
    companion object { fun parse(s: String): Any { val p = StrictJson(s); val v = p.value(); p.ws(); require(p.i == s.length); return v } }
}
