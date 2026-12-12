package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

/** Exercises the actual coordinator owned by MainActivity; speech/device are explicitly simulated. */
class EnrollmentWheelCoordinatorTest {
    private val pending = EnrollmentSnapshot(NativeAccessState.ENROLLMENT_NEEDED, EnrollmentView(EnrollmentPhase.PENDING, "00123456"), CustodyStage.PENDING)
    private val ready = EnrollmentSnapshot(NativeAccessState.AVAILABLE, EnrollmentView(EnrollmentPhase.COMPLETE), null)
    private class Rig {
        val menu = SpokenActions()
        var heard: (() -> Unit)? = null
        var speech = ""
        var changes = 0
        val wheel = EnrollmentWheelCoordinator(menu, { text, callback -> speech = text; heard = callback }, { changes++ })
        fun delivered() { val cb = heard; heard = null; cb?.invoke() }
    }
    @Test fun completionReleasesOnlyTheOwnedMenuAndNextConfirmIsPageInput() {
        val r = Rig()
        r.wheel.guidance(pending) { true }; r.delivered()
        assertTrue(r.menu.open)
        r.wheel.complete(ready, true) { true }
        assertFalse(r.menu.open)
        val controls = DriveControls().also { it.active = true; it.navigating = false }
        assertEquals(DriveAction.TOGGLE_RECORD, controls.onCommand(Keys.ENTER, 9000).action)
        r.wheel.guidance(pending) { true }; r.delivered()
        r.menu.enter(listOf(SpokenActions.Item("other", "Other")))
        r.wheel.complete(ready, true) { true }
        assertEquals("other", r.menu.selected?.id)
    }
    @Test fun asynchronousDigestNoticeNeverClaimsWheelEvenIfSpeechIsLateOrFails() {
        val r = Rig()
        r.wheel.notice(pending)
        assertFalse(r.menu.open)
        r.wheel.interrupt() // record/confirm belongs to current page, before speech completes
        r.delivered()
        assertFalse(r.menu.open)
        r.wheel.notice(pending) // never heard (focus denial, drop, or blocked reply)
        assertFalse(r.menu.open)
        r.menu.enter(listOf(SpokenActions.Item("other", "Other")))
        r.delivered()
        assertEquals("other", r.menu.selected?.id)
    }
    @Test fun guidanceWaitsForHeardAndRejectsStaleIntentOrContext() {
        val r = Rig()
        var current = true
        r.wheel.guidance(pending) { current }
        assertFalse(r.menu.open)
        r.wheel.interrupt(); r.delivered(); assertFalse(r.menu.open)
        r.wheel.guidance(pending) { current }; current = false; r.delivered(); assertFalse(r.menu.open)
        current = true
        r.wheel.guidance(pending) { current }; r.delivered()
        assertEquals("enrollment-check", r.menu.selected?.id)
        assertTrue(r.speech.contains("Confirm for Check enrollment"))
    }
    @Test fun delayedArbiterCueCannotClaimAfterInterveningWheelInput() {
        val menu = SpokenActions()
        var t = 0L
        var callback: (() -> Unit)? = null
        lateinit var arbiter: SpeechArbiter
        arbiter = SpeechArbiter({ t }, object : SpeechArbiter.Output {
            override fun play(u: Utterance) = Unit
            override fun halt(u: Utterance, reason: String) = Unit
            override fun decision(d: SpeechDecision) = Unit
        })
        val wheel = EnrollmentWheelCoordinator(menu, { text, heard ->
            callback = heard
            arbiter.offer(Utterance("guidance", SpeechKind.CUE, UiReadback.parts(text), maxWaitMs = SpeechArbiter.CUE_WAIT_MS, readback = true))
        }, {})
        arbiter.offer(Utterance("reply", SpeechKind.REPLY, listOf(SpeechPart.Say("reply"))))
        wheel.guidance(pending) { true }
        assertEquals("reply", arbiter.current?.id)
        assertFalse(menu.open)
        wheel.interrupt() // the real Activity invokes this before every wheel action
        arbiter.finished("reply")
        assertEquals("guidance", arbiter.current?.id)
        arbiter.finished("guidance"); callback?.invoke() // host's successful-heard callback
        assertFalse(menu.open)
        wheel.guidance(pending) { true }
        // If output is denied or times out, SpeechHost does not call heard at all.
        arbiter.cancel("guidance")
        assertFalse(menu.open)
    }

    @Test fun resumeAndDrivingTransitionsReofferOnlyWhenEligible() {
        val r = Rig()
        r.wheel.resume(pending, false) { true }; assertNull(r.heard)
        r.wheel.resume(pending, true) { true }; assertNotNull(r.heard)
        r.wheel.closeOwned() // pause before speech completes
        r.delivered(); assertFalse(r.menu.open)
        r.wheel.resume(pending, true) { true }; r.delivered(); assertTrue(r.menu.open)
        r.wheel.closeOwned() // mode change / pause
        r.wheel.resume(pending, true) { true }; r.delivered(); assertTrue(r.menu.open)
        r.wheel.complete(ready, true) { true }; assertFalse(r.menu.open)
        r.wheel.resume(ready, true) { true }; assertNull(r.heard)
    }
}
