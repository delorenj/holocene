package sh.delo.holocene.auto

/** An explicit permission result belongs to its answer edge, not to a future speech slot. */
object MicrophoneResultSpeech {
    fun offer(speaking: Boolean, outputReady: Boolean, arbiter: SpeechArbiter, emit: () -> Unit): Boolean {
        if (speaking || !outputReady || arbiter.mic != SpeechArbiter.Mic.IDLE || arbiter.current != null ||
            arbiter.queued.isNotEmpty() || arbiter.quietLeftMs(SpeechArbiter.HALT_DRAIN_MS) > 0) return false
        emit()
        return true
    }
}
