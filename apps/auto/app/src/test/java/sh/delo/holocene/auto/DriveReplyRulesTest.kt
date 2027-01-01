package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class DriveReplyRulesTest {
    private val now = 1_800_000_000_000L
    private val offer = DriveReplyRules.Offer("01234567-89ab-4def-8123-456789abcdef",
        "01234567-89ab-cdef-8123-456789abcdef", "replies/agent/example.mp3", "agent", "Agent", "pad", now, now)
    private fun allowed(nonce: String = "page", current: String = "page", trusted: Boolean = true,
        owned: Boolean = true, withdrawn: Boolean = false, mic: Boolean = false, notifications: Boolean = true,
        time: Long = now) = DriveReplyRules.mayOffer(offer, nonce, current, trusted, owned, withdrawn, mic, notifications, time)

    @Test fun offerAdmissionFailsClosed() {
        assertTrue(allowed())
        assertFalse(allowed(nonce = "old"))
        assertFalse(allowed(trusted = false))
        assertFalse(allowed(owned = false))
        assertFalse(allowed(withdrawn = true))
        assertFalse(allowed(mic = true))
        assertFalse(allowed(notifications = false))
        assertFalse(allowed(time = now + DriveReplyRules.OFFER_LIFETIME_MS))
    }

    @Test fun readDoesNotConsumeReplyAndDuplicatesAreRejected() {
        val read = DriveReplyRules.read(offer)
        assertEquals(offer, read)
        assertNull(DriveReplyRules.reply(read, "  ", now, false) { _, _, _ -> "body" })
        val sent = DriveReplyRules.reply(read, "yes", now, false) { _, _, _ -> "exact bytes" }!!
        assertNull(DriveReplyRules.reply(sent, "yes", now, false) { _, _, _ -> "new bytes" })
        assertEquals("exact bytes", DriveReplyRules.retryBody(sent.copy(), now + 1000))
        assertNull(DriveReplyRules.retryBody(sent, now + DriveReplyRules.SEND_LIFETIME_MS))
        assertNull(DriveReplyRules.retryBody(DriveReplyRules.accepted(sent), now))
        assertNull(DriveReplyRules.retryBody(DriveReplyRules.withdraw(sent), now))
    }

    @Test fun grantAndWithdrawalInvalidateAnOffer() {
        assertFalse(DriveReplyRules.live(offer, now, true))
        assertFalse(DriveReplyRules.live(DriveReplyRules.withdraw(offer), now, false))
        assertNull(DriveReplyRules.reply(offer, "yes", now, true) { _, _, _ -> "body" })
    }
}
