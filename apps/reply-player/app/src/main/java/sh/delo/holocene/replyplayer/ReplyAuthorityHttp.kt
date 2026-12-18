package sh.delo.holocene.replyplayer

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

/** Trusted native Application opt-in; never exposed through an Intent or WebView. */
interface ReplyPlayerAuthorityProvider {
    fun replyPlayerAuthority(): ReplyPlayerAuthorityConfig?
}

/** URL is HTTPS and server-side bound to this exact route/enrollment. */
class ReplyPlayerAuthorityConfig(val endpoint: String, val route: String, val enrollment: String,
                                 val credentials: ReplyCredentialGate) {
    override fun toString() = "ReplyPlayerAuthorityConfig(<redacted>)"
}

internal class HttpReplyAuthority(config: ReplyPlayerAuthorityConfig, http: OkHttpClient) : ReplyAuthority {
    private val url = config.endpoint.toHttpUrl().also {
        require(it.isHttps && it.username.isEmpty() && it.password.isEmpty() && it.query == null && it.fragment == null)
        require(it.encodedPath == "/v1/withdrawal")
    }
    private val route = config.route.also { require(validId(it)) }
    private val enrollment = config.enrollment.also { require(validId(it)) }
    private val credentials = config.credentials.also { require(it.route == route && it.enrollment == enrollment) }
    private val client = http.newBuilder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(2, TimeUnit.SECONDS).build()
    private fun <T> request(body: ByteArray?, block: (ByteArray, AuthorityEpoch) -> T): T {
        if (body != null) require(body.size in 1..8192)
        val lease = credentials.admit { token ->
            val builder = Request.Builder().url(url).header("Authorization", "Bearer $token")
                .header("Cache-Control", "no-store")
            if (body == null) builder.get() else builder.post(body.toRequestBody("application/json".toMediaType()))
            client.newCall(builder.build())
        }
        return lease.use {
            val raw = lease.call.execute().use { response ->
                check(response.code == 200)
                val source = response.body ?: error("missing response")
                val limit = if (body == null) 1024 * 1024 else 8192
                require(source.contentLength() <= limit)
                val out = ByteArrayOutputStream()
                source.byteStream().use { input ->
                    val buffer = ByteArray(8192)
                    while (true) {
                        val n = input.read(buffer); if (n < 0) break
                        require(out.size() + n <= limit); out.write(buffer, 0, n)
                    }
                }
                out.toByteArray().also { require(it.isNotEmpty()) }
            }
            val epoch = object : AuthorityEpoch {
                override fun <R> use(block: () -> R): R = lease.sameEpoch(block)
            }
            // Holds the custody lock through decode and durable state mutation. A local
            // transition either wins first and rejects this response, or follows commit.
            lease.current { block(raw, epoch) }
        }
    }
    override fun snapshot(): ByteArray = snapshotUse { raw, _ -> raw }
    override fun receipt(body: ByteArray): ByteArray = receiptUse(body) { it }
    override fun <T> snapshotUse(block: (ByteArray, AuthorityEpoch) -> T): T = request(null) { raw, epoch ->
        decodeSnapshot(raw, route, enrollment); block(raw, epoch)
    }
    override fun <T> receiptUse(body: ByteArray, block: (ByteArray) -> T): T = request(body) { raw, _ -> block(raw) }
}

/** Service and source integration tests share this exact opt-in composition. */
internal object ReplyPlayerComposition {
    fun admission(config: ReplyPlayerAuthorityConfig?, store: AdmissionStore, http: OkHttpClient): ReplyAdmission {
        if (config == null) return ReplyAdmission("unprovisioned", "unprovisioned", null, store)
        return try {
            ReplyAdmission(config.route, config.enrollment, HttpReplyAuthority(config, http), store)
        } catch (_: Exception) {
            ReplyAdmission("unprovisioned", "unprovisioned", null, store)
        }
    }
}
