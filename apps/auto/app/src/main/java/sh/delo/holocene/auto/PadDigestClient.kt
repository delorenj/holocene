package sh.delo.holocene.auto

import org.json.JSONObject
import java.net.URL
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/**
 * Native-only transport. Production gets its endpoint and bearer from [production] (HOLOC-73): the one
 * Agent Pad origin plus this device's [DeviceCredential]; with no credential it is the inert null client.
 */
class PadDigestClient internal constructor(private val endpoint: String?, private val credentials: CredentialResolver) {
    private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).connectTimeout(5, TimeUnit.SECONDS).build()
    internal constructor(endpoint: String?, secret: String?) :
        this(endpoint, CredentialResolver { DeviceCredential.orNull(DeviceCredential.AUTO_DEVICE_ID, secret) })
    /** True when a read could leave the device: an endpoint and a secret of the minimum length are both present. */
    internal val configured: Boolean get() = !endpoint.isNullOrBlank() && credentials.resolve() != null
    internal val origin: String? get() = if (configured) endpoint else null

    companion object {
        /** The only production factory: the shared, dynamic application-context resolver. */
        internal fun production(context: android.content.Context) =
            PadDigestClient(AgentPadPolicy.URL, AutoNativeAccess.from(context).credentials)
        /** Explicit fixture factory, never an implicit build-only production credential selection. */
        internal fun fixture(credentials: DeviceCredentials, origin: String = AgentPadPolicy.URL): PadDigestClient {
            val credential = credentials[DeviceCredential.AUTO_DEVICE_ID] ?: return PadDigestClient(null, null)
            return PadDigestClient(origin, credential.secret)
        }
    }

    fun get(path: String): JSONObject? {
        val deadline = System.nanoTime() + budgetMs(path) * 1_000_000L
        return try {
            val result = read(path)?.let { JSONObject(String(it, Charsets.UTF_8)) }
            if (System.nanoTime() >= deadline) null else result
        } catch (_: Exception) { null }
    }

    private fun budgetMs(path: String): Long = if (path.substringBefore('?') == "/v1/pad-summary") 30000L else 5000L

    /** Byte transport is shared with the real loopback fixture; JSON decoding stays native. */
    internal fun read(path: String, current: () -> Boolean = { true }): ByteArray? {
        if (endpoint.isNullOrBlank()) return null
        val root = URL(endpoint)
        if (root.protocol != "https" && !(root.protocol == "http" && root.host == "127.0.0.1")) return null
        if (root.userInfo != null || root.query != null || root.ref != null) return null
        val url = URL(root, path)
        if (url.protocol != root.protocol || url.host != root.host || url.port != root.port || url.userInfo != null || url.ref != null ||
            url.path !in setOf("/v1/pad-digest", "/v1/pad-summary")) return null
        val budgetMs = budgetMs(path)
        var lease: CredentialCall? = null
        return try {
            val admitted = credentials.admit(current) { credential ->
                http.newBuilder().callTimeout(budgetMs, TimeUnit.MILLISECONDS).build().newCall(
                    Request.Builder().url(url.toString()).header("Authorization", "Bearer ${credential.secret}")
                        .header("Cache-Control", "no-store").build())
            } ?: return null
            lease = admitted
            admitted.call.execute().use { response ->
            if (!admitted.current() || response.code != 200) return null
            val body = response.body ?: return null
            if (body.contentLength() > 3_000_000) return null
            val bytes = body.byteStream().use { stream ->
                val out = java.io.ByteArrayOutputStream()
                val chunk = ByteArray(8192)
                while (out.size() <= 3_000_000) {
                    val n = stream.read(chunk)
                    if (n < 0) break
                    out.write(chunk, 0, n)
                }
                out.toByteArray()
            }
            if (bytes.size > 3_000_000 || !admitted.current()) return null
            bytes
            }
        } catch (_: Exception) { null } finally { lease?.close() }
    }
}
