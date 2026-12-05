package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class PadDigestBridgeTest {
    private val tasks = ArrayList<() -> Unit>()
    private val shown = ArrayList<PadDigestPayload?>()
    private val phases = ArrayList<String>()
    private val plays = ArrayList<String>()
    private var stops = 0
    private var busy = false
    private var allowed = true
    private val v = "a".repeat(64)
    private var time = java.time.Instant.parse("2026-11-27T12:00:00Z").toEpochMilli()
    private var result = PadDigestPayload("alpha", "available", "s1", v, "2026-11-27T12:00:00Z", "Built it. Checked it.", byteArrayOf(1), time + 7_200_000L)
    private val bridge = PadDigestBridge({ result }, { tasks.add(it) }, { it() }, { allowed && it == "nonce" }, { busy },
        { stops++ }, { id, _, _ -> plays.add(id); true }, { _, d -> shown.add(d) }, { _, p -> phases.add(p) }, now = { time })
    @Test fun summaryExpiryIsRecheckedBehindCueThroughRealBridgeAndArbiter() {
        val base = java.time.Instant.parse("2026-11-27T12:00:00Z").toEpochMilli()
        for (projectionEarlier in listOf(false, true)) {
            var wall = base
            var mono = 0L
            val played = ArrayList<SpeechKind>()
            val decisions = ArrayList<SpeechDecision>()
            val arbiter = SpeechArbiter({ mono }, object : SpeechArbiter.Output {
                override fun play(u: Utterance) { played.add(u.kind) }
                override fun halt(u: Utterance, reason: String) {}
                override fun decision(d: SpeechDecision) { decisions.add(d) }
            }, { wall })
            val sourceAt = if (projectionEarlier) base else base - 7_199_000L
            val record = PadDigestPayload("alpha", "available", "s1", v,
                java.time.Instant.ofEpochMilli(sourceAt).toString(), "Fixture work. Checked fixtures.", byteArrayOf(1), base + 1000L)
            val tasks = ArrayList<() -> Unit>()
            val bridge = PadDigestBridge({ record }, { tasks.add(it) }, { it() }, { it == "n" }, { false }, {},
                { id, bytes, expiry -> arbiter.offer(Utterance(id, SpeechKind.SUMMARY, listOf(SpeechPart.Clip(bytes, "ogg")),
                    maxWaitMs = SpeechArbiter.SELECT_WAIT_MS, deferrable = false, expiresAt = expiry)) },
                { _, _ -> }, { _, _ -> }, { wall })
            arbiter.offer(Utterance("name", SpeechKind.CUE, listOf(SpeechPart.Say("Fixture Alpha"))))
            bridge.select("alpha", "n"); tasks.removeAt(0)()
            bridge.summary("alpha", "s1", v, "n"); tasks.removeAt(0)()
            assertEquals(1, arbiter.queued.size)
            wall += 2000; mono += 2000
            arbiter.finished("name")
            assertNull(arbiter.current)
            assertEquals(listOf(SpeechKind.CUE), played)
            assertTrue(decisions.any { it.kind == "summary" && it.action == "drop" && it.reason == "expired" })
            assertTrue(arbiter.offer(Utterance("reply", SpeechKind.REPLY, listOf(SpeechPart.Clip(byteArrayOf(1), "ogg")))))
            assertEquals(SpeechKind.REPLY, arbiter.current?.kind)
        }
    }

    private fun run() { tasks.removeAt(0)() }
    private fun select() { bridge.select("alpha", "nonce"); run() }

    @Test fun originAndIdentityAreCheckedBeforeReadAndBeforeDelivery() {
        bridge.select("alpha", "bad"); bridge.select("../alpha", "nonce")
        assertTrue(tasks.isEmpty())
        bridge.select("alpha", "nonce"); allowed = false; run()
        assertTrue(shown.isEmpty())
        allowed = true; select()
        assertEquals("s1", shown.last()?.session)
        bridge.summary("alpha", "s2", v, "nonce")
        assertTrue(tasks.isEmpty())
        bridge.summary("beta", "s1", v, "nonce")
        assertTrue(tasks.isEmpty())
    }

    @Test fun aBBackAndTwoSessionsCannotDeliverLateDigestOrAudio() {
        bridge.select("alpha", "nonce")
        bridge.select("beta", "nonce")
        run(); assertTrue(shown.isEmpty())
        bridge.clear("nonce"); run(); assertTrue(shown.isEmpty())
        select()
        bridge.summary("alpha", "s1", v, "nonce")
        bridge.interrupt(); run(); assertTrue(plays.isEmpty())
        bridge.summary("alpha", "s1", v, "nonce")
        result = result.copy(session = "s2"); run()
        assertTrue(plays.isEmpty()); assertEquals("unavailable", phases.last())
        bridge.select("alpha", "nonce", true); run()
        bridge.summary("alpha", "s1", v, "nonce")
        assertTrue(tasks.isEmpty())
        bridge.summary("alpha", "s2", v, "nonce"); run()
        assertEquals(1, plays.size)
    }

    @Test fun recordingHostCallAndReplyInterruptionsRejectInflightSummary() {
        for (why in listOf("record", "host", "call", "reply")) {
            select(); bridge.summary("alpha", "s1", v, "nonce")
            bridge.interrupt(); run()
            assertTrue("late audio after $why", plays.isEmpty())
        }
        select(); bridge.summary("alpha", "s1", v, "nonce"); busy = true; run()
        assertTrue(plays.isEmpty())
        assertTrue(stops >= 8)
    }

    @Test fun staleMissingFutureAndExpiredDuringFetchCannotReachPlayback() {
        select(); bridge.summary("alpha", "s1", v, "nonce")
        time += 7_200_000L
        run()
        assertTrue(plays.isEmpty())
        bridge.summary("alpha", "s1", v, "nonce")
        assertTrue(tasks.isEmpty())
        select(); assertNull(shown.last())
        result = result.copy(sourceAt = "")
        select(); assertNull(shown.last())
        result = result.copy(sourceAt = java.time.Instant.ofEpochMilli(time + 6000).toString())
        select(); assertNull(shown.last())
    }

    @Test fun missingMixedOrChangedRefreshNeverSubstitutesAudio() {
        select(); bridge.summary("alpha", "s1", v, "nonce")
        bridge.select("alpha", "nonce", true)
        result = result.copy(agent = "beta")
        run(); run()
        assertNull(shown.last()); assertTrue(plays.isEmpty())
        result = result.copy(agent = "alpha", status = "missing")
        select(); bridge.summary("alpha", "s1", v, "nonce")
        assertTrue(tasks.isEmpty())
    }

    /** 0.2.14 on the Honda simulator (API 33): the live digest service stamps sourceAt with "+00:00", and Android's
     *  Instant.parse throws on it, so every available digest showed "Session summary unavailable". */
    @Test fun anOffsetStampedDigestIsShownAsAvailable() {
        result = result.copy(sourceAt = "2026-11-27T12:00:00.000000+00:00")
        select()
        assertEquals("available", shown.last()?.status)
        assertEquals(java.time.Instant.parse("2026-11-27T12:00:00Z").toEpochMilli(), PadDigestBridge.epochMillis("2026-11-27T12:00:00+00:00"))
        assertEquals(PadDigestBridge.epochMillis("2026-11-27T07:00:00-05:00"), PadDigestBridge.epochMillis("2026-11-27T12:00:00Z"))
    }

    /** The desktop JVM that runs these tests accepts offsets in Instant.parse; the car does not. Keep it out of main. */
    @Test fun mainSourcesNeverUseInstantParse() {
        val main = java.io.File("src/main/java")
        assertTrue("run from apps/auto/app", main.isDirectory)
        val offenders = main.walkTopDown().filter { it.extension == "kt" || it.extension == "java" }
            .filter { it.readText().contains("Instant.parse(") }.map { it.name }.toList()
        assertEquals(emptyList<String>(), offenders)
    }
}
