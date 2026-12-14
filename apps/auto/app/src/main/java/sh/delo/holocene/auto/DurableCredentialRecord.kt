package sh.delo.holocene.auto

import java.io.File
import java.io.FileOutputStream
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption

internal class NativeDurabilityUnavailable : Exception("Native durability unavailable")

/** Fault seam wraps the actual file operations, not a fake store that only fails before write. */
internal open class DurableFileOps {
    open fun open(file: File) = FileOutputStream(file)
    open fun write(stream: FileOutputStream, bytes: ByteArray) { stream.write(bytes) }
    open fun sync(stream: FileOutputStream) { stream.fd.sync() }
    open fun close(stream: FileOutputStream) { stream.close() }
    open fun rename(from: File, to: File) {
        Files.move(from.toPath(), to.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }
    open fun syncExisting(file: File) { FileChannel.open(file.toPath(), StandardOpenOption.WRITE).use { it.force(true) } }
    open fun syncDirectory(directory: File) {
        FileChannel.open(directory.toPath(), StandardOpenOption.READ).use { it.force(true) }
    }
    open fun delete(file: File) { Files.deleteIfExists(file.toPath()) }
}

/**
 * Android AtomicFile.finishWrite logs and swallows sync/close/rename failures (API 35 source).
 * This replacement reports every boundary. Custody is published only AFTER payload durability.
 * Directory sync is required, not treated as an optional success on unsupported filesystems.
 */
internal open class DurableCredentialRecord(private val file: File, private val io: DurableFileOps = DurableFileOps()) : CredentialRecord {
    internal fun presenceRecord(): CredentialRecord = DurableCredentialRecord(File(file.path + ".seen"), io)
    override fun read(): ByteArray? {
        if (!file.exists()) return null
        // A prior rename may have reached cache while its directory fsync failed. Re-acknowledge
        // both the current inode and its directory before any caller can consume these bytes.
        try {
            io.syncExisting(file)
            io.syncDirectory(file.parentFile!!)
        } catch (_: Exception) { throw NativeDurabilityUnavailable() }
        return file.inputStream().use { stream ->
            val out = java.io.ByteArrayOutputStream()
            val chunk = ByteArray(1024)
            while (out.size() <= 4096) {
                val n = stream.read(chunk)
                if (n < 0) break
                out.write(chunk, 0, n)
            }
            require(out.size() <= 4096)
            out.toByteArray()
        }
    }
    override fun write(bytes: ByteArray) {
        require(bytes.size <= 4096 && file.parentFile!!.isDirectory)
        val pending = File(file.path + ".pending")
        var stream: FileOutputStream? = null
        try {
            stream = io.open(pending)
            io.write(stream, bytes)
            io.sync(stream)
            io.close(stream)
            stream = null
            io.rename(pending, file)
            io.syncDirectory(file.parentFile!!)
        } catch (_: Exception) {
            // No secret-bearing cause/text. Never pretend readable page cache acknowledges durability.
            throw IllegalStateException("Native durable write unavailable")
        } finally {
            try { stream?.close() } catch (_: Exception) { }
        }
    }
    override fun delete() {
        io.delete(File(file.path + ".pending"))
        io.delete(file)
        io.syncDirectory(file.parentFile!!)
    }
}
