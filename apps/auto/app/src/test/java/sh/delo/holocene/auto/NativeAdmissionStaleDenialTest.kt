package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.Executor

/** Exercises the real controller, journal, path, arbiter and player without a network or audio device. */
internal class NativeAdmissionStaleDenialTest {
    private class ManualExecutor : Executor {
        private val jobs = ArrayDeque<Runnable>()
        override fun execute(command: Runnable) { jobs.addLast(command) }
        fun runNext() { jobs.removeFirst().run() }
        fun drain() { while (jobs.isNotEmpty()) runNext() }
    }
    private class Store : AutoWithdrawalStore {
        override val coordinationKey = Any()
        var bytes = AutoWithdrawalJournal.initialBytes("car", "device")
        override fun load() = bytes.copyOf()
        override fun save(bytes: ByteArray) { this.bytes = bytes.copyOf() }
    }
    private class Source(var raw: String?) : AutoWithdrawalSource {
        override val routeId = "car"
        override val enrollmentId = "device"
        override fun snapshot() = raw
        override fun receipt(value: NativeWithdrawalReceipt) = true
    }
    private val bytes = Fx.audio("private fixture")
    private val key = "replies/a.ogg"
    private val generation = Fx.generation("g1", key, bytes)
    private fun snapshot() = """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"device","revision":1,"active":[{"channel":"replies","key":"$key","generation":"g1","sha256":"${Fx.sha(bytes)}","size":${bytes.size},"published_at":"2026-12-17T00:00:00Z"}],"withdrawals":[]}"""

    @Test fun stoppedDenialCannotReportAgainstLaterAttemptAndCurrentDenialStillReports() {
        val io = ManualExecutor(); val main = Main(); val source = Source(snapshot())
        val controller = Fx.controller(source, Store(), io)
        val host = Host(controller, FakeBackend(), main)
        controller.bootstrap(); io.drain(); main.pump()
        source.raw = null
        host.path.reply(key, bytes, "ogg", generation, denied = { host.denied.add("old:$it") })
        io.runNext() // denial delivered to main, but not yet processed
        host.path.noteStop(key)
        source.raw = snapshot()
        host.path.reply(key, bytes, "ogg", generation, denied = { host.denied.add("new:$it") })
        io.drain(); main.pump(); io.drain(); main.pump()
        assertTrue(host.denied.toString(), host.denied.isEmpty())
        assertEquals(1, host.backend.clips.size)
        assertEquals(1, host.backend.clips.single().started.get())
        assertEquals(key, host.arbiter.current?.id)

        source.raw = null
        host.path.reply("replies/b.ogg", bytes, "ogg", Fx.generation("g2", "replies/b.ogg", bytes),
            denied = { host.denied.add("current:$it") })
        io.drain(); main.pump()
        assertEquals(listOf("current:${NativeAudioPath.UNAVAILABLE}"), host.denied.toList())
        host.shutdown(); io.drain(); main.pump()
    }

    @Test fun resetSuppressesLateDeniedReservationEvenWhenCallbackArrivesAfterReset() {
        val io = ManualExecutor(); val main = Main(); val source = Source(snapshot())
        val controller = Fx.controller(source, Store(), io)
        val host = Host(controller, FakeBackend(), main)
        controller.bootstrap(); io.drain(); main.pump()
        source.raw = null
        host.path.reply(key, bytes, "ogg", generation, denied = { host.denied.add(it) })
        host.reset()
        io.drain(); main.pump()
        assertTrue(host.denied.toString(), host.denied.isEmpty())
        assertNull(host.arbiter.current)
        assertTrue(host.backend.clips.isEmpty())
        host.shutdown(); io.drain(); main.pump()
    }
}
