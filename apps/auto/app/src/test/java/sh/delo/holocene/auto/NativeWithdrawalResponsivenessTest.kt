package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread

/** Everything submitted to the io lane has run and its results have been delivered to the main queue, twice over. */
private fun settle(io: java.util.concurrent.ExecutorService, main: Main) { drain(io); main.pump(); drain(io); main.pump() }

/** Real worker threads, hung network, hung disk, hung player: the caller paths still answer, and no receipt is ever false. */
internal class NativeWithdrawalResponsivenessTest : NativeFixture() {
    private val key = "replies/a.ogg"

    private class Env(val producer: ProducerSession, val bridge: ProducerBridge, val source: GatedSource, val store: GatedStore,
                      val controller: AutoWithdrawalController, val backend: FakeBackend, val main: Main, val host: Host)

    private fun env(io: java.util.concurrent.ExecutorService? = null, worker: java.util.concurrent.Executor = Fx.inline): Env {
        val producer = producer(); val bridge = bridge(producer)
        val source = GatedSource(bridge.source()); val store = GatedStore(AutoWithdrawalFileStore(journalFile()))
        val controller = Fx.controller(source, store, io = io ?: Fx.inline)
        val backend = FakeBackend(); val main = Main()
        return Env(producer, bridge, source, store, controller, backend, main, Host(controller, backend, main, worker))
    }

    @Test fun blockedPrepareKeepsStopAndDestroyResponsiveAndALateHandleNeverMakesAFalseReceipt() {
        val io = pool("withdrawal-io"); val worker = pool("player-worker"); val e = env(io = io, worker = worker)
        val a = Fx.audio("a"); val g = e.producer.publish("replies", key, a)
        e.controller.bootstrap(); settle(io, e.main)
        e.backend.prepareGate = CountDownLatch(1)
        e.host.reply(key, a, Fx.generation(g, key, a)); settle(io, e.main) // the backend hangs inside prepare() on the player worker
        awaitTrue("prepare entered") { e.backend.prepareEntered.get() == 1 }
        assertEquals(setOf(g), e.controller.outstandingTokens()!!.values.toSet())

        e.producer.withdraw("replies", key, g)
        promptly("trust refresh that cuts the clip") { e.controller.maintain(); e.main.pump() }
        settle(io, e.main)
        promptly("stop") { e.host.player.stop() }
        promptly("host shutdown") { e.host.shutdown() }
        // A second host (the service was replaced) over the same controller: still nothing may be acknowledged.
        val second = Host(e.controller, e.backend, e.main, worker)
        promptly("second host maintain") { second.path.maintain(); e.controller.maintain(); e.main.pump() }
        settle(io, e.main)
        assertTrue("the handle is not here yet: no receipt", e.bridge.posts.isEmpty())
        assertEquals(setOf(g), e.controller.outstandingTokens()!!.values.toSet())

        e.backend.prepareGate!!.countDown() // the late handle finally appears
        awaitTrue("late handle released and receipted") { e.main.pump(); e.bridge.posts.size == 1 }
        val late = e.backend.clips.single()
        assertEquals("a late handle is never started", 0, late.started.get()); assertEquals(1, late.releases.get())
        assertTrue(e.controller.outstandingTokens()!!.isEmpty())
        assertEquals(g, (StrictJson.parse(e.bridge.posts.single()) as Map<*, *>)["generation"])
    }

    @Test fun failedReleaseThenReplacementThenLateHandleStaysUnacknowledgedUntilConfirmed() {
        val worker = pool("player-worker"); val e = env(worker = worker)
        val a = Fx.audio("a"); val g = e.producer.publish("replies", key, a)
        e.controller.bootstrap(); e.main.pump()
        e.backend.releaseAllowed = false
        e.backend.prepareGate = CountDownLatch(1)
        e.host.reply(key, a, Fx.generation(g, key, a))
        awaitTrue("prepare entered") { e.backend.prepareEntered.get() == 1 }
        e.producer.withdraw("replies", key, g)
        e.controller.maintain(); e.main.pump()
        e.host.shutdown()
        val second = Host(e.controller, e.backend, e.main, worker) // the replacement service

        e.backend.prepareGate!!.countDown()
        awaitTrue("late handle's release was refused and retained by the controller") {
            e.backend.clips.size == 1 && e.backend.clips[0].releases.get() >= 1 && e.controller.outstandingLeases().single().needsRetry()
        }
        assertEquals(0, e.backend.clips[0].started.get())
        second.path.maintain(); e.main.pump() // the retry belongs to the controller, not to the player that is gone
        awaitTrue("retried") { e.backend.clips[0].releases.get() >= 2 }
        assertTrue("an unconfirmed release is never a receipt", e.bridge.posts.isEmpty())
        assertEquals(setOf(g), e.controller.outstandingTokens()!!.values.toSet())

        e.backend.releaseAllowed = true
        e.controller.maintain(); e.main.pump()
        awaitTrue("confirmed, then receipted") { e.bridge.posts.size == 1 }
        assertTrue(e.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun failedReleaseOfAStartedClipIsRetainedAcrossHostReplacement() {
        val e = env()
        val a = Fx.audio("a"); val g = e.producer.publish("replies", key, a)
        e.controller.bootstrap(); e.main.pump()
        e.backend.releaseAllowed = false
        e.host.reply(key, a, Fx.generation(g, key, a))
        val clip = e.backend.clips.single(); assertEquals(1, clip.started.get())
        e.producer.withdraw("replies", key, g)
        e.controller.maintain(); e.main.pump()
        assertFalse("the player could not confirm", e.host.player.stop())
        e.host.shutdown()
        val second = Host(e.controller, e.backend, e.main)
        e.controller.maintain(); e.main.pump()
        assertTrue(e.bridge.posts.isEmpty()); assertFalse(e.controller.outstandingTokens()!!.isEmpty())
        // The replacement player knows nothing of the stuck handle, yet a LIVE generation still cannot start over it.
        val b = Fx.audio("b"); val g2 = e.producer.publish("replies", "replies/b.ogg", b)
        e.controller.maintain(); e.main.pump()
        second.advance(SpeechArbiter.HALT_DRAIN_MS + 1)
        second.reply("replies/b.ogg", b, Fx.generation(g2, "replies/b.ogg", b))
        assertEquals("nothing new sounds over a handle that may still be playing", 1, e.backend.clips.size)
        assertTrue(second.phases.toString(), second.phases.contains("replies/b.ogg:error:player_release_unconfirmed"))
        assertEquals("the refused clip's own intent is closed again", setOf(g), e.controller.outstandingTokens()!!.values.toSet())
        assertTrue(e.bridge.posts.isEmpty())

        e.backend.releaseAllowed = true
        second.path.maintain(); e.controller.maintain(); e.main.pump()
        assertEquals(1, e.bridge.posts.size); assertTrue(e.controller.outstandingTokens()!!.isEmpty())
        second.advance(SpeechArbiter.HALT_DRAIN_MS + 1)
        second.reply("replies/b.ogg", b, Fx.generation(g2, "replies/b.ogg", b))
        assertEquals("once the handle is confirmed gone the same generation plays", 2, e.backend.clips.size)
        assertEquals(1, e.backend.clips[1].started.get())
    }

    @Test fun reservationInFlightIsDiscardedByAStopAndByAReset() {
        val io = pool("withdrawal-io"); val e = env(io = io)
        val a = Fx.audio("a"); val b = Fx.audio("b")
        val g = e.producer.publish("replies", key, a); val g2 = e.producer.publish("replies", "replies/b.ogg", b)
        e.controller.bootstrap(); drain(io); e.main.pump()

        var entered = e.source.snapshotsEntered.get()
        e.source.snapshotGate = CountDownLatch(1)
        e.host.reply(key, a, Fx.generation(g, key, a))
        awaitTrue("reservation is hung on the producer") { e.source.snapshotsEntered.get() > entered }
        e.host.stopReply(key) // the driver stops this reply while its durable intent is still being written
        e.source.snapshotGate!!.countDown(); drain(io); e.main.pump(); drain(io)
        assertTrue(e.backend.clips.isEmpty()); assertNull(e.host.arbiter.current); assertTrue(e.host.arbiter.queued.isEmpty())
        assertTrue("a stopped reservation never stays outstanding", e.controller.outstandingTokens()!!.isEmpty())
        assertTrue(e.host.denied.isEmpty())

        entered = e.source.snapshotsEntered.get()
        e.source.snapshotGate = CountDownLatch(1)
        e.host.reply("replies/b.ogg", b, Fx.generation(g2, "replies/b.ogg", b))
        awaitTrue("second reservation hung") { e.source.snapshotsEntered.get() > entered }
        e.host.arbiter.reset(); e.host.path.afterReset() // the page was torn down
        e.source.snapshotGate!!.countDown(); drain(io); e.main.pump(); drain(io)
        assertTrue(e.backend.clips.isEmpty()); assertTrue(e.host.arbiter.queued.isEmpty())
        assertTrue(e.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun hungNetworkNeverBlocksTheCallerPaths() {
        val io = pool("withdrawal-io"); val e = env(io = io)
        val a = Fx.audio("a"); val g = e.producer.publish("replies", key, a)
        e.controller.bootstrap(); drain(io); e.main.pump()
        e.host.reply(key, a, Fx.generation(g, key, a)); drain(io); e.main.pump()
        assertEquals(1, e.backend.clips.single().started.get())

        e.source.snapshotGate = CountDownLatch(1)
        val other = Fx.audio("b"); val g2 = e.producer.publish("replies", "replies/b.ogg", other)
        promptly("reply while the producer hangs") { e.host.reply("replies/b.ogg", other, Fx.generation(g2, "replies/b.ogg", other)) }
        promptly("maintain while the producer hangs") { e.controller.maintain(); e.host.path.maintain() }
        promptly("readSnapshot while the producer hangs") { assertNotNull(e.controller.readSnapshot()) }
        promptly("stop while the producer hangs") { e.host.player.stop() }
        promptly("shutdown while the producer hangs") { e.host.shutdown() }
        e.source.snapshotGate!!.countDown(); drain(io); e.main.pump(); drain(io)
        assertTrue(e.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun hungDiskNeverBlocksTheCallerPaths() {
        val io = pool("withdrawal-io"); val e = env(io = io)
        val a = Fx.audio("a"); val g = e.producer.publish("replies", key, a)
        e.controller.bootstrap(); drain(io); e.main.pump()
        e.host.reply(key, a, Fx.generation(g, key, a)); drain(io); e.main.pump()

        e.producer.publish("replies", "replies/b.ogg", Fx.audio("b")) // a new snapshot: the next refresh must write history
        e.store.saveGate = CountDownLatch(1)
        e.controller.maintain()
        awaitTrue("the io lane is stuck in a disk write") { e.store.savesEntered.get() > 0 }
        promptly("reply while the disk hangs") { e.host.reply("replies/c.ogg", Fx.audio("c"), Fx.generation("f".repeat(32), "replies/c.ogg", Fx.audio("c"))) }
        promptly("maintain while the disk hangs") { e.host.path.maintain() }
        promptly("readSnapshot while the disk hangs") { e.controller.readSnapshot() }
        promptly("stopReply while the disk hangs") { e.host.stopReply(key) }
        promptly("shutdown while the disk hangs") { e.host.shutdown() }
        promptly("player stop while the disk hangs") { e.host.player.stop() }
        e.store.saveGate!!.countDown(); drain(io); e.main.pump(); drain(io)
        assertTrue(e.bridge.posts.isEmpty())
        assertTrue(e.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun hungPlayerReleaseNeverBlocksAndNeverMakesAReceiptEarly() {
        val io = pool("withdrawal-io"); val worker = pool("player-worker"); val e = env(io = io, worker = worker)
        val a = Fx.audio("a"); val g = e.producer.publish("replies", key, a)
        e.controller.bootstrap(); settle(io, e.main)
        e.host.reply(key, a, Fx.generation(g, key, a)); settle(io, e.main)
        awaitTrue("started") { e.main.pump(); e.backend.clips.size == 1 && e.backend.clips[0].started.get() == 1 }
        e.backend.releaseGate = CountDownLatch(1)
        e.producer.withdraw("replies", key, g)
        promptly("cut with a hung release") { e.controller.maintain(); e.main.pump() }
        settle(io, e.main)
        promptly("stop with a hung release") { assertFalse(e.host.player.stop()) }
        promptly("shutdown with a hung release") { e.host.shutdown() }
        assertTrue(e.bridge.posts.isEmpty())
        assertEquals(setOf(g), e.controller.outstandingTokens()!!.values.toSet())
        e.backend.releaseGate!!.countDown()
        awaitTrue("confirmed and receipted") { e.main.pump(); e.bridge.posts.size == 1 }
        assertTrue(e.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun theSharedProductionWorkersCarryAWithdrawalFromCutToReceipt() {
        val producer = producer(); val bridge = bridge(producer)
        val controller = AutoWithdrawalController.create(bridge.source(), AutoWithdrawalFileStore(journalFile()))
        val backend = FakeBackend(); val main = Main()
        val host = Host(controller, backend, main, NativeWorkers.releasePool())
        try {
            val a = Fx.audio("a"); val g = producer.publish("replies", key, a)
            controller.bootstrap()
            awaitTrue("native trust") { main.pump(); controller.readSnapshot() != null }
            host.reply(key, a, Fx.generation(g, key, a))
            awaitTrue("the clip plays") { main.pump(); backend.clips.size == 1 && backend.clips[0].started.get() == 1 }
            assertEquals(setOf(g), controller.outstandingTokens()!!.values.toSet())

            val request = producer.withdraw("replies", key, g)
            controller.maintain()
            awaitTrue("cut, released on the pool thread, receipted") { main.pump(); bridge.posts.size == 1 }
            assertEquals(1, backend.clips[0].releases.get()); assertEquals(1, backend.clips[0].started.get())
            assertTrue(controller.outstandingTokens()!!.isEmpty())
            assertEquals(request, (StrictJson.parse(bridge.posts.single()) as Map<*, *>)["request_id"])
        } finally { controller.close() }
    }

    @Test fun theJournalNeverHoldsItsMonitorAcrossTheNetwork() {
        val producer = producer(); val bridge = bridge(producer)
        val source = GatedSource(bridge.source()); val journal = AutoWithdrawalJournal(source, AutoWithdrawalFileStore(journalFile()))
        val a = Fx.audio("a"); val g = producer.publish("replies", key, a)
        assertNotNull(journal.refreshed())
        val gen = Fx.generation(g, key, a)

        source.snapshotGate = CountDownLatch(1)
        val before = source.snapshotsEntered.get()
        val fetch = thread(isDaemon = true) { journal.refreshed() }
        awaitTrue("snapshot fetch hung") { source.snapshotsEntered.get() > before }
        promptly("reserve while a fetch hangs") { assertTrue(journal.reserve("tok1", gen, a, "replies")) }
        promptly("outstanding while a fetch hangs") { assertEquals(setOf("tok1"), journal.outstanding()!!.keys) }
        promptly("released while a fetch hangs") { assertTrue(journal.released("tok1", g)) }
        source.snapshotGate!!.countDown(); fetch.join(8000)

        producer.withdraw("replies", key, g)
        assertNotNull(journal.refreshed())
        source.receiptGate = CountDownLatch(1)
        val post = thread(isDaemon = true) { journal.retryReceipts() }
        awaitTrue("receipt hung") { source.receiptsEntered.get() == 1 }
        promptly("outstanding while a receipt hangs") { assertTrue(journal.outstanding()!!.isEmpty()) }
        promptly("refresh while a receipt hangs") { assertNotNull(journal.refreshed()) }
        assertFalse("a withdrawn generation can no longer be reserved", promptly("reserve") { journal.reserve("tok2", gen, a, "replies") })
        source.receiptGate!!.countDown(); post.join(8000)
        assertEquals(1, bridge.posts.size)
        assertEquals("exactly once", 0, journal.retryReceipts())
    }
}
