package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class AppMenuUiTest {
    @Test fun drivingRestrictionsDoNotBecomeAParkedOnlyGate() {
        val ux = HostUx(true, HostUx.NO_SETUP or HostUx.NO_TEXT_MESSAGE or HostUx.NO_KEYBOARD or HostUx.NO_VIDEO)
        assertTrue(AppMenuUi.controlsAllowed(ux))
        assertTrue(AppMenuUi.controlsAllowed(ux, page = true))
        assertTrue(AppMenuUi.controlsAllowed(HostUx.PARKED))
    }

    @Test fun unknownOrInsufficientContentBoundsNeverClaimControlsAreAvailable() {
        assertFalse(AppMenuUi.controlsAllowed(HostUx.UNKNOWN))
        assertFalse(AppMenuUi.controlsAllowed(HostUx(true, HostUx.LIMIT_CONTENT)))
        assertFalse(AppMenuUi.controlsAllowed(HostUx(true, HostUx.LIMIT_CONTENT, maxItems = 4, maxDepth = 1)))
        val bounded = HostUx(true, HostUx.LIMIT_CONTENT, maxItems = 5, maxDepth = 1)
        assertTrue(AppMenuUi.controlsAllowed(bounded))
        assertFalse(AppMenuUi.controlsAllowed(bounded, page = true))
        assertFalse(AppMenuUi.controlsAllowed(bounded, nativeDepth = 2))
        assertFalse(AppMenuUi.controlsAllowed(bounded.copy(maxDepth = 2), nativeDepth = 3))
        assertTrue(AppMenuUi.controlsAllowed(bounded.copy(maxDepth = 2), page = true))
        assertFalse(AppMenuUi.controlsAllowed(HostUx(true, HostUx.LIMIT_STRING_LENGTH, maxStringLength = 7)))
    }

    @Test fun guidanceIsProgressiveAndNeverClaimsPhysicalHardwareFromMappings() {
        val text = AppMenuUi.OFFER + AppMenuUi.instruction(true, true) +
            AppMenuUi.instruction(false, true) + AppMenuUi.instruction(false, false) + AppMenuUi.UNAVAILABLE
        assertFalse(text.contains("MEDIA_"))
        assertFalse(text.contains("DPAD_"))
        assertFalse(text.contains("two-button"))
        assertTrue(text.contains("only if delivered"))
        assertTrue(AppMenuUi.instruction(true, true).contains("Choose"))
        assertTrue(AppMenuUi.instruction(false, true).contains("saved previous"))
    }
}
