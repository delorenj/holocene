package sh.delo.holocene.auto

import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Every admitted REPLY/PROGRESS/SUMMARY clip goes through this reusable native path.
 * Governed Summary attempts use an opaque queue identity and native Summary authority.
 *
 *  1. entry ([reply], [replyChunk], [progress]): a durable output token is reserved on the controller's worker
 *     BEFORE the clip may enter the speech queue; with no controller there is no trust root and everything denies;
 *  2. queue -> player ([begin], [playClip]): a clip plays only on a live lease, and a lease that already ran
 *     (a progress line cut by a recording and replayed) is re-reserved first;
 *  3. every exit ([reconcile]): a queued clip that left the queue unplayed has its lease discarded, and a played
 *     one is closed only by its player's confirmed release.
 *
 * All methods run on [post]'s serial context (the main thread). Nothing here waits on network, disk or a player.
 */
internal class NativeAudioPath(
    private val arbiter: SpeechArbiter,
    private val controller: AutoWithdrawalController?,
    val player: ReplyPlayer,
    private val post: (() -> Unit) -> Unit,
    private val retired: RetiredControllers = NativeWithdrawal.retired,
) {
    /** Native trust only: the controller's committed snapshot. A page snapshot can never be installed here. */
    val admission = WithdrawalAdmission(controller)
    val fence = WithdrawalAudioFence(admission, arbiter, post)

    private class Grant(val lease: AudioLease?, val use: (AudioLease?) -> Unit)
    private val mail = ConcurrentLinkedQueue<Grant>()
    private val mine = LinkedHashSet<AudioLease>()
    private var closed = false

    private var resetEpoch = 0L
    private var stopSeq = 0L
    private var stopAll = 0L
    private val stopIds = HashMap<String, Long>()

    private val adopting = AtomicBoolean(false)
    private val reconciling = AtomicBoolean(false)
    private val trustFailures = AtomicLong()
    private var observedFailure = 0L // output-owner thread only
    private val trustChanged: () -> Unit = {
        // Invoked synchronously for each controller transition. Successes may coalesce,
        // but a later renewal must never erase an unavailable transition before dispatch.
        if (controller?.readSnapshot() == null) trustFailures.incrementAndGet()
        if (adopting.compareAndSet(false, true)) post { adopting.set(false); adopt() }
    }
    init { controller?.addListener(trustChanged) }

    /** Take over what the controller last committed (or lose trust when it has none). */
    fun adopt() {
        val failure = trustFailures.get()
        if (observedFailure != failure) {
            observedFailure = failure
            fence.invalidate() // cancel old attempts FIRST, even when latest trust is already valid
        }
        val raw = controller?.readSnapshot()
        if (raw == null) fence.invalidate() else fence.snapshot(raw)
    }

    fun permits(bytes: ByteArray, generation: AudioGeneration?, channel: String) = fence.permits(bytes, generation, channel)

    /** The page told us something may have changed: a trigger for native work, never a source of trust. */
    fun withdrawalSignal(raw: String) { if (controller != null) maintain() else { retired.maintain(); fence.snapshot(raw) } }
    fun maintain() { controller?.maintain(); retired.maintain() }

    // ---- entry: durable intent first, queue second ----

    private fun deliver(lease: AudioLease?, use: (AudioLease?) -> Unit) {
        mail.add(Grant(lease, use))
        post { drain() }
    }
    private fun drain() {
        while (true) {
            val grant = mail.poll() ?: return
            if (closed) { grant.lease?.discard(); continue }
            try { grant.use(grant.lease) } catch (_: Throwable) { grant.lease?.discard() }
        }
    }
    private fun claim(lease: AudioLease): Boolean { if (!lease.queued()) return false; mine.add(lease); return true }

    private fun admit(channel: String, clip: SpeechPart.Clip, stopId: String?, denied: ((String) -> Unit)?, offer: (AudioLease) -> Boolean) {
        val generation = clip.generation
        val c = controller
        if (c == null || generation == null) { denied?.invoke(UNAVAILABLE); return }
        val mark = stopSeq
        val epoch = resetEpoch
        val trustEpoch = trustFailures.get()
        c.reserve(generation, clip.bytes, channel) { lease ->
            deliver(lease) { granted ->
                when {
                    epoch != resetEpoch || (stopId != null && stoppedSince(mark, stopId)) -> granted?.discard()
                    granted == null -> denied?.invoke(UNAVAILABLE)
                    trustEpoch != trustFailures.get() -> { granted.discard(); denied?.invoke(UNAVAILABLE) }
                    else -> {
                        adopt()
                        if (trustEpoch != trustFailures.get() || !claim(granted) || !permits(clip.bytes, generation, channel)) { granted.discard(); denied?.invoke(UNAVAILABLE) }
                        else if (!offer(granted)) granted.discard()
                    }
                }
            }
        }
    }

    fun reply(id: String, bytes: ByteArray, ext: String, generation: AudioGeneration?,
              beforeOffer: (() -> Unit)? = null, denied: ((String) -> Unit)? = null) {
        if (generation?.key != id) { denied?.invoke(UNAVAILABLE); return }
        val clip = SpeechPart.Clip(bytes, ext, generation)
        admit("replies", clip, id, denied) { lease ->
            beforeOffer?.invoke()
            clip.lease = lease
            arbiter.offer(Utterance(id, SpeechKind.REPLY, listOf(clip), memoId = SpeechArbiter.memoOfReply(id),
                stillValid = { permits(clip.bytes, clip.generation, "replies") }))
        }
    }

    /** A governed reply attempt uses an opaque queue identity distinct from its authority-owned delivery key. */
    fun replyAttempt(attemptId: String, bytes: ByteArray, ext: String, generation: AudioGeneration?,
                     allowed: () -> Boolean, denied: (String) -> Unit) {
        if (generation == null) { denied(UNAVAILABLE); return }
        val clip = SpeechPart.Clip(bytes, ext, generation)
        admit("replies", clip, attemptId, denied) { lease ->
            if (!allowed()) { denied("privacy_hold"); false }
            else {
                clip.lease = lease
                arbiter.offer(Utterance(attemptId, SpeechKind.REPLY, listOf(clip),
                    stillValid = { allowed() && permits(clip.bytes, clip.generation, "replies") }).also { it.governedAttempt = true })
            }
        }
    }

    fun replyChunk(id: String, index: Int, total: Int, bytes: ByteArray, ext: String, generation: AudioGeneration?,
                   beforeOffer: (() -> Unit)? = null, denied: ((String) -> Unit)? = null) {
        val clip = SpeechPart.Clip(bytes, ext, generation)
        // Only a denied FIRST chunk is reported: nothing was queued, so no phase would ever follow. A later denied chunk
        // leaves a gap that the stream's own chunk timeout ends with an explicit error.
        admit("replies", clip, id, { why -> if (index == 1) denied?.invoke(why) }) { lease ->
            beforeOffer?.invoke()
            clip.lease = lease
            arbiter.offerChunk(id, SpeechArbiter.memoOfReply(id), index, total, clip)
        }
    }

    fun progress(memoId: String, seq: Int, bytes: ByteArray, ext: String, generation: AudioGeneration?) {
        val clip = SpeechPart.Clip(bytes, ext, generation)
        admit("progress", clip, null, null) { lease ->
            clip.lease = lease
            arbiter.offer(Utterance("progress:$memoId:$seq", SpeechKind.PROGRESS, listOf(clip),
                memoId = memoId, seq = seq, maxWaitMs = SpeechArbiter.PROGRESS_WAIT_MS,
                stillValid = { permits(clip.bytes, clip.generation, "progress") }))
        }
    }

    /** Native attempt id is distinct from the authority-owned delivery key. */
    fun summary(attemptId: String, bytes: ByteArray, ext: String, generation: AudioGeneration?,
                       allowed: () -> Boolean, denied: (String) -> Unit) {
        if (generation == null) { denied(UNAVAILABLE); return }
        val clip = SpeechPart.Clip(bytes, ext, generation)
        admit("summary", clip, attemptId, denied) { lease ->
            if (!allowed()) { denied("privacy_hold"); false }
            else {
                clip.lease = lease
                arbiter.offer(Utterance(attemptId, SpeechKind.SUMMARY, listOf(clip),
                    expiresAt = admission.expiryMillis(generation), deferrable = false,
                    maxWaitMs = SpeechArbiter.SELECT_WAIT_MS,
                    stillValid = { allowed() && permits(clip.bytes, clip.generation, "summary") })
                    .also { it.governedAttempt = true })
            }
        }
    }

    /** Exact generation authority, not the page's expiry/publication metadata. V1 always denies. */
    fun summary(id: String, bytes: ByteArray, ext: String, generation: AudioGeneration?,
                denied: ((String) -> Unit)? = null) {
        if (generation?.key != id) { denied?.invoke(UNAVAILABLE); return }
        val clip = SpeechPart.Clip(bytes, ext, generation)
        admit("summary", clip, id, denied) { lease ->
            clip.lease = lease
            arbiter.offer(Utterance(id, SpeechKind.SUMMARY, listOf(clip), expiresAt = admission.expiryMillis(generation),
                stillValid = { permits(clip.bytes, clip.generation, "summary") }))
        }
    }

    /** The page (or the driver) stopped [id] (null: every reply): a reservation still in flight must not queue it. */
    fun noteStop(id: String?) {
        stopSeq++
        if (id == null) stopAll = stopSeq else { if (stopIds.size > 512) stopIds.clear(); stopIds[id] = stopSeq }
    }
    private fun stoppedSince(mark: Long, id: String) = stopAll > mark || (stopIds[id] ?: 0L) > mark

    // ---- queue -> player ----

    fun channelOf(u: Utterance): String? = when (u.kind) {
        SpeechKind.REPLY -> "replies"
        SpeechKind.PROGRESS -> "progress"
        SpeechKind.SUMMARY -> "summary"
        else -> null
    }

    /** The arbiter started [u]: [then] runs on the main thread with true only when every clip may play now. */
    private fun begin(u: Utterance, channel: String, then: (Boolean) -> Unit) {
        val clips = u.parts.filterIsInstance<SpeechPart.Clip>()
        if (clips.any { !permits(it.bytes, it.generation, channel) }) { then(false); return }
        val stale = clips.filter { it.lease?.state() != LeaseState.QUEUED }
        if (stale.isEmpty()) { then(true); return }
        relicense(stale, clips, channel, then)
    }

    /** A lease is single use: a clip that ran once (cut and replayed) needs a fresh durable token. */
    private fun relicense(stale: List<SpeechPart.Clip>, all: List<SpeechPart.Clip>, channel: String, then: (Boolean) -> Unit) {
        val c = controller
        if (c == null || stale.any { it.generation == null }) { then(false); return }
        var remaining = stale.size
        var ok = true
        val epoch = resetEpoch
        val trustEpoch = trustFailures.get()
        for (clip in stale) {
            c.reserve(clip.generation!!, clip.bytes, channel) { lease ->
                deliver(lease) { granted ->
                    if (granted == null) ok = false
                    else if (epoch != resetEpoch || trustEpoch != trustFailures.get() || !claim(granted)) { granted.discard(); ok = false }
                    else clip.lease = granted
                    if (--remaining == 0) { adopt(); then(ok && all.all { permits(it.bytes, it.generation, channel) }) }
                }
            }
        }
    }

    /** Hand one clip to the player under its lease. A clip without a live lease never plays. */
    private fun playClip(id: String, clip: SpeechPart.Clip, channel: String, keepFocus: Boolean,
                         valid: () -> Boolean = { true }, fail: (String) -> Unit) {
        val lease = clip.lease
        if (lease == null || !lease.live) { fail(UNAVAILABLE); return }
        // A handle whose release could not be confirmed (by any earlier player or host of this process) may still be
        // sounding: nothing new starts over it. Its controller, current or replaced, keeps retrying it; the next clip
        // finds it gone.
        if (controller?.stuckHandles() == true || retired.sounding()) {
            maintain(); lease.discard(); fail("player_release_unconfirmed"); return
        }
        player.playLeased(id, clip.bytes, clip.ext, keepFocus, channel == "summary", null,
            { valid() && permits(clip.bytes, clip.generation, channel) }, lease)
    }

    /**
     * The arbiter started the REPLY/PROGRESS utterance [u]. The clip plays only on a live lease (re-reserved first
     * when it already ran), and only while [valid]; otherwise [u] is cancelled after the arbiter has unwound.
     * [onClip] receives the player's phases (started | ended | error), keyed by the player id.
     */
    fun start(u: Utterance, channel: String, valid: () -> Boolean, onClip: (String, String, String) -> Unit) {
        begin(u, channel) { ok ->
            // Halted or replaced while a fresh lease was being reserved: it never reaches a player, so it is closed now.
            if (!valid()) { reconcile(); return@begin }
            val clip = u.parts.filterIsInstance<SpeechPart.Clip>().firstOrNull()
            if (!ok || clip == null) post { if (arbiter.current === u) arbiter.cancel(u.id, UNAVAILABLE) }
            else playClip(u.id, clip, channel, false, { valid() && (u.stillValid?.invoke() != false) }) { why -> onClip(u.id, "error", why) }
        }
    }

    /** Chunk [index] of the chunked reply [u]; its lease was reserved when the chunk was offered. */
    fun startChunk(u: Utterance, index: Int, clip: SpeechPart.Clip, onClip: (String, String, String) -> Unit) {
        if (!permits(clip.bytes, clip.generation, "replies") || clip.lease?.live != true) {
            post { if (arbiter.current === u) arbiter.cancel(u.id, UNAVAILABLE) }
            return
        }
        val id = "${u.id}#$index"
        // The reply keeps its audio focus from one chunk to the next: the radio stays ducked, no dip between sentences.
        playClip(id, clip, "replies", index > 1) { why -> onClip(id, "error", why) }
    }

    // ---- every exit ----

    /** Any arbiter decision may have removed a queued clip: look, after the arbiter has unwound. */
    fun noteDecision() {
        if (controller != null && reconciling.compareAndSet(false, true)) post { reconciling.set(false); reconcile() }
    }

    /** A queued lease whose clip is no longer anywhere in the queue never reached a player: it is closed. */
    fun reconcile() {
        if (mine.isEmpty()) return
        val live = HashSet<AudioLease>()
        fence.audioClips().forEach { clip -> clip.lease?.let { live.add(it) } }
        for (lease in mine.toList()) {
            if (lease.state() != LeaseState.QUEUED) mine.remove(lease)
            else if (lease !in live) { mine.remove(lease); lease.discard() }
        }
    }

    private fun discardMail() { while (true) { (mail.poll() ?: return).lease?.discard() } }

    /** The queue was reset (page torn down): nothing may stay reserved on behalf of it. */
    fun afterReset() {
        resetEpoch++
        // The host wiped its main queue just before this: the posts that would have cleared these latches are gone.
        adopting.set(false); reconciling.set(false); fence.reset()
        discardMail(); reconcile(); adopt()
    }

    /** The host is gone. Handles that cannot be confirmed released stay on their leases for the controller. */
    fun destroy(destroyPlayer: Boolean = true) {
        closed = true
        controller?.removeListener(trustChanged)
        discardMail(); reconcile()
        if (destroyPlayer) player.destroy()
        reconcile()
    }

    companion object { const val UNAVAILABLE = "withdrawal_authority_unavailable" }
}
