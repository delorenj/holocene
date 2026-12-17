package sh.delo.holocene.replyplayer

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** One storage/execution lane per durable consumer scope, not per Service object.
 * A timeout never opens a parallel writer over an unsettled old commit.
 */
internal class ConsumerLane private constructor() {
    val outputs = PlaybackQuiescence()
    private val busy = AtomicBoolean(false)
    private val storage = Executors.newSingleThreadExecutor { r -> Thread(r, "reply-journal").apply { isDaemon = true } }
    fun <T> bounded(timeoutMs: Long, work: () -> T): T? {
        if (!busy.compareAndSet(false, true)) return null
        val future = storage.submit<T> { try { work() } finally { busy.set(false) } }
        return try { future.get(timeoutMs, TimeUnit.MILLISECONDS) } catch (_: Exception) { null }
    }
    companion object {
        private data class Scope(val store: Any, val route: String, val enrollment: String)
        private val lanes = ConcurrentHashMap<Scope, ConsumerLane>()
        fun get(store: AdmissionStore, route: String, enrollment: String): ConsumerLane =
            lanes.computeIfAbsent(Scope(store.coordinationKey, route, enrollment)) { ConsumerLane() }
    }
}

/** Mutable adapters never receive the verified object's private storage. */
internal class VerifiedReply private constructor(val generation: Generation, private val owned: ByteArray) {
    fun copyBytes(): ByteArray = owned.copyOf()
    fun valid(): Boolean = owned.size.toLong() == generation.size && digest(owned) == generation.sha256
    companion object {
        fun capture(generation: Generation, transportBytes: ByteArray): VerifiedReply? {
            val owned = transportBytes.copyOf() // BEFORE digest or any later authority callback
            return VerifiedReply(generation, owned).takeIf { it.valid() }
        }
    }
}

internal class OutputAttempt(val owner: String, val generation: Generation, val admission: ReplyAdmission) {
    val token = UUID.randomUUID().toString()
    val cancelled = AtomicBoolean(false)
    val command = AtomicBoolean(false)
    @Volatile var creationFinished = false
    @Volatile var handle: PlaybackHandle? = null
    @Volatile var noOutput = false
    @Volatile var released = false
    @Volatile var cleared = false
    @Volatile var started = false
    @Volatile var completed = false
    @Volatile var state = PlayerState.PREPARING
}

/** Retains actual old handles across engine replacement. No timer or recurring
 * clock: preparation completion and the existing poll invocation drive recovery.
 * After process loss an unmatched durable token stays uncertain; absence of this
 * registry is NEVER quiescence proof.
 */
internal class PlaybackQuiescence {
    private val owner = AtomicReference<String?>()
    private val attempts = ConcurrentHashMap<String, OutputAttempt>()
    private val creationLock = Any()
    private val native = Executors.newSingleThreadExecutor { r -> Thread(r, "reply-native").apply { isDaemon = true } }

    fun claim(next: String) { owner.set(next); attempts.values.filter { it.owner != next }.forEach { cancel(it) } }
    fun owns(value: String) = owner.get() == value
    fun outstanding() = attempts.isNotEmpty()
    fun blocks(generation: String) = attempts.values.any { it.generation.generation == generation }

    fun begin(value: String, audio: VerifiedReply, admission: ReplyAdmission, playback: ReplyPlayback): OutputAttempt? {
        val a = synchronized(creationLock) {
            if (!owns(value) || attempts.isNotEmpty()) return null
            OutputAttempt(value, audio.generation, admission).also { attempts[it.token] = it }
        }
        native.execute {
            // Write-ahead exact generation intent BEFORE a possibly blocking native
            // or file operation. Even a lost/late commit remains conservative.
            val reserved = admission.reserveOutput(a.token, a.generation)
            if (!reserved || a.cancelled.get() || !owns(a.owner)) {
                a.noOutput = true; a.creationFinished = true; a.cancelled.set(true); cleanup(a)
            } else {
                try {
                    check(audio.valid())
                    a.handle = playback.prepare(audio)
                    a.creationFinished = true
                    if (a.cancelled.get() || !owns(a.owner)) { a.cancelled.set(true); cleanup(a) }
                } catch (failure: Exception) {
                    // Unknown adapter exceptions cannot prove partial native output
                    // was released. Only the native adapter's explicit proof can.
                    a.noOutput = failure is QuiescentPreparationFailure
                    a.creationFinished = true; a.cancelled.set(true); cleanup(a)
                }
            }
        }
        return a
    }
    fun cancel(a: OutputAttempt) {
        a.cancelled.set(true)
        // Never wait for prepare, native release, persistence, or another engine.
        if (a.creationFinished) schedule(a) { cleanup(a) }
    }
    fun cancelOwner(value: String) { attempts.values.filter { it.owner == value }.forEach { cancel(it) } }
    fun recover(permits: (Generation) -> Boolean) {
        attempts.values.forEach { a ->
            if (a.cancelled.get() || !owns(a.owner) || !permits(a.generation)) cancel(a)
        }
    }
    fun advance(a: OutputAttempt, beforeStart: () -> Boolean) {
        if (!a.creationFinished) return
        schedule(a) {
            if (a.cancelled.get() || !owns(a.owner)) { a.cancelled.set(true); cleanup(a); return@schedule }
            val h = a.handle ?: return@schedule
            try {
                a.state = h.state()
                when (a.state) {
                    PlayerState.READY -> if (!a.started) {
                        if (!beforeStart() || a.cancelled.get() || !owns(a.owner)) {
                            a.cancelled.set(true); cleanup(a)
                        } else {
                            // Start is serialized on the native lane; cancellation
                            // during a native call is retained and released next.
                            a.started = true; h.start(); a.state = PlayerState.PLAYING
                            if (a.cancelled.get()) cleanup(a)
                        }
                    }
                    PlayerState.FINISHED -> { a.completed = a.started; a.cancelled.set(true); cleanup(a) }
                    PlayerState.FAILED -> { a.cancelled.set(true); cleanup(a) }
                    else -> Unit
                }
            } catch (_: Exception) { a.cancelled.set(true); cleanup(a) }
        }
    }
    private fun schedule(a: OutputAttempt, work: () -> Unit) {
        if (a.cleared || !a.command.compareAndSet(false, true)) return
        native.execute { try { work() } finally { a.command.set(false) } }
    }
    private fun cleanup(a: OutputAttempt) {
        if (!a.creationFinished) return // late handle still possible
        val h = a.handle
        if (!a.released && h != null) a.released = try { h.stopAndRelease() } catch (_: Exception) { false }
        if ((a.released || a.noOutput) && a.admission.clearOutput(a.token, a.generation)) {
            a.cleared = true
            attempts.remove(a.token, a)
        }
        // False/throw/hung release and pending journal commits retain both token
        // and handle. A later poll/new engine retries the SAME output, not a key.
    }
}

/** May only be thrown after native partial-construction cleanup is confirmed. */
internal class QuiescentPreparationFailure(cause: Exception) : Exception(cause)
