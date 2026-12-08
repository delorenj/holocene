package sh.delo.holocene.auto

/** One explicit-only consent owner shared by Activity, native note, WebView and focus capture. */
class MicrophoneConsent {
    data class Request(val code: Int, val owner: String)
    enum class Step { READY, REQUEST, BLOCKED, PENDING }
    var asked = false
        private set
    var denied = false
        private set
    var pending: Request? = null
        private set

    /** Lifecycle/resume is never an operator request. A denial can only be retried explicitly. */
    fun request(code: Int, owner: String, granted: Boolean, noSetup: Boolean, explicit: Boolean = true): Step = when {
        pending != null -> Step.PENDING
        granted -> Step.READY
        !explicit || noSetup -> Step.BLOCKED
        else -> {
            asked = true
            pending = Request(code, owner)
            Step.REQUEST
        }
    }

    /** Only the matching platform result releases the slot, including after its page/capture was cancelled. */
    fun resolve(code: Int, granted: Boolean): Request? {
        val request = pending?.takeIf { it.code == code } ?: return null
        pending = null
        denied = !granted
        return request
    }
}
