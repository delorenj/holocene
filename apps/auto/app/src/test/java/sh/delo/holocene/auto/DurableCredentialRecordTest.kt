package sh.delo.holocene.auto

import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.junit.Assert.*
import org.junit.Test

/** Real Linux file operations through the SAME wrapper; faults at actual sync/close/rename/dir edges. */
class DurableCredentialRecordTest {
    private class FaultOps : DurableFileOps() {
        var edge = ""
        var after = true
        val calls = ArrayList<String>()
        private fun hit(name: String, operation: () -> Unit) {
            calls.add(name)
            if (edge == name && !after) throw java.io.IOException("synthetic I/O fault")
            operation()
            if (edge == name && after) throw java.io.IOException("synthetic I/O fault")
        }
        override fun open(file: File): FileOutputStream { calls.add("open"); return super.open(file) }
        override fun write(stream: FileOutputStream, bytes: ByteArray) = hit("write") { super.write(stream, bytes) }
        override fun sync(stream: FileOutputStream) = hit("sync") { super.sync(stream) }
        override fun close(stream: FileOutputStream) = hit("close") { super.close(stream) }
        override fun rename(from: File, to: File) = hit("rename") { super.rename(from, to) }
        override fun syncDirectory(directory: File) = hit("directory") { super.syncDirectory(directory) }
    }
    private class Keys : CredentialCipher {
        var key: SecretKey? = null
        var bad = false
        override fun exists() = key != null
        override fun encrypt(clear: ByteArray) = Cipher.getInstance("AES/GCM/NoPadding").run {
            if (key == null) key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            init(Cipher.ENCRYPT_MODE, key); iv + doFinal(clear)
        }
        override fun decrypt(sealed: ByteArray) = Cipher.getInstance("AES/GCM/NoPadding").run {
            check(!bad)
            init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed.copyOfRange(0, 12)))
            doFinal(sealed, 12, sealed.size - 12)
        }
        override fun delete() { key = null; bad = false }
    }
    private val credential = DeviceCredential.orNull("auto-" + "a".repeat(32), "synthetic-durable-" + "d".repeat(40))!!
    private fun folder() = Files.createTempDirectory("holoc107-durable-").toFile()

    @Test fun actualWrapperReportsBeforeAndAfterDurabilityFailuresAndNeverPublishesComplete() {
        for (edge in listOf("sync", "close", "rename", "directory")) for (after in listOf(false, true)) {
            val dir = folder()
            try {
                val ops = FaultOps().apply { this.edge = edge; this.after = after }
                val record = DurableCredentialRecord(File(dir, "ciphertext"), ops)
                val journal = DurableCredentialRecord(File(dir, "custody"))
                val cipher = Keys()
                val store = EncryptedCredentialStore(record, cipher, journal)
                assertFalse(store.install(credential))
                assertTrue(ops.calls.contains(edge))
                assertSame(EnrolledCredential.Unusable, store.read())
                val reopened = EncryptedCredentialStore(DurableCredentialRecord(File(dir, "ciphertext")), cipher, journal)
                assertSame(EnrolledCredential.Unusable, reopened.read())
                assertEquals(CustodyStage.UNCERTAIN, reopened.custody()!!.stage)
                assertEquals("a".repeat(32), reopened.handles().last().requestId)
                var rotated = false
                assertFalse(reopened.reset { rotated = true })
                assertFalse(rotated)
                for (file in dir.listFiles()!!) assertFalse(String(file.readBytes(), Charsets.ISO_8859_1).contains(credential.secret))
            } finally { dir.deleteRecursively() }
        }
    }

    @Test fun failedResetJournalCommitDoesNotDeleteKeysOrPayloadAndMarkerRetryStaysClosed() {
        for (edge in listOf("sync", "close", "rename", "directory")) {
            val dir = folder()
            try {
                val journalOps = FaultOps()
                val record = DurableCredentialRecord(File(dir, "ciphertext"))
                val journal = DurableCredentialRecord(File(dir, "custody"), journalOps)
                val cipher = Keys()
                val store = EncryptedCredentialStore(record, cipher, journal)
                assertTrue(store.install(credential))
                val previous = record.read()!!
                cipher.bad = true
                journalOps.edge = edge
                var rotations = 0
                assertFalse(store.reset { rotations++ })
                assertEquals(0, rotations); assertTrue(cipher.exists())
                assertArrayEquals(previous, record.read())
                val reopened = EncryptedCredentialStore(record, cipher, journal)
                assertNull(AutoCredentialResolver(reopened) { credential }.resolve())
                journalOps.edge = ""
                assertTrue(reopened.reset { rotations++ })
                assertEquals(1, rotations)
                assertFalse(cipher.exists())
                assertNull(AutoCredentialResolver(reopened) { credential }.resolve())
                assertEquals("a".repeat(32), reopened.handles().first().requestId)
            } finally { dir.deleteRecursively() }
        }
    }

    @Test fun finalJournalPublicationAndReopenRequireAcknowledgedDurability() {
        for (edge in listOf("rename", "directory")) for (after in listOf(false, true)) {
            val dir = folder()
            try {
                var finalWrite = false
                var faultTriggered = false
                val ops = object : DurableFileOps() {
                    override fun write(stream: FileOutputStream, bytes: ByteArray) {
                        finalWrite = String(bytes, Charsets.ISO_8859_1).contains("ENROLLED")
                        super.write(stream, bytes)
                    }
                    override fun rename(from: File, to: File) {
                        if (finalWrite && edge == "rename" && !after) { faultTriggered = true; throw java.io.IOException() }
                        super.rename(from, to)
                        if (finalWrite && edge == "rename" && after) { faultTriggered = true; throw java.io.IOException() }
                    }
                    override fun syncDirectory(directory: File) {
                        if (finalWrite && edge == "directory" && !after) { faultTriggered = true; throw java.io.IOException() }
                        super.syncDirectory(directory)
                        if (finalWrite && edge == "directory" && after) { faultTriggered = true; throw java.io.IOException() }
                    }
                }
                val key = Keys()
                val store = EncryptedCredentialStore(DurableCredentialRecord(File(dir, "ciphertext")), key,
                    DurableCredentialRecord(File(dir, "custody"), ops))
                assertFalse(store.install(credential))
                assertTrue("final journal fault reached", faultTriggered)
                assertSame(EnrolledCredential.Unusable, store.read())
                val identity = object : EnrollmentIdentity {
                    override fun publicKey() = error("network prohibited")
                    override fun sign(transcript: ByteArray) = error("network prohibited")
                }
                for (recoveryEdge in listOf("file", "directory")) {
                    var journalConfirmed = false
                    val recoveryOps = object : DurableFileOps() {
                        override fun syncExisting(file: File) {
                            if (file.name == "custody") {
                                journalConfirmed = true
                                if (recoveryEdge == "file") throw java.io.IOException()
                            }
                            super.syncExisting(file)
                        }
                        override fun syncDirectory(directory: File) {
                            if (journalConfirmed && recoveryEdge == "directory") throw java.io.IOException()
                            super.syncDirectory(directory)
                        }
                    }
                    val broken = EncryptedCredentialStore(DurableCredentialRecord(File(dir, "ciphertext")), key,
                        DurableCredentialRecord(File(dir, "custody"), recoveryOps))
                    assertSame(EnrolledCredential.Unusable, broken.read())
                    assertEquals(EnrollmentPhase.STORAGE_UNUSABLE,
                        AutoEnrollmentController(identity, EnrollmentTransport { _, _ -> error("network prohibited") }, broken).state().phase)
                    assertTrue(journalConfirmed)
                }
                val calls = mutableListOf<String>()
                val healthyOps = object : DurableFileOps() {
                    override fun syncExisting(file: File) { super.syncExisting(file); if (file.name == "custody") calls.add("file") }
                    override fun syncDirectory(directory: File) { super.syncDirectory(directory); if (calls.lastOrNull() == "file") calls.add("directory") }
                }
                val recovered = EncryptedCredentialStore(DurableCredentialRecord(File(dir, "ciphertext")), key,
                    DurableCredentialRecord(File(dir, "custody"), healthyOps))
                val result = recovered.read()
                assertTrue(calls.containsAll(listOf("file", "directory")))
                val phase = AutoEnrollmentController(identity, EnrollmentTransport { _, _ -> error("network prohibited") }, recovered).state().phase
                if (edge == "rename" && !after) {
                    assertSame(EnrolledCredential.Unusable, result)
                    assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, phase)
                } else {
                    assertTrue(result is EnrolledCredential.Available)
                    assertEquals(EnrollmentPhase.COMPLETE, phase)
                }
            } finally { dir.deleteRecursively() }
        }
    }

    @Test fun resetNeverDeletesAValidCredentialWhenPayloadDurabilityCannotBeConfirmed() {
        for (edge in listOf("file", "directory")) {
            val dir = folder()
            try {
                val key = Keys(); val payload = File(dir, "ciphertext"); val journal = File(dir, "custody")
                assertTrue(EncryptedCredentialStore(DurableCredentialRecord(payload), key, DurableCredentialRecord(journal)).install(credential))
                var confirming = false
                val ops = object : DurableFileOps() {
                    override fun syncExisting(file: File) {
                        if (file == payload) { confirming = true; if (edge == "file") throw java.io.IOException() }
                        super.syncExisting(file)
                    }
                    override fun syncDirectory(directory: File) {
                        if (confirming && edge == "directory") throw java.io.IOException()
                        super.syncDirectory(directory)
                    }
                }
                val reopened = EncryptedCredentialStore(DurableCredentialRecord(payload, ops), key, DurableCredentialRecord(journal))
                var rotated = false
                assertFalse(reopened.reset { rotated = true })
                assertTrue(confirming); assertFalse(rotated); assertTrue(payload.exists()); assertTrue(key.exists())
                val healthy = EncryptedCredentialStore(DurableCredentialRecord(payload), key, DurableCredentialRecord(journal))
                assertTrue(healthy.read() is EnrolledCredential.Available)
            } finally { dir.deleteRecursively() }
        }
    }

    @Test fun successfulPayloadDurabilitySequenceAndEncryptedReopenAreRealIoNotPrewriteMock() {
        val dir = folder()
        try {
            val ops = FaultOps()
            val record = DurableCredentialRecord(File(dir, "ciphertext"), ops)
            val journal = DurableCredentialRecord(File(dir, "custody"))
            val cipher = Keys()
            assertTrue(EncryptedCredentialStore(record, cipher, journal).install(credential))
            assertTrue(ops.calls.windowed(6).contains(listOf("open", "write", "sync", "close", "rename", "directory")))
            val reopened = EncryptedCredentialStore(DurableCredentialRecord(File(dir, "ciphertext")), cipher,
                DurableCredentialRecord(File(dir, "custody")))
            assertEquals(credential.deviceId, (reopened.read() as EnrolledCredential.Available).credential.deviceId)
        } finally { dir.deleteRecursively() }
    }
}
