package sh.delo.holocene.replyplayer

import okhttp3.Call
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** Native custody owns this gate and MUST perform every local credential transition through replace.
 * No credential storage, enrollment, fallback or registry mutation is performed here. */
class ReplyCredentialGate private constructor(val route: String, val enrollment: String) {
    companion object {
        private val scopes = java.util.concurrent.ConcurrentHashMap<Pair<String, String>, ReplyCredentialGate>()
        /** One gate for this enrollment per process, including across Service replacements. */
        fun forScope(route: String, enrollment: String): ReplyCredentialGate {
            require(validId(route) && validId(enrollment))
            return scopes.computeIfAbsent(route to enrollment) { ReplyCredentialGate(route, enrollment) }
        }
    }
    private val lock = ReentrantLock()
    private var epoch = 0L
    private var secret: String? = null
    private val calls = mutableSetOf<Call>()

    fun <T> locked(block: () -> T): T = lock.withLock(block)
    /** The owner performs its durable custody transition inside this same fence. */
    fun <T> change(block: () -> T): T = lock.withLock {
        epoch = Math.addExact(epoch, 1)
        calls.forEach { it.cancel() }; calls.clear()
        secret = null
        try { block() } catch (e: Throwable) {
            epoch = Math.addExact(epoch, 1)
            calls.forEach { it.cancel() }; calls.clear(); secret = null
            throw e
        }
    }
    /** Every replacement (even identical bytes/reference) is a new epoch; null revokes. */
    fun replace(value: String?) = change {
        if (value != null) require(Regex("[\\x21-\\x7e]{32,256}").matches(value) && !value.startsWith("op://"))
        secret = value
    }
    internal fun admit(build: (String) -> Call): CredentialLease = lock.withLock {
        val value = secret ?: error("credential unavailable")
        val call = build(value)
        calls.add(call)
        CredentialLease(call, this, epoch)
    }
    internal fun <T> current(call: Call, generation: Long, block: () -> T): T = lock.withLock {
        check(generation == epoch && !call.isCanceled() && calls.contains(call))
        block()
    }
    internal fun <T> sameEpoch(generation: Long, block: () -> T): T = lock.withLock {
        check(generation == epoch && secret != null)
        block()
    }
    internal fun release(call: Call) = lock.withLock { calls.remove(call); Unit }
    override fun toString() = "ReplyCredentialGate(<redacted>)"
}
internal class CredentialLease(val call: Call, private val gate: ReplyCredentialGate, private val epoch: Long) : AutoCloseable {
    fun <T> current(block: () -> T): T = gate.current(call, epoch, block)
    fun <T> sameEpoch(block: () -> T): T = gate.sameEpoch(epoch, block)
    override fun close() = gate.release(call)
}
