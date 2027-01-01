package sh.delo.holocene.auto

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/** Non-secret scope ledger. Missing is an error, never an empty enrollment. */
internal interface AutoWithdrawalStore {
    val coordinationKey: Any
    /** Tells a dead process's tokens from a living one's. Null: no such proof, so unknown tokens stay. */
    val process: OutputProcess? get() = null
    fun load(): ByteArray
    fun save(bytes: ByteArray)
}

/** Only explicit native provisioning may create a journal. This class never creates a missing ledger. */
internal class AutoWithdrawalFileStore(
    private val file: File, override val process: OutputProcess = OutputProcess.of(file),
) : AutoWithdrawalStore {
    override val coordinationKey: Any = file.canonicalPath
    override fun load(): ByteArray {
        require(file.isFile && file.length() in 1..MAX_LEDGER.toLong())
        return file.readBytes().also { require(it.size <= MAX_LEDGER) }
    }
    override fun save(bytes: ByteArray) {
        require(file.isFile && bytes.size <= MAX_LEDGER)
        val directory = requireNotNull(file.canonicalFile.parentFile)
        val temp = File.createTempFile(".auto-withdrawal-", ".pending", directory)
        try {
            temp.outputStream().use { it.write(bytes); it.fd.sync() }
            Files.move(temp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            java.nio.channels.FileChannel.open(directory.toPath(), StandardOpenOption.READ).use { it.force(true) }
        } finally { if (temp.exists()) temp.delete() }
    }
}

private const val MAX_LEDGER = 32 * 1024 * 1024

/** A blocking authority is safe only on the scope's single worker, never on the policy/UI thread. */
internal interface AutoWithdrawalSource {
    val routeId: String
    val enrollmentId: String
    val wireVersion: String get() = "earshot-withdrawal.v1"
    val installationId: String? get() = null
    fun snapshot(): String?
    /** V2 implementers must capture timing before I/O. A cached read returns its ORIGINAL envelope. */
    fun timedSnapshot(): TimedWithdrawalSnapshot? = null
    fun receipt(value: NativeWithdrawalReceipt): Boolean
}

internal class HttpAutoWithdrawalSource(
    private val transport: NativeWithdrawalTransport,
    override val installationId: String? = null,
    override val wireVersion: String = "earshot-withdrawal.v1",
    clock: WithdrawalClock = SystemWithdrawalClock,
) : AutoWithdrawalSource {
    private val clock = WithdrawalClockHistory(clock)
    init {
        require(wireVersion in setOf("earshot-withdrawal.v1", "earshot-withdrawal.v2"))
        require(wireVersion != "earshot-withdrawal.v2" ||
            (installationId != null && Regex("[A-Za-z0-9_-]{1,128}").matches(installationId)))
    }
    override val routeId get() = transport.routeId
    override val enrollmentId get() = transport.enrollmentId
    override fun snapshot() = if (wireVersion == "earshot-withdrawal.v1") transport.snapshot() else null
    override fun timedSnapshot() = if (wireVersion == "earshot-withdrawal.v2") transport.timedSnapshotV2(clock) else null
    override fun receipt(value: NativeWithdrawalReceipt) = transport.receipt(value)
}

private data class AutoLedger(val history: List<String>, val outputs: Map<String, String>, val echoed: Set<String>)

/**
 * Serialized durable facts only. Not a playback controller: callers must not send a receipt
 * until every queue/preparation/native handle is represented by an intent and confirmed released.
 * Unknown durable tokens deliberately survive reconstruction. Only [releaseDead] may drop one without its player's
 * confirmation, and only with [OutputProcess]'s proof that the process holding that player is gone.
 */
internal class AutoWithdrawalJournal(private val source: AutoWithdrawalSource, private val store: AutoWithdrawalStore) {
    private val route = source.routeId
    private val enrollment = source.enrollmentId
    private val mutex = locks.computeIfAbsent(store.coordinationKey) { Any() }
    val wireVersion get() = source.wireVersion
    val installationId get() = source.installationId
    @Volatile private var live: TimedWithdrawalSnapshot? = null
    private var lastClock: Pair<Long, Long>? = null
    private var lastTiming: WithdrawalTiming? = null
    private var clockFailed = false
    private var leaseStamp: Pair<Long, Long>? = null
    private var leaseTiming: WithdrawalTiming? = null
    private val v2 = source.wireVersion == "earshot-withdrawal.v2"
    /** Receipts that failed in this process, by the order they failed in: they go behind every other one. */
    private val postponed = mutableMapOf<String, Long>()
    private var failures = 0L

    fun timedCurrent(): TimedWithdrawalSnapshot? = live
    private class Reader(override val routeId: String, override val enrollmentId: String,
                         override val installationId: String?, override val wireVersion: String) : WithdrawalAuthority {
        var timed: TimedWithdrawalSnapshot? = null
        override fun readTimedSnapshot() = timed
        var raw = ""
        override fun readSnapshot() = raw
    }
    private data class Replayed(val gate: WithdrawalAdmission, val observed: Set<String>,
                                val requests: Map<String, NativeWithdrawalReceipt>)

    private fun replay(ledger: AutoLedger): Replayed {
        val reader = Reader(route, enrollment, installationId, wireVersion)
        val gate = WithdrawalAdmission(reader)
        val observed = mutableSetOf<String>()
        val requests = mutableMapOf<String, NativeWithdrawalReceipt>()
        for (raw in ledger.history) {
            reader.raw = raw
            require(gate.snapshot(raw))
            val obj = StrictJson.parse(raw) as Map<*, *>
            for (a in obj["active"] as List<*>) observed.add((a as Map<*, *>)["generation"] as String)
            for (entry in obj["withdrawals"] as List<*>) {
                val w = entry as Map<*, *>
                val value = NativeWithdrawalReceipt(route, enrollment, w["request_id"] as String,
                    w["channel"] as String, w["key"] as String, w["generation"] as String)
                require(requests.put(value.requestId, value).let { it == null || it == value })
            }
        }
        // History establishes identity/revision facts ONLY. No monotonic validity survives reconstruction.
        reader.timed = live?.takeIf { it.raw == ledger.history.lastOrNull() }
        require(ledger.outputs.values.all { it in observed })
        require(ledger.echoed.all { it in requests })
        return Replayed(gate, observed, requests)
    }

    /**
     * The full history is validated and committed before it can authorize any bytes. The network read happens
     * OUTSIDE the journal monitor: a hung producer must never hold up [reserve] or [released]. Returns the exact
     * committed snapshot, or null (offline, unknown scope, regression, corrupt or missing store: all deny).
     */
    fun refreshed(): String? {
        val timed: TimedWithdrawalSnapshot?
        val raw: String?
        try {
            timed = if (wireVersion == "earshot-withdrawal.v2") source.timedSnapshot() else null
            raw = if (wireVersion == "earshot-withdrawal.v2") timed?.raw else source.snapshot()
        } catch (_: Exception) { live = null; return null }
        if (raw == null) { live = null; return null }
        return synchronized(mutex) {
            try {
                if (timed != null) {
                    require(!clockFailed)
                    val before = lastClock
                    if (before != null && timed.timing !== lastTiming &&
                        (timed.timing.startWall < before.first || timed.timing.startElapsed < before.second)) {
                        clockFailed = true
                        error("clock rollback between requests")
                    }
                    val now = timed.timing.checkpoint() ?: run { clockFailed = true; error("clock rollback") }
                    if (before != null && (now.first < before.first || now.second < before.second)) {
                        clockFailed = true
                        error("clock rollback between responses")
                    }
                    lastTiming = timed.timing; lastClock = now
                }
                val old = decode(store.load())
                val history = if (old.history.lastOrNull() == raw) old.history else old.history + raw
                val next = old.copy(history = history)
                val validated = replay(next) // durable anti-rollback, immutability and semantic equivalence
                val stamp = validated.gate.leaseIdentity()
                val originalTiming = if (stamp != null && timed != null) {
                    if (stamp == leaseStamp) requireNotNull(leaseTiming)
                    else {
                        // A restart cannot revive the last persisted lease from another boot/process.
                        // Obtain a newly ISSUED authenticated lease; never re-anchor old cached wire.
                        val persisted = replay(old).gate.leaseIdentity()
                        require(persisted == null || stamp.first > persisted.first)
                        timed.timing
                    }
                } else null
                live = originalTiming?.let { TimedWithdrawalSnapshot(raw, it) }
                val gate = replay(next).gate
                require(gate.isAvailable()) // delayed arrival cannot acquire a lease
                val compacted = prune(next)
                replay(compacted) // Never persist a ledger that cannot establish its own facts.
                if (compacted != old) store.save(encode(compacted))
                leaseStamp = stamp; leaseTiming = originalTiming
                raw
            } catch (_: Exception) { live = null; null }
        }
    }

    /**
     * Drops what no later decision needs. The newest snapshot always stays, so every older one keeps being refused.
     *
     * V1 lists every withdrawal forever, and a clip's facts go once its withdrawal is echoed. V2 lists only what this
     * install has not acknowledged, and the producer never activates a generation twice, so a clip missing from the
     * newest `active` cannot play again: of the older snapshots only those proving an outstanding token stay.
     */
    private fun prune(ledger: AutoLedger): AutoLedger {
        if (ledger.history.size < 2) return ledger
        fun entries(raw: String, key: String): List<Map<*, *>> =
            (StrictJson.parse(raw) as Map<*, *>)[key].let { it as List<*> }.map { it as Map<*, *> }
        val newest = ledger.history.last()
        val active = entries(newest, "active").associateBy { it["generation"] as String }
        val withdrawals = entries(newest, "withdrawals").associateBy { it["request_id"] as String }
        val echoedGenerations = withdrawals.values.filter { it["request_id"] in ledger.echoed }
            .map { it["generation"] as String }.toSet()
        val outstanding = ledger.outputs.values.toSet()
        val retained = ledger.history.dropLast(1).filter { raw ->
            val olderActive = entries(raw, "active")
            val olderWithdrawals = entries(raw, "withdrawals")
            olderActive.any { entry ->
                val generation = entry["generation"] as String
                active[generation] != entry && (generation in outstanding || (!v2 && generation !in echoedGenerations))
            } || (!v2 && olderWithdrawals.any { withdrawals[it["request_id"] as String] != it })
        } + newest
        val listed = retained.flatMap { raw -> entries(raw, "withdrawals").map { it["request_id"] as String } }.toSet()
        return ledger.copy(history = retained, echoed = ledger.echoed.filter { it in listed }.toSet())
    }

    fun refresh(): Boolean = refreshed() != null

    /** Tokens that are still durably outstanding, or null when the store cannot be trusted. */
    fun outstanding(): Map<String, String>? = synchronized(mutex) {
        try { val old = decode(store.load()); replay(old); old.outputs } catch (_: Exception) { null }
    }

    /** Before any queue, prepare, native handoff or possible playback. */
    fun reserve(token: String, generation: AudioGeneration, bytes: ByteArray, channel: String): Boolean = synchronized(mutex) {
        try {
            require(Regex("[A-Za-z0-9_-]{1,128}").matches(token))
            val old = decode(store.load()); val replay = replay(old)
            require(token !in old.outputs && replay.gate.permitsCurrent(generation, bytes, channel))
            require(store.process?.mint(token) != false)
            store.save(encode(old.copy(outputs = old.outputs + (token to generation.generationId))))
            true
        } catch (_: Exception) { false }
    }

    /** Only the holder of the real output may call this after positive release confirmation. */
    fun released(token: String, generation: String): Boolean = synchronized(mutex) {
        try {
            val old = decode(store.load()); replay(old)
            require(old.outputs[token] == generation)
            store.save(encode(old.copy(outputs = old.outputs - token)))
            true
        } catch (_: Exception) { false }
    }

    /**
     * Drops the tokens an earlier process left when it was killed mid-clip. 0: none is left. Otherwise the milliseconds
     * until they may go, or null when that cannot be proven now (another process lives, no lock, an unreadable store).
     */
    fun releaseDead(): Long? = synchronized(mutex) {
        try {
            val process = store.process ?: return@synchronized 0L
            val old = decode(store.load()); replay(old)
            if (old.outputs.keys.all { process.minted(it) }) return@synchronized 0L
            val wait = process.settleMillis()
            if (wait == 0L) store.save(encode(old.copy(outputs = old.outputs.filterKeys { process.minted(it) })))
            wait
        } catch (_: Exception) { null }
    }

    /**
     * Send up to [limit] receipts for recorded withdrawals without an outstanding token. Eligibility is decided and
     * the echo is recorded under the monitor; the receipt POST itself runs outside it. A token can never appear for
     * an already withdrawn generation ([reserve] replays the same history and refuses it), so the eligibility read
     * cannot be invalidated while the request is in flight.
     *
     * The first failure ends the pass and that receipt goes last from then on, so an unreachable producer costs one
     * request and one refused receipt cannot hold up the others.
     */
    fun retryReceipts(limit: Int = Int.MAX_VALUE): Int {
        var count = 0
        for (request in eligibleReceipts()) {
            if (count == limit) break
            val echoed = try { source.receipt(request) } catch (_: Exception) { false }
            if (!echoed || !recordReceipt(request)) {
                synchronized(mutex) { postponed[request.requestId] = ++failures }
                break
            }
            count++
        }
        return count
    }

    private fun eligibleReceipts(): List<NativeWithdrawalReceipt> = synchronized(mutex) {
        try {
            val old = decode(store.load()); val state = replay(old)
            val eligible = state.requests.values.filter { it.requestId !in old.echoed && acknowledgeable(it, old, state) }
            postponed.keys.retainAll(eligible.map { it.requestId }.toSet())
            eligible.sortedBy { postponed[it.requestId] ?: 0L }
        } catch (_: Exception) { emptyList() }
    }

    /**
     * No output holds the clip. V2 also acknowledges a clip this install never saw (it was offline): the withdrawal is
     * durably recorded here, and without a receipt it would stay in the install's list forever.
     */
    private fun acknowledgeable(request: NativeWithdrawalReceipt, ledger: AutoLedger, state: Replayed) =
        request.generation !in ledger.outputs.values && (v2 || request.generation in state.observed)

    private fun recordReceipt(request: NativeWithdrawalReceipt): Boolean = synchronized(mutex) {
        try {
            val old = decode(store.load()); val state = replay(old)
            if (state.requests[request.requestId] != request || request.requestId in old.echoed ||
                !acknowledgeable(request, old, state)) return@synchronized false
            store.save(encode(old.copy(echoed = old.echoed + request.requestId)))
            true
        } catch (_: Exception) { false }
    }

    private fun encode(l: AutoLedger): ByteArray {
        val buffer = ByteArrayOutputStream()
        DataOutputStream(buffer).use { out ->
            out.writeUTF("auto-withdrawal-v1"); out.writeUTF(route); out.writeUTF(enrollment)
            out.writeInt(l.history.size)
            l.history.forEach { val b = it.toByteArray(Charsets.UTF_8); require(b.size in 1..1024 * 1024); out.writeInt(b.size); out.write(b) }
            out.writeInt(l.outputs.size); l.outputs.forEach { (token, gen) -> out.writeUTF(token); out.writeUTF(gen) }
            out.writeInt(l.echoed.size); l.echoed.forEach { out.writeUTF(it) }
        }
        val payload = buffer.toByteArray(); require(payload.size <= MAX_LEDGER - 32)
        return payload + MessageDigest.getInstance("SHA-256").digest(payload)
    }
    private fun decode(bytes: ByteArray): AutoLedger {
        require(bytes.size in 33..MAX_LEDGER)
        val raw = bytes.copyOfRange(0, bytes.size - 32)
        require(MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(raw), bytes.copyOfRange(raw.size, bytes.size)))
        val input = DataInputStream(ByteArrayInputStream(raw))
        require(input.readUTF() == "auto-withdrawal-v1" && input.readUTF() == route && input.readUTF() == enrollment)
        fun count() = input.readInt().also { require(it in 0..10000) }
        val history = List(count()) {
            val b = ByteArray(input.readInt().also { require(it in 1..1024 * 1024) }); input.readFully(b)
            Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(b)).toString()
        }
        val outputs = mutableMapOf<String, String>()
        repeat(count()) { val k = input.readUTF(); val v = input.readUTF(); require(outputs.put(k, v) == null) }
        val echoed = mutableSetOf<String>(); repeat(count()) { require(echoed.add(input.readUTF())) }
        require(input.available() == 0)
        return AutoLedger(history, outputs, echoed)
    }

    companion object {
        private val locks = ConcurrentHashMap<Any, Any>()
        /** For explicitly initialized private fixtures or separately authorized enrollment provisioning only. */
        fun initialBytes(route: String, enrollment: String): ByteArray {
            val memory = object : AutoWithdrawalStore { override val coordinationKey = Any(); override fun load() = error("unused"); override fun save(bytes: ByteArray) = Unit }
            val source = object : AutoWithdrawalSource {
                override val routeId = route; override val enrollmentId = enrollment
                override fun snapshot(): String? = null
                override fun receipt(value: NativeWithdrawalReceipt) = false
            }
            require(Regex("[A-Za-z0-9_-]{1,128}").matches(route) && Regex("[A-Za-z0-9_-]{1,128}").matches(enrollment))
            return AutoWithdrawalJournal(source, memory).encode(AutoLedger(emptyList(), emptyMap(), emptySet()))
        }
    }
}
