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
    fun load(): ByteArray
    fun save(bytes: ByteArray)
}

/** Only explicit native provisioning may create a journal. This class never creates a missing ledger. */
internal class AutoWithdrawalFileStore(private val file: File) : AutoWithdrawalStore {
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
    fun snapshot(): String?
    fun receipt(value: NativeWithdrawalReceipt): Boolean
}

internal class HttpAutoWithdrawalSource(private val transport: NativeWithdrawalTransport) : AutoWithdrawalSource {
    override val routeId get() = transport.routeId
    override val enrollmentId get() = transport.enrollmentId
    override fun snapshot() = transport.snapshot()
    override fun receipt(value: NativeWithdrawalReceipt) = transport.receipt(value)
}

private data class AutoLedger(val history: List<String>, val outputs: Map<String, String>, val echoed: Set<String>)

/**
 * Serialized durable facts only. Not a playback controller: callers must not send a receipt
 * until every queue/preparation/native handle is represented by an intent and confirmed released.
 * Unknown durable tokens deliberately survive reconstruction and cannot be discarded by this API.
 */
internal class AutoWithdrawalJournal(private val source: AutoWithdrawalSource, private val store: AutoWithdrawalStore) {
    private val route = source.routeId
    private val enrollment = source.enrollmentId
    private val mutex = locks.computeIfAbsent(store.coordinationKey) { Any() }

    private class Reader(override val routeId: String, override val enrollmentId: String) : WithdrawalAuthority {
        var raw = ""
        override fun readSnapshot() = raw
    }
    private data class Replayed(val gate: WithdrawalAdmission, val observed: Set<String>,
                                val requests: Map<String, NativeWithdrawalReceipt>)

    private fun replay(ledger: AutoLedger): Replayed {
        val reader = Reader(route, enrollment)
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
        val raw = try { source.snapshot() } catch (_: Exception) { null } ?: return null
        return synchronized(mutex) {
            try {
                val old = decode(store.load())
                val history = if (old.history.lastOrNull() == raw) old.history else old.history + raw
                val next = old.copy(history = history)
                replay(next)
                if (history !== old.history) store.save(encode(next))
                raw
            } catch (_: Exception) { null }
        }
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
     * Retry only recorded, observed-active and now withdrawn identities without an outstanding token. Eligibility
     * is decided and the echo is recorded under the monitor; the receipt POST itself runs outside it. A token can
     * never appear for an already withdrawn generation ([reserve] replays the same history and refuses it), so the
     * eligibility read cannot be invalidated while the request is in flight.
     */
    fun retryReceipts(): Int {
        val eligible = eligibleReceipts()
        var count = 0
        for (request in eligible) {
            val echoed = try { source.receipt(request) } catch (_: Exception) { false }
            if (echoed && recordReceipt(request)) count++
        }
        return count
    }

    private fun eligibleReceipts(): List<NativeWithdrawalReceipt> = synchronized(mutex) {
            try {
                val old = decode(store.load()); val state = replay(old)
                state.requests.values.filter { it.requestId !in old.echoed && it.generation in state.observed &&
                    it.generation !in old.outputs.values }
            } catch (_: Exception) { emptyList() }
        }

    private fun recordReceipt(request: NativeWithdrawalReceipt): Boolean = synchronized(mutex) {
        try {
            val old = decode(store.load()); val state = replay(old)
            if (state.requests[request.requestId] != request || request.requestId in old.echoed ||
                request.generation !in state.observed || request.generation in old.outputs.values) return@synchronized false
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
