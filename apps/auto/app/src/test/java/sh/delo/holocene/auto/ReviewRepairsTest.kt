package sh.delo.holocene.auto
import org.junit.Assert.*
import org.junit.Test

class ReviewRepairsTest {
    private val legacy = "MEDIA_NEXT=SELECT_NEXT;MEDIA_PREVIOUS=SELECT_PREV;ENTER=TOGGLE_RECORD;MEDIA_STOP=CANCEL;LMEDIA_NEXT=TOGGLE_RECORD"
    @Test fun actualLegacySerializationHasNavigationWithoutChangingItsBindings() {
        for (session in listOf(false, true)) {
            val mapping = KeyMapping.fromStored(legacy)
            assertEquals(legacy.split(';').toSet(), mapping.serialize().split(';').toSet())
            assertNull(mapping.short(Keys.F2))
            val c = DriveControls(mapping).also { it.active = true }
            assertFalse(c.onCommand(Keys.F2, 1000).consumed)
            c.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 2000)
            assertEquals(DriveAction.MENU, c.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 2700).action)
            c.onKeyUp(Keys.MEDIA_PREVIOUS, 2800)
            assertEquals(DriveAction.SELECT_PREV, c.onCommand(Keys.MEDIA_PREVIOUS, 4000).action)
            if (!session) { c.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 5000); assertEquals(DriveAction.SELECT_PREV, c.onKeyUp(Keys.MEDIA_PREVIOUS, 5050).action) }
            c.onPadEvent("recording")
            assertEquals(Refusal.RECORDING_LOCKED, c.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 6000).refusal)
            assertNull(c.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 8500).action)
            for (code in Keys.PROTECTED + 300) assertFalse(c.onCommand(code, 9000).consumed)
        }
    }
    @Test fun explicitHoldAndRemovalSemanticsKeepTheSafeMappedPreviousEscape() {
        val mapping = KeyMapping.fromStored(legacy + ";LMEDIA_PREVIOUS=CANCEL")
        val c = DriveControls(mapping).also { it.active = true; it.navigating = true }
        c.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 1000)
        assertNull(c.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 1700).action)
        assertEquals(DriveAction.CANCEL, c.onKeyUp(Keys.MEDIA_PREVIOUS, 2200).action)
        c.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 3000)
        assertEquals(DriveAction.MENU, c.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 5100).action)
        assertEquals(DriveAction.CANCEL, mapping.long(Keys.MEDIA_PREVIOUS))
        val removed = KeyMapping.DEFAULT.unbind(Keys.MEDIA_PREVIOUS, true)
        assertNull(removed.long(Keys.MEDIA_PREVIOUS))
        assertEquals(DriveAction.MENU, removed.hold(Keys.MEDIA_PREVIOUS))
        assertNull(removed.unbind(Keys.MEDIA_PREVIOUS).hold(Keys.MEDIA_PREVIOUS)) // fully unmapped really passes
        val lastMenuRemoved = KeyMapping.fromStored(legacy).bind(Keys.MEDIA_PREVIOUS, DriveAction.MENU, true).unbind(Keys.MEDIA_PREVIOUS, true)
        assertFalse((lastMenuRemoved.shortEntries.values + lastMenuRemoved.longEntries.values).contains(DriveAction.MENU))
        val migrated = DriveControls(lastMenuRemoved).also { it.active = true }
        migrated.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 7000)
        assertEquals(DriveAction.MENU, migrated.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 7700).action)
        val unmapped = DriveControls(lastMenuRemoved.unbind(Keys.MEDIA_PREVIOUS)).also { it.active = true }
        assertFalse(unmapped.onCommand(Keys.MEDIA_PREVIOUS, 9000).consumed)
    }
    @Test fun removingPreviousUsesOnlyAlreadyMappedNextAndPreservesItsExplicitHold() {
        val m = KeyMapping.fromStored(legacy).unbind(Keys.MEDIA_PREVIOUS)
        assertNull(m.short(Keys.MEDIA_PREVIOUS)); assertNull(m.hold(Keys.MEDIA_PREVIOUS))
        assertTrue(m.navigationReachable()); assertTrue(m.navigationGuidance().contains("MEDIA_NEXT for two seconds"))
        run {
            val c = DriveControls(m).also { it.active = true }
            assertEquals(DriveAction.SELECT_NEXT, c.onCommand(Keys.MEDIA_NEXT, 1000).action)
            c.onKeyDown(Keys.MEDIA_NEXT, 0, 2000)
            assertEquals(DriveAction.MENU, c.onKeyDown(Keys.MEDIA_NEXT, 1, 4100).action)
            c.onKeyUp(Keys.MEDIA_NEXT, 4200)
            c.onKeyDown(Keys.MEDIA_NEXT, 0, 5000)
            assertEquals(DriveAction.TOGGLE_RECORD, c.onKeyUp(Keys.MEDIA_NEXT, 6200).action)
            c.onPadEvent("recording")
            c.onKeyDown(Keys.MEDIA_NEXT, 0, 7000)
            assertEquals(DriveAction.TOGGLE_RECORD, c.onKeyUp(Keys.MEDIA_NEXT, 8200).action) // existing Stop hold retained
            for (code in Keys.PROTECTED + Keys.MEDIA_PREVIOUS + Keys.F2 + 300) assertFalse(c.onCommand(code, 9000).consumed)
        }
        assertFalse(m.unbind(Keys.MEDIA_NEXT).navigationReachable())
        assertFalse(KeyMapping.fromStored("ENTER=TOGGLE_RECORD").navigationReachable())
    }
    @Test fun nextOnlyMapKeepsImmediateShortPressAndAddsOnlyExtendedHold() {
        val m = KeyMapping.fromStored("F7=SELECT_NEXT")
        val c = DriveControls(m).also { it.active = true }
        assertEquals(DriveAction.SELECT_NEXT, c.onKeyDown(Keys.F7, 0, 1000).action)
        assertNull(c.onKeyDown(Keys.F7, 1, 1700).action)
        assertEquals(DriveAction.MENU, c.onKeyDown(Keys.F7, 2, 3100).action)
        assertNull(c.onKeyUp(Keys.F7, 3300).action)
        c.onKeyDown(Keys.F7, 0, 5000)
        assertEquals(DriveAction.MENU, c.onKeyUp(Keys.F7, 7100).action)
        c.onPadEvent("recording")
        assertEquals(Refusal.RECORDING_LOCKED, c.onKeyDown(Keys.F7, 0, 9000).refusal)
        assertEquals(Refusal.RECORDING_LOCKED, c.onKeyDown(Keys.F7, 1, 12000).refusal)
    }
    @Test fun mappingMustBeOperationCompleteNotOnlyEnterable() {
        val valid = KeyMapping.fromStored(legacy)
        assertTrue(valid.operationComplete()); assertTrue(KeyMapping.DEFAULT.operationComplete())
        assertFalse(valid.unbind(Keys.ENTER).unbind(Keys.MEDIA_NEXT, true).operationComplete()) // remove both Confirm bindings, not only the short one
        assertFalse(valid.unbind(Keys.MEDIA_STOP).operationComplete())
        assertFalse(KeyMapping.fromStored("F2=MENU").operationComplete())
        val oneSelection = KeyMapping.fromStored("MEDIA_PREVIOUS=SELECT_PREV;ENTER=TOGGLE_RECORD;ESCAPE=CANCEL;LMEDIA_PREVIOUS=MENU")
        assertTrue(oneSelection.operationComplete())
        assertFalse(oneSelection.unbind(Keys.MEDIA_PREVIOUS).operationComplete())
        assertFalse(oneSelection.bind(Keys.ENTER, DriveAction.SELECT_NEXT).operationComplete())
        assertFalse(oneSelection.bind(Keys.MEDIA_PREVIOUS, DriveAction.CANCEL).operationComplete())
        assertFalse(KeyMapping(mapOf(Keys.HOME to DriveAction.TOGGLE_RECORD), mapOf(Keys.BACK to DriveAction.CANCEL)).operationComplete())
    }
    @Test fun explicitConsentIsSharedAndResumeCannotAskAfterDenial() {
        val c = MicrophoneConsent()
        assertEquals(MicrophoneConsent.Step.REQUEST, c.request(4, "diagnostics", false, false))
        assertTrue(c.asked)
        for (surface in listOf(2, 3, 5)) assertEquals(MicrophoneConsent.Step.PENDING, c.request(surface, "page", false, false))
        assertNull(c.resolve(3, true)); assertEquals("diagnostics", c.pending?.owner)
        assertEquals("diagnostics", c.resolve(4, false)?.owner); assertTrue(c.denied)
        repeat(3) { assertEquals(MicrophoneConsent.Step.BLOCKED, c.request(4, "resume", false, false, explicit = false)) }
        assertNull(c.pending)
        assertEquals(MicrophoneConsent.Step.BLOCKED, c.request(3, "moving", false, true))
        assertEquals(MicrophoneConsent.Step.REQUEST, c.request(3, "explicit-retry", false, false))
        assertEquals("explicit-retry", c.resolve(3, true)?.owner); assertFalse(c.denied)
        assertEquals(MicrophoneConsent.Step.READY, c.request(3, "record", true, true))
    }
    @Test fun recoveryGuidanceIsWheelFirstWithoutChangingDefaultBindings() {
        val m = KeyMapping.DEFAULT
        assertTrue(m.navigationGuidance().contains("MEDIA_PREVIOUS")); assertFalse(m.navigationGuidance().contains("F2"))
        assertEquals(DriveAction.MENU, m.long(Keys.MEDIA_PREVIOUS)); assertEquals(DriveAction.MENU, m.short(Keys.F2))
        assertTrue(KeyMapping.fromStored("F2=MENU").navigationGuidance().contains("if delivered by the host"))
    }
    @Test fun driverDiagnosticsNeverReadsRawLogBlobs() {
        val line = KeyLog.key(123456789, "session", "DOWN", Keys.MEDIA_PREVIOUS, "KEYCODE_MEDIA_PREVIOUS", 0, 0, "fixture", 0, false, "refused:RECORDING_LOCKED")
        val summary = DriverDiagnostics.recentKeys(List(20) { line })
        assertTrue(summary.contains("Media session")); assertTrue(summary.contains("media previous press")); assertTrue(summary.contains("refused, recording locked"))
        assertEquals(6, Regex("Media session").findAll(summary).count())
        for (raw in listOf("1969", "1970", "scan=", "src=", "0x", "route=", "mapped=")) assertFalse(summary.contains(raw))
        assertEquals("No key inputs observed.", DriverDiagnostics.recentKeys(listOf("not an input")))
        assertEquals("Driving restrictions active. Use voice and wheel controls.", DriverDiagnostics.hostStatus("Host UX requiresDO=true, mask=511; unrestricted=false"))
        assertTrue(DriverDiagnostics.hostStatus("Microphone denied").contains("denied"))
    }
    @Test fun deliberateMenuReplacesOnlyItsOwnPublicUiGroupAndKeepsDrain() {
        var t = 1000L; val starts = mutableListOf<String>(); val halts = mutableListOf<String>()
        val a = SpeechArbiter({t}, object: SpeechArbiter.Output {
            override fun play(u: Utterance) { starts += u.id }
            override fun halt(u: Utterance, reason: String) { halts += u.id }
            override fun decision(d: SpeechDecision) {}
        })
        fun cue(id: String) = Utterance(id, SpeechKind.CUE, listOf(SpeechPart.Say(id)), group = "navigation")
        a.offer(cue("old")); a.offerReplacingCue(cue("menu")); assertEquals(listOf("old"), halts)
        t += SpeechArbiter.HALT_DRAIN_MS; a.tick(); assertEquals(listOf("old", "menu"), starts)
        a.finished("menu"); a.offer(Utterance("reply", SpeechKind.REPLY, listOf(SpeechPart.Say("reply"))))
        a.offerReplacingCue(cue("after-reply")); assertEquals("reply", a.current?.id)
        a.finished("reply"); a.finished("after-reply")
        a.privateAllowed = { true }; a.offer(cue("private").copy(privateReadback = true))
        a.offerReplacingCue(cue("after-private")); assertEquals("private", a.current?.id)
        assertEquals(listOf("old"), halts)
        a.recordingStarted(); val played = starts.size; a.offerReplacingCue(cue("during-mic").copy(deferrable = false)); assertEquals(played, starts.size)
    }
    @Test fun actualArbiterAdmissionCoversQueuedAndPlayingPrivateMultipartReadback() {
        var t = 100L
        val admission = PrivateAdmission().apply { update(true, true, listOf(PrivateAdmission.Transition(200, false), PrivateAdmission.Transition(500, true))) }
        val plays = mutableListOf<Utterance>(); val halts = mutableListOf<String>()
        val a = SpeechArbiter({t}, object: SpeechArbiter.Output {
            override fun play(u: Utterance) { assertTrue(!u.privateReadback || admission.allows(t)); plays += u }
            override fun halt(u: Utterance, reason: String) { halts += reason }
            override fun decision(d: SpeechDecision) {}
        })
        a.privateAllowed = { admission.allows(t) }
        val text = "private verbatim focus, original and monitoring. ".repeat(20)
        val private = Utterance("private:1", SpeechKind.CUE, UiReadback.parts(text), privateReadback = true)
        a.offer(Utterance("reply", SpeechKind.REPLY, listOf(SpeechPart.Say("reply"))))
        a.offer(private)
        t = 200; a.finished("reply")
        assertEquals(listOf("reply"), plays.map {it.id}) // queued text not admitted after exemption expired
        t = 500; a.privacyChanged()
        assertEquals("private:1", a.current?.id)
        admission.update(true, false, emptyList()); a.privacyChanged()
        assertNull(a.current); assertTrue(halts.contains("privacy_hold"))
        admission.update(true, true, emptyList()); t += SpeechArbiter.HALT_DRAIN_MS; a.tick()
        assertEquals("private:1", a.current?.id)
        assertEquals(text, plays.last().parts.joinToString("") { (it as SpeechPart.Say).text })
        assertTrue(plays.last().parts.all { (it as SpeechPart.Say).text.length <= 160 })
    }
}
