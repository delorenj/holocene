package sh.delo.holocene.auto

import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit

/** Real SummaryProducer -> authenticated Adapter -> HTTP transport -> journal/controller -> native output. */
internal class NativeSummaryAuthorityTest : NativeFixture() {
    private class Clock(var wall: Long = 100000, var elapsed: Long = 1000) : WithdrawalClock {
        override fun wallMillis() = wall
        override fun elapsedMillis() = elapsed
        fun advance(ms: Long) { wall += ms; elapsed += ms }
    }
    private class Deadlines(private val clock: Clock) : WithdrawalDeadlineScheduler {
        private class Job(val at: Long, val run: () -> Unit, var cancelled: Boolean = false)
        private val jobs = ArrayList<Job>()
        override fun after(millis: Long, action: () -> Unit): () -> Unit {
            require(millis > 0)
            val job = Job(clock.elapsed + millis, action); jobs.add(job)
            return { job.cancelled = true }
        }
        fun fire() {
            while (true) {
                val job = jobs.firstOrNull { !it.cancelled && it.at <= clock.elapsed } ?: break
                job.cancelled = true; job.run()
            }
        }
    }
    private class Producer : AutoCloseable {
        private val root = File("../../..").canonicalFile
        private val process = ProcessBuilder("bwrap", "--unshare-user", "--unshare-net", "--die-with-parent",
            "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
            "--ro-bind", root.path, "/source", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/scratch",
            "--clearenv", "--setenv", "HOME", "/scratch", "--setenv", "TMPDIR", "/scratch",
            "/usr/bin/python3", "-B", "/source/apps/auto/tests/native_summary_v2_fixture.py", "--serve", Fx.TOKEN)
            .redirectError(ProcessBuilder.Redirect.INHERIT).start()
        private val input = process.outputStream.bufferedWriter()
        private val output = process.inputStream.bufferedReader()
        val events = CopyOnWriteArrayList<String>()
        @Synchronized fun call(command: String): Map<*, *> {
            input.write(command); input.newLine(); input.flush()
            return StrictJson.parse(output.readLine() ?: error("producer exited")) as Map<*, *>
        }
        fun clock(ms: Long) { assertEquals("yes", call("""{"op":"clock","millis":$ms}""")["ok"]) }
        fun publish(key: String, bytes: ByteArray, deadline: Long): String? =
            call("""{"op":"publish","key":"$key","audio":"${Base64.getEncoder().encodeToString(bytes)}","deadline":$deadline}""")["generation"] as? String
        fun context() { assertEquals("yes", call("""{"op":"context"}""")["ok"]) }
        fun withdraw(key: String, generation: String) { assertNotNull(call("""{"op":"withdraw","key":"$key","generation":"$generation"}""")["request_id"]) }
        fun http(method: String, auth: String, body: ByteArray, version: String): Pair<Int, String> {
            val r = call("""{"op":"http","method":"$method","auth":"$auth","body":"${Base64.getEncoder().encodeToString(body)}","version":"$version"}""")
            val code = (r["code"] as String).toInt()
            if (method == "POST" && code == 200) events.add("receipt")
            return code to String(Base64.getDecoder().decode(r["body"] as String), Charsets.UTF_8)
        }
        override fun close() { try { call("""{"op":"quit"}""") } finally { process.destroyForcibly() } }
    }
    private class Bridge(val producer: Producer, val clock: Clock) : AutoCloseable {
        val server = MockWebServer()
        var offline = false
        /** How many of the next requests are lost, as on a bad mobile link. */
        @Volatile var lose = 0
        var delay = 0L
        var cached: String? = null
        var mutate: (String) -> String = { it }
        var latest = ""
        @Volatile var gate: CountDownLatch? = null
        @Volatile var waiting = false
        init {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(r: RecordedRequest): MockResponse {
                    if (offline) return MockResponse().setResponseCode(503)
                    if (lose > 0) { lose--; return MockResponse().setResponseCode(503) }
                    gate?.let { waiting = true; check(it.await(8, TimeUnit.SECONDS)); waiting = false }
                    val version = if (r.path == "/v2/withdrawal") "earshot-withdrawal.v2" else "earshot-withdrawal.v1"
                    val (code, wire) = producer.http(r.method!!, r.getHeader("Authorization") ?: "", r.body.readByteArray(), version)
                    if (r.method == "GET") {
                        latest = cached ?: wire
                        clock.advance(delay)
                        return MockResponse().setResponseCode(code).setBody(mutate(latest))
                    }
                    return MockResponse().setResponseCode(code).setBody(wire)
                }
            }
            server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
        }
        fun source(installation: String = "installation", version: String = "earshot-withdrawal.v2"): AutoWithdrawalSource = HttpAutoWithdrawalSource(
            NativeWithdrawalTransport.fixture(server.url("/v1/withdrawal").toString().replace("localhost", "127.0.0.1"), "car", "device",
                CredentialResolver { DeviceCredential.orNull("holocene-auto", Fx.TOKEN) }), installation, version, clock)
        override fun close() = server.shutdown()
    }
    private inner class Rig {
        val clock = Clock()
        val deadlines = Deadlines(clock)
        val producer = own(Producer())
        val bridge = own(Bridge(producer, clock))
        val store = AutoWithdrawalFileStore(journalFile())
        val source = bridge.source()
        val journal = AutoWithdrawalJournal(source, store)
        val controller = AutoWithdrawalController(journal, "car", "device", Fx.inline, Fx.inline, deadlines)
        val main = Main()
        val backend = FakeBackend()
        val host = Host(controller, backend, main, wallClock = { clock.wall })
        val bytes = "synthetic audio".toByteArray()
        fun publish(deadline: Long = 104, key: String = "summary/a.ogg"): AudioGeneration =
            Fx.generation(producer.publish(key, bytes, deadline) ?: error("publish refused"), key, bytes)
        fun play(g: AudioGeneration) { host.path.summary(g.key, bytes, "ogg", g) { host.denied.add(it) }; main.pump() }
        fun advance(ms: Long, server: Boolean = true) {
            clock.advance(ms)
            if (server) producer.clock(clock.wall)
            deadlines.fire(); main.pump()
        }
    }

    @Test fun governedSummaryAttemptUsesProducerAuthorityAndIsolatesLateCallbacks() {
        val r = Rig(); val first = r.publish(200)
        val phases = mutableListOf<String>()
        var allowed = true
        val owner = GovernedReplyAttempts({ allowed },
            { id, data, ext, generation, permit, denied -> r.host.path.summary(id, data, ext, generation, permit, denied) },
            { id -> r.host.path.noteStop(id); r.host.arbiter.cancel(id) },
            { _, _, handle, phase -> phases.add("$handle:$phase") })
        r.host.observeDecision = { owner.decision(it) }
        r.host.observePhase = { id, phase -> owner.phase(id, phase) }
        fun phase(id: String) = phases.filter { it.startsWith("$id:") }.map { it.substringAfter(':') }
        val old = owner.offer("old", "same", r.bytes, "ogg", first)!!; r.main.pump()
        val oldClip = r.backend.clips.single(); assertEquals(1, oldClip.started.get())
        owner.cancelPage("old"); r.main.pump()
        assertEquals(listOf("reserved", "started", "cancelled"), phase(old))
        r.producer.withdraw(first.key, first.generationId); r.controller.maintain(); r.main.pump()
        val nextGen = r.publish(200); assertNotEquals(first.generationId, nextGen.generationId)
        r.host.advance(SpeechArbiter.HALT_DRAIN_MS + 1)
        val next = owner.offer("new", "same", r.bytes, "ogg", nextGen)!!; r.main.pump()
        assertEquals(next, r.host.arbiter.current?.id)
        owner.cancel("old", next); owner.cancel("old", old); oldClip.complete(); oldClip.reportPrepared(); r.main.pump()
        assertEquals(next, r.host.arbiter.current?.id)
        r.backend.clips.last().complete(); r.main.pump()
        assertEquals(listOf("reserved", "started", "ended"), phase(next))
        val stale = owner.offer("new", "stale", r.bytes, "ogg", first)!!; r.main.pump()
        assertEquals(listOf("reserved", "unavailable"), phase(stale))
        allowed = false
        val denied = owner.offer("new", "denied", r.bytes, "ogg", nextGen)!!; r.main.pump()
        assertEquals(listOf("reserved", "unavailable"), phase(denied))
        assertTrue(phases.none { it.contains("synthetic audio") || it.contains(first.key) })
    }

    @Test fun realProducerForgetsAcknowledgedWithdrawalsIncludingOnesNeverSeen() {
        val r = Rig(); val missed = r.publish(200)
        r.producer.withdraw(missed.key, missed.generationId) // the phone was offline for the whole life of this clip
        r.controller.maintain(); r.main.pump()
        assertEquals(listOf("receipt"), r.producer.events.toList())
        val g = r.publish(200, "summary/b.ogg"); r.play(g)
        assertEquals(1, r.backend.clips.single().started.get())
        fun listed() = (StrictJson.parse(r.bridge.latest) as Map<*, *>)["withdrawals"] as List<*>
        assertTrue("acknowledged: gone from this install's list", listed().isEmpty())
        r.producer.withdraw(g.key, g.generationId); r.controller.maintain(); r.main.pump()
        assertEquals(1, listed().size); assertFalse(r.host.player.playing)
        assertEquals(listOf("receipt", "receipt"), r.producer.events.toList())
        r.controller.maintain(); r.main.pump(); assertTrue(listed().isEmpty())
        r.play(missed); r.play(g)
        assertEquals("neither withdrawn clip plays again", 1, r.backend.clips.size)
    }

    @Test fun realProducerFreshSuccessExactAndLateDeadlineAndV1Deny() {
        val r = Rig(); val g = r.publish()
        r.play(g)
        assertEquals(1, r.backend.clips.single().started.get())
        assertTrue(r.host.path.permits(r.bytes, g, "summary"))
        r.advance(3999); assertTrue(r.host.player.playing)
        r.advance(1); assertFalse(r.host.player.playing)
        assertTrue(r.backend.clips.single().releases.get() > 0)
        assertTrue(r.controller.outstandingTokens()!!.isEmpty())
        assertFalse(r.host.path.permits(r.bytes, g, "summary"))
        r.advance(1); r.play(g); r.controller.maintain(); r.main.pump(); assertEquals(1, r.backend.clips.size)
        assertEquals(listOf("receipt"), r.producer.events.toList())

        val other = Rig(); val legacy = other.publish()
        val controller = AutoWithdrawalController(AutoWithdrawalJournal(other.bridge.source(version = "earshot-withdrawal.v1"), other.store), "car", "device", Fx.inline, Fx.inline, other.deadlines)
        val host = Host(controller, FakeBackend(), Main())
        host.path.summary(legacy.key, other.bytes, "ogg", legacy) { host.denied.add(it) }; host.main.pump()
        assertEquals(listOf(NativeAudioPath.UNAVAILABLE), host.denied.toList()); assertTrue(host.backend.clips.isEmpty())
    }

    @Test fun queuedAndPreparingExpiryUseRealFenceAndLatePreparedHandleCannotStart() {
        val queued = Rig(); val g = queued.publish()
        queued.host.arbiter.recordingStarted()
        queued.play(g)
        assertTrue(queued.backend.clips.isEmpty())
        assertEquals(LeaseState.QUEUED, queued.controller.outstandingLeases().single().state())
        queued.advance(4000)
        assertTrue(queued.host.path.fence.audioClips().isEmpty()); assertTrue(queued.controller.outstandingTokens()!!.isEmpty())
        queued.host.arbiter.recordingEnded(); queued.host.arbiter.tick(); queued.main.pump()
        assertTrue(queued.backend.clips.isEmpty())

        val preparing = Rig(); val p = preparing.publish()
        preparing.backend.deferPrepared = true
        preparing.play(p)
        val handle = preparing.backend.clips.single()
        assertEquals(0, handle.started.get())
        preparing.advance(4000)
        handle.reportPrepared(); preparing.main.pump()
        assertEquals(0, handle.started.get()); assertTrue(handle.releases.get() > 0)
        assertTrue(preparing.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun fortySecondSummaryRenewsOnlyWhilePlaying() {
        val r = Rig(); val g = r.publish(200); r.play(g)
        val clip = r.backend.clips.single()
        repeat(20) {
            r.advance(2000)
            assertTrue("playing at ${(it + 1) * 2}s", r.host.player.playing)
        }
        assertTrue(r.bridge.server.requestCount > 2)
        clip.complete(); r.main.pump()
        assertTrue(r.controller.outstandingTokens()!!.isEmpty())
        val requests = r.bridge.server.requestCount
        repeat(5) { r.advance(2000) }
        assertEquals("no refresh after release", requests, r.bridge.server.requestCount)
    }

    @Test fun oneLostRenewalIsRepeatedInsideTheLeaseButTwoEndTheClip() {
        val r = Rig(); val g = r.publish(200); r.play(g)
        r.bridge.lose = 1
        r.advance(2500)
        assertEquals("the request was lost", 0, r.bridge.lose)
        repeat(4) { r.advance(2000); assertTrue("one lost request never stops a clip", r.host.player.playing) }
        r.bridge.lose = 2
        r.advance(2500)
        assertFalse(r.host.player.playing)
        assertTrue(r.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun aStuckHandleIsNotOutputThatKeepsRenewing() {
        val r = Rig(); val g = r.publish(200); r.play(g)
        r.backend.releaseAllowed = false
        r.host.stopReply(g.key)
        assertTrue(r.controller.stuckHandles())
        r.advance(2500)
        val requests = r.bridge.server.requestCount
        repeat(10) { r.advance(2000) }
        assertEquals("a stopped clip asks for nothing", requests, r.bridge.server.requestCount)
        r.backend.releaseAllowed = true
        r.controller.maintain(); r.main.pump()
        assertFalse(r.controller.stuckHandles())
    }

    @Test fun missingRefreshAndCachedRefreshNeverRenewLeaseDelayedArrivalDenies() {
        val r = Rig(); val g = r.publish(200)
        r.play(g)
        r.bridge.cached = r.bridge.latest
        r.advance(4000); r.controller.maintain(); r.main.pump()
        assertTrue(r.host.player.playing)
        r.advance(1000)
        assertFalse(r.host.player.playing)
        assertFalse(r.host.path.permits(r.bytes, g, "summary"))
        assertTrue("no invented receipt without producer withdrawal", r.producer.events.isEmpty())

        val missing = Rig(); val m = missing.publish(200); missing.play(m)
        missing.bridge.offline = true
        missing.advance(5000)
        assertFalse(missing.host.player.playing); assertTrue(missing.controller.outstandingTokens()!!.isEmpty())

        val delayed = Rig(); val d = delayed.publish(200)
        delayed.bridge.delay = 5000
        delayed.play(d)
        assertEquals(listOf(NativeAudioPath.UNAVAILABLE), delayed.host.denied.toList())
        assertTrue(delayed.backend.clips.isEmpty()); assertNull(delayed.controller.readSnapshot())
    }

    @Test fun renewalKeepsContentButEquivocationRollbackAndInstallationMismatchDeny() {
        val r = Rig(); val g = r.publish(200); r.play(g)
        val revision = (StrictJson.parse(r.bridge.latest) as Map<*, *>)["revision"]
        r.advance(4000); r.controller.maintain(); r.main.pump()
        assertEquals(revision, (StrictJson.parse(r.bridge.latest) as Map<*, *>)["revision"])
        r.advance(1001); assertTrue(r.host.player.playing)
        r.bridge.mutate = { it.replace("\"expires_at\":200", "\"expires_at\":201") }
        r.controller.maintain(); r.main.pump(); assertFalse(r.host.player.playing)
        // History still rejects immutable generation mutations even at a later revision.
        r.bridge.mutate = { Regex("\"revision\":\\d+").replace(it.replace("\"expires_at\":200", "\"expires_at\":201"), "\"revision\":9999") }
        assertNull(r.journal.refreshed())

        val wrong = Rig(); wrong.publish(200)
        val journal = AutoWithdrawalJournal(wrong.bridge.source("other"), wrong.store)
        assertFalse(journal.refresh())
        val rollback = Rig(); val old = rollback.publish(200); rollback.play(old)
        rollback.advance(1000); rollback.controller.maintain(); rollback.main.pump()
        rollback.clock.wall--; rollback.controller.maintain(); rollback.main.pump()
        assertFalse(rollback.host.player.playing)
        rollback.clock.wall += 2; assertFalse(rollback.journal.refresh())
        val mono = Rig(); mono.publish(200); assertTrue(mono.journal.refresh())
        mono.clock.elapsed--; assertFalse(mono.journal.refresh())
        mono.clock.elapsed += 2; assertFalse(mono.journal.refresh())
    }

    @Test fun durableHistorySurvivesRestartButMonotonicLeaseDoesNot() {
        val r = Rig(); val g = r.publish(200); assertTrue(r.journal.refresh())
        val restarted = AutoWithdrawalJournal(r.source, r.store)
        assertNull(restarted.timedCurrent())
        assertFalse(restarted.reserve("afterRestart", g, r.bytes, "summary"))
        assertFalse("a cached persisted lease cannot get a new monotonic start", restarted.refresh())
        r.advance(1)
        assertTrue(restarted.refresh()); assertTrue(restarted.reserve("freshRequest", g, r.bytes, "summary"))
        assertTrue(restarted.released("freshRequest", g.generationId))
        val original = r.bridge.latest
        r.producer.context(); assertTrue(restarted.refresh())
        r.bridge.cached = original
        assertFalse("durable revision/generation rollback", AutoWithdrawalJournal(r.source, r.store).refresh())
    }

    @Test fun earlierContextAndWithdrawalStopAndReceiptWaitsForConfirmedReleaseBeforeSameKeyReplacement() {
        for (context in listOf(true, false)) {
            val r = Rig(); val g = r.publish(200); r.play(g)
            r.backend.onReleaseConfirmed = { r.producer.events.add("released") }
            r.backend.releaseAllowed = false
            if (context) r.producer.context() else r.producer.withdraw(g.key, g.generationId)
            r.controller.maintain(); r.main.pump()
            assertFalse(r.host.player.playing)
            assertTrue(r.controller.outstandingTokens()!!.isNotEmpty())
            assertTrue("release refused: no quiescence receipt", r.producer.events.isEmpty())
            assertNull("same-key blocked before receipt", r.producer.publish(g.key, r.bytes, 200))
            r.backend.releaseAllowed = true
            r.host.player.retryReleases(); r.main.pump(); r.controller.maintain(); r.main.pump()
            assertTrue(r.controller.outstandingTokens()!!.isEmpty())
            assertEquals(listOf("released", "receipt"), r.producer.events.toList())
            val replacement = r.publish(200)
            assertNotEquals(g.generationId, replacement.generationId)
            r.play(replacement)
            assertEquals(1, r.backend.clips.last().started.get())
            assertFalse(r.host.path.permits(r.bytes, g, "summary"))
        }
    }

    @Test fun prepareStillInFlightAtExpiryRetainsTokenUntilLateHandleIsConfirmedReleased() {
        val r = Rig(); val g = r.publish()
        val jobs = ArrayDeque<Runnable>()
        val host = Host(r.controller, r.backend, r.main, Executor { jobs.add(it) }, wallClock = { r.clock.wall })
        r.backend.onReleaseConfirmed = { r.producer.events.add("released") }
        host.path.summary(g.key, r.bytes, "ogg", g); r.main.pump()
        assertTrue(r.backend.clips.isEmpty())
        assertEquals(LeaseState.HANDED, r.controller.outstandingLeases().single().state())
        r.advance(4000); r.controller.maintain(); r.main.pump()
        assertTrue(r.producer.events.isEmpty()); assertTrue(r.controller.outstandingTokens()!!.isNotEmpty())
        jobs.removeFirst().run() // delayed prepare finally returns its cancelled handle
        assertEquals(0, r.backend.clips.single().started.get())
        assertTrue(r.producer.events.isEmpty()) // a release JOB is still not release confirmation
        jobs.removeFirst().run(); r.main.pump()
        assertEquals(listOf("released", "receipt"), r.producer.events.toList())
        assertTrue(r.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun unavailabilityAndStrictMalformedOrMismatchedWireCloseLiveOutput() {
        val mutations: List<(String) -> String> = listOf(
            { it.replace("\"installation_id\":\"installation\",", "") },
            { it.replace("\"version\":\"earshot-withdrawal.v2\"", "\"version\":\"earshot-withdrawal.v1\"") },
            { it.replace("\"route_id\":\"car\"", "\"route_id\":\"other\"") },
            { it.replace("\"enrollment_id\":\"device\"", "\"enrollment_id\":\"other\"") },
            { it.replace("\"expires_at\":200", "\"expires_at\":\"200\"") },
            { it.replace("\"expires_at\":200", "\"expires_at\":200,\"expires_at\":200") },
        )
        for (mutation in mutations) {
            val r = Rig(); val g = r.publish(200); r.play(g)
            assertTrue(r.host.player.playing)
            r.bridge.mutate = mutation
            r.controller.maintain(); r.main.pump()
            assertNull(r.controller.readSnapshot()); assertFalse(r.host.player.playing)
            assertTrue(r.controller.outstandingTokens()!!.isEmpty()); assertTrue(r.producer.events.isEmpty())
        }
        val r = Rig(); val g = r.publish(200); r.play(g); r.bridge.offline = true
        r.controller.maintain(); r.main.pump()
        assertFalse(r.host.player.playing); assertNull(r.controller.readSnapshot())
        assertTrue(r.controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun playbackClockObservationCannotBeErasedByANewFetchEnvelope() {
        val r = Rig(); val g = r.publish(200); r.play(g)
        r.advance(3000)
        assertTrue(r.host.path.permits(r.bytes, g, "summary")) // shared clock high-water mark
        r.clock.wall -= 1000
        r.controller.maintain(); r.main.pump()
        assertFalse(r.host.player.playing); assertFalse(r.journal.refresh())
    }

    @Test fun identicalLeaseRetainsOriginalEnvelopeEvenIfWallClockStalls() {
        val r = Rig(); val g = r.publish(200); r.play(g)
        val timing = r.journal.timedCurrent()!!.timing
        r.clock.elapsed += 4000 // no rollback, but wall time does not advance
        r.controller.maintain(); r.main.pump()
        assertSame("same authority stamp must never re-anchor", timing, r.journal.timedCurrent()!!.timing)
        r.clock.elapsed += 1000; r.deadlines.fire(); r.main.pump()
        assertFalse(r.host.player.playing); assertFalse(r.journal.refresh())
    }

    @Test fun inflightRefreshCannotDelayDeadlineReleaseOrMintQuiescenceEarly() {
        val r = Rig(); val g = r.publish()
        val lane = pool("summary-refresh")
        val c = AutoWithdrawalController(r.journal, "car", "device", lane, Fx.inline, r.deadlines)
        val host = Host(c, r.backend, r.main, wallClock = { r.clock.wall })
        r.backend.onReleaseConfirmed = { r.producer.events.add("released") }
        host.path.summary(g.key, r.bytes, "ogg", g)
        awaitTrue("fresh native Summary starts") { r.main.pump(); r.backend.clips.singleOrNull()?.started?.get() == 1 }
        drain(lane)
        val gate = CountDownLatch(1); r.bridge.gate = gate
        c.maintain()
        awaitTrue("refresh in flight") { r.bridge.waiting }
        try {
            r.advance(4000)
            assertFalse(host.player.playing)
            assertEquals(listOf("released"), r.producer.events.toList())
            assertTrue("release journal flush still queued behind network", c.outstandingTokens()!!.isNotEmpty())
        } finally { r.bridge.gate = null; gate.countDown() }
        drain(lane); r.main.pump()
        c.maintain(); drain(lane); r.main.pump(); drain(lane)
        assertTrue(c.outstandingTokens()!!.isEmpty())
        assertEquals(listOf("released", "receipt"), r.producer.events.toList())
        c.close()
    }

    /** Same real producer/controller rig as the expiry tests; only owner-queue dispatch varies. */
    private fun failedThenRenewed(r: Rig, dispatchFailure: Boolean = false) {
        r.bridge.offline = true
        r.controller.maintain()
        assertNull(r.controller.readSnapshot())
        if (dispatchFailure) r.main.pump()
        r.clock.advance(1); r.producer.clock(r.clock.wall) // newly issued, unchanged-content lease
        r.bridge.offline = false
        r.controller.maintain()
        assertNotNull(r.controller.readSnapshot())
    }

    @Test fun failedThenRenewedBeforeOwnerDispatchHaltsAndRetainsReleaseFence() {
        for (schedule in listOf("coalesced", "success-already-posted", "failure-dispatched")) {
            val r = Rig(); val g = r.publish(200); r.play(g)
            val handle = r.backend.clips.single()
            val tokens = r.controller.outstandingTokens()
            r.backend.onReleaseConfirmed = { r.producer.events.add("released") }
            r.backend.releaseAllowed = false
            if (schedule == "success-already-posted") r.controller.maintain()
            failedThenRenewed(r, dispatchFailure = schedule == "failure-dispatched")
            r.main.pump()
            assertFalse("$schedule: valid renewal cannot erase failure", r.host.player.playing)
            assertTrue("$schedule: real handle release attempted", handle.releases.get() > 0)
            assertEquals(tokens, r.controller.outstandingTokens())
            assertTrue(r.controller.stuckHandles())
            assertTrue("no fabricated quiescence or withdrawal receipt", r.producer.events.isEmpty())
            // A delayed prepared callback and further valid refreshes cannot resurrect the old attempt.
            handle.reportPrepared()
            r.controller.maintain(); r.main.pump()
            assertFalse(r.host.player.playing); assertEquals(1, handle.started.get())
            r.producer.withdraw(g.key, g.generationId)
            r.controller.maintain(); r.main.pump()
            assertTrue("withdrawal still waits for actual release", r.producer.events.isEmpty())
            assertEquals(tokens, r.controller.outstandingTokens())
            assertNull(r.producer.publish(g.key, r.bytes, 200))
            r.backend.releaseAllowed = true
            r.host.player.retryReleases(); r.main.pump()
            r.controller.maintain(); r.main.pump()
            assertEquals(listOf("released", "receipt"), r.producer.events.toList())
            assertTrue(r.controller.outstandingTokens()!!.isEmpty())
        }
    }

    @Test fun failedThenRenewedDropsQueuedPreparingAndUndeliveredAttempts() {
        for (position in listOf("queued", "preparing", "grant-pending")) {
            val r = Rig(); val g = r.publish(200)
            if (position == "queued") r.host.arbiter.recordingStarted()
            if (position == "preparing") r.backend.deferPrepared = true
            // Deliberately do not dispatch a grant for the last case: it predates the trust failure.
            r.host.path.summary(g.key, r.bytes, "ogg", g)
            if (position != "grant-pending") r.main.pump()
            assertTrue(r.controller.outstandingTokens()!!.isNotEmpty())
            failedThenRenewed(r)
            r.main.pump()
            assertTrue("$position: no old clip survives", r.host.path.fence.audioClips().isEmpty())
            assertTrue("$position: all old tokens confirmed closed", r.controller.outstandingTokens()!!.isEmpty())
            if (position == "queued") r.host.arbiter.recordingEnded()
            r.backend.clips.forEach { it.reportPrepared() }
            r.main.pump()
            assertFalse(r.host.player.playing)
            assertTrue(r.backend.clips.all { it.started.get() == 0 })
            assertTrue("unavailability is not a producer withdrawal", r.producer.events.isEmpty())
        }
    }

    @Test fun renewedTrustRequiresExplicitNewAttemptAfterOldRelease() {
        val r = Rig(); val g = r.publish(200); r.play(g)
        val old = r.backend.clips.single()
        failedThenRenewed(r)
        r.main.pump()
        assertFalse(r.host.player.playing)
        assertTrue(old.releases.get() > 0)
        assertTrue(r.controller.outstandingTokens()!!.isEmpty())
        r.controller.maintain(); r.main.pump()
        assertFalse("successful refresh alone never restarts an invalidated attempt", r.host.player.playing)
        assertEquals(1, old.started.get())
        r.host.advance(SpeechArbiter.HALT_DRAIN_MS) // existing arbiter tail-drain, not authority renewal
        assertFalse(r.host.player.playing)
        r.play(g) // explicit NEW attempt for the still-authorized generation is allowed
        assertEquals(2, r.backend.clips.size)
        assertEquals(1, r.backend.clips.last().started.get())
        assertEquals(1, old.started.get())
        assertTrue(r.producer.events.isEmpty())
    }

    @Test fun coalescedSuccessfulRenewalsPreserveUnchangedPlayingAttempt() {
        val r = Rig(); val g = r.publish(200); r.play(g)
        val handle = r.backend.clips.single()
        val tokens = r.controller.outstandingTokens()
        repeat(3) {
            r.clock.advance(1); r.producer.clock(r.clock.wall)
            r.controller.maintain()
        }
        r.main.pump()
        assertTrue(r.host.player.playing)
        assertSame(handle, r.backend.clips.single())
        assertEquals(1, handle.started.get()); assertEquals(0, handle.releases.get())
        assertEquals(tokens, r.controller.outstandingTokens())
        assertTrue(r.producer.events.isEmpty())
    }

    @Test fun pendingSummaryTrustDenialIsOnceCancellationSilentAndRetryIndependent() {
        for (mode in listOf("trust-failure", "explicit-stop", "explicit-reset", "successful-renewal")) {
            val r = Rig(); val g = r.publish(200)
            val denied = ArrayList<String>()
            r.host.path.summary(g.key, r.bytes, "ogg", g) { denied.add(it) }
            val old = r.controller.outstandingLeases().single()
            assertEquals(LeaseState.RESERVED, old.state())
            if (mode == "successful-renewal") {
                r.clock.advance(1); r.producer.clock(r.clock.wall); r.controller.maintain()
                r.main.pump()
                assertTrue(denied.isEmpty()); assertEquals(1, r.backend.clips.single().started.get())
                assertEquals(setOf(old.token), r.controller.outstandingTokens()!!.keys)
                r.backend.clips.single().complete(); r.main.pump()
                assertTrue(r.controller.outstandingTokens()!!.isEmpty())
                continue
            }
            failedThenRenewed(r)
            if (mode == "explicit-stop") r.host.path.noteStop(g.key)
            if (mode == "explicit-reset") r.host.reset()
            r.main.pump()
            val expected = if (mode == "trust-failure") listOf(NativeAudioPath.UNAVAILABLE) else emptyList()
            assertEquals("$mode: exactly the appropriate terminal callback", expected, denied)
            assertTrue(r.backend.clips.isEmpty()); assertTrue(r.host.phases.isEmpty())
            assertNull(r.host.arbiter.current); assertTrue(r.host.arbiter.queued.isEmpty())
            assertTrue(r.controller.outstandingTokens()!!.isEmpty()); assertTrue(r.producer.events.isEmpty())
            assertEquals(LeaseState.CLOSED, old.state()); assertFalse(old.discard())
            r.main.pump(); r.controller.maintain(); r.main.pump()
            assertEquals(expected, denied)

            val retried = ArrayList<String>()
            r.host.path.summary(g.key, r.bytes, "ogg", g) { retried.add(it) }
            r.main.pump()
            assertTrue(retried.isEmpty()); assertEquals(expected, denied)
            assertEquals(1, r.backend.clips.single().started.get())
            assertNotEquals(old.token, r.controller.outstandingTokens()!!.keys.single())
            r.backend.clips.single().complete(); r.main.pump()
            assertTrue(r.controller.outstandingTokens()!!.isEmpty())
        }
    }
}
