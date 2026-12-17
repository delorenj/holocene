package sh.delo.holocene.replyplayer

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.time.Instant

internal data class Generation(val channel: String, val key: String, val generation: String,
                               val sha256: String, val size: Long, val publishedAt: String) {
    val publishedMillis: Long get() = instantMillis(publishedAt)
}
internal data class Withdrawal(val requestId: String, val channel: String, val key: String, val generation: String)
internal data class Snapshot(val revision: Long, val active: Map<String, Generation>, val withdrawals: List<Withdrawal>)
internal const val WIRE_VERSION = "earshot-withdrawal.v1"
internal fun validId(s: String) = Regex("[A-Za-z0-9_-]{1,128}").matches(s)
internal fun instantMillis(s: String): Long {
    require(Regex("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(?:\\.\\d{1,9})?Z").matches(s))
    // java.time accepts leap seconds by normalizing them; the wire does not.
    require(s.substring(0, 4).toInt() > 0 && s.substring(11, 13).toInt() < 24 &&
        s.substring(14, 16).toInt() < 60 && s.substring(17, 19).toInt() < 60)
    return Instant.parse(s).toEpochMilli()
}
internal fun identity(channel: String, key: String, generation: String) {
    require(Regex("[a-z0-9][a-z0-9_-]{0,31}").matches(channel) && validId(generation))
    require(key.length <= 512 && key.startsWith("$channel/") && key.all { it.code in 33..126 } &&
        key.split('/').all { it.isNotEmpty() && it != "." && it != ".." })
}
internal fun decodeSnapshot(raw: ByteArray, route: String, enrollment: String): Snapshot {
    require(validId(route) && validId(enrollment) && raw.size in 1..1024 * 1024)
    val text = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(raw)).toString()
    val o = StrictWire.parse(text).obj(setOf("version", "route_id", "enrollment_id", "revision", "active", "withdrawals"))
    require(o.str("version") == WIRE_VERSION && o.str("route_id") == route && o.str("enrollment_id") == enrollment)
    val active = linkedMapOf<String, Generation>(); val keys = mutableSetOf<Pair<String, String>>()
    for (entry in o.array("active")) {
        val a = entry.obj(setOf("channel", "key", "generation", "sha256", "size", "published_at"))
        val g = Generation(a.str("channel"), a.str("key"), a.str("generation"), a.str("sha256"), a.num("size"), a.str("published_at"))
        identity(g.channel, g.key, g.generation)
        require(Regex("[a-f0-9]{64}").matches(g.sha256) && g.size <= 50L * 1024 * 1024)
        g.publishedMillis
        require(active.put(g.generation, g) == null && keys.add(g.channel to g.key))
    }
    val requests = mutableSetOf<String>(); val identities = mutableMapOf<String, Pair<String, String>>()
    val withdrawals = o.array("withdrawals").map { entry ->
        val w = entry.obj(setOf("request_id", "channel", "key", "generation"))
        val value = Withdrawal(w.str("request_id"), w.str("channel"), w.str("key"), w.str("generation"))
        identity(value.channel, value.key, value.generation)
        require(validId(value.requestId) && requests.add(value.requestId) && value.generation !in active)
        require(identities.put(value.generation, value.channel to value.key).let { it == null || it == (value.channel to value.key) })
        value
    }
    return Snapshot(o.num("revision"), active, withdrawals)
}
internal fun receipt(w: Withdrawal, route: String, enrollment: String): ByteArray =
    ("{\"version\":\"$WIRE_VERSION\",\"route_id\":${quote(route)},\"enrollment_id\":${quote(enrollment)}," +
        "\"request_id\":${quote(w.requestId)},\"channel\":${quote(w.channel)},\"key\":${quote(w.key)}," +
        "\"generation\":${quote(w.generation)},\"result\":\"withdrawn\"}").toByteArray()
internal fun receiptMatches(raw: ByteArray, w: Withdrawal, route: String, enrollment: String): Boolean = try {
    require(raw.size in 1..8192)
    val text = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(raw)).toString()
    val o = StrictWire.parse(text).obj(setOf("version", "route_id", "enrollment_id", "request_id", "channel", "key", "generation", "result"))
    o.str("version") == WIRE_VERSION && o.str("route_id") == route && o.str("enrollment_id") == enrollment &&
        o.str("request_id") == w.requestId && o.str("channel") == w.channel && o.str("key") == w.key &&
        o.str("generation") == w.generation && o.str("result") == "withdrawn"
} catch (_: Exception) { false }
private fun quote(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

private data class WireNumber(val value: Long)
private fun Any?.obj(fields: Set<String>): Map<String, Any> {
    @Suppress("UNCHECKED_CAST") val result = this as Map<String, Any>
    require(result.keys == fields); return result
}
private fun Map<String, Any>.str(key: String) = getValue(key) as String
private fun Map<String, Any>.num(key: String) = (getValue(key) as WireNumber).value
private fun Map<String, Any>.array(key: String) = getValue(key) as List<*>

/** Contract-shaped JSON, not org.json's lenient duplicate/number coercion. */
private class StrictWire(private val s: String) {
    private var i = 0
    private fun ws() { while (i < s.length && s[i] in " \n\r\t") i++ }
    private fun take(c: Char): Boolean { ws(); if (i < s.length && s[i] == c) { i++; return true }; return false }
    private fun value(depth: Int): Any {
        require(depth <= 8); ws(); require(i < s.length)
        return when (s[i]) {
            '{' -> {
                i++; val m = linkedMapOf<String, Any>()
                if (!take('}')) { do { val k = string(); require(take(':') && !m.containsKey(k)); m[k] = value(depth + 1) } while (take(',')); require(take('}')) }; m
            }
            '[' -> {
                i++; val a = mutableListOf<Any>()
                if (!take(']')) { do { require(a.size < 10000); a.add(value(depth + 1)) } while (take(',')); require(take(']')) }; a
            }
            '"' -> string()
            in '0'..'9' -> {
                val start = i; while (i < s.length && s[i] in '0'..'9') i++
                val n = s.substring(start, i); require(Regex("0|[1-9][0-9]{0,15}").matches(n))
                WireNumber(n.toLong().also { require(it <= 9007199254740991L) })
            }
            else -> error("invalid wire JSON")
        }
    }
    private fun string(): String {
        require(take('"')); val b = StringBuilder()
        while (i < s.length) {
            val c = s[i++]; if (c == '"') return b.toString(); require(c.code >= 32)
            if (c != '\\') b.append(c) else {
                require(i < s.length)
                when (val e = s[i++]) {
                    '"', '\\', '/' -> b.append(e); 'b' -> b.append('\b'); 'f' -> b.append('\u000c')
                    'n' -> b.append('\n'); 'r' -> b.append('\r'); 't' -> b.append('\t')
                    'u' -> { require(i + 4 <= s.length); val hex = s.substring(i, i + 4); require(hex.all { it in "0123456789abcdefABCDEF" }); b.append(hex.toInt(16).toChar()); i += 4 }
                    else -> error("escape")
                }
            }
        }; error("unterminated")
    }
    companion object { fun parse(s: String): Any { val p = StrictWire(s); val v = p.value(0); p.ws(); require(p.i == s.length); return v } }
}
