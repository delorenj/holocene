package sh.delo.holocene.auto

import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import java.util.concurrent.TimeUnit

/** Device bearer stays native. No redirects, query strings, arbitrary URLs or action endpoints. */
class SessionFocusClient internal constructor(private val endpoint: String?, private val credentials: CredentialResolver,
    private val fixtureLoopback: Boolean = false) {
    internal constructor(endpoint: String?, credential: DeviceCredential?, fixtureLoopback: Boolean = false) :
        this(endpoint, CredentialResolver { credential }, fixtureLoopback)
    companion object {
        internal fun production(context: android.content.Context) =
            SessionFocusClient(AgentPadPolicy.URL, AutoNativeAccess.from(context).credentials)
        private val ITEM = Regex("/api/session-focus/sessions/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
        fun allowed(method: String, path: String): Boolean = when {
            path == "/api/session-focus/projects" -> method == "GET"
            path == "/api/session-focus/sessions" -> method in setOf("GET", "POST")
            ITEM.matches(path) -> method in setOf("GET", "PATCH", "PUT", "DELETE")
            path == "/api/auto-reply/memos" -> method == "POST"
            path == "/api/wingman/panes" -> method == "GET"
            path in setOf("/api/wingman/summary", "/api/wingman/crank/transcribe", "/api/wingman/crank/send") -> method == "POST"
            else -> false
        }
    }
    private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .callTimeout(12, TimeUnit.SECONDS).connectTimeout(5, TimeUnit.SECONDS).build()
    /** Wingman summary (transcript + router + vox), transcription and the verified pane send take longer than CRUD. */
    private val slow = http.newBuilder().callTimeout(90, TimeUnit.SECONDS).readTimeout(90, TimeUnit.SECONDS).build()
    private val active = mutableSetOf<Call>()
    fun cancel() { synchronized(active) { active.forEach { it.cancel() }; active.clear() } }
    // Every monitor lives in these tiny helpers, never in request(): Kotlin copies finally blocks and inlined `use`
    // to each return, and a monitor anywhere in that control flow compiles (release D8) to code ART's verifier
    // rejects ("expected to be within a catch-all ... monitor is held"). That crashed 0.2.12 and 0.2.13 on launch.
    private fun admit(call: Call, current: () -> Boolean): Boolean =
        synchronized(active) { if (current()) { active.add(call); true } else false }
    private fun release(call: Call) { synchronized(active) { active.remove(call) } }
    fun request(method: String, path: String, body: String?, etag: String?, current: () -> Boolean = { true }): FocusAnswer? {
        val bodyLimit = if (path == "/api/wingman/crank/transcribe") 1_572_864 else 65_536
        val responseLimit = if (path == "/api/wingman/summary") 4_194_304 else 1_048_576
        if (!allowed(method, path) || (body?.toByteArray()?.size ?: 0) > bodyLimit) return null
        if (method in setOf("PATCH", "PUT", "DELETE") && (etag == null || !Regex("\"[1-9][0-9]*\"").matches(etag))) return null
        val root = try { java.net.URI(endpoint ?: return null) } catch (_: Exception) { return null }
        if ((root.scheme != "https" && !(fixtureLoopback && root.scheme == "http" && root.host == "127.0.0.1")) ||
            root.rawUserInfo != null || root.rawQuery != null || root.rawFragment != null) return null
        val url = root.resolve(path).toString()
        val payload = if (method in setOf("POST", "PUT", "PATCH")) (body ?: "{}").toRequestBody("application/json".toMediaType()) else null
        return try {
            val lease = credentials.admit(current) { credential ->
                val builder = Request.Builder().url(url).header("Authorization", "Bearer ${credential.secret}")
                    .header("Cache-Control", "no-store").method(method, payload)
                if (etag != null) builder.header("If-Match", etag)
                (if (path.startsWith("/api/wingman/") && method == "POST") slow else http).newCall(builder.build())
            } ?: return null
            val call = lease.call
            if (!admit(call, current)) { call.cancel(); lease.close(); return null }
            try { call.execute().use { response ->
                if (!lease.current() || !current()) return null
                if (response.code in 300..399) return null
                val stream = response.body ?: return null
                if (stream.contentLength() > responseLimit) return null
                val bytes = stream.byteStream().use { input ->
                    val out = java.io.ByteArrayOutputStream()
                    val chunk = ByteArray(8192)
                    while (out.size() <= responseLimit) {
                        val n = input.read(chunk)
                        if (n < 0) break
                        out.write(chunk, 0, n)
                    }
                    out.toByteArray()
                }
                if (bytes.size > responseLimit || !lease.current() || !current()) return null
                FocusAnswer(response.code, String(bytes, Charsets.UTF_8), response.header("ETag"))
            } } finally { release(call); lease.close() }
        } catch (_: Exception) { null }
    }
}

data class FocusAnswer(val status: Int, val body: String, val etag: String?)

/** Both admission AND worker execution/completion recheck the same trusted page generation. */
class SessionFocusBridge(private val fetch: (String, String, String?, String?, () -> Boolean) -> FocusAnswer?,
    private val cancel: () -> Unit, private val trusted: (String) -> Boolean,
    private val worker: (() -> Unit) -> Unit, private val ui: (() -> Unit) -> Unit,
    private val show: (String, FocusAnswer?) -> Unit) {
    @Volatile private var generation = 0L
    fun interrupt() { generation++; cancel() }
    fun request(id: String, method: String, path: String, body: String?, etag: String?, nonce: String) {
        if (!trusted(nonce) || !Regex("[a-zA-Z0-9-]{1,80}").matches(id) || !SessionFocusClient.allowed(method, path)) return
        val mine = generation
        worker {
            if (mine != generation) return@worker
            val answer = fetch(method, path, body, etag) { mine == generation }
            ui { if (mine == generation && trusted(nonce)) show(id, answer) }
        }
    }
}
