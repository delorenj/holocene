package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class EnrollmentPresentationTest {
    @Test fun missingCredentialExplainsStartWithoutReconnect() {
        val text = EnrollmentPresentation.message(NativeAccessState.ENROLLMENT_NEEDED, EnrollmentView(EnrollmentPhase.IDLE))
        assertTrue(text.contains("This install is not enrolled yet"))
        assertTrue(text.contains("Start enrollment"))
        assertFalse(text.contains("reconnect", ignoreCase = true))
    }
    @Test fun codeIsSpokenDigitByDigitAndCheckIsExplicit() {
        val view = EnrollmentView(EnrollmentPhase.PENDING, "00123456")
        val text = EnrollmentPresentation.message(NativeAccessState.ENROLLMENT_NEEDED, view)
        assertTrue(text.contains("0 0 1 2 3 4 5 6"))
        assertTrue(text.contains("phone"))
        assertTrue(EnrollmentPresentation.checkAction(view))
        assertEquals(SpokenRoute.ENROLLMENT_START, SpokenRouting.route("enrollment-start"))
        assertEquals(SpokenRoute.ENROLLMENT_CHECK, SpokenRouting.route("enrollment-check"))
        assertTrue(PadTabs.allowed(PadTab.WINGMAN, PadMode.DRIVING))
    }
    @Test fun serviceFailureDoesNotChangeAvailableIdentity() {
        for (phase in EnrollmentPhase.entries) {
            val text = EnrollmentPresentation.message(NativeAccessState.AVAILABLE, EnrollmentView(phase))
            assertFalse(text.contains(EnrollmentPresentation.NEEDED))
        }
    }
    @Test fun completionClearsMissingAndRecoveryDoesNotPromiseAccess() {
        assertTrue(EnrollmentPresentation.message(NativeAccessState.AVAILABLE, EnrollmentView(EnrollmentPhase.COMPLETE)).contains("ready"))
        assertTrue(EnrollmentPresentation.message(NativeAccessState.RECOVERY_NEEDED, EnrollmentView(EnrollmentPhase.RECOVERY_REQUIRED)).contains("unavailable"))
    }
}
