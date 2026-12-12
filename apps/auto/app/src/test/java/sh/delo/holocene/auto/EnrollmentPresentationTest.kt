package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class EnrollmentPresentationTest {
    @Test fun missingCredentialExplainsStartWithoutReconnect() {
        val state = EnrollmentSnapshot(NativeAccessState.ENROLLMENT_NEEDED, EnrollmentView(EnrollmentPhase.IDLE), null)
        assertTrue(state.message.contains("This install is not enrolled yet"))
        assertEquals(EnrollmentAction.START, state.action)
        assertFalse(state.message.contains("reconnect", ignoreCase = true))
    }
    @Test fun codeIsSpokenDigitByDigitAndCheckIsExplicit() {
        val state = EnrollmentSnapshot(NativeAccessState.ENROLLMENT_NEEDED, EnrollmentView(EnrollmentPhase.PENDING, "00123456"), CustodyStage.PENDING)
        assertTrue(state.message.contains("0 0 1 2 3 4 5 6"))
        assertTrue(state.message.contains("phone"))
        assertEquals(EnrollmentAction.CHECK, state.action)
        assertEquals(SpokenRoute.ENROLLMENT_START, SpokenRouting.route("enrollment-start"))
        assertEquals(SpokenRoute.ENROLLMENT_CHECK, SpokenRouting.route("enrollment-check"))
        assertTrue(PadTabs.allowed(PadTab.WINGMAN, PadMode.DRIVING))
    }
    @Test fun availableIdentityAlwaysWinsOverEnrollmentPhase() {
        for (phase in EnrollmentPhase.entries) {
            val state = EnrollmentSnapshot(NativeAccessState.AVAILABLE, EnrollmentView(phase), null)
            assertFalse(state.message.contains(EnrollmentPresentation.NEEDED))
            assertEquals(EnrollmentAction.NONE, state.action)
        }
    }
    @Test fun recoveryRespectsUncertainAndExplicitReset() {
        assertEquals(EnrollmentAction.CHECK, EnrollmentPresentation.action(NativeAccessState.RECOVERY_NEEDED, EnrollmentPhase.RETRY, CustodyStage.UNCERTAIN))
        assertEquals(EnrollmentAction.RESET, EnrollmentPresentation.action(NativeAccessState.RECOVERY_NEEDED, EnrollmentPhase.RESET_REQUIRED, CustodyStage.ABANDONED))
        assertEquals(EnrollmentAction.NONE, EnrollmentPresentation.action(NativeAccessState.RECOVERY_NEEDED, EnrollmentPhase.STORAGE_UNUSABLE, null))
    }
}
