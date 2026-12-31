package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test
import java.security.MessageDigest

class AutoWithdrawalJournalTest {
    private class Store : AutoWithdrawalStore {
        override val coordinationKey = Any()
        var bytes = AutoWithdrawalJournal.initialBytes("car", "device")
        var failSave = false
        override fun load() = bytes.copyOf()
        override fun save(bytes: ByteArray) { if (failSave) error("disk unavailable"); this.bytes = bytes.copyOf() }
    }
    private class Source : AutoWithdrawalSource {
        override val routeId = "car"; override val enrollmentId = "device"
        var raw: String? = null; var echo = true
        val receipts = mutableListOf<NativeWithdrawalReceipt>()
        override fun snapshot() = raw
        override fun receipt(value: NativeWithdrawalReceipt): Boolean { receipts.add(value); return echo }
    }
    private val audio = "synthetic audio".toByteArray()
    private val sha = MessageDigest.getInstance("SHA-256").digest(audio).joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun active(rev: Int, gen: String) = """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"device","revision":$rev,"active":[{"channel":"replies","key":"replies/a.ogg","generation":"$gen","sha256":"$sha","size":${audio.size},"published_at":"2026-12-17T00:00:00Z"}],"withdrawals":[]}"""
    private fun withdrawn(rev: Int, gen: String, request: String = "r1") = """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"device","revision":$rev,"active":[],"withdrawals":[{"request_id":"$request","channel":"replies","key":"replies/a.ogg","generation":"$gen"}]}"""
    private fun generation(gen: String) = AudioGeneration(gen, "replies/a.ogg", sha, audio.size.toLong(), "car", "device", 0)

    @Test fun pruningPreservesRollbackBindingWithdrawalAndRestartProtection() {
        val store = Store(); val source = Source(); var journal = AutoWithdrawalJournal(source, store)
        source.raw = active(1, "g1"); assertTrue(journal.refresh())
        repeat(300) { n -> source.raw = active(n + 2, "g1"); assertTrue(journal.refresh()) }
        assertTrue("unchanged active history stays small", store.bytes.size < 4000)
        journal = AutoWithdrawalJournal(source, store)
        source.raw = active(1, "g1"); assertFalse(journal.refresh())
        source.raw = active(302, "g1").replace(sha, "0".repeat(64)); assertFalse(journal.refresh())
        source.raw = withdrawn(302, "g1"); assertTrue(journal.refresh())
        assertEquals(1, journal.retryReceipts())
        source.raw = withdrawn(303, "g1"); assertTrue(journal.refresh())
        assertTrue(store.bytes.size < 4000)
        journal = AutoWithdrawalJournal(source, store)
        source.raw = active(304, "g1"); assertFalse(journal.refresh())
        source.raw = withdrawn(301, "g1"); assertFalse(journal.refresh())
    }

    @Test fun pruningKeepsUnacknowledgedReceiptAcrossRestart() {
        val store = Store(); val source = Source(); var journal = AutoWithdrawalJournal(source, store)
        source.raw = active(1, "g1"); assertTrue(journal.refresh())
        source.echo = false
        repeat(100) { n -> source.raw = withdrawn(n + 2, "g1"); assertTrue(journal.refresh()) }
        assertEquals(0, journal.retryReceipts())
        journal = AutoWithdrawalJournal(source, store); source.echo = true
        assertEquals(1, journal.retryReceipts())
        assertEquals("g1", source.receipts.last().generation)
        assertEquals(0, journal.retryReceipts())
    }

    @Test fun pruningKeepsOutstandingTokenAcrossRestart() {
        val store = Store(); val source = Source(); var journal = AutoWithdrawalJournal(source, store)
        source.raw = active(1, "g1"); assertTrue(journal.refresh())
        assertTrue(journal.reserve("killed-process", generation("g1"), audio, "replies"))
        repeat(100) { n -> source.raw = withdrawn(n + 2, "g1"); assertTrue(journal.refresh()) }
        journal = AutoWithdrawalJournal(source, store)
        assertEquals(mapOf("killed-process" to "g1"), journal.outstanding())
        assertEquals(0, journal.retryReceipts())
        assertTrue(journal.released("killed-process", "g1"))
        assertEquals(1, journal.retryReceipts())
    }

    @Test fun restartOutstandingOutputAndRetryAfterEchoFailure() {
        val store = Store(); val source = Source(); var journal = AutoWithdrawalJournal(source, store)
        source.raw = active(1, "g1"); assertTrue(journal.refresh())
        assertTrue(journal.reserve("token1", generation("g1"), audio, "replies"))
        source.raw = withdrawn(2, "g1"); assertTrue(journal.refresh())
        assertEquals(0, journal.retryReceipts()); assertTrue(source.receipts.isEmpty())
        journal = AutoWithdrawalJournal(source, store)
        assertEquals(0, journal.retryReceipts()); assertFalse(journal.released("wrong", "g1"))
        assertTrue(journal.released("token1", "g1"))
        source.echo = false; assertEquals(0, journal.retryReceipts()); assertEquals(1, source.receipts.size)
        journal = AutoWithdrawalJournal(source, store); source.echo = true
        assertEquals(1, journal.retryReceipts()); assertEquals(2, source.receipts.size)
        assertEquals(0, journal.retryReceipts())
        source.raw = active(3, "g2"); assertTrue(journal.refresh())
        assertFalse(journal.reserve("old", generation("g1"), audio, "replies"))
        assertTrue(journal.reserve("new", generation("g2"), audio, "replies"))
    }

    @Test fun successfulPostIsRetriedWhenEchoCannotBePersisted() {
        val store = Store(); val source = Source(); var journal = AutoWithdrawalJournal(source, store)
        source.raw = active(1, "g1"); assertTrue(journal.refresh())
        source.raw = withdrawn(2, "g1"); assertTrue(journal.refresh())

        store.failSave = true
        assertEquals("a POST alone is not a durable echo", 0, journal.retryReceipts())
        assertEquals(1, source.receipts.size)
        journal = AutoWithdrawalJournal(source, store)
        store.failSave = false
        assertEquals("reopened journal retries the same request", 1, journal.retryReceipts())
        assertEquals(source.receipts[0], source.receipts[1])
        assertEquals(0, journal.retryReceipts())
        assertEquals(2, source.receipts.size)
    }

    @Test fun unseenAndCorruptionNeverProduceReceipt() {
        val store = Store(); val source = Source(); val journal = AutoWithdrawalJournal(source, store)
        source.raw = withdrawn(2, "g1"); assertTrue(journal.refresh())
        assertEquals(0, journal.retryReceipts()); assertTrue(source.receipts.isEmpty())
        store.bytes[store.bytes.lastIndex] = (store.bytes.last().toInt() xor 1).toByte()
        source.raw = active(3, "g2"); assertFalse(journal.refresh())
        assertFalse(journal.reserve("new", generation("g2"), audio, "replies"))
        assertEquals(0, journal.retryReceipts())
    }

    @Test fun atomicFileStoreReopensAndRejectsWrongScope() {
        val directory = java.nio.file.Files.createTempDirectory("auto-journal-test-").toFile()
        val file = java.io.File(directory, "journal")
        file.writeBytes(AutoWithdrawalJournal.initialBytes("car", "device"))
        val source = Source(); val journal = AutoWithdrawalJournal(source, AutoWithdrawalFileStore(file))
        source.raw = active(1, "g1"); assertTrue(journal.refresh())
        assertTrue(journal.reserve("pending", generation("g1"), audio, "replies"))
        source.raw = withdrawn(2, "g1"); assertTrue(journal.refresh())
        val reopened = AutoWithdrawalJournal(source, AutoWithdrawalFileStore(file))
        assertEquals(0, reopened.retryReceipts()); assertTrue(reopened.released("pending", "g1"))
        assertEquals(1, reopened.retryReceipts())
        val wrong = object : AutoWithdrawalSource {
            override val routeId = "other"; override val enrollmentId = "device"
            override fun snapshot() = source.raw
            override fun receipt(value: NativeWithdrawalReceipt) = true
        }
        assertFalse(AutoWithdrawalJournal(wrong, AutoWithdrawalFileStore(file)).refresh())
    }

    @Test fun realProducerWireIsDurablyReplayed() {
        val process = ProcessBuilder("/usr/bin/python3", "-B", java.io.File("../tests/native_withdrawal_producer_fixture.py").absolutePath)
            .redirectErrorStream(true).start()
        val lines = process.inputStream.bufferedReader().readLines(); assertEquals(lines.joinToString("\n"), 0, process.waitFor())
        val raw = lines.map { String(java.util.Base64.getDecoder().decode(it), Charsets.UTF_8) }
        val source = Source(); val store = Store(); var journal = AutoWithdrawalJournal(source, store)
        source.raw = raw[0]; assertTrue(journal.refresh())
        val obj = StrictJson.parse(raw[0]) as Map<*, *>; val entry = (obj["active"] as List<*>).single() as Map<*, *>
        val gen = entry["generation"] as String
        assertTrue(journal.reserve("actual", generation(gen), audio, "replies"))
        source.raw = raw[1]; assertTrue(journal.refresh()); assertEquals(0, journal.retryReceipts())
        journal = AutoWithdrawalJournal(source, store); assertTrue(journal.released("actual", gen))
        assertEquals(1, journal.retryReceipts()); assertEquals(gen, source.receipts.single().generation)
    }
}
