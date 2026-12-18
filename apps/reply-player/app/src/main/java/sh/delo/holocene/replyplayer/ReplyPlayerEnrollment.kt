package sh.delo.holocene.replyplayer

import okhttp3.OkHttpClient
import android.content.Context
import java.io.File
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.util.concurrent.ConcurrentHashMap

/** Explicit first-enrollment operation. Never called by the service or normal reads.
 * The caller must establish externally that this is a genuinely new installation;
 * an erased application data directory cannot itself prove first enrollment.
 * A failure after the marker is written stays poisoned and requires external recovery.
 */
fun interface ReplyFirstEnrollmentGuard {
    /** Atomically and durably consume the sole first-enrollment claim, outside app data.
     * Must return false for any prior claim, loss, uncertainty or existing installation.
     * A successful claim is irreversible even if bootstrap subsequently fails. */
    fun claim(route: String, enrollment: String): Boolean
}

object ReplyPlayerEnrollment {
    fun bootstrap(context: Context, config: ReplyPlayerAuthorityConfig, guard: ReplyFirstEnrollmentGuard) =
        bootstrap(context.filesDir, config, OkHttpClient(), guard)

    internal fun bootstrap(filesDir: File, config: ReplyPlayerAuthorityConfig, http: OkHttpClient, guard: ReplyFirstEnrollmentGuard) {
        val store = AtomicAdmissionStore(File(filesDir, "withdrawal-ledger"), config.route, config.enrollment)
        val authority = HttpReplyAuthority(config, http)
        store.bootstrap { commit ->
            authority.snapshotUse { raw, _ ->
                val validator = ReplyAdmission(config.route, config.enrollment, null, store)
                try {
                    val ledger = validator.initialLedger(raw)
                    check(guard.claim(config.route, config.enrollment))
                    commit(ledger)
                } finally { validator.close() }
            }
        }
    }
}

/** Marker-first v2 journal. Missing, partial or unknown state is never initialized on read.
 *
 * The atomic rename in [publish] is the only commit point, so a `.new` file beside a valid
 * marker and a valid ledger is never authoritative: it is residue of an ordinary save that
 * was killed or failed before the rename. Under the store lock, [load] and [save] discard
 * that residue and carry on with the ledger that is already committed. Nothing is adopted
 * from it, reset or rewritten. Every other unexpected state still denies and is left
 * untouched: a `.bak`, a `.new` that is not a plain file, and a `.new` beside a missing or
 * wrong marker or a missing, empty, damaged or foreign ledger. First enrollment
 * ([bootstrap]) never recovers anything and refuses if any journal file exists.
 *
 * [beforeCommit] is a test seam only. It runs after the `.new` file is durable and before
 * the rename; the production composition never passes one. */
internal class AtomicAdmissionStore(private val file: File, private val route: String, private val enrollment: String,
                                    private val beforeCommit: () -> Unit = {}) : AdmissionStore {
    init { require(validId(route) && validId(enrollment)) }
    override val coordinationKey: Any = file.canonicalPath
    private val marker = File(file.path + ".enrollment")
    private val pending = File(file.path + ".new")
    private val backup = File(file.path + ".bak")
    private val lock = locks.computeIfAbsent(file.canonicalPath) { Any() }
    private val scope = "reply-enrollment-v1\n$route\n$enrollment\n".toByteArray(Charsets.UTF_8)
    private fun syncDir() { FileChannel.open(requireNotNull(file.parentFile).toPath(), StandardOpenOption.READ).use { it.force(true) } }
    private fun checkMarker() { check(marker.isFile && marker.length() == scope.size.toLong() && marker.readBytes().contentEquals(scope)) }
    /** Anything at the path counts, including a dangling symlink, which CREATE_NEW also refuses. */
    private fun present(f: File) = Files.exists(f.toPath(), LinkOption.NOFOLLOW_LINKS)
    private fun checkNoBackup() { check(!present(backup)) }
    private fun checkNoPartial() { check(!present(pending) && !present(backup)) }
    fun bootstrap(initial: ((ByteArray) -> Unit) -> Unit) {
        synchronized(lock) {
            require(requireNotNull(file.parentFile).isDirectory)
            check(!file.exists() && !marker.exists() && !present(pending) && !present(backup))
        }
        var committed = false
        initial { initialBytes -> synchronized(lock) {
            check(!committed)
            val validator = ReplyAdmission(route, enrollment, null, this)
            try { validator.validateLedger(initialBytes) } finally { validator.close() }
            check(!file.exists() && !marker.exists() && !present(pending) && !present(backup))
            FileChannel.open(marker.toPath(), StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE).use { channel ->
                val buffer = java.nio.ByteBuffer.wrap(scope)
                while (buffer.hasRemaining()) channel.write(buffer)
                channel.force(true)
            }
            syncDir()
            checkMarker(); check(!file.exists()); checkNoPartial()
            publish(initialBytes)
            committed = true
        } }
        check(committed)
    }
    private fun readLedger(): ByteArray {
        check(file.isFile && file.length() in 1..MAX_LEDGER.toLong())
        return file.inputStream().use { input ->
            val out = java.io.ByteArrayOutputStream(); val buffer = ByteArray(8192)
            while (true) { val n = input.read(buffer); if (n < 0) break
                require(out.size() + n <= MAX_LEDGER); out.write(buffer, 0, n) }
            out.toByteArray()
        }
    }
    /** Caller holds the lock and has passed [checkMarker] and [checkNoBackup]. Discards a stale
     * `.new` only when the committed ledger decodes for exactly this scope; otherwise throws and
     * leaves every file as found. */
    private fun discardStalePending(current: ByteArray) {
        if (!present(pending)) return
        val validator = ReplyAdmission(route, enrollment, null, this)
        try { validator.validateLedger(current) } finally { validator.close() }
        check(Files.isRegularFile(pending.toPath(), LinkOption.NOFOLLOW_LINKS))
        Files.delete(pending.toPath())
    }
    override fun load(): ByteArray = synchronized(lock) {
        checkMarker(); checkNoBackup()
        val bytes = readLedger()
        discardStalePending(bytes)
        bytes
    }
    override fun save(bytes: ByteArray) {
        synchronized(lock) {
            checkMarker(); checkNoBackup(); check(file.isFile)
            require(bytes.size in 1..MAX_LEDGER)
            if (present(pending)) discardStalePending(readLedger())
            // Identical bytes are already committed: nothing to rewrite or fsync.
            if (file.length() == bytes.size.toLong() && readLedger().contentEquals(bytes)) return
            publish(bytes)
        }
    }
    private fun publish(bytes: ByteArray) {
        require(bytes.size in 1..MAX_LEDGER)
        var created = false; var committed = false
        try {
            FileChannel.open(pending.toPath(), StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE).use { channel ->
                created = true
                val buffer = java.nio.ByteBuffer.wrap(bytes)
                while (buffer.hasRemaining()) channel.write(buffer)
                channel.force(true)
            }
            syncDir()
            beforeCommit()
            Files.move(pending.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            committed = true
            syncDir()
        } catch (e: Throwable) {
            // A failure that did not kill the process removes its own residue; only a file this call created.
            if (created && !committed) try { Files.deleteIfExists(pending.toPath()) } catch (s: Throwable) { e.addSuppressed(s) }
            throw e
        }
    }
    companion object {
        private const val MAX_LEDGER = 32 * 1024 * 1024 + 32
        private val locks = ConcurrentHashMap<String, Any>()
    }
}
