package sh.delo.holocene.auto

/** Serialized with the speech queue on its owning thread. */
class WithdrawalAudioFence(private val admission: WithdrawalAdmission, private val arbiter: SpeechArbiter,
                           private val post: (() -> Unit) -> Unit) {
    private val pending = mutableSetOf<SpeechPart.Clip>()
    private var scheduled = false
    private var pendingAll = false

    private fun captureInvalid() {
        if (!admission.isAvailable()) pendingAll = true
        arbiter.audioClips().filterTo(pending) { !admission.permitsCurrent(it.generation, it.bytes) }
    }
    private fun prune() {
        val captured = pending.toSet()
        val all = pendingAll
        pending.clear(); pendingAll = false
        arbiter.invalidateAudio(allAudio = all) { it in captured }
    }
    private fun schedulePrune() {
        captureInvalid()
        if ((pending.isEmpty() && !pendingAll) || scheduled) return
        scheduled = true
        post { scheduled = false; prune() }
    }
    private fun refreshAndPrune(): Boolean {
        val ready = admission.refresh()
        captureInvalid(); prune()
        return ready
    }
    fun refresh(): Boolean = refreshAndPrune()

    /** The host's queue was reset and its posted work wiped: nothing is scheduled any more, and nothing is pending. */
    fun reset() { scheduled = false; pending.clear(); pendingAll = false }

    fun snapshot(raw: String) {
        admission.snapshot(raw)
        captureInvalid(); prune()
    }
    fun invalidate() {
        admission.invalidate()
        captureInvalid(); prune()
    }
    fun revoke(raw: String) {
        val ids = WithdrawalAdmission.revokedIds(raw)
        if (ids == null) { invalidate(); return }
        admission.revoke(ids)
        captureInvalid(); prune()
    }

    /** Player callbacks cannot re-enter and release the player they are inside. Capture the
     * affected clip identities now and quiesce immediately after that callback returns. */
    fun permits(bytes: ByteArray, generation: AudioGeneration?, channel: String): Boolean {
        val ready = admission.refresh()
        schedulePrune()
        return ready && admission.permitsCurrent(generation, bytes, channel)
    }
}
