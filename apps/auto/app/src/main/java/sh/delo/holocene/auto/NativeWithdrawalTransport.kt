package sh.delo.holocene.auto

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URI
import java.util.concurrent.TimeUnit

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
