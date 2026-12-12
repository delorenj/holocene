package sh.delo.holocene.auto

/** Readiness bookkeeping only. Callers must supply a fresh OS grant and UX restriction on every observation. */
class MicrophoneReadiness {
    enum class Notice { NONE, PARKED_OFFER, MOVING_REFUSAL }
    private var parkedAnnounced = false
    private var movingRefused = false
    var offerOpen = false
        private set

    /** Observations can offer a wheel action but can never themselves request platform permission. */
    fun observe(granted: Boolean, noSetup: Boolean): Notice {
        if (granted) {
            parkedAnnounced = false
            movingRefused = false
            offerOpen = false
            return Notice.NONE
        }
        if (noSetup) {
            offerOpen = false
            parkedAnnounced = false
            return Notice.NONE
        }
        if (parkedAnnounced) return Notice.NONE
        parkedAnnounced = true
        offerOpen = true
        movingRefused = false
        return Notice.PARKED_OFFER
    }

    /** An explicit moving attempt is refused, never queued for later capture. */
    fun refusedMoving(granted: Boolean, noSetup: Boolean): Notice {
        if (granted || !noSetup) return observe(granted, noSetup)
        offerOpen = false
        parkedAnnounced = false
        if (movingRefused) return Notice.NONE
        movingRefused = true
        return Notice.MOVING_REFUSAL
    }

    /** Confirm is consumed once and fails closed if conditions changed since the offer. */
    fun confirm(granted: Boolean, noSetup: Boolean): Boolean {
        val request = offerOpen && !granted && !noSetup
        offerOpen = false
        return request
    }

    fun cancel() { offerOpen = false }
}
