package sh.delo.holocene.auto

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URI
import java.util.concurrent.TimeUnit

/** A fresh, native-only client: no browser cookies, interceptors, authenticators, Origin or bearer. */
internal class AutoEnrollmentTransport private constructor(
    private val origin: String,
    private val fixtureLoopback: Boolean,
    private val http: OkHttpClient,
) : EnrollmentTransport {
    companion object {
        fun production() = AutoEnrollmentTransport(AgentPadPolicy.URL, false, client())
        internal fun loopback(origin: String, timeoutMs: Long = 5000) =
            AutoEnrollmentTransport(origin, true, client(timeoutMs))
        private fun client(timeoutMs: Long = 5000) = OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .callTimeout(timeoutMs, TimeUnit.MILLISECONDS).connectTimeout(timeoutMs, TimeUnit.MILLISECONDS).build()
    }

    override fun post(action: String, fields: Map<String, String>): EnrollmentReply {
        require(action in setOf("begin", "confirm", "status", "redeem"))
        val root = URI(origin)
        require(root.rawUserInfo == null && root.rawQuery == null && root.rawFragment == null && root.rawPath in listOf("", "/"))
        require(if (fixtureLoopback) root.scheme == "http" && root.host == "127.0.0.1"
            else origin == AgentPadPolicy.URL)
        val path = "/api/auto-enrollment/$action"
        // Outgoing protocol fields are all base64url or lowercase hex. No arbitrary JSON is accepted.
        val expected = when (action) {
            "begin" -> setOf("public_key")
            "status" -> setOf("request_id")
            else -> setOf("request_id", "proof")
        }
        require(fields.keys == expected && fields.values.all { Regex("[A-Za-z0-9_-]{1,256}").matches(it) })
        val json = fields.entries.joinToString(",", "{", "}") { "\"${it.key}\":\"${it.value}\"" }
        try {
            val request = Request.Builder().url(root.resolve(path).toString())
                .header("Cache-Control", "no-store").post(json.toRequestBody("application/json".toMediaType())).build()
            http.newCall(request).execute().use { response ->
                // Do not parse, retain or surface server error bodies (including edge sign-in pages).
                if (response.code != 200) return EnrollmentReply(response.code, emptyMap())
                val body = response.body ?: throw EnrollmentNetworkFailure()
                if (body.contentLength() > 4096) throw EnrollmentNetworkFailure()
                val bytes = body.byteStream().use { stream ->
                    val out = java.io.ByteArrayOutputStream()
                    val chunk = ByteArray(1024)
                    while (out.size() <= 4096) {
                        val n = stream.read(chunk)
                        if (n < 0) break
                        out.write(chunk, 0, n)
                    }
                    out.toByteArray()
                }
                require(bytes.size <= 4096)
                val text = Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString()
                return EnrollmentReply(200, EnrollmentJson.decode(text))
            }
        } catch (_: java.io.IOException) { throw EnrollmentNetworkFailure() }
    }
}

/**
 * Narrow wire codec for this flat string/integer protocol, shared unchanged by Android and JVM.
 * Rejects duplicates, nested values, trailing input and malformed escapes; no android.jar JSON stub.
 */
internal object EnrollmentJson {
    fun decode(text: String): Map<String, String> = Decoder(text).decode()

    private class Decoder(private val text: String) {
        private var at = 0
        private fun whitespace() { while (at < text.length && text[at] in " \t\r\n") at++ }
        private fun take(ch: Char): Boolean {
            whitespace()
            if (at >= text.length || text[at] != ch) return false
            at++
            return true
        }
        fun decode(): Map<String, String> {
            require(text.length <= 4096 && take('{'))
            val result = LinkedHashMap<String, String>()
            if (!take('}')) {
                do {
                    whitespace()
                    val key = string()
                    require(take(':'))
                    whitespace()
                    val isString = at < text.length && text[at] == '"'
                    // Preserve the protocol's types rather than coercing numbers into ids/secrets.
                    require(isString == (key != "expires_at"))
                    val value = if (isString) string() else number()
                    require(!result.containsKey(key))
                    result[key] = value
                } while (take(','))
                require(take('}'))
            }
            whitespace()
            require(at == text.length)
            return result
        }
        private fun string(): String {
            require(at < text.length && text[at++] == '"')
            val out = StringBuilder()
            while (at < text.length) {
                val ch = text[at++]
                if (ch == '"') return out.toString()
                require(ch >= ' ')
                if (ch != '\\') { out.append(ch); continue }
                require(at < text.length)
                when (val escaped = text[at++]) {
                    '"', '\\', '/' -> out.append(escaped)
                    'b' -> out.append('\b')
                    'f' -> out.append('\u000c')
                    'n' -> out.append('\n')
                    'r' -> out.append('\r')
                    't' -> out.append('\t')
                    'u' -> {
                        require(at + 4 <= text.length)
                        val hex = text.substring(at, at + 4)
                        require(hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' })
                        out.append(hex.toInt(16).toChar()); at += 4
                    }
                    else -> throw IllegalArgumentException("Invalid enrollment JSON")
                }
            }
            throw IllegalArgumentException("Invalid enrollment JSON")
        }
        private fun number(): String {
            val start = at
            if (at < text.length && text[at] == '-') at++
            require(at < text.length && text[at] in '0'..'9')
            if (text[at++] != '0') while (at < text.length && text[at] in '0'..'9') at++
            return text.substring(start, at)
        }
    }
}
