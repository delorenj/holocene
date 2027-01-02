package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

/** HOLOC-95 native residuals: each test fails on the pre-fix behaviour named in its comment. */
class Holoc95NativeTest {
    // ---- N2 / F-Q4: a 160 to 190 character readback is not cut at the flat 10 s ----
    @Test fun longReadbackChunksGetABudgetProportionalToTheirLength() {
        assertEquals(SpeechTail.SPEECH_MAX_MS, SpeechTail.speechMaxMs(0))
        assertEquals(SpeechTail.SPEECH_MAX_MS, SpeechTail.speechMaxMs(20))
        assertTrue("a 160 character chunk needs more than the old flat 10 s", SpeechTail.speechMaxMs(160) > 10_000L)
        assertTrue(SpeechTail.speechMaxMs(190) > SpeechTail.speechMaxMs(160))
        assertEquals(SpeechTail.SPEECH_CAP_MS, SpeechTail.speechMaxMs(5_000))
        assertTrue("arming prompts stay under the 15 s arming watchdog", SpeechTail.speechMaxMs(500, SpeechTail.ARMING_SPEECH_CAP_MS) < 15_000L)
        // Every chunk UiReadback produces fits its own budget at a deliberately slow 11 chars/s.
        val text = "Install source and restrictions. ".repeat(12)
        for (part in UiReadback.parts(text)) {
            val chars = (part as SpeechPart.Say).text.length
            assertTrue(chars <= 160)
            assertTrue(SpeechTail.speechMaxMs(chars) > chars * 1000L / 11)
        }
        // The guard still cuts a truly stuck engine, but not before its own budget.
        val max = SpeechTail.speechMaxMs(190)
        assertEquals(SpeechTail.Guard.WAIT, SpeechTail.speechGuard(10_500, speaking = true, maxMs = max))
        assertEquals(SpeechTail.Guard.CUT, SpeechTail.speechGuard(max, speaking = true, maxMs = max))
    }

    // ---- F-Q4 idle window: an engine that reads idle just before its onDone is not an incomplete readback ----
    @Test fun aStrictPhraseGetsAGraceForItsEndBeforeAnIdleEngineMeansIncomplete() {
        val grace = SpeechTail.SPEECH_DONE_GRACE_MS
        // Not strict (a short cue, the arming prompt): idle goes on at once, as before.
        assertEquals(SpeechTail.Guard.DONE, SpeechTail.speechGuard(4_000, speaking = false))
        assertEquals(SpeechTail.Guard.DONE, SpeechTail.speechGuard(4_000, speaking = false, strict = false, idleForMs = 0))
        // Strict: the end is waited for, then a truly lost end is still DONE (reported incomplete by the caller).
        assertEquals(SpeechTail.Guard.WAIT, SpeechTail.speechGuard(4_000, speaking = false, strict = true, idleForMs = 0))
        assertEquals(SpeechTail.Guard.WAIT, SpeechTail.speechGuard(4_900, speaking = false, strict = true, idleForMs = grace - 1))
        assertEquals(SpeechTail.Guard.DONE, SpeechTail.speechGuard(5_000, speaking = false, strict = true, idleForMs = grace))
        // Speaking still waits and still cuts at its budget, strict or not.
        assertEquals(SpeechTail.Guard.WAIT, SpeechTail.speechGuard(5_000, speaking = true, maxMs = 10_000, strict = true, idleForMs = 5_000))
        assertEquals(SpeechTail.Guard.CUT, SpeechTail.speechGuard(10_000, speaking = true, maxMs = 10_000, strict = true))
        assertTrue("the grace stays small next to the 15 s arming watchdog", grace <= 2_000L)
    }

    // ---- N1: a short heard cue never turns into "Readback incomplete" ----
    @Test fun onlyReadbacksNeedAConfirmedEnd() {
        assertFalse("a short cue", SpeechTail.confirmedCompletion(arming = false, privateReadback = false, spokenParts = 1))
        assertTrue("a private readback", SpeechTail.confirmedCompletion(arming = false, privateReadback = true, spokenParts = 1))
        assertTrue("a long readback split in parts", SpeechTail.confirmedCompletion(arming = false, privateReadback = false, spokenParts = 2))
        assertTrue("F1: a one-part public readback marked as content", SpeechTail.confirmedCompletion(arming = false, privateReadback = false, spokenParts = 1, readback = true))
        assertFalse("F1: the marker never reaches the arming prompt", SpeechTail.confirmedCompletion(arming = true, privateReadback = false, spokenParts = 1, readback = true))
        assertFalse("the arming prompt keeps its readiness fallback", SpeechTail.confirmedCompletion(arming = true, privateReadback = true, spokenParts = 3))
    }

    // ---- SR-1 / F-Q7: the grant cue is one string; the permission wait is not a denial ----
    @Test fun grantCueIsOneSharedStringAndPendingIsNotADenial() {
        assertEquals(DriveSpeech.MIC_GRANTED_RETRY, DriveSpeech.forEvent(PadEvent("ready", reason = "permission_granted_retry")))
        val pending = DriveSpeech.forEvent(PadEvent("failed", reason = DriveSpeech.PERMISSION_PENDING))!!
        assertEquals(DriveSpeech.MIC_PERMISSION_PENDING, pending)
        assertFalse(pending.contains("not granted"))
        assertTrue(DriveSpeech.forEvent(PadEvent("failed", reason = "permission_denied"))!!.startsWith("Microphone not granted."))
    }

    // ---- F-Q5: a mapped Cancel on an idle Wingman tab is the radio's ----
    @Test fun idleWingmanCancelPassesToTheRadioButAnOpenMenuStillCancels() {
        val c = DriveControls().also { it.active = true; it.navigating = true }
        // Wingman in front, page reports nothing open: Cancel is swallowed without cancelIdle (the bug), passes with it.
        assertTrue(c.onKeyDown(Keys.ESCAPE, 0, 1000).consumed)
        c.onKeyUp(Keys.ESCAPE, 1050)
        c.cancelIdle = true
        assertFalse(c.onKeyDown(Keys.MEDIA_STOP, 0, 2000).consumed)
        assertFalse(c.onCommand(Keys.ESCAPE, 2500).consumed)
        // A held (long-mapped) Cancel is refused with a reason, never invented into a menu cancel.
        c.onKeyDown(Keys.HEADSETHOOK, 0, 3000)
        assertEquals(Refusal.NOT_RECORDING, c.onKeyDown(Keys.HEADSETHOOK, 1, 3000 + DriveControls.LONG_MS).refusal)
        c.onKeyUp(Keys.HEADSETHOOK, 3800)
        // Menu or edit open (cancelIdle off): Cancel is ours again.
        c.cancelIdle = false
        assertEquals(DriveAction.CANCEL, c.onCommand(Keys.ESCAPE, 5000).action)
        // A live recording always cancels, idle flag or not.
        c.cancelIdle = true
        c.onPadEvent("focus_recording")
        assertEquals(DriveAction.CANCEL, c.onCommand(Keys.ESCAPE, 6000).action)
        // Selection and Confirm still navigate on the idle Wingman tab.
        c.onPadEvent("focus_idle")
        assertEquals(DriveAction.SELECT_NEXT, c.onCommand(Keys.MEDIA_NEXT, 8000).action)
        assertEquals(DriveAction.TOGGLE_RECORD, c.onCommand(Keys.ENTER, 9000).action)
        assertFalse("Confirm in a menu never arms the mic", c.locked(9001))
    }

    // ---- SR-3: a stored mapping that cannot be operated is replaced, not trusted ----
    @Test fun incompleteStoredMappingIsRepairedToDefaults() {
        val noCancel = "MEDIA_NEXT=SELECT_NEXT;MEDIA_PREVIOUS=SELECT_PREV;ENTER=TOGGLE_RECORD;LMEDIA_PREVIOUS=MENU"
        val broken = KeyMapping.load(noCancel)
        assertTrue(broken.repaired)
        assertEquals(KeyMapping.DEFAULT, broken.mapping)
        // SR3-CUE: this mapping still had a long MEDIA_PREVIOUS=MENU route, so "could not open the menu" would be false.
        assertFalse(broken.navigationLost)
        assertFalse("a repair that kept the menu reachable must not claim it could not open", broken.repairNotice()!!.contains("could not open the menu"))
        assertTrue(broken.repairNotice()!!.contains("incomplete"))
        assertTrue(broken.repairNotice()!!.contains("Defaults restored"))
        assertEquals("Saved key bindings were incomplete. Defaults restored.", broken.repairNotice())
        val noRoute = KeyMapping.load("ENTER=TOGGLE_RECORD;ESCAPE=CANCEL")
        assertTrue(noRoute.navigationLost)
        assertTrue(noRoute.repairNotice()!!.contains("could not open the menu"))
        assertEquals("Saved key bindings could not open the menu. Defaults restored.", noRoute.repairNotice())
        assertNull(KeyMapping.load(KeyMapping.DEFAULT.serialize()).repairNotice())
        assertNull(KeyMapping.load(null).repairNotice())
        val menuOnly = KeyMapping.load("F2=MENU")
        assertTrue(menuOnly.repaired); assertTrue(menuOnly.mapping.operationComplete())
        val fine = KeyMapping.load(KeyMapping.DEFAULT.serialize())
        assertFalse(fine.repaired)
        assertEquals(KeyMapping.DEFAULT, fine.mapping)
        assertFalse("nothing stored is not a repair", KeyMapping.load(null).repaired)
        assertFalse(KeyMapping.load("  ").repaired)
        val custom = KeyMapping.DEFAULT.bind(Keys.F7, DriveAction.TOGGLE_RECORD)
        assertEquals(custom, KeyMapping.load(custom.serialize()).mapping)
        assertSame(KeyMapping.DEFAULT, KeyMapping.DEFAULT.completed())
    }

    // ---- F-Q6 pinned: implicit hold-to-MENU is the deliberate last-resort route ----
    @Test fun heldPreviousStillOpensNavigationWhenNoExplicitMenuBindingRemains() {
        var m = KeyMapping.DEFAULT
        m = m.unbind(Keys.F2).unbind(Keys.MEDIA_PREVIOUS, hold = true).unbind(Keys.NAVIGATE_PREVIOUS, hold = true)
        assertNull("no MENU entry is left in the mapping text", (m.shortEntries + m.longEntries).values.firstOrNull { it == DriveAction.MENU })
        assertTrue(m.operationComplete())
        val c = DriveControls(m).also { it.active = true }
        c.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 1000)
        assertEquals(DriveAction.MENU, c.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 1000 + DriveControls.NAVIGATION_ESCAPE_MS).action)
    }

    // FQ6-DOC: the documented rule is the real one. A navigation key with no long binding opens MENU at the 600 ms threshold even
    // though other keys are bound to MENU; a long binding of its own is kept and only gets the 2 s hold while no key is bound to MENU.
    @Test fun heldNavigationKeyOpensMenuAtTheLongThresholdEvenWhenAnotherKeyIsBoundToMenu() {
        val m = KeyMapping.DEFAULT
        assertEquals("another key is bound to MENU", DriveAction.MENU, m.short(Keys.F2))
        assertNull("DPAD_LEFT has no long binding of its own", m.long(Keys.DPAD_LEFT))
        assertEquals(DriveAction.MENU, m.hold(Keys.DPAD_LEFT))
        val c = DriveControls(m).also { it.active = true }
        c.onKeyDown(Keys.DPAD_LEFT, 0, 1000)
        assertEquals(DriveAction.MENU, c.onKeyDown(Keys.DPAD_LEFT, 1, 1000 + DriveControls.LONG_MS).action)
        // A navigation key with its own long binding keeps it while another key opens the menu...
        val own = KeyMapping.DEFAULT.bind(Keys.DPAD_LEFT, DriveAction.TOGGLE_RECORD, hold = true)
        assertEquals(DriveAction.TOGGLE_RECORD, own.hold(Keys.DPAD_LEFT))
        assertFalse("no 2 s MENU hold while another key is bound to MENU", own.escapeHold(Keys.DPAD_LEFT))
        // ...and only gets the 2 s MENU hold when no key at all is bound to MENU.
        val noMenu = own.unbind(Keys.F2).unbind(Keys.MEDIA_PREVIOUS, hold = true).unbind(Keys.NAVIGATE_PREVIOUS, hold = true)
        assertTrue(noMenu.escapeHold(Keys.DPAD_LEFT))
        assertEquals(DriveAction.TOGGLE_RECORD, noMenu.hold(Keys.DPAD_LEFT))
    }

    // ---- F-Q7: readbacks a driver can follow ----
    @Test fun bindingsCapabilitiesAndHostAreSpokenWithoutRawTokens() {
        val bindings = DriverDiagnostics.bindings(KeyMapping.DEFAULT)
        assertTrue(bindings, bindings.startsWith("Select prev: press"))
        assertTrue(bindings.contains("Menu: press f2; hold media previous, navigate previous"))
        for (raw in listOf("=", "_", "SELECT_NEXT", "KEYCODE")) assertFalse("raw token $raw in: $bindings", bindings.contains(raw))
        val caps = DriverDiagnostics.capabilities(true, false, true, false, "com.google.android.tts/com.google.android.apps.speech.tts.googletts.service.GoogleTTSRecognitionService")
        assertEquals("Assistant role available yes, held no. No role change. Speech recognition available yes, on-device no. Recognition service: tts.", caps)
        assertFalse(caps.contains("selected=")); assertFalse(caps.contains("services="))
        assertTrue(DriverDiagnostics.capabilities(false, false, false, false, "").endsWith("Recognition service: none selected."))
        val host = DriverDiagnostics.host("com.android.vending", "com.android.vending", true, HostUx(true, HostUx.NO_SETUP or HostUx.NO_VIDEO, 0, 6, 0))
        assertTrue(host, host.startsWith("Installed from Play Store. Wheel session held yes."))
        assertFalse(host.contains("mask", ignoreCase = true)); assertFalse(host.contains("·")); assertFalse(host.contains("com.android"))
        assertTrue(host.contains("setup yes"))
        assertTrue(DriverDiagnostics.host("none", "x", false, HostUx.PARKED).startsWith("Installed from no installer."))
    }

    // ---- R4: every spoken entry routes, and every route is reachable ----
    @Test fun everySpokenMenuEntryHasARouteAndEveryRouteAnEntry() {
        val ids = (DrivingDiagnostics.mainMenu + DrivingDiagnostics.items).map { it.id } +
            listOf("unbind:87:press", "unbind-confirm:87:press", "learn-confirm", "learn-cancel", "reset-confirm", "diagnostics", "enrollment-start", "enrollment-check", "enrollment-reset", "enrollment-help")
        val reached = HashSet<SpokenRoute>()
        for (id in ids) reached += requireNotNull(SpokenRouting.route(id)) { "no route for $id" }
        assertEquals("a SpokenRoute no menu entry can reach", SpokenRoute.entries.toSet(), reached)
        assertNull(SpokenRouting.route("nonexistent"))
        assertNull(SpokenRouting.route(""))
        for (tab in PadTabs.ALL) assertEquals(SpokenRoute.TAB, SpokenRouting.route("tab:${tab.name}"))
    }
}
