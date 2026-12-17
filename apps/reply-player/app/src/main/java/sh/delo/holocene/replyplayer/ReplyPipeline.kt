package sh.delo.holocene.replyplayer

import java.io.StringReader
import org.xml.sax.InputSource
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.xml.parsers.DocumentBuilderFactory

internal data class ListEntry(val key: String, val size: Long, val lastModifiedMillis: Long)
internal data class BoundEntry(val metadata: ListEntry, val generation: Generation)
internal interface ReplyObjects {
    fun list(): ByteArray
    /** Raw object, never a public URL passed to a decoder/player. */
    fun raw(key: String): ByteArray
}
internal enum class PlayerState { PREPARING, READY, PLAYING, FINISHED, FAILED }
internal interface ReplyPlayback {
    fun prepare(bytes: ByteArray): PlaybackHandle
}
internal interface PlaybackHandle {
    fun state(): PlayerState
    fun start()
    /** true only after stop AND release completed; failure must not be acknowledged. */
    fun stopAndRelease(): Boolean
}
internal interface PlayedStore {
    fun contains(generation: String): Boolean
    fun latestKey(): String
    fun completed(generation: Generation)
}

/** The actual service engine. One serialized polling invocation, no independent timer.
 * Refresh failures and late I/O completions cannot grant or start playback.
 */
internal class ReplyPipeline(private val admission: ReplyAdmission, private val objects: ReplyObjects,
                             private val playback: ReplyPlayback, private val played: PlayedStore,
                             private val timeoutMs: Long = 2000,
                             private val nowMillis: () -> Long = { System.nanoTime() / 1_000_000 }) : AutoCloseable {
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "reply-object-read").apply { isDaemon = true } }
    private val busy = AtomicBoolean(false)
    private var handle: PlaybackHandle? = null
    private var playing: Generation? = null
    private var started = false
    private var preparedAt = 0L
    init { require(timeoutMs in 1..2000) }
    private val acknowledged = mutableSetOf<String>()
    val hasPlayback: Boolean @Synchronized get() = handle != null

    private fun <T> bounded(work: () -> T): T? {
        if (!busy.compareAndSet(false, true)) return null
        val future = io.submit<T> { try { work() } finally { busy.set(false) } }
        return try { future.get(timeoutMs, TimeUnit.MILLISECONDS) } catch (_: Exception) { null }
    }
    @Synchronized fun halt(): Boolean {
        val h = handle ?: return true
        val stopped = try { h.stopAndRelease() } catch (_: Exception) { false }
        if (stopped) { handle = null; playing = null; started = false }
        return stopped
    }
    private fun refresh(): Boolean {
        if (!admission.refresh()) { halt(); return false }
        val g = playing
        if (g != null && !admission.permits(g) && !halt()) return false
        return true
    }
    @Synchronized fun listing(): List<BoundEntry> {
        if (!refresh()) return emptyList()
        // Capture identities BEFORE LIST; never bind an earlier LIST to a replacement.
        val identities = admission.generations()
        val raw = bounded { objects.list().also { require(it.size in 1..1024 * 1024) } } ?: run { halt(); return emptyList() }
        val entries = try { parseReplyList(raw) } catch (_: Exception) { halt(); return emptyList() }
        val captured = entries.mapNotNull { m -> identities[m.key]?.let { BoundEntry(m, it) } }
        if (!refresh()) return emptyList()
        return captured.filter { matches(it) && admission.permits(it.generation) }
    }
    private fun matches(e: BoundEntry) = e.generation.channel == "replies" && e.metadata.key == e.generation.key &&
        e.metadata.size == e.generation.size && e.metadata.lastModifiedMillis == e.generation.publishedMillis

    @Synchronized fun download(e: BoundEntry): ByteArray? {
        if (!matches(e) || !refresh() || !admission.permits(e.generation)) return null
        val raw = bounded { objects.raw(e.generation.key) } ?: run { halt(); return null }
        if (raw.size.toLong() != e.generation.size || digest(raw) != e.generation.sha256 || !refresh() || !admission.permits(e.generation)) {
            halt(); return null
        }
        return raw
    }
    @Synchronized fun play(e: BoundEntry): Boolean {
        // Public seam cannot bypass raw download/verification or adopt a new generation.
        if (!halt()) return false
        val raw = download(e) ?: return false
        if (!refresh() || !admission.permits(e.generation)) return false
        try {
            handle = playback.prepare(raw); playing = e.generation; started = false; preparedAt = nowMillis()
        } catch (_: Exception) { halt(); return false }
        return true
    }
    @Synchronized fun tick(paused: Boolean = false) {
        try {
            if (paused && !halt()) return
            if (!refresh()) return
            // Quiescence is tested before receipt. Unknown active generations are
            // rejected again by admission. Failed receipt stays retryable next tick.
            for (w in admission.withdrawals()) {
                if (handle != null && playing?.generation == w.generation) continue
                if (w.requestId !in acknowledged && admission.acknowledge(w)) acknowledged.add(w.requestId)
            }
            if (paused) return
            val h = handle
            if (h != null) {
                if (!started && nowMillis() - preparedAt >= timeoutMs) { halt(); return }
                when (h.state()) {
                    PlayerState.READY -> if (!started) {
                        val g = playing ?: return
                        if (!refresh() || !admission.permits(g) || handle !== h) return
                        h.start(); started = true
                    }
                    PlayerState.FINISHED -> {
                        val g = playing; val completed = started
                        if (halt() && completed && g != null) played.completed(g)
                    }
                    PlayerState.FAILED -> halt()
                    else -> Unit
                }
                return
            }
            val newest = listing().filter { it.metadata.key >= played.latestKey() }.maxByOrNull { it.metadata.key }
            if (newest != null && !played.contains(newest.generation.generation)) play(newest)
        } catch (_: Exception) { halt() }
    }
    @Synchronized override fun close() { halt(); admission.close(); io.shutdown() }
}

internal fun parseReplyList(raw: ByteArray): List<ListEntry> {
    require(raw.size in 1..1024 * 1024)
    // Reject declarations before the parser on both Android and the JVM. Android
    // does not implement every Xerces feature URI; relying on those would turn
    // the native positive path into permanent deny. Parse a strict UTF-8 Reader,
    // so UTF-16/encoding tricks cannot hide a DTD from this check.
    val text = Charsets.UTF_8.newDecoder().onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
        .decode(java.nio.ByteBuffer.wrap(raw)).toString()
    require("<!" !in text && '\u0000' !in text)
    val f = DocumentBuilderFactory.newInstance()
    val builder = f.newDocumentBuilder()
    builder.setEntityResolver { _, _ -> error("external entity") }
    val doc = builder.parse(InputSource(StringReader(text)))
    require(doc.documentElement.nodeName == "ListBucketResult")
    val rows = doc.documentElement.childNodes; val out = mutableListOf<ListEntry>(); val keys = mutableSetOf<String>()
    for (i in 0 until rows.length) {
        val row = rows.item(i)
        if (row.nodeName == "IsTruncated") require(row.textContent == "false")
        if (row.nodeName != "Contents") continue
        val fields = mutableMapOf<String, String>(); val children = row.childNodes
        for (j in 0 until children.length) {
            val c = children.item(j)
            if (c.nodeName in setOf("Key", "Size", "LastModified")) require(fields.put(c.nodeName, c.textContent) == null)
        }
        require(fields.keys == setOf("Key", "Size", "LastModified") && out.size < 10000)
        val key = fields.getValue("Key"); identity("replies", key, "list")
        val size = fields.getValue("Size"); require(Regex("0|[1-9][0-9]{0,8}").matches(size))
        require(size.toLong() <= 50L * 1024 * 1024 && keys.add(key))
        if (key.endsWith(".ogg")) out.add(ListEntry(key, size.toLong(), instantMillis(fields.getValue("LastModified"))))
    }
    return out
}
