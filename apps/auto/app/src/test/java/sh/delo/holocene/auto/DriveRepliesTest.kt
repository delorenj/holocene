package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class DriveRepliesTest {
    private val now = 1_800_000_000_000L
    private val memo = "01234567-89ab-cdef-8123-456789abcdef"
    private val disk = object : DriveReplies.Store {
        var value: String? = null
        var broken = false
        override fun read() = value
        override fun write(value: String): Boolean { if (broken) return false; this.value = value; return true }
    }
    private val replies = DriveReplies(disk)
    private fun restarted() = DriveReplies(disk)
    private fun key(n: Int = 1, agent: String = "agent") = "replies/2027/01/15/08000${n}Z-$agent-$memo.ogg"
    private fun offer(n: Int = 1, agent: String = "agent", at: Long = now, clock: Long = now, on: DriveReplies = replies) =
        on.offer(memo, key(n, agent), agent, "Agent", "holocene-auto", at, clock)
    private fun sent(at: Long = now) = DriveReplies.Sent(memo, "inbox/agent/a.txt", "agent", "Agent \"A\"", at)

    @Test fun oneCardPerReplyEvenAfterARestart() {
        assertNotNull(offer())
        assertNull(offer())
        assertNull(offer(on = restarted()))
    }

    @Test fun refusesWhatCannotBeAnsweredTruthfully() {
        assertNull(offer(at = now - DriveReplies.OFFER_LIFETIME_MS))
        assertNull(offer(at = now + DriveReplies.CLOCK_SKEW_MS + 1))
        assertNull(replies.offer("memo", key(), "agent", "Agent", "holocene-auto", now, now))
        assertNull(replies.offer(memo, "inbox/agent/a.ogg", "agent", "Agent", "holocene-auto", now, now))
        assertNull(replies.offer(memo, key(), "agent", " \n", "holocene-auto", now, now))
        assertNull(replies.offer(memo, key(), "agent", "Agent", "a device", now, now))
        disk.broken = true
        assertNull(offer())
        disk.broken = false
        assertNotNull("an offer that was never stored can still be made", offer())
    }

    @Test fun theNewestReplyOwnsTheCardAndTheOlderOneStillTakesItsOwnAnswer() {
        val old = offer(1, at = now - 2000)!!
        val new = offer(2, at = now - 1000)!!
        assertNull("a late, older reply never replaces a newer card", offer(3, at = now - 5000))
        assertNotNull(offer(1, agent = "other"))
        assertEquals(new.requestId, replies.card("agent", now)!!.requestId)
        assertEquals(DriveReplies.Answer.STORED, replies.answer(old.requestId, "yes", now))
        assertTrue(replies.unsent().single().body.contains(key(1)))
        assertEquals(new.requestId, replies.card("agent", now)!!.requestId)
    }

    @Test fun oneAnswerWithTheSameBytesAcrossARestart() {
        val id = offer()!!.requestId
        assertEquals(DriveReplies.Answer.STORED, replies.answer(id, " Option \"two\",\nplease ", now))
        val body = replies.unsent().single().body
        assertEquals("{\"v\":1,\"request_id\":\"$id\",\"memo_id\":\"$memo\",\"reply_key\":\"${key()}\",\"device\":\"holocene-auto\"," +
            "\"text\":\"Option \\\"two\\\", please\",\"spoken_at\":$now}", body)
        val next = restarted()
        assertEquals(DriveReplies.Answer.REPEATED, next.answer(id, "something else", now + 5))
        assertEquals(body, next.unsent().single().body)
        assertTrue(next.accepted(id, sent()))
        assertFalse(next.accepted(id, sent()))
        assertFalse(next.failed(id))
        assertEquals(DriveReplies.Answer.REPEATED, restarted().answer(id, "yes", now + 9))
        assertTrue(restarted().unsent().isEmpty())
        assertFalse("the words do not stay on the device", disk.value!!.contains("Option"))
    }

    @Test fun aConfirmedAnswerIsNeverLostToAWithdrawalOrAGrant() {
        val first = offer(1)!!.requestId
        assertEquals("agent", replies.close(key(1)))
        assertNull(replies.close(key(1)))
        assertEquals(DriveReplies.Answer.STORED, replies.answer(first, "yes", now))
        val second = offer(2)!!.requestId
        assertEquals(setOf("agent"), replies.closeAll())
        assertNull(replies.card("agent", now))
        assertEquals(DriveReplies.Answer.STORED, replies.answer(second, "yes", now))
        // An answer on its way outlives the offer's own two hours.
        offer(3, at = now + DriveReplies.OFFER_LIFETIME_MS, clock = now + DriveReplies.OFFER_LIFETIME_MS)
        assertEquals(2, replies.unsent().size)
    }

    @Test fun refusesEmptyLateOverlongAndUnstorableAnswers() {
        val id = offer()!!.requestId
        assertEquals(DriveReplies.Answer.REFUSED, replies.answer(id, " \n\t", now))
        assertEquals(DriveReplies.Answer.REFUSED, replies.answer(id, "a".repeat(DriveReplies.MAX_TEXT + 1), now))
        assertEquals(DriveReplies.Answer.REFUSED, replies.answer(id, "yes", now + DriveReplies.OFFER_LIFETIME_MS))
        assertEquals(DriveReplies.Answer.REFUSED, replies.answer("unknown", "yes", now))
        disk.broken = true
        assertEquals(DriveReplies.Answer.REFUSED, replies.answer(id, "yes", now))
        disk.broken = false
        assertTrue(replies.unsent().isEmpty())
        assertEquals(DriveReplies.Answer.STORED, replies.answer(id, "yes", now))
    }

    @Test fun thePageKeepsBeingToldUntilItAcknowledges() {
        val id = offer()!!.requestId
        replies.answer(id, "yes", now)
        replies.accepted(id, sent())
        val row = "[{\"memo_id\":\"$memo\",\"key\":\"inbox/agent/a.txt\",\"agent\":\"agent\",\"agent_name\":\"Agent \\\"A\\\"\",\"sent_at\":$now}]"
        assertEquals(row, restarted().pending(now))
        assertEquals("[]", restarted().pending(now + DriveReplies.SENT_LIFETIME_MS))
        replies.acknowledge(memo)
        assertEquals("[]", restarted().pending(now))
    }

    @Test fun aDamagedRecordStartsCleanInsteadOfCrashing() {
        offer()
        disk.value += "\noffer\tshort\nnoise\t%zz"
        val next = restarted()
        assertNull("what was readable still counts", offer(on = next))
        assertNotNull(offer(2, on = next))
    }

    @Test fun outcomesRetriesAndDeadline() {
        assertEquals(DriveReplies.Outcome.ACCEPTED, DriveReplies.outcome(202))
        for (s in listOf(null, 401, 429, 500, 503)) assertEquals(DriveReplies.Outcome.RETRY, DriveReplies.outcome(s))
        for (s in listOf(200, 400, 404, 409, 410, 422)) assertEquals(DriveReplies.Outcome.REFUSED, DriveReplies.outcome(s))
        val id = offer()!!.requestId
        replies.answer(id, "yes", now)
        val o = replies.unsent().single()
        assertFalse(DriveReplies.overdue(o, now + DriveReplies.SEND_LIFETIME_MS - 1))
        assertTrue(DriveReplies.overdue(o, now + DriveReplies.SEND_LIFETIME_MS))
        assertEquals(10_000L, DriveReplies.retryDelay(o, now))
        assertEquals(60_000L, DriveReplies.retryDelay(o, now + 120_000))
        assertEquals(120_000L, DriveReplies.retryDelay(o, now + 600_000))
    }

    @Test fun textIsEscapedForTheWire() {
        assertEquals("\"a\\\\b \\ud83d\\ude00 \\u0085 é\"", DriveReplies.quote("a\\b \uD83D\uDE00 \u0085 é"))
    }

    @Test fun theCardSaysOnlyThatTheAgentReplied() {
        assertEquals("Replied at 3:42 PM. Listen in Holocene Auto.", DriveReplies.notice("3:42 PM"))
        assertEquals("Your answer to Agent was not sent.", DriveReplies.notSent("Agent"))
        assertEquals("Your answer was not sent.", DriveReplies.notSent(null))
    }

    @Test fun carVoiceRepliesHaveTheirOwnMenuEntry() {
        assertTrue(DrivingDiagnostics.mainMenu.any { SpokenRouting.route(it.id) == SpokenRoute.CAR_VOICE })
    }
}
