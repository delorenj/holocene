package sh.delo.holocene.auto

import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

/** The native composition: an absent or untrustworthy scope denies, nothing is created or reset, nothing is enabled. */
internal class NativeWithdrawalCompositionTest : NativeFixture() {
    @After fun noProviderLeaks() { NativeWithdrawal.install(null) }

    private class CountingSource(override val routeId: String = "car", override val enrollmentId: String = "device") : AutoWithdrawalSource {
        val snapshots = AtomicInteger(); val receipts = AtomicInteger()
        override fun snapshot(): String? { snapshots.incrementAndGet(); return null }
        override fun receipt(value: NativeWithdrawalReceipt): Boolean { receipts.incrementAndGet(); return false }
    }
    private val creds = CredentialResolver { DeviceCredential.orNull("holocene-auto", Fx.TOKEN) }

    @Test fun noProviderMeansNoControllerAndEveryHostDenies() {
        NativeWithdrawal.install(null)
        assertNull(NativeWithdrawal.current())
        NativeWithdrawal.install(NativeWithdrawalProvider { throw IllegalStateException("provider failed") })
        assertNull("a provider that throws denies", NativeWithdrawal.current())
        NativeWithdrawal.install(NativeWithdrawalProvider { null })
        assertNull(NativeWithdrawal.current())
        val host = Host(NativeWithdrawal.current(), FakeBackend(), Main())
        val a = Fx.audio("a")
        host.reply("replies/a.ogg", a, Fx.generation("a".repeat(32), "replies/a.ogg", a))
        assertEquals(listOf(NativeAudioPath.UNAVAILABLE), host.denied.toList())
        assertTrue(host.backend.clips.isEmpty()); assertNull(host.arbiter.current)
    }

    @Test fun missingEmptyCorruptAndForeignJournalsDenyAndAreNeverCreatedOrReset() {
        val dir = tmp.newFolder()
        val missing = File(dir, "missing.journal")
        val empty = File(dir, "empty.journal").also { it.createNewFile() }
        val corrupt = File(dir, "corrupt.journal").also {
            val bytes = AutoWithdrawalJournal.initialBytes("car", "device"); bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte(); it.writeBytes(bytes)
        }
        val foreign = File(dir, "foreign.journal").also { it.writeBytes(AutoWithdrawalJournal.initialBytes("other", "device")) }
        val truncated = File(dir, "truncated.journal").also { it.writeBytes(AutoWithdrawalJournal.initialBytes("car", "device").copyOf(20)) }
        val before = listOf(corrupt, foreign, truncated).associateWith { it.readBytes().toList() }
        for (file in listOf(missing, empty, corrupt, foreign, truncated)) {
            val source = CountingSource()
            assertNull(file.name, NativeWithdrawal.fromSource(source, AutoWithdrawalFileStore(file)))
            assertEquals("no contact with the producer without a trustworthy store: ${file.name}", 0, source.snapshots.get())
            assertEquals(0, source.receipts.get())
        }
        assertFalse("a missing journal is never created", missing.exists())
        assertEquals("an empty journal is never initialized", 0L, empty.length())
        for ((file, bytes) in before) assertEquals("${file.name} is never repaired or replaced", bytes, file.readBytes().toList())
        assertNull(NativeWithdrawal.configured("https://127.0.0.1:1/v1/withdrawal", "car", "device", creds, missing))
        assertNull(NativeWithdrawal.configured("https://127.0.0.1:1/v1/withdrawal", "car", "device", creds, foreign))
        assertFalse(missing.exists())
    }

    @Test fun configuredRejectsUnsafeEndpointsAndBadScopes() {
        val file = journalFile()
        for (endpoint in listOf("http://example.org/v1/withdrawal", "http://127.0.0.1:1/v1/withdrawal", "https://user@example.org/v1/withdrawal",
            "https://example.org/other", "https://example.org/v1/withdrawal?x=1", "not a url", "")) {
            assertNull(endpoint, NativeWithdrawal.configured(endpoint, "car", "device", creds, file))
        }
        assertNull(NativeWithdrawal.configured("https://127.0.0.1:1/v1/withdrawal", "car/../x", "device", creds, file))
        assertNull(NativeWithdrawal.configured("https://127.0.0.1:1/v1/withdrawal", "car", "", creds, file))
    }

    @Test fun aValidJournalComposesOneSharedControllerThatBootstrapsOnlyWhenAsked() {
        val producer = producer(); val bridge = bridge(producer)
        val file = journalFile(); val a = Fx.audio("a")
        val g = producer.publish("replies", "replies/a.ogg", a)
        val source = GatedSource(bridge.source())
        val standalone = Fx.controller(source, AutoWithdrawalFileStore(file))
        assertEquals("constructing a controller never contacts the producer", 0, source.snapshotsEntered.get())
        assertNull(standalone.readSnapshot())
        standalone.bootstrap()
        assertEquals(1, source.snapshotsEntered.get()); assertNotNull(standalone.readSnapshot())

        val provider = NativeWithdrawal.fromSource(bridge.source(), AutoWithdrawalFileStore(file))
        assertNotNull(provider)
        NativeWithdrawal.install(provider)
        val controller = NativeWithdrawal.current()!!
        assertSame("every speech host in the process shares one controller", controller, NativeWithdrawal.current())
        awaitTrue("the explicit bootstrap committed a snapshot") { controller.readSnapshot() != null }
        val main = Main(); val host = Host(NativeWithdrawal.current(), FakeBackend(), main)
        host.reply("replies/a.ogg", a, Fx.generation(g, "replies/a.ogg", a))
        awaitTrue("admitted on real worker threads") { main.pump(); host.backend.clips.size == 1 }
        assertEquals(1, host.backend.clips.single().started.get())

        // Local https configuration builds a provider for an enrolled scope without touching anything but its own journal.
        NativeWithdrawal.install(NativeWithdrawal.configured("https://127.0.0.1:1/v1/withdrawal", "car", "device", creds, journalFile()))
        val offline = NativeWithdrawal.current()!!
        val offlineHost = Host(offline, FakeBackend(), Main())
        offlineHost.reply("replies/a.ogg", a, Fx.generation(g, "replies/a.ogg", a))
        awaitTrue("an unreachable producer denies") { offlineHost.main.pump(); offlineHost.denied.size == 1 }
        assertTrue(offlineHost.backend.clips.isEmpty())
    }

    @Test fun installingAfterHostConstructionAdoptsAndScopeReplacementStopsOldAudio() {
        val producer = producer(); val bridge = bridge(producer)
        val bytes = Fx.audio("late")
        val generation = producer.publish("replies", "replies/late.ogg", bytes)
        val controller = Fx.controller(bridge.source(), AutoWithdrawalFileStore(journalFile()))
        controller.bootstrap()
        val host = Host(null, FakeBackend(), Main())
        val audio = Fx.generation(generation, "replies/late.ogg", bytes)
        host.reply("replies/late.ogg", bytes, audio)
        assertEquals(listOf(NativeAudioPath.UNAVAILABLE), host.denied.toList())
        host.updateWithdrawal(controller)
        host.reply("replies/late.ogg", bytes, audio)
        assertEquals(1, host.backend.clips.size)
        assertEquals(1, host.backend.clips.single().started.get())
        host.updateWithdrawal(null)
        assertNull(host.arbiter.current)
        assertTrue(host.backend.clips.single().releases.get() > 0)
        host.reply("replies/late.ogg", bytes, audio)
        assertEquals(2, host.denied.size)
        host.shutdown()
    }

    @Test fun aReplacedScopesUnreleasedHandleIsRetriedAndFencesEveryNewHost() {
        val producer = producer(); val bridge = bridge(producer)
        val bytes = Fx.audio("overlap"); val key = "replies/overlap.ogg"
        val generation = Fx.generation(producer.publish("replies", key, bytes), key, bytes)
        val file = journalFile(); val retired = RetiredControllers()
        val old = Fx.controller(bridge.source(), AutoWithdrawalFileStore(file))
        old.bootstrap()
        val first = Host(old, FakeBackend(), Main(), retired = retired)
        first.reply(key, bytes, generation)
        assertEquals(1, first.backend.clips.single().started.get())
        // The old activity goes away while its player refuses to let go.
        first.backend.releaseAllowed = false
        retired.retire(old); first.main.pump(); first.shutdown()
        assertTrue(retired.sounding())
        assertNull("a replaced controller grants nothing", old.readSnapshot())

        val next = Fx.controller(bridge.source(), AutoWithdrawalFileStore(file)); next.bootstrap()
        val second = Host(next, FakeBackend(), Main(), retired = retired)
        second.reply(key, bytes, generation)
        assertTrue("nothing starts over a handle that may still sound", second.backend.clips.isEmpty())
        assertTrue(second.phases.any { it.endsWith("player_release_unconfirmed") })

        first.backend.releaseAllowed = true
        second.path.maintain(); second.main.pump()
        assertFalse("the replaced controller's handle was retried to a confirmed release", retired.sounding())
        assertTrue("its durable token is released too", old.outstandingTokens()!!.isEmpty())
        second.advance(SpeechArbiter.HALT_DRAIN_MS + 1)
        second.reply(key, bytes, generation)
        assertEquals(1, second.backend.clips.single().started.get())
    }

    @Test fun aScopeReplacedWithNothingStillRetriesItsHandle() {
        val producer = producer(); val bridge = bridge(producer)
        val bytes = Fx.audio("gone"); val key = "replies/gone.ogg"
        val generation = Fx.generation(producer.publish("replies", key, bytes), key, bytes)
        val retired = RetiredControllers()
        val old = Fx.controller(bridge.source(), AutoWithdrawalFileStore(journalFile())); old.bootstrap()
        val host = Host(old, FakeBackend(), Main(), retired = retired)
        host.reply(key, bytes, generation)
        host.backend.releaseAllowed = false
        retired.retire(old); host.updateWithdrawal(null)
        assertTrue(retired.sounding())
        host.backend.releaseAllowed = true
        host.path.maintain()
        assertFalse(retired.sounding())
    }

    @Test fun aScopeReplacedDuringAReservationNeverGrantsIt() {
        val producer = producer(); val bridge = bridge(producer)
        val bytes = Fx.audio("race"); val key = "replies/race.ogg"
        val generation = Fx.generation(producer.publish("replies", key, bytes), key, bytes)
        val source = GatedSource(bridge.source()); val lane = pool("replaced-reservation")
        val controller = Fx.controller(source, AutoWithdrawalFileStore(journalFile()), lane)
        controller.bootstrap(); drain(lane)
        val gate = java.util.concurrent.CountDownLatch(1); source.snapshotGate = gate
        val before = source.snapshotsEntered.get()
        val granted = java.util.concurrent.CopyOnWriteArrayList<Boolean>()
        controller.reserve(generation, bytes, "replies") { granted.add(it != null) }
        awaitTrue("the reservation reached the network") { source.snapshotsEntered.get() > before }
        controller.close(); gate.countDown(); drain(lane); drain(lane)
        assertEquals(listOf(false), granted.toList())
        assertTrue("no durable token is left behind", controller.outstandingTokens()!!.isEmpty())
    }

    @Test fun corruptionAfterBootstrapDeniesAtOnceAndIsNeverRepaired() {
        val producer = producer(); val bridge = bridge(producer)
        val file = journalFile(); val a = Fx.audio("a")
        val g = producer.publish("replies", "replies/a.ogg", a)
        val controller = Fx.controller(bridge.source(), AutoWithdrawalFileStore(file))
        val main = Main(); val host = Host(controller, FakeBackend(), main)
        controller.bootstrap(); main.pump()
        assertNotNull(controller.readSnapshot())
        val bytes = file.readBytes(); bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte(); file.writeBytes(bytes)
        host.reply("replies/a.ogg", a, Fx.generation(g, "replies/a.ogg", a))
        assertEquals(listOf(NativeAudioPath.UNAVAILABLE), host.denied.toList())
        assertNull(controller.readSnapshot()); assertNull(controller.outstandingTokens())
        assertTrue(host.backend.clips.isEmpty())
        assertEquals(bytes.toList(), file.readBytes().toList())
    }

    @Test fun sourceHasNoPollingNoParkedOnlyGateNoPageTrustAndOnlyInstallerEnablesProduction() {
        val dir = File("src/main/java/sh/delo/holocene/auto")
        val native = listOf("AutoWithdrawalController.kt", "NativeAudioPath.kt", "NativeWithdrawal.kt", "AutoWithdrawalJournal.kt")
        val clocks = listOf("schedule(", "scheduleAtFixedRate", "scheduleWithFixedDelay", "newScheduled", "SystemClock.sleep", "LockSupport.park", "timer(", "fixedRateTimer", "Choreographer")
        // The player owns no clock either (its one Looper use is the Android focus-listener handler, which schedules nothing).
        val player = File(dir, "ReplyPlayer.kt").readText()
        for (token in listOf("postDelayed", "Timer", "ScheduledExecutor", "AlarmManager", "WorkManager", "Thread.sleep", "delay(") + clocks) {
            assertFalse("ReplyPlayer.kt must not schedule anything ($token)", player.contains(token))
        }
        for (name in native) {
            val text = File(dir, name).readText()
            // V2 controller uses an injected one-shot output deadline. It must never poll or auto-renew.
            val prohibited = listOf("postDelayed", "Timer", "ScheduledExecutor", "AlarmManager", "WorkManager", "Thread.sleep", "delay(", "Looper", "Handler(") + clocks
            for (token in prohibited) {
                assertFalse("$name must not schedule anything ($token)", text.contains(token))
            }
            for (token in listOf("PadMode", "isDriving", "DRIVING", "parked")) {
                assertFalse("$name must not carry a parked-only gate ($token)", text.contains(token))
            }
        }
        for (file in dir.listFiles { f -> f.extension == "kt" }!!) {
            if (file.name == "NativeWithdrawal.kt" || file.name == "NativeWithdrawalInstaller.kt") continue
            assertFalse("${file.name} must not install a provider outside native enrollment composition",
                file.readText().contains("NativeWithdrawal.install("))
        }
        val host = File(dir, "SpeechHost.kt").readText()
        assertFalse("the host never builds a page-fed admission", host.contains("WithdrawalAdmission("))
        assertEquals("the only direct player.play is the SUMMARY path", 1, Regex("""player\.play\(""").findAll(host).count())
        assertTrue(host.contains("NativeAudioPath("))
        // reset() wipes the main queue, and with it the posts that clear NativeAudioPath's coalescing latches: the path
        // must be told AFTER the wipe (SpeechHost cannot run in a unit test; the Host harness mirrors this exact order).
        val reset = host.substringAfter("fun reset()").substringBefore("fun shutdown()")
        val wipe = reset.indexOf("main.removeCallbacksAndMessages(null)"); val after = reset.indexOf("audio.afterReset()")
        assertTrue("reset() must wipe the main queue and then call audio.afterReset()", wipe in 0 until after)
        assertTrue("reset() resets the queue before anything else", reset.indexOf("arbiter.reset()") in 0 until wipe)
        assertFalse("AgentPad must not decide admission from a synchronous page check", File(dir, "AgentPad.kt").readText().contains("permitsAudio("))
    }
}
