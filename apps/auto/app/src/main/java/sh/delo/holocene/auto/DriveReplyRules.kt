package sh.delo.holocene.auto

/** Pure admission and delivery rules. Persistence and platform notification delivery are adapter responsibilities. */
object DriveReplyRules {
    const val OFFER_LIFETIME_MS = 2 * 60 * 60 * 1000L
    const val SEND_LIFETIME_MS = 15 * 60 * 1000L

    data class Offer(
        val requestId: String, val memoId: String, val replyKey: String, val agent: String,
        val agentName: String, val device: String, val repliedAt: Long, val offeredAt: Long,
        val spokenAt: Long? = null, val body: String? = null, val accepted: Boolean = false,
        val withdrawn: Boolean = false,
    )

    private val uuid = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
    private val memo = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
    private val deviceId = Regex("[A-Za-z0-9_-]{1,64}")

    fun mayOffer(offer: Offer, nonce: String, currentNonce: String, trusted: Boolean,
        owned: Boolean, withdrawn: Boolean, micGranted: Boolean, notificationsAllowed: Boolean, now: Long): Boolean =
        trusted && nonce.isNotEmpty() && nonce == currentNonce && owned && !withdrawn && !micGranted &&
            notificationsAllowed && uuid.matches(offer.requestId) && memo.matches(offer.memoId) &&
            offer.replyKey.startsWith("replies/") && offer.replyKey.length <= 1024 &&
            offer.agent.isNotBlank() && offer.agentName.isNotBlank() && deviceId.matches(offer.device) &&
            offer.repliedAt <= now && now - offer.repliedAt < OFFER_LIFETIME_MS

    fun live(offer: Offer, now: Long, micGranted: Boolean): Boolean =
        !offer.withdrawn && !offer.accepted && !micGranted && now >= offer.offeredAt &&
            now - offer.offeredAt < OFFER_LIFETIME_MS && now >= offer.repliedAt &&
            now - offer.repliedAt < OFFER_LIFETIME_MS

    /** READ is deliberately a no-op; Android Auto sends it before REPLY. */
    fun read(offer: Offer): Offer = offer

    /** The adapter serializes and durably commits the resulting body before making a network request. */
    fun reply(offer: Offer, text: String, now: Long, micGranted: Boolean,
        serialize: (Offer, String, Long) -> String): Offer? {
        if (!live(offer, now, micGranted) || offer.body != null || text.isBlank() || text.length > 2000 ||
            text.any { it.code < 32 || it.code == 127 }) return null
        return offer.copy(spokenAt = now, body = serialize(offer, text, now))
    }

    /** A persisted body is returned unchanged across retries and process recreation. */
    fun retryBody(offer: Offer, now: Long): String? {
        val spokenAt = offer.spokenAt ?: return null
        if (offer.accepted || offer.withdrawn || now < spokenAt || now - spokenAt >= SEND_LIFETIME_MS) return null
        return offer.body
    }

    fun withdraw(offer: Offer): Offer = offer.copy(withdrawn = true)
    fun accepted(offer: Offer): Offer = offer.copy(accepted = true)
}
