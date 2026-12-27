package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

/** The three-destination tab bar: Wingman shares the pad's reach; only Diagnostics is parked-only. */
class WingmanTabTest {
    @Test fun tabOrderPutsWingmanBetweenPadAndDiagnostics() {
        assertEquals(listOf(PadTab.PAD, PadTab.WINGMAN, PadTab.DIAGNOSTICS), PadTabs.ALL)
        assertEquals(listOf("Agent Pad", "Wingman", "Diagnostics"), PadTabs.ALL.map(PadTabs::title))
    }

    @Test fun wingmanIsAllowedWhereverThePadIs() {
        for (mode in PadMode.values()) {
            assertTrue("pad in $mode", PadTabs.allowed(PadTab.PAD, mode))
            assertTrue("wingman in $mode", PadTabs.allowed(PadTab.WINGMAN, mode))
        }
    }

    @Test fun diagnosticsHasANonvisualDrivingStrategy() {
        assertTrue(PadTabs.allowed(PadTab.DIAGNOSTICS, PadMode.PARKED))
        assertTrue(PadTabs.allowed(PadTab.DIAGNOSTICS, PadMode.DRIVING))
    }

    @Test fun tabBarIsHiddenWhileDriving() {
        assertTrue(PadTabs.barVisible(PadMode.PARKED))
        assertFalse(PadTabs.barVisible(PadMode.DRIVING))
    }
}

/** The Wingman surface URL: one `?surface=wingman` parameter on the production or the dev pad URL. */
class WingmanSurfaceUrlTest {
    @Test fun wingmanSurfaceRidesAsOneQueryParameter() {
        assertEquals("https://agent-pad.delo.sh/?nav=1&surface=wingman", AgentPadPolicy.padUrl(null, AgentPadPolicy.SURFACE_WINGMAN))
        assertEquals("http://localhost:5190/?nav=1&surface=wingman", AgentPadPolicy.padUrl("http://localhost:5190/", AgentPadPolicy.SURFACE_WINGMAN))
        assertEquals("http://127.0.0.1:5190/?nav=1&surface=wingman", AgentPadPolicy.padUrl("http://127.0.0.1:5190/", AgentPadPolicy.SURFACE_WINGMAN))
    }

    @Test fun emptySurfaceUsesStrictQuery() {
        assertEquals("https://agent-pad.delo.sh/?nav=1", AgentPadPolicy.padUrl(null, ""))
        val dev = "http://localhost:5190/"
        assertEquals("${dev}?nav=1", AgentPadPolicy.padUrl(dev, ""))
        assertTrue(AgentPadPolicy.isLegacyPage("https://agent-pad.delo.sh/?surface=wingman"))
        assertFalse(AgentPadPolicy.isLegacyPage(AgentPadPolicy.padUrl(null, "")))
        for (url in listOf("https://agent-pad.delo.sh/?nav=unknown", "https://agent-pad.delo.sh/?%6eav=1", "https://agent-pad.delo.sh/?nav=1&nav=1")) assertFalse(AgentPadPolicy.isLegacyPage(url))
        assertFalse(AgentPadPolicy.isLegacyPage(null))
    }

    @Test fun theQueryIsNeverStackedOrDuplicated() {
        val once = AgentPadPolicy.padUrl(null, AgentPadPolicy.SURFACE_WINGMAN)
        assertEquals(1, Regex("""[?&]surface=""").findAll(once).count())
        // Applying the selector to an already-selected URL is idempotent, not another parameter.
        assertEquals(once, AgentPadPolicy.padUrl(once, AgentPadPolicy.SURFACE_WINGMAN))
    }

    @Test fun surfaceUrlsStayInsideThePadOriginPolicy() {
        val dev = "http://localhost:5190/"
        assertTrue(AgentPadPolicy.isPadUrl(AgentPadPolicy.padUrl(null, AgentPadPolicy.SURFACE_WINGMAN)))
        assertTrue(AgentPadPolicy.isPadUrl(AgentPadPolicy.padUrl(dev, AgentPadPolicy.SURFACE_WINGMAN), dev))
        // The dev origin still counts only when it is threaded through, surface or not.
        assertFalse(AgentPadPolicy.isPadUrl(AgentPadPolicy.padUrl(dev, AgentPadPolicy.SURFACE_WINGMAN)))
        assertFalse(AgentPadPolicy.isPadUrl(AgentPadPolicy.padUrl("http://localhost:5191/", AgentPadPolicy.SURFACE_WINGMAN), dev))
    }
}

/**
 * The spoken-capture start rule ([FocusCapturePolicy]) against a real [SpeechArbiter]: a busy mic
 * refuses the capture outright (dropped, never queued); playback alone does not - starting arms the mic
 * through the arbiter, which stops what plays first, so a recorder and a player never overlap.
 */
class FocusCapturePolicyTest {
    private fun arbiter(): SpeechArbiter = SpeechArbiter({ 0L }, object : SpeechArbiter.Output {
        override fun play(u: Utterance) {}
        override fun halt(u: Utterance, reason: String) {}
        override fun decision(d: SpeechDecision) {}
    })

    @Test fun idleMicAndNoCaptureInFlightAllowsTheStart() {
        assertTrue(FocusCapturePolicy.mayStart(arbiter().mic, captureActive = false))
    }

    @Test fun aPadNoteRecordingRefusesTheCapture() {
        val a = arbiter()
        a.recordingStarted()
        assertEquals(SpeechArbiter.Mic.RECORDING, a.mic)
        assertFalse(FocusCapturePolicy.mayStart(a.mic, captureActive = false))
        a.recordingEnded()
        assertTrue(FocusCapturePolicy.mayStart(a.mic, captureActive = false))
    }

    @Test fun aPadNoteArmingRefusesTheCapture() {
        val a = arbiter()
        a.arm(null) {}
        assertEquals(SpeechArbiter.Mic.ARMING, a.mic)
        assertFalse(FocusCapturePolicy.mayStart(a.mic, captureActive = false))
    }

    @Test fun aCaptureInFlightRefusesASecondOne() {
        assertFalse(FocusCapturePolicy.mayStart(SpeechArbiter.Mic.IDLE, captureActive = true))
    }

    @Test fun playbackAloneDoesNotRefuse() {
        val a = arbiter()
        a.offer(Utterance("reply-1", SpeechKind.REPLY, listOf(SpeechPart.Say("the reply"))))
        assertNotNull(a.current)
        assertEquals(SpeechArbiter.Mic.IDLE, a.mic)
        assertTrue(FocusCapturePolicy.mayStart(a.mic, captureActive = false))
    }
}
