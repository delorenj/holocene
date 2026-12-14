package sh.delo.holocene.auto

/** Passive observations never request permission. A wheel offer opens only after its cue is heard. */
class MicrophoneReadiness {
    enum class Notice { NONE, PARKED_OFFER, MOVING_REFUSAL }
    private var parkedOfferAttempted = false
    var offerOpen = false
        private set

    fun observe(granted: Boolean, noSetup: Boolean): Notice {
        if (granted || noSetup) {
            parkedOfferAttempted = false
            offerOpen = false
            return Notice.NONE
        }
        if (parkedOfferAttempted) return Notice.NONE
        parkedOfferAttempted = true
        return Notice.PARKED_OFFER
    }

    fun heard(granted: Boolean, noSetup: Boolean): Boolean {
        offerOpen = parkedOfferAttempted && !granted && !noSetup
        return offerOpen
    }

    /** Explicit attempts each deserve their own truthful refusal. */
    fun refusedMoving(granted: Boolean, noSetup: Boolean): Notice =
        if (!granted && noSetup) Notice.MOVING_REFUSAL else observe(granted, noSetup)

    fun confirm(granted: Boolean, noSetup: Boolean): Boolean {
        val request = offerOpen && !granted && !noSetup
        offerOpen = false
        return request
    }

    /** A cue that never completed may be offered again on a later external readiness edge. */
    fun failed() { if (!offerOpen) parkedOfferAttempted = false }

    fun cancel() { offerOpen = false }
}
