package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class MicrophoneReadinessTest {
    @Test fun parkedOfferIsOnceAndNeverPromptsByObservation() {
        val r = MicrophoneReadiness()
        assertEquals(MicrophoneReadiness.Notice.PARKED_OFFER, r.observe(false, false))
        assertFalse(r.offerOpen)
        assertTrue(r.heard(false, false))
        assertTrue(r.offerOpen)
        repeat(4) { assertEquals(MicrophoneReadiness.Notice.NONE, r.observe(false, false)) }
        r.cancel()
        assertFalse(r.confirm(false, false))
        assertEquals(MicrophoneReadiness.Notice.NONE, r.observe(false, false))
    }

    @Test fun movingRefusalThenParkOfferRequiresConfirmAndRetry() {
        val r = MicrophoneReadiness()
        assertEquals(MicrophoneReadiness.Notice.NONE, r.observe(false, true))
        assertEquals(MicrophoneReadiness.Notice.MOVING_REFUSAL, r.refusedMoving(false, true))
        assertEquals(MicrophoneReadiness.Notice.MOVING_REFUSAL, r.refusedMoving(false, true))
        assertFalse(r.offerOpen)
        assertEquals(MicrophoneReadiness.Notice.PARKED_OFFER, r.observe(false, false))
        assertTrue(r.heard(false, false))
        assertTrue(r.confirm(false, false))
        assertFalse(r.confirm(false, false))
        assertFalse(r.offerOpen)
        assertEquals(MicrophoneReadiness.Notice.NONE, r.observe(true, false))
        assertFalse(r.confirm(true, false))
    }

    @Test fun expiryRevocationAndRestrictionInvalidateStaleOffer() {
        val r = MicrophoneReadiness()
        assertEquals(MicrophoneReadiness.Notice.NONE, r.observe(true, false))
        assertEquals(MicrophoneReadiness.Notice.PARKED_OFFER, r.observe(false, false))
        assertFalse(r.confirm(false, true))
        assertFalse(r.offerOpen)
        r.observe(false, true)
        assertEquals(MicrophoneReadiness.Notice.PARKED_OFFER, r.observe(false, false))
        assertFalse(r.confirm(true, false))
        r.observe(true, false)
        assertEquals(MicrophoneReadiness.Notice.PARKED_OFFER, r.observe(false, false))
    }
}
