package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class MicrophoneResultSpeechTest {
    private class Rig {
        var now = 10000L
        val played = mutableListOf<String>()
        val halted = mutableListOf<String>()
        val arbiter = SpeechArbiter({ now }, object : SpeechArbiter.Output {
            override fun play(u: Utterance) { played += u.id }
            override fun halt(u: Utterance, reason: String) { halted += u.id }
            override fun decision(d: SpeechDecision) {}
        })
        fun emit(id: String, speaking: Boolean, ready: Boolean = true) = MicrophoneResultSpeech.offer(speaking, ready, arbiter) {
            arbiter.offer(Utterance(id, SpeechKind.CUE, listOf(SpeechPart.Say(id)), maxWaitMs = 0, deferrable = false))
        }
    }

    @Test fun bothResultsAndAllOwnersUseTheSameImmediateGate() {
        for ((code, owner) in listOf(4 to "diagnostics", 3 to "native", 2 to "web", 5 to "focus")) {
            for (granted in listOf(false, true)) for (speaking in listOf(false, true)) {
                val rig = Rig()
                val consent = MicrophoneConsent()
                assertEquals(MicrophoneConsent.Step.REQUEST, consent.request(code, owner, false, false))
                assertNotNull(consent.resolve(code, granted))
                assertEquals(!granted, consent.denied)
                assertEquals(!speaking, rig.emit("$owner:$granted", speaking))
                assertEquals(if (speaking) 0 else 1, rig.played.size)
                assertNull(consent.resolve(code, granted))
                rig.now += 60000
                rig.arbiter.tick()
                assertEquals(if (speaking) 0 else 1, rig.played.size)
                assertTrue(rig.arbiter.queued.isEmpty())
                assertTrue(rig.halted.isEmpty())
            }
        }
    }

    @Test fun busySpeechAndMicNeverInterruptOrDeferResult() {
        for (granted in listOf(false, true)) {
            val r = Rig()
            r.arbiter.offer(Utterance("existing", SpeechKind.CUE, listOf(SpeechPart.Say("other"))))
            assertFalse(r.emit("result:$granted", false))
            assertTrue(r.halted.isEmpty())
            assertTrue(r.arbiter.queued.isEmpty())
            r.arbiter.finished("existing")
            r.now += 60000; r.arbiter.tick()
            assertEquals(listOf("existing"), r.played)

            val unready = Rig()
            assertFalse(unready.emit("result:$granted", false, ready = false))
            unready.now += 60000; unready.arbiter.tick()
            assertTrue(unready.played.isEmpty())

            val mic = Rig()
            mic.arbiter.recordingStarted()
            assertFalse(mic.emit("result:$granted", false))
            mic.arbiter.recordingEnded()
            mic.now += 60000; mic.arbiter.tick()
            assertTrue(mic.played.isEmpty())
        }
    }
}
