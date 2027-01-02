package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class DrivingInteractionTest {
    @Test fun activeUnknownLabelLimitsFailClosedWithoutConfusingInactiveZero() {
        for (bound in listOf(-1, 0, 4, 7)) {
            assertFalse(AppMenuUi.controlsAllowed(HostUx(true, HostUx.LIMIT_STRING_LENGTH, bound)))
        }
        assertTrue(AppMenuUi.controlsAllowed(HostUx(true, HostUx.LIMIT_STRING_LENGTH, 8)))
        assertTrue(AppMenuUi.controlsAllowed(HostUx(true, HostUx.NO_SETUP, 0)))
        assertTrue(AppMenuUi.controlsAllowed(HostUx.PARKED))
    }
    @Test fun everySurfaceAndDiagnosticHasAnExecutableSpokenSelection() {
        for (mode in PadMode.entries) {
            val menu = SpokenActions()
            val tabs = PadTabs.ALL.map { SpokenActions.Item(it.name, PadTabs.title(it)) }
            menu.enter(tabs)
            for (tab in PadTabs.ALL) {
                assertTrue(PadTabs.allowed(tab, mode))
                assertEquals(tab.name, menu.selected!!.id)
                assertTrue(menu.selected!!.label.isNotBlank())
                menu.move(1)
            }
            assertEquals(PadTab.PAD.name, menu.selected!!.id)
            menu.enter(DrivingDiagnostics.items)
            val visited = mutableSetOf<String>()
            repeat(DrivingDiagnostics.items.size) {
                visited += menu.selected!!.id
                assertTrue(menu.move(1).isNotBlank())
            }
            assertTrue(visited.containsAll(listOf("host", "capabilities", "inspect", "recent-keys", "mapping", "reset", "feedback", "media",
                "microphone", "upload", "fixtures", "preview", "mic-probe", "asr-probe", "cancel-probe", "privacy")))
            for (action in DriveAction.entries) for (kind in listOf("press", "hold")) {
                assertTrue(visited.contains("learn:${action.name}:$kind"))
            }
            menu.close()
            assertFalse(menu.open)
            assertNull(menu.selected)
        }
    }

    @Test fun consentMatrixNeverConfusesDrivingWithPermissionOrAllowsNoSetup() {
        val restrictions = listOf(HostUx.PARKED, HostUx.UNKNOWN,
            HostUx(true, HostUx.NO_TEXT_MESSAGE or HostUx.NO_VIDEO or HostUx.NO_KEYBOARD),
            HostUx(true, HostUx.NO_SETUP))
        for (ux in restrictions) {
            assertEquals(MicrophoneAccess.Step.RECORD, MicrophoneAccess.step(true, ux))
            assertEquals(if (ux.noSetup) MicrophoneAccess.Step.BLOCKED_NO_SETUP else MicrophoneAccess.Step.REQUEST,
                MicrophoneAccess.step(false, ux)) // first-use, denied and revoked all require consent
        }
        assertEquals(PadMode.DRIVING, PadModes.of(true, HostUx.UNKNOWN))
        assertEquals(PadMode.PARKED, PadModes.of(false, HostUx.UNKNOWN))
    }

    @Test fun windowAndMediaSessionInputsReachTheSameMenuWithoutArming() {
        for (callback in listOf(false, true)) {
            val controls = DriveControls().also { it.active = true }
            val menu = if (callback) controls.onCommand(Keys.F2, 1000) else controls.onKeyDown(Keys.F2, 0, 1000)
            assertEquals(DriveAction.MENU, menu.action)
            controls.navigating = true
            val select = if (callback) controls.onCommand(Keys.MEDIA_NEXT, 2000) else {
                controls.onKeyDown(Keys.MEDIA_NEXT, 0, 2000); controls.onKeyUp(Keys.MEDIA_NEXT, 2030)
            }
            assertEquals(DriveAction.SELECT_NEXT, select.action)
            val confirm = if (callback) controls.onCommand(Keys.ENTER, 3000) else controls.onKeyDown(Keys.ENTER, 0, 3000)
            assertEquals(DriveAction.TOGGLE_RECORD, confirm.action)
            assertFalse("menu confirmation is not microphone arming", controls.locked(3001))
            assertEquals(DriveAction.CANCEL, controls.onCommand(Keys.ESCAPE, 4000).action)
            // Disabling the optional media route must not disable this activity control instance.
            for (key in Keys.PROTECTED + 300) {
                assertFalse(controls.onKeyDown(key, 0, 5000).consumed)
                assertFalse(controls.onKeyUp(key, 5100).consumed)
            }
        }
    }

    @Test fun heldPreviousOpensNavigationButNeverWhileCapturing() {
        val c = DriveControls().also { it.active = true }
        assertTrue(c.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 1000).consumed)
        assertEquals(DriveAction.MENU, c.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 1700).action)
        c.onKeyUp(Keys.MEDIA_PREVIOUS, 1800)
        c.onPadEvent("focus_recording")
        assertEquals(Refusal.RECORDING_LOCKED, c.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 3000).refusal)
        assertNull(c.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 3700).action)
        assertEquals(DriveAction.CANCEL, c.onCommand(Keys.ESCAPE, 4000).action)
        c.onPadEvent("focus_idle")
        assertFalse(c.locked(4100))
    }

    @Test fun hostJsonPreservesEveryRestrictionAndLimitInBothModes() {
        val ux = HostUx(true, HostUx.FULLY_RESTRICTED, 7, 1, 1)
        for (mode in PadMode.entries) {
            val json = AgentPadPolicy.hostJson(mode, ux)
            for (field in listOf("\"noText\":true", "\"noVideo\":true", "\"noKeyboard\":true", "\"noSetup\":true",
                "\"maxItems\":1", "\"maxLabel\":7")) assertTrue(json, json.contains(field))
        }
    }

    @Test fun unsuccessfulCaptureNeverGetsASuccessAcknowledgement() {
        assertFalse(DriveSpeech.forEvent(PadEvent("stopped"))!!.contains("on it"))
        assertTrue(DriveSpeech.forEvent(PadEvent("capture_advisory"))!!.contains("not yet accepted"))
        assertEquals("Nothing heard, not sent.", DriveSpeech.forEvent(PadEvent("silent")))
        assertTrue(DriveSpeech.forEvent(PadEvent("queued"))!!.startsWith("Not sent"))
        assertTrue(DriveSpeech.forEvent(PadEvent("failed"))!!.contains("Nothing recorded"))
        assertEquals("Cancelled.", DriveSpeech.forEvent(PadEvent("cancelled")))
    }

    @Test fun mediaOffNeverStrandsTheActivityAndNavigationDoesNotReleaseARecordingLock() {
        assertTrue(DriveRoutes.activity(true))
        assertFalse(DriveRoutes.media(true, false, true))
        assertTrue(DriveRoutes.media(true, true, true))
        assertFalse(DriveRoutes.activity(false))
        assertFalse(DriveRoutes.media(false, true, true))
        val c = DriveControls().also { it.active = true; it.navigating = true }
        repeat(4) { n ->
            assertEquals(DriveAction.TOGGLE_RECORD, c.onCommand(Keys.ENTER, 1000L + n * 1000).action)
            assertFalse(c.locked(1010L + n * 1000))
        }
        c.onPadEvent("recording")
        c.onPadEvent("navigation")
        assertTrue(c.locked(6000))
    }

    @Test fun longReadbackKeepsItsTextWithinEachTtsCallBound() {
        val text = "verbatim focus and original capture. ".repeat(150)
        val parts = UiReadback.parts(text).map { (it as SpeechPart.Say).text }
        assertEquals(text, parts.joinToString(""))
        assertTrue(parts.all { it.length <= 160 })
    }
    @Test fun explicitCancelDuringArmingDoesNotWaitForTheRecordDebounce() {
        val c = DriveControls().also { it.active = true }
        c.onCommand(Keys.ENTER, 1000)
        assertTrue(c.arming(1010))
        assertEquals(DriveAction.CANCEL, c.onCommand(Keys.MEDIA_STOP, 1010).action)
        c.onPadEvent("cancelled")
        assertFalse(c.locked(1020))
    }

}
