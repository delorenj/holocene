package sh.delo.holocene.replyplayer

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

/** Authenticated complete wire only. No production source is installed by this ticket. */
internal interface AuthorityEpoch { fun <T> use(block: () -> T): T }
private object UnfencedTestEpoch : AuthorityEpoch { override fun <T> use(block: () -> T) = block() }
internal interface ReplyAuthority {
    fun snapshot(): ByteArray
    fun receipt(body: ByteArray): ByteArray
    fun <T> snapshotUse(block: (ByteArray, AuthorityEpoch) -> T): T = block(snapshot(), UnfencedTestEpoch)
    fun <T> receiptUse(body: ByteArray, block: (ByteArray) -> T): T = block(receipt(body))
}
internal interface AdmissionStore {
    /** Stable file identity in production; private stores default to object identity. */
    val coordinationKey: Any get() = this
    /** null only for an explicitly provisioned new private enrollment. Missing/corrupt runtime state throws. */
    fun load(): ByteArray?
    /** Must return only after durable atomic commit. */
    fun save(bytes: ByteArray)
}
internal fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
    .joinToString("") { "%02x".format(it.toInt() and 255) }

private data class Ledger(val wire: ByteArray, val known: Map<String, Generation>, val retired: Set<String>,
                          val requests: Map<String, Withdrawal>, val observed: Set<String>, val inFlight: Map<String, String>)

internal class ReplyAdmission(private val route: String, private val enrollment: String,
                              private val authority: ReplyAuthority?, private val store: AdmissionStore,
                              private val timeoutMs: Long = 2000) : AutoCloseable {
    private val lane = ConsumerLane.get(store, route, enrollment)
    internal val outputs get() = lane.outputs
    private val closed = AtomicBoolean(false)
    @Volatile private var current: Snapshot? = null
    @Volatile private var currentEpoch: AuthorityEpoch? = null
    @Volatile private var ledger: Ledger? = null
    init { require(validId(route) && validId(enrollment) && timeoutMs in 1..2000) }
    private fun <T> bounded(work: () -> T): T? = lane.bounded(timeoutMs, work)

    @Synchronized fun refresh(): Boolean {
        current = null; currentEpoch = null; ledger = null
        if (closed.get()) return false
        val a = authority ?: return false
        val result = bounded { a.snapshotUse { response, epoch ->
            val raw = response.copyOf()
            val next = decodeSnapshot(raw, route, enrollment)
            val old = store.load()?.let { decodeLedger(it) }
            val previous = old?.let { decodeSnapshot(it.wire, route, enrollment) }
            require(previous == null || next.revision >= previous.revision)
            require(previous == null || next.revision != previous.revision || raw.contentEquals(old.wire))
            val known = old?.known?.toMutableMap() ?: mutableMapOf()
            val retired = old?.retired?.toMutableSet() ?: mutableSetOf()
            val requests = old?.requests?.toMutableMap() ?: mutableMapOf()
            val observed = old?.observed?.toMutableSet() ?: mutableSetOf()
            retired.addAll((previous?.active?.keys ?: emptySet()) - next.active.keys)
            for (w in next.withdrawals) {
                require(requests[w.requestId] == null || requests[w.requestId] == w)
                require(known[w.generation].let { it == null || it.channel == w.channel && it.key == w.key })
                require(requests.values.none { it.generation == w.generation && (it.channel != w.channel || it.key != w.key) })
                requests[w.requestId] = w; retired.add(w.generation)
            }
            for ((gen, g) in next.active) {
                require(gen !in retired && (known[gen] == null || known[gen] == g))
                known[gen] = g; observed.add(gen)
            }
            val updated = Ledger(raw.copyOf(), known, retired, requests, observed, old?.inFlight ?: emptyMap())
            store.save(encodeLedger(updated))
            Triple(next, updated, epoch)
        } } ?: return false
        return try { result.third.use {
            if (closed.get()) false else {
                current = result.first; ledger = result.second; currentEpoch = result.third; true
            }
        } } catch (_: Exception) { false }
    }
    private fun <T> withCurrent(default: T, block: (Snapshot) -> T): T {
        return try {
            val epoch = currentEpoch ?: return default
            epoch.use { current?.let(block) ?: default }
        } catch (_: Exception) { default }
    }
    @Synchronized fun generations(): Map<String, Generation> = withCurrent(emptyMap()) { it.active.values.associateBy { g -> g.key } }
    @Synchronized fun generation(key: String): Generation? = withCurrent(null) { it.active.values.find { g -> g.key == key } }
    @Synchronized fun permits(g: Generation): Boolean = withCurrent(false) { it.active[g.generation] == g }
    @Synchronized fun withdrawals(): List<Withdrawal> = ledger?.requests?.values?.toList() ?: emptyList()
    @Synchronized fun acknowledge(w: Withdrawal): Boolean {
        if (closed.get() || outputs.blocks(w.generation)) return false
        return bounded {
            // Re-read durable intent in the same serialized lane as every engine's
            // refresh/reserve/clear. A new engine's empty local handle proves nothing.
            val l = store.load()?.let { decodeLedger(it) } ?: return@bounded false
            val snapshot = decodeSnapshot(l.wire, route, enrollment)
            if (w.generation !in l.observed || w.generation !in l.retired || l.requests[w.requestId] != w ||
                w.generation in snapshot.active || w.generation in l.inFlight.values || outputs.blocks(w.generation)) return@bounded false
            val body = receipt(w, route, enrollment)
            authority!!.receiptUse(body) { receiptMatches(it, w, route, enrollment) }
        } == true
    }
    internal fun reserveOutput(token: String, g: Generation): Boolean {
        if (closed.get()) return false
        return bounded {
            val old = store.load()?.let { decodeLedger(it) } ?: return@bounded false
            if (closed.get() || old.inFlight.isNotEmpty() || decodeSnapshot(old.wire, route, enrollment).active[g.generation] != g) return@bounded false
            store.save(encodeLedger(old.copy(inFlight = old.inFlight + (token to g.generation))))
            true
        } == true
    }
    internal fun clearOutput(token: String, g: Generation): Boolean = bounded {
        val old = store.load()?.let { decodeLedger(it) } ?: return@bounded false
        val existing = old.inFlight[token]
        if (existing == null) return@bounded true // no native call preceded a failed reserve
        require(existing == g.generation && old.known[g.generation] == g)
        store.save(encodeLedger(old.copy(inFlight = old.inFlight - token)))
        true
    } == true
    // Nonblocking lifecycle fence. Shared journal/native lanes deliberately survive
    // this Service instance until all exact output obligations are quiescent.
    override fun close() { closed.set(true); current = null; ledger = null }

    internal fun initialLedger(raw: ByteArray): ByteArray {
        val snapshot = decodeSnapshot(raw, route, enrollment)
        val requests = snapshot.withdrawals.associateBy { it.requestId }
        val known = snapshot.active
        return encodeLedger(Ledger(raw.copyOf(), known, snapshot.withdrawals.map { it.generation }.toSet(),
            requests, known.keys, emptyMap()))
    }
    internal fun validateLedger(bytes: ByteArray) { decodeLedger(bytes) }

    private fun encodeLedger(l: Ledger): ByteArray {
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).use { out ->
            out.writeUTF("reply-ledger-v2"); out.writeUTF(route); out.writeUTF(enrollment)
            out.writeInt(l.wire.size); out.write(l.wire)
            out.writeInt(l.known.size)
            for (g in l.known.values) { out.writeUTF(g.channel); out.writeUTF(g.key); out.writeUTF(g.generation); out.writeUTF(g.sha256); out.writeLong(g.size); out.writeUTF(g.publishedAt) }
            out.writeInt(l.retired.size); l.retired.forEach { out.writeUTF(it) }
            out.writeInt(l.requests.size)
            for (w in l.requests.values) { out.writeUTF(w.requestId); out.writeUTF(w.channel); out.writeUTF(w.key); out.writeUTF(w.generation) }
            out.writeInt(l.observed.size); l.observed.forEach { out.writeUTF(it) }
            out.writeInt(l.inFlight.size); l.inFlight.forEach { (token, gen) -> out.writeUTF(token); out.writeUTF(gen) }
        }
        val raw = bytes.toByteArray(); require(raw.size <= 32 * 1024 * 1024)
        return raw + MessageDigest.getInstance("SHA-256").digest(raw)
    }
    private fun decodeLedger(bytes: ByteArray): Ledger {
        require(bytes.size in 33..32 * 1024 * 1024 + 32)
        val raw = bytes.copyOfRange(0, bytes.size - 32)
        require(MessageDigest.getInstance("SHA-256").digest(raw).contentEquals(bytes.copyOfRange(raw.size, bytes.size)))
        val input = DataInputStream(ByteArrayInputStream(raw))
        fun count(): Int = input.readInt().also { require(it in 0..100000) }
        require(input.readUTF() == "reply-ledger-v2" && input.readUTF() == route && input.readUTF() == enrollment)
        val wire = ByteArray(input.readInt().also { require(it in 1..1024 * 1024) }); input.readFully(wire)
        val snap = decodeSnapshot(wire, route, enrollment)
        val known = mutableMapOf<String, Generation>()
        repeat(count()) {
            val g = Generation(input.readUTF(), input.readUTF(), input.readUTF(), input.readUTF(), input.readLong(), input.readUTF())
            identity(g.channel, g.key, g.generation); require(g.size in 0..50L * 1024 * 1024 && Regex("[a-f0-9]{64}").matches(g.sha256)); g.publishedMillis
            require(known.put(g.generation, g) == null)
        }
        val retired = mutableSetOf<String>(); repeat(count()) { require(retired.add(input.readUTF().also { require(validId(it)) })) }
        val requests = mutableMapOf<String, Withdrawal>()
        repeat(count()) {
            val w = Withdrawal(input.readUTF(), input.readUTF(), input.readUTF(), input.readUTF())
            identity(w.channel, w.key, w.generation); require(validId(w.requestId) && requests.put(w.requestId, w) == null && w.generation in retired)
        }
        val observed = mutableSetOf<String>(); repeat(count()) { val gen = input.readUTF(); require(observed.add(gen) && gen in known) }
        val inFlight = mutableMapOf<String, String>()
        repeat(count()) { val token = input.readUTF(); val gen = input.readUTF(); require(validId(token) && gen in known && gen in observed && inFlight.put(token, gen) == null) }
        require(input.available() == 0 && snap.active.keys.none { it in retired } && snap.active.all { known[it.key] == it.value })
        return Ledger(wire, known, retired, requests, observed, inFlight)
    }
}
