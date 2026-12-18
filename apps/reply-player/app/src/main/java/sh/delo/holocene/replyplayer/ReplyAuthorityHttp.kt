package sh.delo.holocene.replyplayer

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

/** Implemented only by a trusted native application composition, never an Intent or WebView.
 * The bearer must be a credential already authorized by the existing device registry.
 * Its owner must fence credential changes/revocation while calls are admitted.
 */
interface ReplyPlayerAuthorityProvider {
    fun replyPlayerAuthority(): ReplyPlayerAuthorityConfig?
}

/** The URL is an HTTPS endpoint bound server-side to exactly this route/enrollment. */
class ReplyPlayerAuthorityConfig(val endpoint: String, val route: String, val enrollment: String,
                                 val credential: () -> String?) {
    override fun toString() = "ReplyPlayerAuthorityConfig(<redacted>)"
}

internal class HttpReplyAuthority(config: ReplyPlayerAuthorityConfig, http: OkHttpClient) : ReplyAuthority {
    private val url = config.endpoint.toHttpUrl().also {
        require(it.isHttps && it.username.isEmpty() && it.password.isEmpty() && it.query == null && it.fragment == null)
        require(it.encodedPath == "/v1/withdrawal")
    }
    private val route = config.route.also { require(validId(it)) }
    private val enrollment = config.enrollment.also { require(validId(it)) }
    private val credential = config.credential
    private val client = http.newBuilder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(2, TimeUnit.SECONDS).build()
    private fun request(body: ByteArray?): ByteArray {
        val token = credential() ?: error("credential unavailable")
        require(Regex("[\\x21-\\x7e]{32,256}").matches(token) && !token.startsWith("op://"))
        val builder = Request.Builder().url(url).header("Authorization", "Bearer $token")
            .header("Cache-Control", "no-store")
        if (body == null) builder.get() else {
            require(body.size in 1..8192)
            builder.post(body.toRequestBody("application/json".toMediaType()))
        }
        return client.newCall(builder.build()).execute().use { response ->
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
    }
    override fun snapshot(): ByteArray = request(null).also { decodeSnapshot(it, route, enrollment) }
    override fun receipt(body: ByteArray): ByteArray = request(body)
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
