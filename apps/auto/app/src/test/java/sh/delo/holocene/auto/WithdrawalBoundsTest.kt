package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.Executor

/** HOLOC-154: the phone's journal stays small however many clips were withdrawn, and none of them can play again. */
class WithdrawalBoundsTest {
    private class Clock(var now: Long = 100_000) : WithdrawalClock {
        override fun wallMillis() = now
        override fun elapsedMillis() = now
    }
    /** The V2 producer's contract in memory: unacknowledged withdrawals only, oldest first, one page. */
    private inner class Producer(val clock: Clock) : AutoWithdrawalSource {
        override val routeId = "car"; override val enrollmentId = "device"
        override val installationId = "phone"; override val wireVersion = "earshot-withdrawal.v2"
        private var revision = 0L
        private val active = linkedSetOf<String>()
        private val withdrawn = linkedSetOf<String>()
        private var issued = 0
        val receipts = mutableListOf<String>()
        val refused = mutableSetOf<String>()
        var loseEcho = false
        var offline = false
        override fun snapshot(): String? = null
        override fun timedSnapshot(): TimedWithdrawalSnapshot? {
            clock.now += 1
            return if (offline) null else TimedWithdrawalSnapshot(wire(), WithdrawalTiming.start(clock))
        }
        override fun receipt(value: NativeWithdrawalReceipt): Boolean {
            receipts.add(value.generation)
            if (offline || value.generation in refused) return false
            if (withdrawn.remove(value.generation)) revision++
            return !loseEcho
        }
        fun publish(): AudioGeneration {
            val id = "g${issued++}"; active.add(id); revision++
            return AudioGeneration(id, "replies/$id.ogg", Fx.sha(audio), audio.size.toLong(), "car", "device", revision)
        }
        fun withdraw(g: AudioGeneration) { assertTrue(active.remove(g.generationId)); withdrawn.add(g.generationId); revision++ }
        fun unacknowledged() = withdrawn.size
        fun wire() = """{"version":"$wireVersion","route_id":"car","enrollment_id":"device","revision":$revision,"active":[""" +
            active.joinToString(",") { """{"channel":"replies","key":"replies/$it.ogg","generation":"$it","sha256":"${Fx.sha(audio)}","size":${audio.size},"published_at":"2026-12-31T00:00:00Z"}""" } +
            """],"withdrawals":[""" +
            withdrawn.take(256).joinToString(",") { """{"request_id":"r-$it","channel":"replies","key":"replies/$it.ogg","generation":"$it"}""" } +
            """],"installation_id":"phone","issued_at":${clock.now},"current_until":${clock.now + 5000}}"""
    }
    private class Store : AutoWithdrawalStore {
        override val coordinationKey = Any()
        var bytes = AutoWithdrawalJournal.initialBytes("car", "device")
        var largest = 0
        override fun load() = bytes
        override fun save(bytes: ByteArray) { this.bytes = bytes; largest = maxOf(largest, bytes.size) }
    }
    private val audio = Fx.audio("clip")
    private val clock = Clock()
    private val producer = Producer(clock)
    private val store = Store()
    private var journal = AutoWithdrawalJournal(producer, store)
    private fun restart() { journal = AutoWithdrawalJournal(producer, store) }
    private fun plays(g: AudioGeneration, token: String = "again") = journal.reserve(token, g, audio, "replies")

    @Test fun journalStaysSmallOverThousandsOfClipsAndNoneOfThemPlaysAgain() {
        val clips = (0 until 4000).map { n ->
            val clip = producer.publish()
            assertTrue(journal.refresh()); assertTrue(journal.reserve("t$n", clip, audio, "replies"))
            producer.withdraw(clip)
            assertTrue(journal.refresh()); assertEquals(0, journal.retryReceipts())
            assertTrue(journal.released("t$n", clip.generationId)); assertEquals(1, journal.retryReceipts())
            clip
        }
        assertTrue("largest journal was ${store.largest} bytes", store.largest < 8 * 1024)
        assertEquals("every withdrawal was acknowledged once", clips.map { it.generationId }, producer.receipts)
        val old = producer.wire()
        val next = producer.publish(); assertTrue(journal.refresh())
        restart(); assertTrue(journal.refresh())
        for (clip in clips) assertFalse(plays(clip))
        assertTrue(plays(next))
        val replay = object : AutoWithdrawalSource by producer {
            override fun timedSnapshot() = TimedWithdrawalSnapshot(old, WithdrawalTiming.start(clock))
        }
        assertFalse("a snapshot from before is refused", AutoWithdrawalJournal(replay, store).refresh())
    }

    @Test fun anOfflinePhoneAcknowledgesEveryWithdrawalItMissed() {
        val missed = (0 until 3000).map { producer.publish().also(producer::withdraw) }
        var refreshes = 0
        while (producer.unacknowledged() > 0) {
            assertTrue(journal.refresh()); refreshes++
            assertTrue(journal.retryReceipts() > 0)
            if (refreshes == 5) restart()
        }
        assertEquals("one page per refresh", 12, refreshes)
        assertEquals(missed.map { it.generationId }, producer.receipts)
        assertTrue("largest journal was ${store.largest} bytes", store.largest < 64 * 1024)
        assertTrue(journal.refresh()); assertTrue(missed.none { plays(it) })
    }

    @Test fun aCrashBetweenTheReceiptAndItsEchoLeavesNothingBehind() {
        val clip = producer.publish(); assertTrue(journal.refresh())
        producer.withdraw(clip); assertTrue(journal.refresh())
        producer.loseEcho = true; assertEquals(0, journal.retryReceipts()); producer.loseEcho = false
        assertEquals(0, producer.unacknowledged())
        restart(); assertTrue(journal.refresh())
        assertEquals("the producer already has it", 0, journal.retryReceipts())
        assertFalse(plays(clip)); assertTrue(store.bytes.size < 1024)
    }

    @Test fun anOutstandingTokenSurvivesTheClipsThatFollowAndStillGetsItsReceipt() {
        val held = producer.publish(); assertTrue(journal.refresh())
        assertTrue(journal.reserve("held", held, audio, "replies")); producer.withdraw(held)
        repeat(500) {
            val clip = producer.publish(); assertTrue(journal.refresh())
            producer.withdraw(clip); assertTrue(journal.refresh()); assertEquals(1, journal.retryReceipts())
        }
        restart(); assertTrue(journal.refresh())
        assertEquals(mapOf("held" to held.generationId), journal.outstanding())
        assertTrue("largest journal was ${store.largest} bytes", store.largest < 8 * 1024)
        assertTrue(journal.released("held", held.generationId)); assertEquals(1, journal.retryReceipts())
        assertEquals(0, producer.unacknowledged())
    }

    @Test fun refusedReceiptsDoNotHoldUpTheOthers() {
        val clips = (0 until 5).map { producer.publish().also(producer::withdraw) }
        producer.refused.addAll(listOf(clips[0].generationId, clips[1].generationId))
        assertTrue(journal.refresh())
        repeat(3) { journal.retryReceipts() }
        assertEquals("only the refused ones are left", 2, producer.unacknowledged())
        producer.refused.clear(); assertEquals(2, journal.retryReceipts())
    }

    @Test fun anUnreachableProducerCostsOneRequestPerPass() {
        repeat(5) { producer.publish().also(producer::withdraw) }
        assertTrue(journal.refresh()); producer.offline = true
        assertEquals(0, journal.retryReceipts()); assertEquals(1, producer.receipts.size)
    }

    /** The controller's serial lane, run one job at a time. */
    private class Lane : Executor {
        val jobs = ArrayDeque<Runnable>()
        override fun execute(job: Runnable) { jobs.addLast(job) }
        fun step() = jobs.removeFirst().run()
        fun run() { while (jobs.isNotEmpty()) step() }
    }

    @Test fun aBacklogWaitsForPlayingOutputAndLetsAReservationInBetweenReceipts() {
        val lane = Lane()
        val controller = AutoWithdrawalController(journal, "car", "device", lane, Fx.inline, { _, _ -> {} })
        repeat(600) { producer.publish().also(producer::withdraw) }
        val clip = producer.publish()
        fun reserve(): AudioLease { var lease: AudioLease? = null; controller.reserve(clip, audio, "replies") { lease = it }
            val queued = lane.jobs.size; repeat(queued) { lane.step() }; return requireNotNull(lease) }

        val playing = reserve(); assertTrue(playing.handedOff())
        controller.maintain(); lane.run()
        assertTrue("no receipt competes with the lease of a playing clip", producer.receipts.isEmpty())

        assertTrue(playing.confirmReleased()); lane.step()
        assertEquals("one receipt per job", 1, producer.receipts.size)
        val next = reserve()
        assertEquals("the reservation waited for one receipt", 2, producer.receipts.size)
        lane.run(); assertEquals("and the rest wait for its output", 2, producer.receipts.size)

        next.discard(); lane.run()
        assertEquals("the page that reservation fetched is done", 2 + 256, producer.receipts.size)
        repeat(2) { controller.maintain(); lane.run() }
        assertEquals(0, producer.unacknowledged())
    }

    @Test fun playingClipsAloneClearABacklogPastARefusedReceipt() {
        val lane = Lane()
        val controller = AutoWithdrawalController(journal, "car", "device", lane, Fx.inline, { _, _ -> {} })
        val missed = (0 until 600).map { producer.publish().also(producer::withdraw) }
        producer.refused.add(missed.first().generationId)
        controller.bootstrap(); lane.run()
        assertEquals("the refused receipt ends the first pass", 600, producer.unacknowledged())
        var clips = 0
        while (producer.unacknowledged() > 1) {
            assertTrue("the backlog shrinks with every clip", ++clips <= 4)
            val clip = producer.publish(); var lease: AudioLease? = null
            controller.reserve(clip, audio, "replies") { lease = it }; lane.run()
            assertTrue(lease!!.handedOff()); assertTrue(lease!!.confirmReleased()); lane.run()
        }
        assertEquals("only the refused one is left", 1, producer.unacknowledged())
        assertTrue(controller.outstandingTokens()!!.isEmpty())
    }
}
