package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

/** Queue-side invariants used by Activity's permission-family grant recovery. */
class GrantCueQueueTest {
    private class Rig : SpeechArbiter.Output {
        var now = 1000L
        val decisions = mutableListOf<SpeechDecision>()
        val starts = mutableListOf<String>()
        val halts = mutableListOf<String>()
        val arbiter = SpeechArbiter({ now }, this)
        override fun play(u: Utterance) { starts += u.id }
        override fun halt(u: Utterance, reason: String) { halts += u.id }
        override fun decision(d: SpeechDecision) { decisions += d }
        fun grant(id: String) = Utterance(id, SpeechKind.CUE, listOf(SpeechPart.Say(DriveSpeech.MIC_GRANTED_RETRY)),
            maxWaitMs = SpeechArbiter.CUE_WAIT_MS, deferrable = false, readback = true)
    }

    @Test fun cancellingExpiredWaitingGrantDoesNotHaltLongReplyOrNewGrant() {
        val r = Rig()
        val reply = Utterance("long-reply", SpeechKind.REPLY, listOf(SpeechPart.Say("Reply")))
        r.arbiter.offer(reply)
        r.arbiter.offer(r.grant("permission-grant:1"))
        r.now += SpeechArbiter.CUE_WAIT_MS + 1
        r.arbiter.tick()
        assertSame(reply, r.arbiter.current)
        assertEquals(listOf("permission-grant:1"), r.arbiter.queued.map { it.id })
        r.arbiter.cancel("permission-grant:1", "grant_expired")
        r.arbiter.offer(r.grant("permission-grant:2"))
        // Late cancellation and completion for the prior generation cannot touch the fresh queue entry.
        r.arbiter.cancel("permission-grant:1")
        r.arbiter.finished("permission-grant:1")
        assertSame(reply, r.arbiter.current)
        assertEquals(listOf("permission-grant:2"), r.arbiter.queued.map { it.id })
        assertEquals(listOf("long-reply"), r.starts)
        assertTrue(r.halts.isEmpty())
        assertTrue(r.decisions.any { it.id == "permission-grant:1" && it.action == "drop" && it.reason == "grant_expired" })
        r.arbiter.finished(reply.id)
        assertEquals("permission-grant:2", r.arbiter.current?.id)
        assertTrue(r.halts.isEmpty())
    }

    @Test fun deadlineIsStartWaitBudgetNotActiveSpeechLimit() {
        val r = Rig()
        r.arbiter.offer(Utterance("reply", SpeechKind.REPLY, listOf(SpeechPart.Say("Reply"))))
        r.arbiter.offer(r.grant("permission-grant:1"))
        r.now += SpeechArbiter.CUE_WAIT_MS
        r.arbiter.finished("reply")
        assertEquals("permission-grant:1", r.arbiter.current?.id)
        r.now += SpeechArbiter.CUE_WAIT_MS + 1
        r.arbiter.tick()
        assertEquals("permission-grant:1", r.arbiter.current?.id)
        assertTrue(r.halts.isEmpty())
        assertFalse(r.decisions.any { it.id == "permission-grant:1" && it.action == "drop" })
    }

    @Test fun idlePumpExpiresWaitingGrantWithMonotonicDecisionTimestamp() {
        val r = Rig()
        r.arbiter.offer(Utterance("reply", SpeechKind.REPLY, listOf(SpeechPart.Say("Reply"))))
        r.arbiter.offer(r.grant("permission-grant:1"))
        r.now += SpeechArbiter.CUE_WAIT_MS + 1
        r.arbiter.finished("reply")
        assertNull(r.arbiter.current)
        val expiry = r.decisions.single { it.id == "permission-grant:1" && it.action == "drop" }
        assertEquals("expired", expiry.reason)
        assertEquals(r.now, expiry.at)
        assertEquals(listOf("reply"), r.starts)
    }
}
