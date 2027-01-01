package sh.delo.holocene.auto

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

/** Where a durable output intent is in its life. Only [CLOSED] lets a receipt for its generation through. */
internal enum class LeaseState {
    /** The durable token exists; nothing has been queued yet. */
    RESERVED,
    /** The clip sits in the speech queue. No native object exists. */
    QUEUED,
    /** A player owns the bytes: a native handle exists, is being prepared or may still appear. */
    HANDED,
    /** Confirmed gone: either never handed off, or the real handle's release was confirmed. */
    CLOSED,
}

/**
 * One durable output intent for one exact generation. Only [AutoWithdrawalController] mints them. A lease
 * closes exactly once, and the journal token is released only after that: by [discard] (nothing ever reached a
 * player) or by [confirmReleased] (the player holds positive confirmation that its handle is gone).
 */
internal class AudioLease internal constructor(
    private val owner: AutoWithdrawalController, val token: String, val generationId: String,
) {
    private var state = LeaseState.RESERVED
    private var release: (() -> Boolean)? = null
    private var retained = false
    private var retrying = false

    @Synchronized fun state(): LeaseState = state
    val live: Boolean @Synchronized get() = state != LeaseState.CLOSED

    /** The host put the clip in the speech queue. False when the lease is no longer usable. */
    @Synchronized fun queued(): Boolean {
        if (state != LeaseState.RESERVED) return false
        state = LeaseState.QUEUED; return true
    }

    /** The player is about to prepare the bytes. A closed (or already handed) lease can never play. */
    @Synchronized fun handedOff(): Boolean {
        if (state != LeaseState.RESERVED && state != LeaseState.QUEUED) return false
        state = LeaseState.HANDED; return true
    }

    /** The real handle exists; this is how it is released, also by the controller after the player is gone. */
    @Synchronized fun attach(release: () -> Boolean) {
        if (state == LeaseState.HANDED && this.release == null) this.release = release
    }

    /** Nothing was ever handed to a player (a refused, superseded or dropped clip). */
    fun discard(): Boolean {
        synchronized(this) {
            if (state == LeaseState.CLOSED || state == LeaseState.HANDED) return false
            state = LeaseState.CLOSED
        }
        owner.leaseClosed(this)
        return true
    }

    /**
     * The player's POSITIVE confirmation that the output this lease covers is gone (handle released, or no
     * handle ever existed). An exception, a timeout or an orphaned handle is never confirmation. Idempotent.
     */
    fun confirmReleased(): Boolean {
        synchronized(this) {
            if (state == LeaseState.CLOSED) return true
            if (state != LeaseState.HANDED) return false
            state = LeaseState.CLOSED
        }
        owner.leaseClosed(this)
        return true
    }

    /** A release failed or its player is gone: the controller keeps retrying it, never the lease's owner alone. */
    fun retain() { synchronized(this) { if (state == LeaseState.HANDED) retained = true } }

    /** A handle exists and its release was refused: it may still be sounding. */
    internal fun stuck(): Boolean = synchronized(this) { state == LeaseState.HANDED && retained }

    internal fun needsRetry(): Boolean = synchronized(this) { state == LeaseState.HANDED && retained && release != null && !retrying }

    /** Controller-side retry of an attached, unconfirmed release. True only when it was confirmed. */
    internal fun retryRelease(): Boolean {
        val attempt = claimRetry() ?: return state() == LeaseState.CLOSED
        return try {
            if (try { attempt() } catch (_: Throwable) { false }) confirmReleased() else false
        } finally { finishRetry() }
    }

    /** Claim before calling the player; never hold the lease monitor during a possibly hung release. */
    private fun claimRetry(): (() -> Boolean)? = synchronized(this) {
        if (state != LeaseState.HANDED || retrying) return@synchronized null
        val attempt = release ?: return@synchronized null
        retrying = true
        attempt
    }

    private fun finishRetry() { synchronized(this) { retrying = false } }
}

/**
 * The native audio authority for ONE enrolled scope (route + enrollment + journal). It is the only trust root
 * for [WithdrawalAdmission] on the native path: the page may signal that something changed, never what is true.
 *
 * Threading: [reserve], [maintain] and every journal/network call run on [io], never on the caller. The
 * player-release retries run on [blocking]. Nothing here waits on either, so a blocked network, disk or player
 * can delay a receipt but never the UI, stop or destroy. V2 has a cancellable one-shot deadline:
 * expiry notifies the output fence without network/disk work. Live outputs renew on the worker before expiry.
 */
internal class AutoWithdrawalController(
    private val journal: AutoWithdrawalJournal,
    override val routeId: String,
    override val enrollmentId: String,
    private val io: Executor,
    private val blocking: Executor,
    private val deadlines: WithdrawalDeadlineScheduler = NativeWithdrawalDeadlines,
) : WithdrawalAuthority {
    override val wireVersion get() = journal.wireVersion
    override val installationId get() = journal.installationId
    private val leases = ConcurrentHashMap<String, AudioLease>()
    private val unflushed = ConcurrentHashMap.newKeySet<AudioLease>()
    private val listeners = CopyOnWriteArraySet<() -> Unit>()
    private val maintenance = AtomicBoolean(false)
    private val acknowledging = AtomicBoolean(false)
    private val closed = AtomicBoolean(false)
    @Volatile private var trusted: String? = null
    @Volatile private var timed: TimedWithdrawalSnapshot? = null
    private val trustLock = Any()
    private val deadlineGate = WithdrawalAdmission(this)
    private var cancelDeadline: (() -> Unit)? = null
    private var deadlineEpoch = 0L
    private var cancelRenewal: (() -> Unit)? = null
    private var renewalEpoch = 0L
    @Volatile private var deadGone = false
    @Volatile private var deadWaiting = false
    private var deadRetries = 3 // io worker only

    /** Nonblocking: the latest snapshot that was fetched AND durably committed, or null (deny). */
    override fun readSnapshot(): String? = trusted
    override fun readTimedSnapshot(): TimedWithdrawalSnapshot? = timed

    /** Called on the io worker after every refresh outcome, trusted or not. Listeners must hop threads themselves. */
    fun addListener(listener: () -> Unit) { listeners.add(listener) }
    fun removeListener(listener: () -> Unit) { listeners.remove(listener) }

    /**
     * Fetch, validate and commit a fresh snapshot, then record a durable output token for [generation], and
     * hand the lease to [deliver] (null = denied). Runs entirely on the io worker; [deliver] runs there too.
     * The token is durable before the caller may queue, prepare or hand off a single byte.
     */
    fun reserve(generation: AudioGeneration, bytes: ByteArray, channel: String, deliver: (AudioLease?) -> Unit) {
        val job = Runnable {
            val lease = try { reserveNow(generation, bytes, channel) } catch (_: Throwable) { null }
            try { deliver(lease) } catch (_: Throwable) { lease?.discard() }
        }
        if (closed.get()) { deliver(null); return }
        try { io.execute(job) } catch (_: RejectedExecutionException) { deliver(null) }
    }

    private fun reserveNow(generation: AudioGeneration, bytes: ByteArray, channel: String): AudioLease? {
        if (closed.get()) return null
        val raw = journal.refreshed()
        setTrust(raw)
        if (raw == null) return null
        val token = UUID.randomUUID().toString().replace("-", "")
        if (!journal.reserve(token, generation, bytes, channel)) return null
        val lease = AudioLease(this, token, generation.generationId)
        leases[token] = lease
        if (closed.get()) { lease.discard(); return null } // replaced while the snapshot was being fetched
        synchronized(trustLock) { scheduleRenewal() }
        return lease
    }

    /**
     * Explicit first contact with the source, called by native composition and never by the constructor. It reads
     * and validates the existing journal; it can only append history. A missing, corrupt, foreign or regressed
     * store simply leaves trust null (deny): nothing is ever reset, recreated or discarded here.
     */
    fun bootstrap() = maintain()

    /**
     * Output tokens of a process that was killed mid-clip: nobody is left to confirm those players, so the journal
     * releases them once [OutputProcess] proves they are gone. Before the refresh, which then compacts the journal,
     * and before the receipts, which then go out. While it cannot be proven (an earlier process still dying) it asks
     * a few more times by itself, and after that at the next maintenance.
     */
    private fun releaseDead() {
        if (deadGone) return
        val wait = journal.releaseDead()
        if (wait == 0L) deadGone = true
        else if (!deadWaiting && (wait != null || deadRetries-- > 0)) {
            deadWaiting = true
            deadlines.after(wait ?: OutputProcess.SETTLE_MS) { deadWaiting = false; maintain() }
        }
    }

    /**
     * Event / explicit retry: refresh trust, finish journal releases, drain eligible receipts, retry stuck handles.
     * After [close] trust stays gone, but output this controller started is still followed to its confirmed release.
     */
    fun maintain() {
        if (!maintenance.compareAndSet(false, true)) return
        try {
            io.execute {
                maintenance.set(false)
                try { maintainNow() } catch (_: Throwable) { }
            }
        } catch (_: RejectedExecutionException) { maintenance.set(false) }
    }

    private fun maintainNow() {
        releaseDead()
        if (!closed.get()) setTrust(journal.refreshed())
        flush()
        retryHandles()
    }

    /** Journal releases first, then receipts: a receipt needs a zero-outstanding-token journal. */
    private fun flush() {
        for (lease in unflushed.toList()) {
            if (leases[lease.token] !== lease) { unflushed.remove(lease); continue }
            if (journal.released(lease.token, lease.generationId)) { unflushed.remove(lease); leases.remove(lease.token, lease) }
        }
        acknowledge()
    }

    /**
     * One receipt per io job, so a backlog never holds up a reservation by more than one request. None while output
     * lives on a lease: a slow receipt could delay its renewal and cut the clip. Closing that output flushes again.
     */
    private fun acknowledge() {
        if (deadlineGate.leaseMillis() != null && outputNeedsTrust()) return
        if (journal.retryReceipts(limit = 1) == 0) return
        if (!acknowledging.compareAndSet(false, true)) return
        try {
            io.execute { acknowledging.set(false); try { acknowledge() } catch (_: Throwable) { } }
        } catch (_: RejectedExecutionException) { acknowledging.set(false) }
    }

    private fun retryHandles() {
        for (lease in leases.values) {
            if (!lease.needsRetry()) continue
            try { blocking.execute { lease.retryRelease() } } catch (_: RejectedExecutionException) { }
        }
    }

    private fun setTrust(raw: String?): Unit = synchronized(trustLock) {
        cancelDeadline?.invoke(); cancelDeadline = null
        val epoch = ++deadlineEpoch
        trusted = if (closed.get()) null else raw
        timed = if (trusted == null) null else journal.timedCurrent()
        if (trusted == null) deadlineGate.invalidate() else if (!deadlineGate.snapshot(trusted!!)) {
            trusted = null; timed = null
        }
        val wait = deadlineGate.nextCheckMillis()
        if (wait == 0L) { trusted = null; timed = null; deadlineGate.invalidate() }
        else if (wait != null) {
            cancelDeadline = deadlines.after(wait) {
                synchronized(trustLock) {
                    if (epoch == deadlineEpoch && !closed.get()) setTrust(trusted)
                }
            }
        }
        scheduleRenewal()
        for (listener in listeners) try { listener() } catch (_: Throwable) { }
    }

    /** Output that still needs a lease. A stuck handle is already stopped and only waits for its release. */
    private fun outputNeedsTrust() = leases.values.any { it.live && !it.stuck() }

    /** Under trustLock. False once a stop, an expiry or any newer trust decision overtook this renewal. */
    private fun renewalCurrent(epoch: Long) = epoch == renewalEpoch && !closed.get() && trusted != null &&
        deadlineGate.isAvailable() && outputNeedsTrust()

    /**
     * Called under trustLock. One authenticated refresh halfway through the lease, only while output needs it, and
     * re-armed only by the trust decision that refresh leads to. Invalidated trust is never revived.
     */
    private fun scheduleRenewal() {
        cancelRenewal?.invoke(); cancelRenewal = null
        val epoch = ++renewalEpoch
        if (closed.get() || trusted == null || !outputNeedsTrust()) return
        val delay = (deadlineGate.leaseMillis() ?: return) / 2
        // A lease this short was not extended by the last refresh: let it end instead of asking ever faster.
        if (delay < MIN_RENEWAL_DELAY_MS) return
        cancelRenewal = deadlines.after(delay) {
            synchronized(trustLock) {
                if (!renewalCurrent(epoch)) return@after
                cancelRenewal = null
                try { io.execute { renew(epoch) } } catch (_: RejectedExecutionException) { setTrust(null) }
            }
        }
    }

    /** On the io worker. One lost request may be repeated, but only inside the lease that is still valid. */
    private fun renew(epoch: Long) {
        repeat(2) { attempt ->
            if (!renewalWanted(epoch)) return
            val raw = try { journal.refreshed() } catch (_: Throwable) { null }
            if (raw != null || attempt == 1) {
                finishRenewal(epoch, raw)
                return
            }
        }
    }

    // Each lock sits in its own small function: two in one method make a release build that ART refuses to load.
    private fun renewalWanted(epoch: Long): Boolean = synchronized(trustLock) { renewalCurrent(epoch) }

    private fun finishRenewal(epoch: Long, raw: String?) {
        synchronized(trustLock) { if (renewalCurrent(epoch)) setTrust(raw) }
    }

    internal fun leaseClosed(lease: AudioLease) {
        // A lease this controller did not mint, or a second copy for the same token, can release nothing.
        if (leases[lease.token] !== lease) return
        synchronized(trustLock) { if (!outputNeedsTrust()) scheduleRenewal() }
        unflushed.add(lease)
        try {
            io.execute { try { flush() } catch (_: Throwable) { } }
        } catch (_: RejectedExecutionException) { }
    }

    /** Leases still waiting in the speech queue: the host reconciles them against the queue's live clips. */
    fun queuedLeases(): List<AudioLease> = leases.values.filter { it.state() == LeaseState.QUEUED }

    /** True while any handle of this process (whichever player or host made it) has an unconfirmed release. */
    fun stuckHandles(): Boolean = leases.values.any { it.stuck() }

    /** True while a player still owns bytes of this controller, whether or not a release was already refused. */
    fun handlesOutstanding(): Boolean = leases.values.any { it.state() == LeaseState.HANDED }

    /** Every lease that is not yet confirmed closed in the journal (diagnostics and tests). */
    fun outstandingLeases(): List<AudioLease> = leases.values.toList()

    /** Tokens still durably outstanding for this scope (includes ones minted by an earlier process). */
    fun outstandingTokens(): Map<String, String>? = journal.outstanding()

    fun close() { closed.set(true); setTrust(null) }

    companion object {
        private const val MIN_RENEWAL_DELAY_MS = 100L

        fun create(source: AutoWithdrawalSource, store: AutoWithdrawalStore): AutoWithdrawalController {
            val (io, pool) = NativeWorkers.shared()
            return AutoWithdrawalController(AutoWithdrawalJournal(source, store), source.routeId, source.enrollmentId, io, pool)
        }
    }
}

/** Daemon workers for native audio authority: one serial lane for journal+network, a pool for handle releases. */
internal object NativeWorkers {
    private val io: ExecutorService by lazy {
        Executors.newSingleThreadExecutor { Thread(it, "auto-withdrawal-io").apply { isDaemon = true } }
    }
    private val pool: ExecutorService by lazy {
        Executors.newCachedThreadPool { Thread(it, "auto-audio-release").apply { isDaemon = true } }
    }
    fun shared(): Pair<Executor, Executor> = io to pool
    fun releasePool(): Executor = pool
}
