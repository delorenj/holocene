package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.Executor

/** Actual native controller, journal, gate, arbiter and player with private in-memory authority and fake backend. */
internal class GovernedReplyAttemptsTest {
    private class Lane : Executor {
        private val jobs = ArrayDeque<Runnable>()
        override fun execute(command: Runnable) { jobs.addLast(command) }
        fun one() { jobs.removeFirst().run() }
        fun drain() { while (jobs.isNotEmpty()) one() }
    }
    private class Store : AutoWithdrawalStore {
        override val coordinationKey = Any()
        var bytes = AutoWithdrawalJournal.initialBytes("car", "device")
        override fun load() = bytes.copyOf()
        override fun save(bytes: ByteArray) { this.bytes = bytes.copyOf() }
    }
    private class Source(var raw: String?) : AutoWithdrawalSource {
        override val routeId = "car"; override val enrollmentId = "device"
        override fun snapshot() = raw
        override fun receipt(value: NativeWithdrawalReceipt) = true
    }
    private val bytes = Fx.audio("private fixture")
    private val key = "replies/a.ogg"
    private fun gen(id: String) = Fx.generation(id, key, bytes)
    private fun snapshot(revision: Int, id: String) = """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"device","revision":$revision,"active":[{"channel":"replies","key":"$key","generation":"$id","sha256":"${Fx.sha(bytes)}","size":${bytes.size},"published_at":"2026-12-17T00:00:00Z"}],"withdrawals":[]}"""

    private inner class World {
        val lane = Lane(); val main = Main(); val source = Source(snapshot(1, "g1"))
        val controller = Fx.controller(source, Store(), lane)
        val backend = FakeBackend()
        val player = ReplyPlayer(backend, { 0L }, Executor { it.run() }, main.post)
        var now = 0L; var allowed = true
        val events = mutableListOf<String>(); val decisions = mutableListOf<SpeechDecision>()
        lateinit var path: NativeAudioPath
        lateinit var owner: GovernedReplyAttempts
        val arbiter: SpeechArbiter = SpeechArbiter({ now }, object : SpeechArbiter.Output {
            override fun play(u: Utterance) {
                val channel = path.channelOf(u) ?: return
                path.start(u, channel, { arbiter.current === u }) { id, phase, detail -> clip(id, phase, detail) }
            }
            override fun halt(u: Utterance, reason: String) { player.stop() }
            override fun decision(d: SpeechDecision) { decisions.add(d); owner.decision(d); path.noteDecision() }
        })
        init {
            path = NativeAudioPath(arbiter, controller, player, main.post, RetiredControllers())
            owner = GovernedReplyAttempts({ allowed },
                { id, data, ext, g, permit, denied -> path.replyAttempt(id, data, ext, g, permit, denied) },
                { id -> path.noteStop(id); arbiter.cancel(id) },
                { page, request, handle, phase -> events.add("$page:$request:$handle:$phase") })
            player.onPhase = { id, phase, detail -> clip(id, phase, detail) }
            controller.bootstrap(); settle()
        }
        fun clip(id: String, phase: String, detail: String) {
            if (arbiter.current?.id != id) return
            owner.phase(id, phase)
            if (phase == "ended" || phase == "error") arbiter.finished(id, if (phase == "error") "error:unavailable" else "")
        }
        fun settle() { repeat(5) { lane.drain(); main.pump() } }
        fun offer(page: String, request: String, generation: AudioGeneration? = gen("g1")) = owner.offer(page, request, bytes, "ogg", generation)!!
        fun phases(handle: String) = events.filter { it.contains(":$handle:") }.map { it.substringAfterLast(':') }
        fun advance() { now += SpeechArbiter.HALT_DRAIN_MS + 1; arbiter.tick(); settle() }
    }

    @Test fun authorizedGenerationSameKeyReuseAndLateCallbacksAreIsolated() {
        val w = World()
        val old = w.offer("page-a", "same"); w.settle()
        val oldClip = w.backend.clips.single(); assertEquals(1, oldClip.started.get())
        w.owner.cancel("page-a", old); w.settle(); w.advance()
        val next = w.offer("page-a", "same"); w.settle()
        assertNotEquals(old, next); assertEquals(2, w.backend.clips.size)
        w.owner.cancel("page-a", old)
        oldClip.complete(); oldClip.reportPrepared(); w.main.pump()
        assertEquals(next, w.arbiter.current?.id)
        assertEquals(listOf("reserved", "started", "cancelled"), w.phases(old))
        w.backend.clips[1].complete(); w.settle()
        assertEquals(listOf("reserved", "started", "ended"), w.phases(next))
        assertTrue(w.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun oldPageRejectionAndCancelCannotAffectReplacementAndCurrentRejectionReports() {
        val w = World(); w.source.raw = null
        val old = w.offer("old-page", "same")
        w.lane.one() // null reservation delivered but main not pumped
        w.owner.cancelPage("old-page")
        w.source.raw = snapshot(1, "g1")
        val next = w.offer("new-page", "same")
        w.settle()
        w.owner.cancel("old-page", next); w.owner.cancel("old-page", old)
        assertEquals(next, w.arbiter.current?.id)
        assertEquals(listOf("reserved", "cancelled"), w.phases(old))
        assertEquals(listOf("reserved", "started"), w.phases(next))
        val rejected = w.offer("new-page", "reject", gen("unknown"))
        w.settle()
        assertEquals(listOf("reserved", "unavailable"), w.phases(rejected))
        assertEquals(next, w.arbiter.current?.id)
    }

    @Test fun generationReplacementAndRecordingPreemptionKeepIndependentOutcomes() {
        val w = World()
        val first = w.offer("page", "first"); w.settle()
        val stale = w.backend.clips.single()
        w.arbiter.recordingStarted(); w.settle()
        assertEquals(listOf("reserved", "started", "interrupted"), w.phases(first))
        w.source.raw = snapshot(2, "g2")
        w.arbiter.recordingEnded(); w.advance()
        val second = w.offer("page", "second", gen("g2")); w.settle()
        assertEquals(second, w.arbiter.current?.id)
        stale.complete(); w.main.pump(); w.owner.cancel("page", first)
        assertEquals(second, w.arbiter.current?.id)
        w.backend.clips.last().complete(); w.settle()
        assertEquals(listOf("reserved", "started", "ended"), w.phases(second))
        val staleGen = w.offer("page", "stale", gen("g1")); w.settle()
        assertEquals(listOf("reserved", "unavailable"), w.phases(staleGen))
    }

    @Test fun sameKeyNewGenerationSurvivesLateOldGrantAndStopChurn() {
        val w = World()
        val old = w.offer("page", "same", gen("g1"))
        w.lane.one() // reserve grant posted, but not delivered to main
        w.owner.cancel("page", old)
        repeat(520) { w.path.noteStop("churn-$it") }
        w.source.raw = snapshot(2, "g2")
        val next = w.offer("page", "same", gen("g2"))
        w.settle()
        assertEquals(next, w.arbiter.current?.id)
        assertEquals(listOf("reserved", "cancelled"), w.phases(old))
        assertEquals(listOf("reserved", "started"), w.phases(next))
        w.owner.cancel("page", old)
        w.backend.clips.single().complete(); w.settle()
        assertEquals(listOf("reserved", "started", "ended"), w.phases(next))
        assertTrue(w.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun delayedPreparationAfterCancelReleasesWithoutStartingOrAffectingRetry() {
        val w = World(); w.backend.deferPrepared = true
        val old = w.offer("page", "same"); w.settle()
        val clip = w.backend.clips.single()
        w.owner.cancel("page", old); w.settle(); w.advance()
        clip.reportPrepared(); w.settle()
        assertEquals(0, clip.started.get()); assertTrue(clip.releases.get() > 0)
        w.backend.deferPrepared = false
        val next = w.offer("page", "same"); w.settle()
        assertEquals(next, w.arbiter.current?.id)
        clip.complete(); w.settle()
        assertEquals(next, w.arbiter.current?.id)
        w.backend.clips.last().complete(); w.settle()
        assertEquals(listOf("reserved", "started", "ended"), w.phases(next))
        assertTrue(w.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun pageReplacementRevokesQueuedAttemptBeforeStoppingCurrent() {
        val w = World()
        val first = w.offer("page", "first"); w.settle()
        val queued = w.offer("page", "queued"); w.settle()
        assertEquals(first, w.arbiter.current?.id)
        assertTrue(w.arbiter.queued.any { it.id == queued })
        w.owner.cancelPage("page"); w.settle(); w.advance()
        assertEquals(1, w.backend.clips.size)
        assertEquals(listOf("reserved", "started", "cancelled"), w.phases(first))
        assertEquals(listOf("reserved", "cancelled"), w.phases(queued))
        assertTrue(w.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun privacyDeniedBeforeAndAfterReservationNeverExposesContentsOrStarts() {
        val w = World(); w.allowed = false
        val denied = w.offer("page", "denied")
        assertEquals(listOf("reserved", "unavailable"), w.phases(denied))
        w.allowed = true
        val pending = w.offer("page", "pending")
        w.lane.drain(); w.allowed = false; w.main.pump(); w.settle()
        assertEquals(listOf("reserved", "unavailable"), w.phases(pending))
        assertTrue(w.backend.clips.isEmpty()); assertNull(w.arbiter.current)
        assertTrue(w.events.none { it.contains("private fixture") || it.contains(key) })
        assertTrue(w.decisions.none { it.toString().contains("private fixture") || it.toString().contains(key) })
        assertTrue(w.controller.outstandingTokens()!!.isEmpty())
    }
}
