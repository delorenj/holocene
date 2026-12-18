package sh.delo.holocene.replyplayer

import java.io.StringReader
import org.xml.sax.InputSource
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import javax.xml.parsers.DocumentBuilderFactory

internal data class ListEntry(val key: String, val size: Long, val lastModifiedMillis: Long)
internal data class BoundEntry(val metadata: ListEntry, val generation: Generation)
internal interface ReplyObjects {
    fun list(): ByteArray
    /** Transport may retain/mutate its result; the pipeline must capture ownership. */
    fun raw(key: String): ByteArray
}
internal enum class PlayerState { PREPARING, READY, PLAYING, FINISHED, FAILED }
internal interface ReplyPlayback {
    /** All calls run off-thread; only an immutable verified value crosses this seam. */
    fun prepare(audio: VerifiedReply): PlaybackHandle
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

/** Poll operations serialize with each other, NEVER with lifecycle cancellation.
 * Native preparation/start/release run on the shared consumer's native lane.
 */
internal class ReplyPipeline(private val admission: ReplyAdmission, private val objects: ReplyObjects,
                             private val playback: ReplyPlayback, private val played: PlayedStore,
                             private val timeoutMs: Long = 2000,
                             private val nowMillis: () -> Long = { System.nanoTime() / 1_000_000 }) : AutoCloseable {
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "reply-object-read").apply { isDaemon = true } }
    private val busy = AtomicBoolean(false)
    private val closed = AtomicBoolean(false)
    private val epoch = AtomicLong(0)
    private val stateLock = Any() // only short local state changes; no I/O/native callbacks
    private val owner = UUID.randomUUID().toString()
    private val outputs = admission.outputs
    @Volatile private var attempt: OutputAttempt? = null
    private var preparedAt = 0L
    private val acknowledged = mutableSetOf<String>()
    init { require(timeoutMs in 1..2000); outputs.claim(owner) }
    val hasPlayback: Boolean get() = outputs.outstanding()
    private fun live() = !closed.get() && outputs.owns(owner)
    private fun live(ticket: Long) = live() && epoch.get() == ticket

    private fun <T> bounded(work: () -> T): T? {
        if (closed.get() || !busy.compareAndSet(false, true)) return null
        val future = io.submit<T> { try { work() } finally { busy.set(false) } }
        return try { future.get(timeoutMs, TimeUnit.MILLISECONDS) } catch (_: Exception) { null }
    }
    /** Nonblocking on Android's main thread, even while prepare/release/store hangs. */
    fun halt(): Boolean {
        synchronized(stateLock) { epoch.incrementAndGet(); outputs.cancelOwner(owner) }
        return attempt?.cleared != false
    }
    private fun refresh(): Boolean {
        if (!live() || !admission.refresh()) { halt(); return false }
        outputs.recover { admission.permits(it) }
        return live()
    }
    @Synchronized fun listing(): List<BoundEntry> {
        if (!refresh()) return emptyList()
        val ticket = epoch.get()
        val identities = admission.generations()
        val raw = bounded { objects.list().copyOf().also { require(it.size in 1..1024 * 1024) } } ?: run { halt(); return emptyList() }
        val entries = try { parseReplyList(raw) } catch (_: Exception) { halt(); return emptyList() }
        val captured = entries.mapNotNull { m -> identities[m.key]?.let { BoundEntry(m, it) } }
        if (!refresh() || !live(ticket)) return emptyList()
        return captured.filter { matches(it) && admission.permits(it.generation) }
    }
    private fun matches(e: BoundEntry) = e.generation.channel == "replies" && e.metadata.key == e.generation.key &&
        e.metadata.size == e.generation.size && e.metadata.lastModifiedMillis == e.generation.publishedMillis

    private fun verifiedDownload(e: BoundEntry): VerifiedReply? {
        if (!matches(e) || !refresh() || !admission.permits(e.generation)) return null
        val ticket = epoch.get()
        val audio = bounded { VerifiedReply.capture(e.generation, objects.raw(e.generation.key)) } ?: run { halt(); return null }
        if (!refresh() || !live(ticket) || !admission.permits(e.generation) || !audio.valid()) { halt(); return null }
        return audio
    }
    @Synchronized fun download(e: BoundEntry): ByteArray? = verifiedDownload(e)?.copyBytes()

    @Synchronized fun play(e: BoundEntry): Boolean {
        if (!live() || !halt()) return false
        val ticket = epoch.get()
        val audio = verifiedDownload(e) ?: return false
        if (!refresh() || !live(ticket) || !admission.permits(e.generation) || !audio.valid()) return false
        synchronized(stateLock) {
            if (!live(ticket)) return false
            attempt = outputs.begin(owner, audio, admission, playback) ?: return false
            // Starts BEFORE prepare is scheduled, not after native work returns.
            preparedAt = nowMillis()
        }
        return true // queued, not a started/played receipt
    }
    @Synchronized fun tick(paused: Boolean = false) {
        if (!live()) return
        try {
            if (paused) halt()
            if (!refresh()) return
            for (w in admission.withdrawals()) {
                if (!live()) return
                if (w.requestId !in acknowledged && admission.acknowledge(w)) acknowledged.add(w.requestId)
            }
            if (paused || !live()) return
            val a = attempt
            if (a != null) {
                if (a.cleared) {
                    if (a.completed) played.completed(a.generation)
                    attempt = null
                    return
                }
                if (!a.started && nowMillis() - preparedAt >= timeoutMs) { outputs.cancel(a); return }
                val ticket = epoch.get()
                outputs.advance(a) {
                    // The worker performs a NEW final read, not a queued old grant.
                    // This monitor only serializes policy reads; halt/close never use it.
                    synchronized(this) { live(ticket) && refresh() && admission.permits(a.generation) && live(ticket) }
                }
                return
            }
            // A predecessor's unknown output also blocks new playback, even if this
            // engine has no local handle. Existing polls drive conservative recovery.
            if (outputs.outstanding()) return
            val newest = listing().filter { it.metadata.key >= played.latestKey() }.maxByOrNull { it.metadata.key }
            if (newest != null && !played.contains(newest.generation.generation)) play(newest)
        } catch (_: Exception) { halt() }
    }
    override fun close() {
        synchronized(stateLock) { closed.set(true); epoch.incrementAndGet(); outputs.cancelOwner(owner) }
        admission.close(); io.shutdown()
    }
}

/** Actual Service lifecycle seam, also composed by JVM regressions. */
internal class ReplyServiceSession : AutoCloseable {
    private val engine = java.util.concurrent.atomic.AtomicReference<ReplyPipeline?>()
    private val stopped = AtomicBoolean(false)
    @Volatile var paused = false
        private set
    val isStopped get() = stopped.get()
    fun install(value: ReplyPipeline): Boolean {
        if (!engine.compareAndSet(null, value)) { value.close(); return false }
        if (stopped.get()) { engine.compareAndSet(value, null); value.close(); return false }
        if (paused) value.halt()
        return true
    }
    fun pause() { paused = true; engine.get()?.halt() }
    fun resume() { if (!stopped.get()) paused = false }
    fun uninstall(value: ReplyPipeline) { engine.compareAndSet(value, null); value.close() }
    override fun close() { stopped.set(true); paused = true; engine.getAndSet(null)?.close() }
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
