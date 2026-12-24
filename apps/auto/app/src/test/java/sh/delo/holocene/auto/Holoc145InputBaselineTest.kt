package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

/** Baseline evidence for HOLOC-145; this does not exercise Activity or a hosted page. */
class Holoc145InputBaselineTest {
    @Test fun durationlessDefaultPreviousIsSelectionNotNavigation() {
        val controls = DriveControls().also { it.active = true }
        assertEquals(DriveAction.SELECT_PREV, controls.onCommand(Keys.MEDIA_PREVIOUS, 1000).action)
        assertFalse(controls.locked(1001))
    }

    @Test fun deliveredRepeatCanOpenDefaultNavigationWithoutArming() {
        val controls = DriveControls().also { it.active = true }
        assertNull(controls.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 1000).action)
        assertEquals(DriveAction.MENU, controls.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 1600).action)
        assertNull(controls.onKeyUp(Keys.MEDIA_PREVIOUS, 1700).action)
        assertFalse(controls.locked(1700))
    }

    @Test fun callbackUsesSavedShortBindingWithoutInventingHold() {
        val mapping = KeyMapping(
            mapOf(Keys.MEDIA_PREVIOUS to DriveAction.MENU, Keys.MEDIA_NEXT to DriveAction.SELECT_NEXT,
                Keys.MEDIA_PLAY to DriveAction.TOGGLE_RECORD, Keys.MEDIA_STOP to DriveAction.CANCEL),
            emptyMap(),
        )
        assertTrue(mapping.operationComplete())
        val controls = DriveControls(mapping).also { it.active = true }
        assertEquals(DriveAction.MENU, controls.onCommand(Keys.MEDIA_PREVIOUS, 1000).action)
        controls.navigating = true
        assertEquals(DriveAction.TOGGLE_RECORD, controls.onCommand(Keys.MEDIA_PLAY, 2000).action)
        assertFalse(controls.locked(2001))
        assertFalse(controls.onCommand(Keys.VOLUME_UP, 3000).consumed)
        assertEquals(DriveAction.CANCEL, controls.onCommand(Keys.MEDIA_STOP, 4000).action)
    }

    @Test fun offerUsesOnlySavedShortSelectionBindings() {
        val map = KeyMapping(mapOf(Keys.DPAD_LEFT to DriveAction.SELECT_PREV, Keys.DPAD_RIGHT to DriveAction.SELECT_NEXT,
            Keys.MEDIA_PREVIOUS to DriveAction.MENU, Keys.MEDIA_NEXT to DriveAction.TOGGLE_RECORD,
            Keys.ESCAPE to DriveAction.CANCEL), emptyMap())
        val before = map.serialize()
        val offer = map.drivingNavigationOffer()!!
        assertTrue(offer.contains("DPAD_RIGHT")); assertTrue(offer.contains("DPAD_LEFT"))
        assertFalse(offer.contains("press MEDIA_NEXT")); assertEquals(before, map.serialize())
        assertTrue(offer.contains("only if your car delivers"))
        assertTrue(offer.contains("If the host permits app controls, tap Navigation"))
        assertFalse(offer.contains("press DPAD_RIGHT to choose navigation"))
        assertEquals(Keys.DPAD_LEFT, map.navigationKeys()!!.previous)
        assertEquals(Keys.DPAD_RIGHT, map.navigationKeys()!!.next)
    }

    @Test fun missingShortSelectionDoesNotPromiseCallbackRoute() {
        val map = KeyMapping(mapOf(Keys.MEDIA_NEXT to DriveAction.SELECT_NEXT, Keys.MEDIA_PREVIOUS to DriveAction.MENU), emptyMap())
        assertNull(map.drivingNavigationOffer())
    }

    @Test fun recordingBlocksNavigationGesture() {
        val controls = DriveControls().also { it.active = true; it.onPadEvent("recording") }
        assertEquals(Refusal.RECORDING_LOCKED, controls.onKeyDown(Keys.MEDIA_PREVIOUS, 0, 1000).refusal)
        assertNull(controls.onKeyDown(Keys.MEDIA_PREVIOUS, 1, 1700).action)
        assertNull(controls.onKeyUp(Keys.MEDIA_PREVIOUS, 1800).action)
        assertTrue(controls.locked(1800))
    }

    @Test fun spokenGuidanceNeverChangesSavedSelectionAndProtectedInputsRemainWithHost() {
        val map = KeyMapping.DEFAULT
        val saved = map.serialize()
        repeat(3) { map.drivingNavigationOffer() }
        val controls = DriveControls(map).also { it.active = true }
        assertEquals(DriveAction.SELECT_NEXT, controls.onCommand(Keys.MEDIA_NEXT, 1000).action)
        assertEquals(DriveAction.SELECT_PREV, controls.onCommand(Keys.MEDIA_PREVIOUS, 2000).action)
        assertEquals(DriveAction.SELECT_PREV, controls.onScroll(-1f, 3000).action)
        assertEquals(saved, controls.mapping.serialize())
        for (key in Keys.PROTECTED) assertFalse(controls.onCommand(key, 4000).consumed)
        assertFalse(controls.locked(5000))
    }
}
