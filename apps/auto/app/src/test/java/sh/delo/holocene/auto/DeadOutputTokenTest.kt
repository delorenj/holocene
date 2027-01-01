package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** HOLOC-156: a clip cut off by an app kill must not hold its withdrawal and journal entry forever. */
class DeadOutputTokenTest {
    @get:Rule val tmp = TemporaryFolder()
    private val audio = Fx.audio("clip")
    private var elapsed = 1_000L

    private inner class Source : AutoWithdrawalSource {
        override val routeId = "car"; override val enrollmentId = "device"
        var raw: String? = active(1, "g1"); val receipts = mutableListOf<String>()
        override fun snapshot() = raw
        override fun receipt(value: NativeWithdrawalReceipt): Boolean { receipts.add(value.generation); return true }
    }
    private class Deadlines : WithdrawalDeadlineScheduler {
        val waiting = mutableListOf<Pair<Long, () -> Unit>>()
        override fun after(millis: Long, action: () -> Unit): () -> Unit { waiting.add(millis to action); return {} }
        fun fire() = waiting.removeAt(0).second()
    }
    private val source = Source()
    private val file by lazy { File(tmp.newFolder(), "withdrawal.journal").also { it.writeBytes(AutoWithdrawalJournal.initialBytes("car", "device")) } }

    private fun active(rev: Int, gen: String) = """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"device","revision":$rev,"active":[{"channel":"replies","key":"replies/a.ogg","generation":"$gen","sha256":"${Fx.sha(audio)}","size":${audio.size},"published_at":"2026-12-31T00:00:00Z"}],"withdrawals":[]}"""
    private fun withdrawn(rev: Int, gen: String) = """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"device","revision":$rev,"active":[],"withdrawals":[{"request_id":"r1","channel":"replies","key":"replies/a.ogg","generation":"$gen"}]}"""

    /** One app process: its own memory, its own hold on the kernel lock. */
    private inner class App {
        val process = OutputProcess(File(file.path + ".process")) { elapsed }
        val deadlines = Deadlines()
        fun controller() = AutoWithdrawalController(AutoWithdrawalJournal(source, AutoWithdrawalFileStore(file, process)),
            "car", "device", Fx.inline, Fx.inline, deadlines)
        fun play(c: AutoWithdrawalController): AudioLease {
            var lease: AudioLease? = null
            c.reserve(Fx.generation("g1", "replies/a.ogg", audio), audio, "replies") { lease = it }
            return lease!!.also { assertTrue(it.handedOff()) }
        }
    }

    @Test fun aKillMidClipEndsWithTheReceiptSentAndACompactJournal() {
        val first = App(); val before = first.controller()
        before.bootstrap(); first.play(before)
        source.raw = withdrawn(2, "g1"); before.maintain()
        assertEquals("the clip may still sound", emptyList<String>(), source.receipts)
        first.process.died()

        val second = App(); val after = second.controller()
        after.bootstrap()
        assertEquals("its player has not had time to go", 1, after.outstandingTokens()!!.size)
        assertEquals(emptyList<String>(), source.receipts)
        assertEquals(OutputProcess.SETTLE_MS, second.deadlines.waiting.single().first)

        val held = file.length()
        elapsed += OutputProcess.SETTLE_MS; second.deadlines.waiting.single().second()
        assertEquals(emptyMap<String, String>(), after.outstandingTokens())
        assertEquals(listOf("g1"), source.receipts)
        after.maintain()
        assertTrue("the old snapshot is gone", file.length() < held)
        assertEquals("sent once", listOf("g1"), source.receipts)
    }

    @Test fun aReplacedControllerOfThisProcessKeepsItsClip() {
        val app = App(); val before = app.controller()
        before.bootstrap(); val lease = app.play(before)
        source.raw = withdrawn(2, "g1")
        elapsed += OutputProcess.SETTLE_MS * 10
        before.close(); val after = app.controller(); after.bootstrap(); after.maintain()
        assertEquals(1, after.outstandingTokens()!!.size)
        assertEquals(emptyList<String>(), source.receipts)
        assertTrue(lease.confirmReleased()); after.maintain()
        assertEquals(listOf("g1"), source.receipts)
    }

    @Test fun nothingIsReleasedWhileTheOtherProcessLives() {
        val first = App(); val before = first.controller()
        before.bootstrap(); first.play(before)
        source.raw = withdrawn(2, "g1")
        val second = App(); val after = second.controller()
        after.bootstrap(); elapsed += OutputProcess.SETTLE_MS * 10; after.maintain()
        assertEquals(1, after.outstandingTokens()!!.size)
        assertEquals(emptyList<String>(), source.receipts)

        first.process.died(); second.deadlines.fire()
        assertEquals("the wait starts when the lock is won", 1, after.outstandingTokens()!!.size)
        elapsed += OutputProcess.SETTLE_MS; second.deadlines.fire()
        assertEquals("no outside event was needed", listOf("g1"), source.receipts)
    }

    @Test fun aProcessWithoutTheLockPlaysNothingAndStopsAsking() {
        val first = App(); val before = first.controller(); before.bootstrap(); first.play(before)
        val second = App(); val after = second.controller(); after.bootstrap()
        var answered = false
        after.reserve(Fx.generation("g1", "replies/a.ogg", audio), audio, "replies") { answered = true; assertNull(it) }
        assertTrue(answered)
        var asked = 0
        while (second.deadlines.waiting.isNotEmpty()) { second.deadlines.fire(); asked++ }
        assertEquals(3, asked)
    }

    @Test fun thisProcessesOwnClipSurvivesTheRelease() {
        val first = App(); val before = first.controller(); before.bootstrap(); first.play(before); first.process.died()
        val second = App(); val after = second.controller(); after.bootstrap(); val own = second.play(after)
        elapsed += OutputProcess.SETTLE_MS; after.maintain()
        assertEquals(mapOf(own.token to "g1"), after.outstandingTokens())
    }

    /** The claim the release rests on, against the real kernel: the lock is refused while its holder lives. */
    @Test fun theKernelLockOutlivesNothingButItsProcess() {
        val lock = File(tmp.newFolder(), "journal.process")
        val other = ProcessBuilder("/usr/bin/python3", "-c",
            "import fcntl,sys,time\nf=open(sys.argv[1],'w')\nfcntl.lockf(f,fcntl.LOCK_EX)\nprint('held',flush=True)\ntime.sleep(60)", lock.path).start()
        try {
            assertEquals("held", other.inputStream.bufferedReader().readLine())
            val mine = OutputProcess(lock) { elapsed }
            assertNull(mine.settleMillis())
            other.destroyForcibly().waitFor()
            assertEquals(OutputProcess.SETTLE_MS, mine.settleMillis())
        } finally { other.destroyForcibly() }
    }
}
