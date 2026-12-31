package sh.delo.holocene.auto

import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.InetAddress
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger

/**
 * A LIVE producer: the real Authority, Coordinator and Adapter of services/inbox-watcher, driven over JSON lines
 * (apps/auto/tests/native_withdrawal_producer_fixture.py --serve). Nothing here is a live registry or a network.
 */
internal class ProducerSession(private val token: String) : AutoCloseable {
    private val process = ProcessBuilder("/usr/bin/python3", "-B",
        File("../tests/native_withdrawal_producer_fixture.py").absolutePath, "--serve", token)
        .redirectError(ProcessBuilder.Redirect.INHERIT).start()
    private val to = process.outputStream.bufferedWriter()
    private val from = process.inputStream.bufferedReader()
    private val b64 = Base64.getEncoder()

    @Synchronized fun call(line: String): String {
        to.write(line); to.write("\n"); to.flush()
        return from.readLine() ?: error("producer session ended")
    }

    private fun field(reply: String, name: String): String? =
        Regex("\"$name\": \"((?:[^\"\\\\]|\\\\.)*)\"").find(reply)?.groupValues?.get(1)

    /** The generation id, or null when the real producer refused (an unresolved same-key withdrawal, for one). */
    fun publishOrNull(channel: String, key: String, audio: ByteArray): String? =
        field(call("""{"op":"publish","channel":"$channel","key":"$key","audio":"${b64.encodeToString(audio)}"}"""), "generation")

    fun publish(channel: String, key: String, audio: ByteArray): String =
        publishOrNull(channel, key, audio) ?: throw AssertionError("producer refused $key")

    /** The producer operator's own step; with it, a committed app receipt is the only thing a same-key republish waits for. */
    fun completeInventory() { assertTrue(call("""{"op":"inventory","complete":true}""").contains("inventory")) }

    fun withdraw(channel: String, key: String, generation: String): String {
        val reply = call("""{"op":"withdraw","channel":"$channel","key":"$key","generation":"$generation"}""")
        return field(reply, "request_id") ?: throw AssertionError("withdraw refused: $reply")
    }

    /** The exact bytes the real adapter answers a GET with (what the app's transport receives). */
    fun snapshot(): String {
        val reply = call("""{"op":"http","method":"GET","auth":"Bearer $token","body":""}""")
        assertTrue(reply, reply.contains("\"code\": 200"))
        return String(Base64.getDecoder().decode(field(reply, "body")!!), Charsets.UTF_8)
    }

    fun http(method: String, auth: String, body: ByteArray): Pair<Int, ByteArray> {
        val reply = call("""{"op":"http","method":"$method","auth":"$auth","body":"${b64.encodeToString(body)}"}""")
        val code = Regex("\"code\": (\\d+)").find(reply)!!.groupValues[1].toInt()
        return code to Base64.getDecoder().decode(field(reply, "body")!!)
    }

    override fun close() {
        try { call("""{"op":"quit"}""") } catch (_: Exception) { }
        process.destroyForcibly()
    }
}

/** The app's REAL transport talks to this loopback server, which hands every request to the REAL producer adapter. */
internal class ProducerBridge(private val producer: ProducerSession, private val token: String) : AutoCloseable {
    val server = MockWebServer()
    val posts = CopyOnWriteArrayList<String>()
    val gets = AtomicInteger()
    @Volatile var offline = false
    @Volatile var failPosts = false

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = request.body.readByteArray()
                val post = request.method == "POST"
                if (post) posts.add(String(body, Charsets.UTF_8)) else gets.incrementAndGet()
                if (offline || (post && failPosts)) return MockResponse().setResponseCode(503)
                val (code, answer) = producer.http(request.method!!, request.getHeader("Authorization") ?: "", body)
                return MockResponse().setResponseCode(code).setBody(String(answer, Charsets.UTF_8))
            }
        }
        server.start(InetAddress.getByName("127.0.0.1"), 0)
    }

    val endpoint: String get() = server.url("/v1/withdrawal").newBuilder().host("127.0.0.1").build().toString()
    fun source(): AutoWithdrawalSource = HttpAutoWithdrawalSource(
        NativeWithdrawalTransport.fixture(endpoint, "car", "device", CredentialResolver { DeviceCredential.orNull("holocene-auto", token) }))

    override fun close() { try { server.shutdown() } catch (_: Exception) { } }
}

/** A source that can be made to hang, to prove nothing on the UI/stop/destroy path waits for the network. */
internal class GatedSource(private val delegate: AutoWithdrawalSource) : AutoWithdrawalSource {
    override val routeId get() = delegate.routeId
    override val enrollmentId get() = delegate.enrollmentId
    @Volatile var snapshotGate: CountDownLatch? = null
    @Volatile var receiptGate: CountDownLatch? = null
    val snapshotsEntered = AtomicInteger()
    val receiptsEntered = AtomicInteger()
    override fun snapshot(): String? { snapshotsEntered.incrementAndGet(); snapshotGate?.await(30, TimeUnit.SECONDS); return delegate.snapshot() }
    override fun receipt(value: NativeWithdrawalReceipt): Boolean { receiptsEntered.incrementAndGet(); receiptGate?.await(30, TimeUnit.SECONDS); return delegate.receipt(value) }
}

/** A durable store whose writes can be made to hang (a stuck disk). */
internal class GatedStore(private val delegate: AutoWithdrawalStore) : AutoWithdrawalStore {
    override val coordinationKey get() = delegate.coordinationKey
    @Volatile var saveGate: CountDownLatch? = null
    val savesEntered = AtomicInteger()
    override fun load() = delegate.load()
    override fun save(bytes: ByteArray) { savesEntered.incrementAndGet(); saveGate?.await(30, TimeUnit.SECONDS); delegate.save(bytes) }
}

/** The main thread: a serial queue the test pumps. Anything posted from any thread runs on the test thread. */
internal class Main {
    private val queue = ConcurrentLinkedQueue<() -> Unit>()
    val post: (() -> Unit) -> Unit = { queue.add(it) }
    fun pump(): Int { var n = 0; while (true) { (queue.poll() ?: return n)(); n++ } }
    /** Handler.removeCallbacksAndMessages(null): everything posted and not yet run is gone. */
    fun clear() { queue.clear() }
}

/** A fake audio backend: every prepared handle is recorded, preparation and release can be held or refused. */
internal class FakeBackend : ReplyBackend {
    inner class Clip(private val prepared: (ReplyBackend.Clip) -> Unit, private val completed: (ReplyBackend.Clip) -> Unit) : ReplyBackend.Clip {
        val started = AtomicInteger()
        val releases = AtomicInteger()
        override fun start() { started.incrementAndGet() }
        override fun pause() = Unit
        override fun durationSeconds() = 1.0
        override fun release(): Boolean {
            releases.incrementAndGet(); releaseGate?.await(30, TimeUnit.SECONDS)
            if (releaseAllowed) onReleaseConfirmed?.invoke()
            return releaseAllowed
        }
        fun reportPrepared() = prepared(this)
        fun complete() = completed(this)
    }
    val clips = CopyOnWriteArrayList<Clip>()
    @Volatile var releaseAllowed = true
    var onReleaseConfirmed: (() -> Unit)? = null
    @Volatile var releaseGate: CountDownLatch? = null
    /** prepare() throws (after discarding its own partial state, as the contract demands): no handle exists. */
    @Volatile var failPrepare = false
    /** The backend reports 'prepared' only when the test says so ([Clip.reportPrepared]), like a real async player. */
    @Volatile var deferPrepared = false
    @Volatile var prepareGate: CountDownLatch? = null
    val prepareEntered = AtomicInteger()
    var focusCallback: ((Int) -> Unit)? = null
    override fun acquireFocus(onChange: (Int) -> Unit): Boolean { focusCallback = onChange; return true }
    override fun abandonFocus() = Unit
    override fun prepare(bytes: ByteArray, ext: String, prepared: (ReplyBackend.Clip) -> Unit,
                         completed: (ReplyBackend.Clip) -> Unit, error: (ReplyBackend.Clip, String) -> Unit): ReplyBackend.Clip {
        prepareEntered.incrementAndGet()
        prepareGate?.await(30, TimeUnit.SECONDS)
        if (failPrepare) throw IllegalStateException("backend refused to prepare")
        val clip = Clip(prepared, completed).also { clips.add(it) }
        if (!deferPrepared) prepared(clip)
        return clip
    }
}

/**
 * Everything SpeechHost does around REPLY/PROGRESS audio, built from the same production pieces: a [SpeechArbiter],
 * the [NativeAudioPath] gate, a [ReplyPlayer] over the fake backend and (optionally) an [AutoWithdrawalController].
 * SpeechHost itself needs Android Handlers and a Context; its audio output methods are thin calls into [NativeAudioPath]
 * (`start`, `startChunk`, `noteDecision`, `afterReset`, `destroy`), which this host calls identically.
 */
internal class Host(val controller: AutoWithdrawalController?, val backend: FakeBackend, val main: Main,
                    worker: Executor = Executor { it.run() }, wallClock: () -> Long = { System.currentTimeMillis() },
                    /** The process-wide list in the app; private to a test here unless it is the subject. */
                    val retired: RetiredControllers = RetiredControllers()) {
    val phases = CopyOnWriteArrayList<String>()
    val denied = CopyOnWriteArrayList<String>()
    var observeDecision: (SpeechDecision) -> Unit = {}
    var observePhase: (String, String) -> Unit = { _, _ -> }
    /** The arbiter's clock: only the test moves it, and nothing here schedules a wake-up. */
    @Volatile var now = 0L
    val player = ReplyPlayer(backend, { 0L }, worker, main.post)
    val arbiter: SpeechArbiter
    var path: NativeAudioPath
        private set

    init {
        lateinit var self: Host
        arbiter = SpeechArbiter({ self.now }, object : SpeechArbiter.Output {
            override fun play(u: Utterance) {
                val channel = self.path.channelOf(u) ?: return
                self.path.start(u, channel, { self.arbiter.current?.id == u.id }) { id, phase, detail -> self.onClip(id, phase, detail) }
            }
            override fun playChunk(u: Utterance, index: Int, clip: SpeechPart.Clip) {
                self.path.startChunk(u, index, clip) { id, phase, detail -> self.onClip(id, phase, detail) }
            }
            override fun streamDone(u: Utterance, reason: String) { self.player.stop() }
            override fun halt(u: Utterance, reason: String) { self.player.stop() }
            override fun decision(d: SpeechDecision) { self.observeDecision(d); self.path.noteDecision() }
        }, wallClock)
        path = NativeAudioPath(arbiter, controller, player, main.post, retired)
        self = this
        player.onPhase = { id, phase, detail -> onClip(id, phase, detail) }
    }

    /** The same dispatch as SpeechHost.onClip. */
    private fun onClip(id: String, phase: String, detail: String) {
        phases.add("$id:$phase:$detail")
        val u = arbiter.current
        if (u != null && u.chunks > 0) {
            val cut = id.lastIndexOf('#')
            val index = id.substring(cut + 1).toIntOrNull() ?: return
            if (cut <= 0 || id.substring(0, cut) != u.id) return
            when (phase) {
                "ended" -> arbiter.chunkEnded(u.id, index)
                "error" -> if (detail.startsWith("focus_") || detail == NativeAudioPath.UNAVAILABLE) arbiter.abandon(u.id, detail) else arbiter.chunkEnded(u.id, index, "error:$detail")
            }
            return
        }
        if (u == null || u.id != id) return
        observePhase(id, phase)
        if (phase == "ended" || phase == "error") arbiter.finished(id, if (phase == "error") "error:$detail" else "")
    }

    fun reply(id: String, bytes: ByteArray, generation: AudioGeneration?) {
        path.reply(id, bytes, "ogg", generation, null) { denied.add(it) }; main.pump()
    }
    fun chunk(id: String, index: Int, total: Int, bytes: ByteArray, generation: AudioGeneration?) {
        path.replyChunk(id, index, total, bytes, "ogg", generation, null) { denied.add(it) }; main.pump()
    }
    fun progress(memo: String, seq: Int, bytes: ByteArray, generation: AudioGeneration?) {
        path.progress(memo, seq, bytes, "ogg", generation); main.pump()
    }
    /** The queue's own wake-up (the real host posts it delayed): time passed, ask the arbiter to look again. */
    fun advance(ms: Long) { now += ms; arbiter.tick(); main.pump() }
    fun stopReply(id: String) { path.noteStop(id); arbiter.cancel(id, "stopped"); main.pump() }
    /** SpeechHost.reset(), in its exact order: reset the queue, wipe the main queue, then let the output path redo what the wipe lost. */
    fun reset() { arbiter.reset(); main.clear(); path.afterReset(); main.pump() }
    /** Mirror SpeechHost's main-thread scope swap and its queue wipe. */
    fun updateWithdrawal(next: AutoWithdrawalController?) {
        reset()
        path.destroy(destroyPlayer = false)
        path = NativeAudioPath(arbiter, next, player, main.post, retired)
    }
    /** SpeechHost.shutdown(): reset, then destroy the output path. */
    fun shutdown() { reset(); path.destroy(); main.pump() }
}

internal object Fx {
    const val TOKEN = "fixture-native-withdrawal-token-0123456789"
    val inline = Executor { it.run() }
    fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
    fun generation(id: String, key: String, audio: ByteArray) =
        AudioGeneration(id, key, sha(audio), audio.size.toLong(), "car", "device", 0)
    fun audio(label: String) = "synthetic audio $label".toByteArray()
    fun controller(source: AutoWithdrawalSource, store: AutoWithdrawalStore, io: Executor = inline, blocking: Executor = inline) =
        AutoWithdrawalController(AutoWithdrawalJournal(source, store), source.routeId, source.enrollmentId, io, blocking)
}

/** Everything submitted to this single-thread lane before now has finished (its journal, network and release jobs). */
internal fun drain(lane: ExecutorService) { lane.submit {}.get(8, TimeUnit.SECONDS) }

/** Waits for [condition]; a real thread may still be finishing (a late handle, a release on the io lane). */
internal fun awaitTrue(what: String, timeoutMs: Long = 8000, condition: () -> Boolean) {
    val end = System.nanoTime() + timeoutMs * 1_000_000
    while (!condition()) {
        if (System.nanoTime() > end) fail("timed out waiting for: $what")
        Thread.sleep(5)
    }
}

/** Runs [block] on the calling thread's behalf but fails if it does not return promptly: nothing here may wait. */
internal fun <T> promptly(what: String, limitMs: Long = 2000, block: () -> T): T {
    val task = FutureTask { block() }
    val thread = Thread(task, "prompt-$what").apply { isDaemon = true; start() }
    return try { task.get(limitMs, TimeUnit.MILLISECONDS) }
    catch (_: TimeoutException) { thread.interrupt(); throw AssertionError("$what blocked for more than ${limitMs}ms") }
    catch (e: java.util.concurrent.ExecutionException) { throw e.cause ?: e }
}

/** Shared fixture plumbing: one live producer, one bridge, one durable journal file, all closed after the test. */
internal abstract class NativeFixture {
    @get:Rule val tmp = TemporaryFolder()
    private val closers = ArrayList<AutoCloseable>()
    private val pools = ArrayList<ExecutorService>()

    protected fun <T : AutoCloseable> own(value: T): T { closers.add(value); return value }
    protected fun pool(name: String): ExecutorService =
        Executors.newSingleThreadExecutor { Thread(it, name).apply { isDaemon = true } }.also { pools.add(it) }

    protected fun producer() = own(ProducerSession(Fx.TOKEN)).also { it.completeInventory() }
    protected fun bridge(producer: ProducerSession) = own(ProducerBridge(producer, Fx.TOKEN))
    protected fun journalFile(route: String = "car", enrollment: String = "device"): File =
        File(tmp.newFolder(), "withdrawal.journal").also { it.writeBytes(AutoWithdrawalJournal.initialBytes(route, enrollment)) }

    @After fun closeEverything() {
        pools.forEach { it.shutdownNow() }
        closers.reversed().forEach { try { it.close() } catch (_: Exception) { } }
    }
}
