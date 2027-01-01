package sh.delo.holocene.auto

import java.net.URLDecoder
import java.net.URLEncoder
import java.util.UUID

/**
 * What the pad page may ask of the car's own voice reply (HOLOC-97). The page never learns more than "version 1" when
 * there is nothing to offer, so a page on an older or parked-only host behaves as before.
 */
interface DriveReplyPort {
    /** An agent's reply to a memo this pad sent is over. Repeating it for the same reply key does nothing. */
    fun offer(json: String)
    fun withdraw(replyKey: String)
    /** Accepted answers the page has not taken ownership of yet, as a JSON array. */
    fun pending(): String
    fun acknowledge(memoId: String)
    /** The page is on screen: unfinished answers are sent and [changed] runs whenever one is accepted. */
    fun watch(changed: () -> Unit)
    fun unwatch(changed: () -> Unit)

    object None : DriveReplyPort {
        override fun offer(json: String) = Unit
        override fun withdraw(replyKey: String) = Unit
        override fun pending() = "[]"
        override fun acknowledge(memoId: String) = Unit
        override fun watch(changed: () -> Unit) = Unit
        override fun unwatch(changed: () -> Unit) = Unit
    }
}

/**
 * The durable record of every reply the driver may answer through the car's assistant, and of every answer on its way.
 *
 * Exactly once: the request id is made with the offer, and the answer's bytes are stored before the first send, so a
 * repeated broadcast sends nothing new and every retry sends the same bytes under the same id. The words come back only
 * after the assistant read them out and the driver said yes, so an answer that was accepted here is always either
 * delivered or reported as not sent, never dropped in silence. Pure: [Store] is the seam the JUnit tests fake.
 *
 * Locking is by whole @Synchronized methods, never synchronized blocks with returns inside (see SessionFocusClient).
 */
class DriveReplies(private val store: Store) {
    interface Store {
        fun read(): String?
        /** Durable when it returns true: the process can be killed any moment. */
        fun write(value: String): Boolean
    }

    enum class State { OPEN, CLOSED, ANSWERED, ACCEPTED, FAILED }
    enum class Outcome { ACCEPTED, RETRY, REFUSED }
    enum class Answer { STORED, REPEATED, REFUSED }

    data class Offer(val requestId: String, val memoId: String, val replyKey: String, val agent: String, val agentName: String,
        val device: String, val repliedAt: Long, val state: State = State.OPEN, val spokenAt: Long = 0, val body: String = "")
    data class Sent(val memoId: String, val key: String, val agent: String, val agentName: String, val sentAt: Long)

    private var offers: List<Offer> = emptyList()
    private var sent: List<Sent> = emptyList()

    init { load(store.read().orEmpty()) }

    /** The offer whose card should be shown now, or null when this reply gets none (invalid, old, known, or not the newest). */
    @Synchronized fun offer(memoId: String, replyKey: String, agent: String, agentName: String, device: String, repliedAt: Long,
        now: Long): Offer? {
        val name = clean(agentName).take(60).ifBlank { return null }
        if (!MEMO.matches(memoId) || !REPLY.matches(replyKey) || !AGENT.matches(agent) || !DEVICE.matches(device)) return null
        if (repliedAt > now + CLOCK_SKEW_MS || now - repliedAt >= OFFER_LIFETIME_MS) return null
        if (offers.any { it.replyKey == replyKey }) return null
        val next = Offer(UUID.randomUUID().toString(), memoId, replyKey, agent, name, device, minOf(repliedAt, now))
        // An offer leaves only when it can neither be answered nor offered again; an answer still on its way always stays.
        val kept = offers.filter { it.state == State.ANSWERED || now - it.repliedAt < OFFER_LIFETIME_MS }
        if (!save(kept + next, sent)) return null
        return next.takeIf { card(agent, now)?.requestId == it.requestId }
    }

    /** The one reply an agent's card stands for: the newest that is still open. */
    @Synchronized fun card(agent: String, now: Long): Offer? = offers.asReversed().filter { it.agent == agent && open(it, now) }.maxByOrNull { it.repliedAt }

    /** Every reply that can still be answered, newest first. */
    @Synchronized fun openOffers(now: Long): List<Offer> = offers.filter { open(it, now) }.sortedByDescending { it.repliedAt }

    @Synchronized fun find(requestId: String): Offer? = offers.firstOrNull { it.requestId == requestId }

    /**
     * The driver confirmed these words. A card that was taken down while the assistant was still talking does not lose
     * them: the server decides whether that reply can still be answered.
     */
    @Synchronized fun answer(requestId: String, words: String, now: Long): Answer {
        val offer = find(requestId) ?: return Answer.REFUSED
        if (offer.state in setOf(State.ANSWERED, State.ACCEPTED, State.FAILED)) return Answer.REPEATED
        val text = clean(words)
        if (text.isEmpty() || text.length > MAX_TEXT || now - offer.repliedAt >= OFFER_LIFETIME_MS) return Answer.REFUSED
        val answered = offer.copy(state = State.ANSWERED, spokenAt = now, body = body(offer, text, now))
        return if (replace(answered)) Answer.STORED else Answer.REFUSED
    }

    @Synchronized fun unsent(): List<Offer> = offers.filter { it.state == State.ANSWERED }

    /** True once: when this call is the one that ended the answer, so a card or a notice is shown once. */
    @Synchronized fun accepted(requestId: String, memo: Sent): Boolean {
        val offer = find(requestId)?.takeIf { it.state == State.ANSWERED } ?: return false
        val rows = (sent.filter { it.memoId != memo.memoId && memo.sentAt - it.sentAt < SENT_LIFETIME_MS } + memo).takeLast(MAX_SENT)
        return save(offers.map { if (it.requestId == offer.requestId) offer.copy(state = State.ACCEPTED, body = "") else it }, rows)
    }

    @Synchronized fun failed(requestId: String): Boolean {
        val offer = find(requestId)?.takeIf { it.state == State.ANSWERED } ?: return false
        return replace(offer.copy(state = State.FAILED, body = ""))
    }

    /** The reply was withdrawn: its card comes down. Returns the agent whose card this was, or null. */
    @Synchronized fun close(replyKey: String): String? {
        val offer = offers.firstOrNull { it.replyKey == replyKey && it.state == State.OPEN } ?: return null
        replace(offer.copy(state = State.CLOSED))
        return offer.agent
    }

    /** The microphone is granted: recording is the way to answer again. Returns the agents whose cards come down. */
    @Synchronized fun closeAll(): Set<String> {
        val open = offers.filter { it.state == State.OPEN }
        if (open.isNotEmpty()) save(offers.map { if (it.state == State.OPEN) it.copy(state = State.CLOSED) else it }, sent)
        return open.map { it.agent }.toSet()
    }

    @Synchronized fun pending(now: Long): String = sent.filter { now - it.sentAt < SENT_LIFETIME_MS }.joinToString(",", "[", "]") {
        "{\"memo_id\":${quote(it.memoId)},\"key\":${quote(it.key)},\"agent\":${quote(it.agent)},\"agent_name\":${quote(it.agentName)},\"sent_at\":${it.sentAt}}"
    }

    @Synchronized fun acknowledge(memoId: String) { if (sent.any { it.memoId == memoId }) save(offers, sent.filter { it.memoId != memoId }) }

    private fun open(offer: Offer, now: Long) = offer.state == State.OPEN && now - offer.repliedAt < OFFER_LIFETIME_MS
    private fun replace(next: Offer) = save(offers.map { if (it.requestId == next.requestId) next else it }, sent)

    /** Memory follows the disk: a state that could not be stored never took effect. */
    private fun save(nextOffers: List<Offer>, nextSent: List<Sent>): Boolean {
        val lines = nextOffers.map { o -> row("offer", o.requestId, o.memoId, o.replyKey, o.agent, o.agentName, o.device, o.repliedAt, o.state, o.spokenAt, o.body) } +
            nextSent.map { s -> row("sent", s.memoId, s.key, s.agent, s.agentName, s.sentAt) }
        if (!store.write(lines.joinToString("\n"))) return false
        offers = nextOffers
        sent = nextSent
        return true
    }

    private fun load(text: String) {
        val rows = text.lineSequence().filter { it.isNotBlank() }.map { line -> line.split('\t').map { URLDecoder.decode(it, "UTF-8") } }
        val readOffers = ArrayList<Offer>()
        val readSent = ArrayList<Sent>()
        try {
            for (r in rows) when (r[0]) {
                "offer" -> readOffers += Offer(r[1], r[2], r[3], r[4], r[5], r[6], r[7].toLong(), State.valueOf(r[8]), r[9].toLong(), r[10])
                "sent" -> readSent += Sent(r[1], r[2], r[3], r[4], r[5].toLong())
            }
        } catch (_: RuntimeException) { /* a damaged tail: what was read before it still counts */ }
        offers = readOffers
        sent = readSent
    }

    companion object {
        const val PATH = "/api/auto-reply/memos"
        const val OFFER_LIFETIME_MS = 2 * 60 * 60 * 1000L
        const val SEND_LIFETIME_MS = 15 * 60 * 1000L
        const val SENT_LIFETIME_MS = 24 * 60 * 60 * 1000L
        const val CLOCK_SKEW_MS = 5 * 60 * 1000L
        const val MAX_TEXT = 2000
        const val MAX_SENT = 20
        private val MEMO = Regex("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
        private val REPLY = Regex("replies/[\\x21-\\x7e]{1,1000}")
        private val AGENT = Regex("[A-Za-z0-9_-]{1,128}")
        private val DEVICE = Regex("[A-Za-z0-9_-]{1,64}")

        private fun row(vararg fields: Any) = fields.joinToString("\t") { URLEncoder.encode(it.toString(), "UTF-8") }

        /** Line breaks and other control characters are spaces when spoken, and the server refuses them. */
        fun clean(text: String): String = text.map { if (it.isISOControl()) ' ' else it }.joinToString("").trim()

        fun body(offer: Offer, text: String, spokenAt: Long): String =
            "{\"v\":1,\"request_id\":${quote(offer.requestId)},\"memo_id\":${quote(offer.memoId)},\"reply_key\":${quote(offer.replyKey)}," +
                "\"device\":${quote(offer.device)},\"text\":${quote(text)},\"spoken_at\":$spokenAt}"

        fun quote(text: String): String = text.asSequence().joinToString("", "\"", "\"") { c ->
            when {
                c == '"' || c == '\\' -> "\\$c"
                c.code < 32 || c.code in 127..159 || c.isSurrogate() || c == '\u2028' || c == '\u2029' -> "\\u%04x".format(java.util.Locale.ROOT, c.code)
                else -> c.toString()
            }
        }

        /** No answer, a busy or broken server, or a credential that is being renewed is tried again; a refusal is final. */
        fun outcome(status: Int?): Outcome = when (status) {
            202 -> Outcome.ACCEPTED
            null, 401, 408, 425, 429 -> Outcome.RETRY
            in 500..599 -> Outcome.RETRY
            else -> Outcome.REFUSED
        }

        fun overdue(offer: Offer, now: Long): Boolean = now - offer.spokenAt >= SEND_LIFETIME_MS

        /** Wait a little longer after each attempt: as long again as half the answer's age, 10 s to 2 min. */
        fun retryDelay(offer: Offer, now: Long): Long = ((now - offer.spokenAt) / 2).coerceIn(10_000L, 120_000L)

        fun notice(time: String): String = "Replied at $time. Listen in Holocene Auto."
        fun notSent(agentName: String?): String = if (agentName.isNullOrBlank()) "Your answer was not sent." else "Your answer to $agentName was not sent."
        fun hint(agentName: String): String = "To answer $agentName now, press the car's voice button and say, read my messages."
    }
}
