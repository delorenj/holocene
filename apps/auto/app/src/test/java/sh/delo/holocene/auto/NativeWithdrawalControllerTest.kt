package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * HOLOC-119 native Auto: the REAL controller, journal, file store, transport and ReplyPlayer, the REAL producer
 * (Authority + Coordinator + Adapter, over apps/auto/tests/native_withdrawal_producer_fixture.py --serve) and a fake
 * audio backend. These drive the same NativeAudioPath entry points SpeechHost calls for REPLY and PROGRESS clips.
 */
internal class NativeWithdrawalControllerTest : NativeFixture() {
    private val key = "replies/a.ogg"

    private class World(val producer: ProducerSession, val bridge: ProducerBridge, val file: File,
                        val controller: AutoWithdrawalController, val backend: FakeBackend, val main: Main, val host: Host)

    private fun world(): World {
        val producer = producer(); val bridge = bridge(producer); val file = journalFile()
        val controller = Fx.controller(bridge.source(), AutoWithdrawalFileStore(file))
        val backend = FakeBackend(); val main = Main()
        return World(producer, bridge, file, controller, backend, main, Host(controller, backend, main))
    }

    private fun World.boot() { controller.bootstrap(); main.pump() }
    private fun World.tokens() = controller.outstandingTokens()!!

    @Test fun observedActiveWithdrawalReleaseReceiptAndSameKeyRepublish() {
        val w = world(); val one = Fx.audio("one"); val two = Fx.audio("two")
        val g1 = w.producer.publish("replies", key, one)
        w.boot()
        assertNotNull(w.controller.readSnapshot())

        w.host.reply(key, one, Fx.generation(g1, key, one))
        assertEquals(w.host.denied.toString(), 0, w.host.denied.size)
        val first = w.backend.clips.single()
        assertEquals(1, first.started.get())
        assertEquals(listOf(g1), w.tokens().values.toList())

        val request = w.producer.withdraw("replies", key, g1)
        assertNull("the real producer refuses a same-key republish until the app's receipt is committed",
            w.producer.publishOrNull("replies", key, two))

        // The trust refresh cuts the clip; only its CONFIRMED release lets the journal token go, and only then the receipt.
        w.controller.maintain(); w.main.pump()
        assertEquals(1, first.releases.get()); assertEquals(1, first.started.get())
        assertTrue(w.tokens().isEmpty())
        val receipt = StrictJson.parse(w.bridge.posts.single()) as Map<*, *>
        assertEquals(request, receipt["request_id"]); assertEquals(g1, receipt["generation"])
        assertEquals(key, receipt["key"]); assertEquals("replies", receipt["channel"])
        assertEquals("car", receipt["route_id"]); assertEquals("device", receipt["enrollment_id"])

        val g2 = w.producer.publishOrNull("replies", key, two)
        assertNotNull("the committed receipt unlocks the same key", g2)
        w.controller.maintain(); w.main.pump()
        w.host.reply(key, two, Fx.generation(g2!!, key, two))
        w.host.advance(SpeechArbiter.HALT_DRAIN_MS + 1)
        assertEquals(2, w.backend.clips.size); assertEquals(1, w.backend.clips[1].started.get())
        assertEquals(listOf(g2), w.tokens().values.toList())
        assertTrue(w.host.denied.isEmpty())

        w.host.reply(key, one, Fx.generation(g1, key, one))
        assertEquals("the withdrawn generation is denied for good", listOf(NativeAudioPath.UNAVAILABLE), w.host.denied.toList())
        assertEquals(2, w.backend.clips.size)
        assertEquals(1, w.bridge.posts.size)
    }

    @Test fun unseenAndUnknownGenerationsNeverProduceOutputOrReceipt() {
        val w = world(); val a = Fx.audio("a"); val other = Fx.audio("b")
        val unseen = w.producer.publish("replies", key, a)
        w.producer.withdraw("replies", key, unseen) // withdrawn before the app ever saw it active
        val live = w.producer.publish("replies", "replies/live.ogg", other)
        w.boot()
        assertNotNull("positive control: trust is up, so the denials below are the generations' own", w.controller.readSnapshot())
        w.controller.maintain(); w.main.pump()
        assertTrue("an unseen withdrawal is not ours to acknowledge", w.bridge.posts.isEmpty())

        w.host.reply(key, a, Fx.generation(unseen, key, a))
        w.host.reply("replies/x.ogg", a, Fx.generation("f".repeat(32), "replies/x.ogg", a))
        w.host.reply("replies/live.ogg", a, Fx.generation(live, "replies/live.ogg", other)) // bytes that are not the active ones
        assertEquals(3, w.host.denied.size); assertTrue(w.backend.clips.isEmpty()); assertTrue(w.tokens().isEmpty())
        w.controller.maintain(); w.main.pump()
        assertTrue(w.bridge.posts.isEmpty())
        w.host.reply("replies/live.ogg", other, Fx.generation(live, "replies/live.ogg", other))
        assertEquals("the same host does play the live generation with its own bytes", 3, w.host.denied.size)
        assertEquals(1, w.backend.clips.single().started.get()); assertEquals(listOf(live), w.tokens().values.toList())
    }

    @Test fun receiptWaitsForEveryOutstandingTokenOfTheGeneration() {
        val w = world(); val a = Fx.audio("a")
        val g = w.producer.publish("replies", key, a)
        w.boot()
        val leases = ArrayList<AudioLease?>()
        repeat(2) { w.controller.reserve(Fx.generation(g, key, a), a, "replies") { leases.add(it) } }
        assertEquals(2, leases.filterNotNull().size)
        leases.forEach { assertTrue(it!!.queued()); assertTrue(it.handedOff()) }
        w.producer.withdraw("replies", key, g)
        w.controller.maintain(); w.main.pump()
        assertTrue(w.bridge.posts.isEmpty())
        assertTrue(leases[0]!!.confirmReleased())
        assertTrue("one token is still outstanding: no receipt", w.bridge.posts.isEmpty())
        assertEquals(1, w.tokens().size)
        assertTrue(leases[1]!!.confirmReleased())
        assertEquals(1, w.bridge.posts.size)
        assertNull("a withdrawn generation can never be leased again", run {
            var again: AudioLease? = null; w.controller.reserve(Fx.generation(g, key, a), a, "replies") { again = it }; again
        })
    }

    @Test fun failedEchoIsRetriedOnlyByEventAndExplicitRetry() {
        val w = world(); val a = Fx.audio("a"); val b = Fx.audio("b")
        val g = w.producer.publish("replies", key, a)
        w.boot()
        var lease: AudioLease? = null
        w.controller.reserve(Fx.generation(g, key, a), a, "replies") { lease = it }
        assertTrue(lease!!.queued()); assertTrue(lease!!.handedOff())
        w.producer.withdraw("replies", key, g)
        w.controller.maintain(); w.main.pump()
        w.bridge.failPosts = true
        assertTrue(lease!!.confirmReleased())
        assertEquals("the first echo attempt fails", 1, w.bridge.posts.size)
        w.controller.maintain(); w.main.pump()
        assertEquals("explicit retry sends it again", 2, w.bridge.posts.size)
        assertNull("the producer has not committed a receipt yet", w.producer.publishOrNull("replies", key, b))
        w.bridge.failPosts = false
        w.controller.maintain(); w.main.pump()
        assertEquals(3, w.bridge.posts.size)
        w.controller.maintain(); w.main.pump()
        assertEquals("an echoed receipt is never sent twice", 3, w.bridge.posts.size)
        assertNotNull(w.producer.publishOrNull("replies", key, b))
    }

    @Test fun leasesAreSingleUseAndOnlyTheOwnerClosesTheRealToken() {
        val w = world(); val a = Fx.audio("a")
        val g = w.producer.publish("replies", key, a)
        w.boot()
        var real: AudioLease? = null
        w.controller.reserve(Fx.generation(g, key, a), a, "replies") { real = it }
        val lease = real!!
        assertEquals(setOf(lease.token), w.tokens().keys)

        val forged = AudioLease(w.controller, lease.token, g)
        assertTrue(forged.queued()); assertTrue(forged.handedOff()); forged.confirmReleased()
        val foreignController = Fx.controller(w.bridge.source(), AutoWithdrawalFileStore(journalFile()))
        val foreign = AudioLease(foreignController, lease.token, g)
        assertTrue(foreign.queued()); assertTrue(foreign.handedOff()); foreign.confirmReleased()
        assertEquals("a copy of the token string releases nothing", setOf(lease.token), w.tokens().keys)

        assertEquals(LeaseState.RESERVED, lease.state())
        assertFalse("confirmation needs a handed-off output", lease.confirmReleased())
        assertTrue(lease.queued()); assertFalse("a lease queues once", lease.queued())
        assertTrue(lease.handedOff())
        assertFalse("a handed-off lease can never be discarded as never-handed", lease.discard())
        assertEquals(LeaseState.HANDED, lease.state()); assertEquals(setOf(lease.token), w.tokens().keys)
        assertTrue(lease.confirmReleased()); assertTrue("idempotent", lease.confirmReleased())
        assertTrue(w.tokens().isEmpty())
    }

    @Test fun retryClaimKeepsTheMonitorFreeAndNeverClosesAnUnconfirmedHandle() {
        val w = world(); val a = Fx.audio("a"); val g = w.producer.publish("replies", key, a)
        w.boot()
        var lease: AudioLease? = null
        w.controller.reserve(Fx.generation(g, key, a), a, "replies") { lease = it }
        val output = lease!!
        assertTrue(output.handedOff())
        val entered = CountDownLatch(1); val unblock = CountDownLatch(1)
        val attempts = AtomicInteger()
        output.attach {
            val number = attempts.incrementAndGet()
            if (number == 1) {
                entered.countDown()
                check(unblock.await(5, TimeUnit.SECONDS))
                false
            } else true
        }
        output.retain()
        val firstResult = AtomicReference<Boolean>()
        val first = thread(isDaemon = true) { firstResult.set(output.retryRelease()) }
        try {
            assertTrue("release callback entered", entered.await(5, TimeUnit.SECONDS))
            promptly("lease state while release hangs") { assertEquals(LeaseState.HANDED, output.state()) }
            promptly("competing retry while release hangs") { assertFalse(output.retryRelease()) }
            assertEquals(1, attempts.get())
            assertEquals(setOf(g), w.tokens().values.toSet())
        } finally { unblock.countDown(); first.join(5000) }
        assertFalse("first retry finished", first.isAlive)
        assertEquals(false, firstResult.get())
        assertTrue(output.needsRetry())
        assertEquals(LeaseState.HANDED, output.state())
        assertTrue("second attempt confirms release", output.retryRelease())
        assertEquals(2, attempts.get())
        assertEquals(LeaseState.CLOSED, output.state())
        assertTrue(w.tokens().isEmpty())
        w.producer.withdraw("replies", key, g)
        w.controller.maintain(); w.main.pump()
        assertEquals("receipt follows confirmed release", 1, w.bridge.posts.size)
    }

    @Test fun chunkedReplyRunsEveryChunkOnItsOwnLease() {
        val w = world(); val c1 = Fx.audio("c1"); val c2 = Fx.audio("c2")
        val g1 = w.producer.publish("replies", "replies/c-1.ogg", c1); val g2 = w.producer.publish("replies", "replies/c-2.ogg", c2)
        w.boot()
        w.host.chunk("cr", 1, 2, c1, Fx.generation(g1, "replies/c-1.ogg", c1))
        w.host.chunk("cr", 2, 2, c2, Fx.generation(g2, "replies/c-2.ogg", c2))
        assertEquals(setOf(g1, g2), w.tokens().values.toSet()); assertEquals(1, w.backend.clips.size)
        w.backend.clips[0].complete(); w.main.pump()
        assertEquals(2, w.backend.clips.size); assertEquals(listOf(g2), w.tokens().values.toList())
        w.backend.clips[1].complete(); w.main.pump()
        assertTrue(w.tokens().isEmpty())
        assertEquals(1, w.backend.clips[0].releases.get()); assertEquals(1, w.backend.clips[1].releases.get())
    }

    @Test fun withdrawingOneChunkCutsTheWholeReplyAndKeepsTheOthersLeaseUntilConfirmed() {
        val w = world(); val c1 = Fx.audio("c1"); val c2 = Fx.audio("c2")
        val g1 = w.producer.publish("replies", "replies/c-1.ogg", c1); val g2 = w.producer.publish("replies", "replies/c-2.ogg", c2)
        w.boot()
        w.host.chunk("cr", 1, 2, c1, Fx.generation(g1, "replies/c-1.ogg", c1))
        w.host.chunk("cr", 2, 2, c2, Fx.generation(g2, "replies/c-2.ogg", c2))
        w.producer.withdraw("replies", "replies/c-2.ogg", g2) // the buffered chunk, never played
        w.controller.maintain(); w.main.pump()
        assertEquals("the reply is cut", 1, w.backend.clips[0].releases.get())
        assertTrue("both chunks' tokens are released: one by the player, the other never reached one", w.tokens().isEmpty())
        assertEquals("the withdrawn chunk was observed active and is now free of output: one receipt", 1, w.bridge.posts.size)
        assertEquals(g2, (StrictJson.parse(w.bridge.posts.single()) as Map<*, *>)["generation"])
    }

    @Test fun droppedAndSupersededQueuedProgressReleasesItsTokenWithoutAPlayer() {
        val w = world()
        val bytes = (1..3).map { Fx.audio("p$it") }
        val ids = bytes.mapIndexed { i, b -> w.producer.publish("progress", "progress/m-${i + 1}.ogg", b) }
        w.boot()
        fun gen(i: Int) = Fx.generation(ids[i], "progress/m-${i + 1}.ogg", bytes[i])
        w.host.progress("m1", 1, bytes[0], gen(0))
        w.host.progress("m1", 2, bytes[1], gen(1))
        assertEquals(setOf(ids[0], ids[1]), w.tokens().values.toSet())
        w.host.progress("m1", 3, bytes[2], gen(2)) // supersedes the queued seq 2
        assertEquals(setOf(ids[0], ids[2]), w.tokens().values.toSet())
        assertEquals("only the first progress line ever reached a player", 1, w.backend.clips.size)
        w.host.shutdown()
        assertEquals("shutdown closes what never played and what played, once confirmed", 0, w.tokens().size)
        assertEquals(1, w.backend.clips.single().releases.get())
    }

    @Test fun aProgressClipCutByARecordingAndReplayedGetsAFreshDurableToken() {
        val w = world(); val p = Fx.audio("p")
        val g = w.producer.publish("progress", "progress/m-1.ogg", p)
        w.boot()
        w.host.progress("m2", 1, p, Fx.generation(g, "progress/m-1.ogg", p))
        val first = w.backend.clips.single(); val firstToken = w.tokens().keys.single()
        w.host.arbiter.recordingStarted(); w.main.pump()
        assertEquals(1, first.releases.get()); assertTrue("the cut clip's old token is gone", w.tokens().isEmpty())
        w.host.arbiter.recordingEnded(); w.main.pump()
        w.host.advance(SpeechArbiter.HALT_DRAIN_MS + 1)
        assertEquals("the requeued clip plays again", 2, w.backend.clips.size)
        assertEquals(1, w.backend.clips[1].started.get())
        assertEquals(setOf(g), w.tokens().values.toSet()); assertNotEquals(firstToken, w.tokens().keys.single())
    }

    @Test fun aPrepareThatThrowsLeavesNoHandleAndReleasesItsToken() {
        val w = world(); val a = Fx.audio("a")
        val g = w.producer.publish("replies", key, a)
        w.boot()
        w.backend.failPrepare = true
        w.host.reply(key, a, Fx.generation(g, key, a))
        assertTrue(w.backend.clips.isEmpty())
        assertTrue("no handle ever existed: the intent is closed", w.tokens().isEmpty())
        assertTrue(w.host.phases.toString(), w.host.phases.any { it.startsWith("$key:error:player_IllegalStateException") })
        assertNull(w.host.arbiter.current)
        assertTrue(w.bridge.posts.isEmpty())
    }

    @Test fun aWithdrawalBeforeTheHandleReportsPreparedNeverStartsItAndStillReleasesItOnce() {
        val w = world(); val a = Fx.audio("a")
        val g = w.producer.publish("replies", key, a)
        w.boot()
        w.backend.deferPrepared = true
        w.host.reply(key, a, Fx.generation(g, key, a))
        val clip = w.backend.clips.single(); assertEquals(0, clip.started.get())
        w.producer.withdraw("replies", key, g)
        w.controller.maintain(); w.main.pump()
        assertEquals(1, clip.releases.get())
        clip.reportPrepared(); w.main.pump() // the late callback of a handle that is already gone
        assertEquals("a handle that was cut is never started", 0, clip.started.get()); assertEquals(1, clip.releases.get())
        assertTrue(w.tokens().isEmpty()); assertEquals(1, w.bridge.posts.size)
    }

    @Test fun aPageSnapshotNeverGrantsNativeTrust() {
        val w = world(); val a = Fx.audio("a")
        val g = w.producer.publish("replies", key, a)
        val gen = Fx.generation(g, key, a)
        w.bridge.offline = true
        val pageRaw = w.producer.snapshot() // genuine producer bytes, as a page might hold them
        w.host.path.withdrawalSignal(pageRaw); w.main.pump()
        assertNull(w.controller.readSnapshot())
        assertFalse(w.host.path.permits(a, gen, "replies"))
        w.host.path.fence.snapshot(pageRaw) // even a direct install: admission demands the controller hold the same snapshot
        assertFalse(w.host.path.permits(a, gen, "replies"))
        w.host.reply(key, a, gen)
        assertEquals(listOf(NativeAudioPath.UNAVAILABLE), w.host.denied.toList()); assertTrue(w.backend.clips.isEmpty())

        val bare = Host(null, FakeBackend(), Main())
        bare.path.withdrawalSignal(pageRaw); bare.main.pump()
        assertFalse("no controller: no trust root at all", bare.path.permits(a, gen, "replies"))
        bare.reply(key, a, gen); bare.progress("m", 1, a, gen); bare.chunk("c", 1, 2, a, gen)
        assertEquals("a denied REPLY and a denied first CHUNK each tell the page; a denied progress line has no page id",
            listOf(NativeAudioPath.UNAVAILABLE, NativeAudioPath.UNAVAILABLE), bare.denied.toList())
        assertTrue(bare.backend.clips.isEmpty()); assertTrue(bare.arbiter.queued.isEmpty()); assertNull(bare.arbiter.current)

        w.bridge.offline = false // only the native refresh grants trust
        w.host.path.withdrawalSignal(pageRaw); w.main.pump()
        assertEquals(pageRaw, w.controller.readSnapshot())
        assertTrue(w.host.path.permits(a, gen, "replies"))
    }

    @Test fun aDeniedFirstChunkIsReportedOnceAndNothingIsQueued() {
        val bare = Host(null, FakeBackend(), Main()); val a = Fx.audio("a")
        val gen = Fx.generation("f".repeat(32), "replies/c.ogg", a)
        bare.chunk("c", 2, 3, a, gen)
        assertTrue("a later chunk's denial is a gap the stream's own timeout reports, not a second page error", bare.denied.isEmpty())
        bare.chunk("c", 1, 3, a, gen)
        assertEquals(listOf(NativeAudioPath.UNAVAILABLE), bare.denied.toList())
        assertTrue(bare.backend.clips.isEmpty()); assertTrue(bare.arbiter.queued.isEmpty()); assertNull(bare.arbiter.current)
    }

    @Test fun aResetThatWipesTheMainQueueDoesNotWedgeLaterReconciliation() {
        val w = world()
        val bytes = (1..3).map { Fx.audio("r$it") }
        val ids = bytes.mapIndexed { i, b -> w.producer.publish("progress", "progress/r-${i + 1}.ogg", b) }
        w.boot()
        fun gen(i: Int) = Fx.generation(ids[i], "progress/r-${i + 1}.ogg", bytes[i])
        w.host.progress("m1", 1, bytes[0], gen(0)); w.host.progress("m1", 2, bytes[1], gen(1))
        assertEquals(setOf(ids[0], ids[1]), w.tokens().values.toSet())

        // SpeechHost.reset(): the queue reset posts a reconcile that the main-queue wipe then deletes.
        w.host.reset()
        assertTrue("the reset closes what played and what never did", w.tokens().isEmpty())
        assertEquals(1, w.backend.clips.single().releases.get())

        w.host.advance(SpeechArbiter.HALT_DRAIN_MS + 1)
        w.host.progress("m2", 1, bytes[0], gen(0))   // plays
        w.host.progress("m2", 2, bytes[0], gen(0))   // queued, same generation as the playing clip
        w.host.progress("m2", 3, bytes[2], gen(2))   // supersedes the queued one
        assertEquals("the superseded clip's token is released although a reset wiped the queue before", 2, w.tokens().size)
        assertEquals(setOf(ids[0], ids[2]), w.tokens().values.toSet())
        val playing = w.backend.clips.last(); assertEquals(1, playing.started.get())

        val request = w.producer.withdraw("progress", "progress/r-1.ogg", ids[0])
        w.controller.maintain(); w.main.pump()
        assertEquals("the trust change still cuts the playing clip", 1, playing.releases.get())
        assertEquals("and the receipt is not held back by a leaked token", 1, w.bridge.posts.size)
        assertEquals(request, (StrictJson.parse(w.bridge.posts.single()) as Map<*, *>)["request_id"])
        assertFalse(w.tokens().values.contains(ids[0]))
    }

    @Test fun offlineSourceDeniesAndNeverFallsBackToTheLastSnapshot() {
        val w = world(); val a = Fx.audio("a")
        val g = w.producer.publish("replies", key, a)
        w.boot()
        assertNotNull(w.controller.readSnapshot())
        w.bridge.offline = true
        w.host.reply(key, a, Fx.generation(g, key, a))
        assertEquals("every admission is an online freshness check", listOf(NativeAudioPath.UNAVAILABLE), w.host.denied.toList())
        assertNull(w.controller.readSnapshot()); assertTrue(w.backend.clips.isEmpty()); assertTrue(w.tokens().isEmpty())
    }

    private fun World.failThenRecoverWithoutDispatch() {
        bridge.offline = true; controller.maintain()
        assertNull(controller.readSnapshot())
        bridge.offline = false; controller.maintain()
        assertNotNull(controller.readSnapshot())
    }

    private fun World.pendingReply(kind: String, bytes: ByteArray, generation: AudioGeneration, denied: (String) -> Unit) {
        if (kind == "reply") host.path.reply(key, bytes, "ogg", generation, denied = denied)
        else host.path.replyChunk("stream", if (kind == "first-chunk") 1 else 2, 3,
            bytes, "ogg", generation, denied = denied)
    }

    @Test fun pendingV1TrustFailureReportsDenialOnceAndRetryIsIndependent() {
        for (kind in listOf("reply", "first-chunk", "later-chunk")) {
            val w = world(); val bytes = Fx.audio("pending")
            val generation = Fx.generation(w.producer.publish("replies", key, bytes), key, bytes)
            val denied = ArrayList<String>()
            w.pendingReply(kind, bytes, generation) { denied.add(it) }
            val old = w.controller.outstandingLeases().single()
            assertEquals(LeaseState.RESERVED, old.state())
            w.failThenRecoverWithoutDispatch()
            w.main.pump()
            val expected = if (kind == "later-chunk") emptyList() else listOf(NativeAudioPath.UNAVAILABLE)
            assertEquals("$kind: every live first/whole attempt terminates once", expected, denied)
            assertTrue(w.backend.clips.isEmpty()); assertTrue(w.host.phases.isEmpty())
            assertNull(w.host.arbiter.current); assertTrue(w.host.arbiter.queued.isEmpty())
            assertTrue(w.tokens().isEmpty()); assertTrue(w.bridge.posts.isEmpty())
            assertEquals(LeaseState.CLOSED, old.state()); assertFalse(old.discard())
            w.main.pump(); w.controller.maintain(); w.main.pump()
            assertEquals(expected, denied) // no duplicate denial on dispatch/retry work

            val retried = ArrayList<String>()
            if (kind == "reply") w.host.path.reply(key, bytes, "ogg", generation, denied = { retried.add(it) })
            else w.host.path.replyChunk("retry", 1, 2, bytes, "ogg", generation, denied = { retried.add(it) })
            w.main.pump()
            assertTrue(retried.isEmpty()); assertEquals(expected, denied)
            assertEquals(1, w.backend.clips.single().started.get())
            assertNotEquals(old.token, w.tokens().keys.single())
            w.backend.clips.single().complete(); w.main.pump()
            assertTrue(w.tokens().isEmpty())
        }
    }

    @Test fun pendingV1ExplicitStopOrResetRemainsSilentEvenAcrossTrustFailure() {
        for (kind in listOf("reply", "first-chunk")) {
            for (cancel in listOf("stop-before", "stop-after", "reset-before", "reset-after")) {
                val w = world(); val bytes = Fx.audio("cancelled")
                val generation = Fx.generation(w.producer.publish("replies", key, bytes), key, bytes)
                val denied = ArrayList<String>()
                w.pendingReply(kind, bytes, generation) { denied.add(it) }
                val old = w.controller.outstandingLeases().single()
                fun cancel() {
                    if (cancel.startsWith("stop")) w.host.path.noteStop(if (kind == "reply") key else "stream")
                    else w.host.reset()
                }
                if (cancel.endsWith("before")) cancel()
                w.failThenRecoverWithoutDispatch()
                if (cancel.endsWith("after")) cancel()
                w.main.pump(); w.main.pump()
                assertTrue("$kind/$cancel: intentional cancellation stays silent", denied.isEmpty())
                assertTrue(w.host.phases.isEmpty()); assertTrue(w.backend.clips.isEmpty())
                assertTrue(w.tokens().isEmpty()); assertTrue(w.bridge.posts.isEmpty())
                assertEquals(LeaseState.CLOSED, old.state()); assertFalse(old.discard())
            }
        }
    }

    @Test fun pendingV1SuccessfulRefreshDoesNotDenyOrDiscardGrant() {
        for (kind in listOf("reply", "first-chunk")) {
            val w = world(); val bytes = Fx.audio("renewed")
            val generation = Fx.generation(w.producer.publish("replies", key, bytes), key, bytes)
            val denied = ArrayList<String>()
            w.pendingReply(kind, bytes, generation) { denied.add(it) }
            val old = w.controller.outstandingLeases().single()
            repeat(2) { w.controller.maintain() }
            w.main.pump()
            assertTrue(denied.isEmpty()); assertEquals(1, w.backend.clips.single().started.get())
            assertEquals(setOf(old.token), w.tokens().keys)
            w.backend.clips.single().complete(); w.main.pump()
            assertTrue(w.tokens().isEmpty())
        }
    }
}
