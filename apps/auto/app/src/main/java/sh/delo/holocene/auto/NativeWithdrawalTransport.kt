package sh.delo.holocene.auto

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URI
import java.util.concurrent.TimeUnit

/** Injectable clocks for a single authenticated request and subsequent expiry checks. */
interface WithdrawalClock {
    fun wallMillis(): Long
    fun elapsedMillis(): Long
}

internal object SystemWithdrawalClock : WithdrawalClock {
    override fun wallMillis() = System.currentTimeMillis()
    override fun elapsedMillis() = android.os.SystemClock.elapsedRealtime()
}

/** Shared by all fetch envelopes of one source. Observations during playback also fence the
 * next request, so starting a new envelope cannot erase a clock rollback. Poison is process-local. */
internal class WithdrawalClockHistory(private val clock: WithdrawalClock) : WithdrawalClock {
    private var wall = -1L
    private var elapsed = -1L
    private var failed = false
    @Synchronized override fun wallMillis(): Long {
        val next = clock.wallMillis()
        if (next < 0 || next < wall) failed = true
        wall = maxOf(wall, next)
        return if (failed) -1 else next
    }
    @Synchronized override fun elapsedMillis(): Long {
        val next = clock.elapsedMillis()
        if (next < 0 || next < elapsed) failed = true
        elapsed = maxOf(elapsed, next)
        return if (failed) -1 else next
    }
}

/**
 * Request-local timing evidence. Never persist this object: elapsed time is boot-local and a
 * persisted response cannot prove when a new authenticated request started. The producer and
 * device wall clocks must be sufficiently synchronized for the absolute generation deadline.
 */
class WithdrawalTiming private constructor(
    private val clock: WithdrawalClock,
    val startWall: Long,
    val startElapsed: Long,
    private var lastWall: Long,
    private var lastElapsed: Long,
) {
    private var invalid = startWall < 0 || startElapsed < 0

    @Synchronized private fun sample(): Pair<Long, Long>? {
        if (invalid) return null
        val elapsed = clock.elapsedMillis()
        val wall = clock.wallMillis()
        if (elapsed < lastElapsed || wall < lastWall) { invalid = true; return null }
        lastElapsed = elapsed
        lastWall = wall
        return wall to elapsed
    }

    /** The last observed clock pair, used to reject rollback between authenticated fetches. */
    @Synchronized internal fun checkpoint(): Pair<Long, Long>? = sample()

    /** Exclusive remaining budget; request start is NEVER rebuilt from a cached response. */
    @Synchronized fun remaining(issuedAt: Long, currentUntil: Long, expiresAtSeconds: Long? = null): Long {
        if (issuedAt < 0 || currentUntil <= issuedAt || currentUntil - issuedAt > 5000 ||
            (expiresAtSeconds != null && (expiresAtSeconds <= 0 || expiresAtSeconds > Long.MAX_VALUE / 1000))) return 0
        val (wall, elapsed) = sample() ?: return 0
        val expiry = expiresAtSeconds?.times(1000) ?: Long.MAX_VALUE
        if ((issuedAt > wall && issuedAt - wall > 3000) || wall >= currentUntil || wall >= expiry) return 0
        // Server-relative budgets start conservatively at request start (before issue), so a
        // slightly slow device wall cannot extend either the lease OR the generation deadline.
        val budget = minOf(currentUntil - issuedAt, currentUntil - startWall, expiry - startWall, expiry - issuedAt)
        return minOf(budget - (elapsed - startElapsed), currentUntil - wall, expiry - wall).coerceAtLeast(0)
    }

    fun current(issuedAt: Long, currentUntil: Long, expiresAtSeconds: Long): Boolean =
        remaining(issuedAt, currentUntil, expiresAtSeconds) > 0

    companion object {
        fun start(clock: WithdrawalClock): WithdrawalTiming {
            val elapsed = clock.elapsedMillis()
            val wall = clock.wallMillis()
            return WithdrawalTiming(clock, wall, elapsed, wall, elapsed)
        }
    }
}

data class TimedWithdrawalSnapshot(val raw: String, val timing: WithdrawalTiming)

/** Exact producer receipt. Constructing one is not proof of native output quiescence. */
internal data class NativeWithdrawalReceipt(
    val routeId: String, val enrollmentId: String, val requestId: String,
    val channel: String, val key: String, val generation: String,
) {
    fun fields(): Map<String, String> = linkedMapOf("version" to "earshot-withdrawal.v1",
        "route_id" to routeId, "enrollment_id" to enrollmentId, "request_id" to requestId,
        "channel" to channel, "key" to key, "generation" to generation, "result" to "withdrawn")

    fun wire(): String = fields().entries.joinToString(",", "{", "}") { (key, value) ->
        fun quote(s: String) = "\"" + s.map { c -> when (c) {
            '\\' -> "\\\\"; '"' -> "\\\""; else -> if (c.code < 32) "\\u%04x".format(c.code) else c.toString()
        } }.joinToString("") + "\""
        quote(key) + ":" + quote(value)
    }
}

/**
 * Source-only transport: the caller supplies a native scope and the existing credential resolver.
 * Network calls must run off the speech/UI thread. This is deliberately NOT installed in
 * SpeechHost: transport success alone is not a durable observed-active/output-release proof.
 */
internal class NativeWithdrawalTransport private constructor(
    endpoint: String, val routeId: String, val enrollmentId: String,
    private val credentials: CredentialResolver, allowLoopback: Boolean,
) {
    private val url: String
    private val v2Url: String
    private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(5, TimeUnit.SECONDS).build()

    init {
        require(Regex("[A-Za-z0-9_-]{1,128}").matches(routeId))
        require(Regex("[A-Za-z0-9_-]{1,128}").matches(enrollmentId))
        val uri = URI(endpoint)
        require(uri.userInfo == null && uri.query == null && uri.fragment == null && uri.path == "/v1/withdrawal")
        require(uri.host != null && (uri.scheme == "https" ||
            (allowLoopback && uri.scheme == "http" && uri.host == "127.0.0.1")))
        url = uri.toASCIIString()
        v2Url = url.removeSuffix("/v1/withdrawal") + "/v2/withdrawal"
    }

    /** Complete producer response only; WithdrawalAdmission must validate scope and history. */
    fun snapshot(): String? = exchange(null, 1024 * 1024)
    /** Explicit V2 negotiation; failure is unavailable, never a V1 fallback. */
    fun snapshotV2(): String? = exchange(null, 1024 * 1024, v2Url)
    /** Start the envelope before credential admission and network I/O; never recreate it for a cached body. */
    internal fun timedSnapshotV2(clock: WithdrawalClock = SystemWithdrawalClock): TimedWithdrawalSnapshot? {
        val timing = WithdrawalTiming.start(clock)
        val raw = snapshotV2() ?: return null
        return TimedWithdrawalSnapshot(raw, timing)
    }

    /** The server must echo the exact semantically equal receipt after its durable commit. */
    fun receipt(receipt: NativeWithdrawalReceipt): Boolean {
        if (receipt.routeId != routeId || receipt.enrollmentId != enrollmentId) return false
        return try {
            val expected = receipt.fields()
            val response = exchange(receipt.wire(), 16384) ?: return false
            val echo = StrictJson.parse(response) as? Map<*, *> ?: return false
            echo.keys == expected.keys && expected.all { (key, value) -> echo[key] == value }
        } catch (_: Exception) { false }
    }

    private fun exchange(payload: String?, limit: Int, target: String = url): String? {
        var lease: CredentialCall? = null
        return try {
            val admitted = credentials.admit({ true }) { credential ->
                val builder = Request.Builder().url(target).header("Authorization", "Bearer ${credential.secret}")
                    .header("Cache-Control", "no-store")
                if (payload != null) builder.post(payload.toRequestBody("application/json".toMediaType()))
                http.newCall(builder.build())
            } ?: return null
            lease = admitted
            admitted.call.execute().use { response ->
                if (response.code != 200 || !admitted.current()) return null
                val body = response.body ?: return null
                if (body.contentLength() > limit) return null
                val buffer = java.io.ByteArrayOutputStream()
                body.byteStream().use { input ->
                    val chunk = ByteArray(8192)
                    while (true) {
                        val n = input.read(chunk)
                        if (n < 0) break
                        if (buffer.size() + n > limit) return null
                        buffer.write(chunk, 0, n)
                    }
                }
                if (!admitted.current()) return null
                val decoder = Charsets.UTF_8.newDecoder()
                decoder.decode(java.nio.ByteBuffer.wrap(buffer.toByteArray())).toString()
            }
        } catch (_: Exception) { null } finally { lease?.close() }
    }

    companion object {
        /** Explicit native configuration only; never derive scope or endpoint from the page. */
        fun configured(endpoint: String, routeId: String, enrollmentId: String, credentials: CredentialResolver) =
            NativeWithdrawalTransport(endpoint, routeId, enrollmentId, credentials, false)

        /** Loopback is for isolated source fixtures, not production. */
        fun fixture(endpoint: String, routeId: String, enrollmentId: String, credentials: CredentialResolver) =
            NativeWithdrawalTransport(endpoint, routeId, enrollmentId, credentials, true)
    }
}
