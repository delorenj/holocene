package sh.delo.holocene.auto

import java.io.File
import java.io.RandomAccessFile
import java.nio.channels.FileChannel
import java.nio.channels.FileLock
import java.util.concurrent.ConcurrentHashMap

/**
 * Which process minted an output token, and when a token from another process is certainly silent.
 *
 * A clip's player is a [android.media.MediaPlayer]: a native player in the system's media service that lives only
 * as long as the app process holding its binder handle. So a token is safe to release, with nobody left to confirm
 * it, when all three hold:
 *
 *  1. This process did not mint it ([mint] remembers each one, across a replaced controller too). A token of a living
 *     process is released only by its own player's confirmation, never here.
 *  2. This process holds the kernel lock beside the journal. Each process takes it on first use and never lets go, and
 *     the kernel frees it only when that process ends. Holding it proves that every earlier holder is dead.
 *  3. [SETTLE_MS] passed since then. The kernel drops a dead process's binder handles just after its files, and the
 *     media service then destroys the player, which takes milliseconds. Android promises no upper bound, but a media
 *     service too stalled to do that is also not decoding: the output buffer holds well under a second of sound.
 *
 * If the lock cannot be taken, tokens simply stay, as before.
 */
internal class OutputProcess(
    private val lockFile: File,
    private val elapsedMs: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private val minted = ConcurrentHashMap.newKeySet<String>()
    private var held: Pair<FileChannel, FileLock>? = null
    private var heldSince = 0L

    /**
     * Before the token is durable, so no moment exists in which this process's own token looks foreign. False when
     * another process holds the lock: that one could take this token for a dead one's, so the clip may not play.
     */
    fun mint(token: String): Boolean = claim() && minted.add(token)

    fun minted(token: String): Boolean = token in minted

    /** Milliseconds until tokens of earlier processes may go: 0 is now, null is not provable (yet). */
    @Synchronized fun settleMillis(): Long? =
        if (claim()) (SETTLE_MS - (elapsedMs() - heldSince)).coerceAtLeast(0) else null

    @Synchronized private fun claim(): Boolean {
        if (held != null) return true
        var channel: FileChannel? = null
        return try {
            channel = RandomAccessFile(lockFile, "rw").channel
            val lock = channel.tryLock()
            if (lock == null) { channel.close(); return false }
            held = channel to lock // kept for the life of the process: closing any handle to the file would free it
            heldSince = elapsedMs()
            true
        } catch (_: Exception) { try { channel?.close() } catch (_: Exception) { }; false }
    }

    /** What the kernel does when the process ends. For tests only: a real process never lets go. */
    @Synchronized internal fun died() { held?.first?.close(); held = null }

    companion object {
        const val SETTLE_MS = 5_000L
        private val all = ConcurrentHashMap<String, OutputProcess>()
        /** One per journal in a process: the lock belongs to the process, not to whoever opened the journal. */
        fun of(journal: File): OutputProcess =
            all.computeIfAbsent(journal.canonicalPath) { OutputProcess(File("$it.process")) }
    }
}
