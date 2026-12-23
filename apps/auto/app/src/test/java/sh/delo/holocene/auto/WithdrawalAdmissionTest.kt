package sh.delo.holocene.auto

import android.media.AudioManager
import org.junit.Assert.*
import org.junit.Test
import java.security.MessageDigest

class WithdrawalAdmissionTest {
    private val bytes = "synthetic audio".toByteArray()
    private val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
    private class Reader : WithdrawalAuthority {
        override val routeId = "car"
        override val enrollmentId = "device"
        var raw: String? = null
        override fun readSnapshot() = raw
    }
    private fun snapshot(rev: Int, gen: String = "g1", key: String = "replies/a.ogg", active: Boolean = true) =
        """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"device","revision":$rev,"active":[${if (active) """{"channel":"${key.substringBefore('/')}","key":"$key","generation":"$gen","sha256":"$digest","size":${bytes.size},"published_at":"2026-12-17T12:00:00Z"}""" else ""}],"withdrawals":[]}"""
    private fun generation(rev: Long = 1, gen: String = "g1", key: String = "replies/a.ogg") =
        AudioGeneration(gen, key, digest, bytes.size.toLong(), "car", "device", rev)
    private fun install(reader: Reader, gate: WithdrawalAdmission, raw: String): Boolean { reader.raw = raw; return gate.snapshot(raw) }

    /** Captured from HOLOC-141 SummaryProducer -> Authority.snapshot using its disposable test transport. */
    @Test fun producerSummaryWireParsesButCannotBeAdmittedWithoutSummaryDeadlineContract() {
        val reader = object : WithdrawalAuthority {
            override val routeId = "car"
            override val enrollmentId = "enroll"
            var raw: String? = null
            override fun readSnapshot() = raw
        }
        val active = """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"enroll","revision":1,"active":[{"channel":"summary","key":"summary/a.ogg","generation":"bfe7fe8a490045cdb354d04aef762f35","sha256":"37cc3d748a36a78dec27525a1b0dbc36486f134a58425b2e555a6bd034280369","size":9,"published_at":"2026-12-23T00:00:00.000Z"}],"withdrawals":[]}"""
        val withdrawn = """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"enroll","revision":2,"active":[],"withdrawals":[{"request_id":"bd3af0b75304436b8266a7620187b0ad","channel":"summary","key":"summary/a.ogg","generation":"bfe7fe8a490045cdb354d04aef762f35"}]}"""
        val g = AudioGeneration("bfe7fe8a490045cdb354d04aef762f35", "summary/a.ogg", "37cc3d748a36a78dec27525a1b0dbc36486f134a58425b2e555a6bd034280369", 9, "car", "enroll", 1)
        val gate = WithdrawalAdmission(reader)
        reader.raw = active; assertTrue(gate.snapshot(active))
        assertFalse(gate.allows(g, "ogg bytes".toByteArray(), "summary"))
        assertFalse(gate.allows(g, "ogg bytes".toByteArray(), "replies"))
        reader.raw = withdrawn; assertTrue(gate.snapshot(withdrawn))
        assertFalse(gate.allows(g, "ogg bytes".toByteArray(), "summary"))
    }

    @Test fun trustedCompleteSnapshotAndBytesAreRequired() {
        val reader = Reader(); val gate = WithdrawalAdmission(reader); val raw = snapshot(1); val g = generation()
        assertFalse(WithdrawalAdmission().snapshot(raw))
        assertFalse(gate.snapshot(raw)); assertTrue(install(reader, gate, raw)); assertTrue(gate.allows(g, bytes))
        assertFalse(gate.allows(g, bytes + 1)); assertFalse(gate.allows(g.copy(routeId = "other"), bytes))
        assertFalse(gate.allows(g.copy(sha256 = "0".repeat(64)), bytes))
        assertFalse(install(reader, gate, raw.replace("\"revision\":1", "\"revision\":1,\"revision\":1")))
        assertFalse(gate.allows(g, bytes)); assertTrue(install(reader, gate, raw)); assertTrue(gate.allows(g, bytes))
        assertFalse(install(reader, gate, snapshot(0))); assertFalse(gate.allows(g, bytes))
    }
    @Test fun generationCannotChangeOrResurrectButSameKeyNewGenerationCanPlay() {
        val r = Reader(); val a = WithdrawalAdmission(r)
        assertTrue(install(r, a, snapshot(1)))
        assertFalse(install(r, a, snapshot(2, key = "replies/b.ogg")))
        assertTrue(install(r, a, snapshot(2, active = false)))
        assertFalse(install(r, a, snapshot(3)))
        assertTrue(install(r, a, snapshot(3, "g2")))
        assertTrue(a.allows(generation(3, "g2"), bytes)); assertFalse(a.allows(generation(), bytes))
    }

    private class Backend : ReplyBackend {
        inner class Clip : ReplyBackend.Clip {
            var starts = 0; var pauses = 0; var released = false
            lateinit var prepared: (ReplyBackend.Clip) -> Unit
            lateinit var complete: (ReplyBackend.Clip) -> Unit
            override fun start() { starts++ }
            override fun pause() { pauses++ }
            override fun release(): Boolean { released = true; return true }
            override fun durationSeconds() = 1.0
        }
        val clips = mutableListOf<Clip>(); val focuses = mutableListOf<(Int) -> Unit>()
        override fun acquireFocus(onChange: (Int) -> Unit): Boolean { focuses.add(onChange); return true }
        override fun abandonFocus() {}
        override fun prepare(bytes: ByteArray, ext: String, prepared: (ReplyBackend.Clip) -> Unit,
                             completed: (ReplyBackend.Clip) -> Unit, error: (ReplyBackend.Clip, String) -> Unit): ReplyBackend.Clip =
            Clip().also { it.prepared = prepared; it.complete = completed; clips.add(it) }
    }
    @Test fun actualPlayerFencesDelayedPrepareFocusAndSameKeyAba() {
        val reader = Reader(); val gate = WithdrawalAdmission(reader); assertTrue(install(reader, gate, snapshot(1)))
        val backend = Backend(); val player = ReplyPlayer(backend)
        val old = generation(); player.play(old.key, bytes, "ogg", admit = { gate.allows(old, bytes) })
        val first = backend.clips.last(); val focus1 = backend.focuses.last()
        gate.revoke(listOf("g1")); player.stop(); first.prepared(first)
        assertEquals(0, first.starts); assertTrue(first.released)
        assertTrue(install(reader, gate, snapshot(2, "g2")))
        val fresh = generation(2, "g2"); player.play(fresh.key, bytes, "ogg", admit = { gate.allows(fresh, bytes) })
        val second = backend.clips.last(); val focus2 = backend.focuses.last()
        first.prepared(first); first.complete(first); focus1(AudioManager.AUDIOFOCUS_GAIN)
        assertEquals(0, second.starts); second.prepared(second); assertEquals(1, second.starts)
        focus2(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT); assertEquals(1, second.pauses)
        gate.revoke(listOf("g2")); focus2(AudioManager.AUDIOFOCUS_GAIN)
        assertEquals(1, second.starts); assertTrue(second.released)
    }
    @Test fun laterSnapshotPreservesUnchangedGenerationAndExplicitRevocationIsTargeted() {
        val reader = Reader(); val gate = WithdrawalAdmission(reader)
        assertTrue(install(reader, gate, snapshot(1)))
        assertTrue(install(reader, gate, snapshot(2)))
        assertTrue(gate.allows(generation(), bytes))
        gate.revoke(listOf("unrelated")); assertTrue(gate.allows(generation(), bytes))
        gate.revoke(listOf("g1")); assertFalse(gate.allows(generation(), bytes))
        assertTrue(install(reader, gate, snapshot(3))); assertFalse(gate.allows(generation(), bytes))
    }
    @Test fun preparedWhileFocusLostWaitsForGainAndRechecksAdmission() {
        val reader = Reader(); val gate = WithdrawalAdmission(reader); assertTrue(install(reader, gate, snapshot(1)))
        val backend = Backend(); val player = ReplyPlayer(backend); val g = generation()
        player.play(g.key, bytes, "ogg", admit = { gate.allows(g, bytes) })
        val clip = backend.clips.last(); val focus = backend.focuses.last()
        focus(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT); clip.prepared(clip); assertEquals(0, clip.starts)
        focus(AudioManager.AUDIOFOCUS_GAIN); assertEquals(1, clip.starts)
        focus(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT); gate.revoke(listOf("g1")); focus(AudioManager.AUDIOFOCUS_GAIN)
        assertEquals(1, clip.starts); assertTrue(clip.released)
    }
    @Test fun progressGenerationPlaysAndWithdrawalStopsIt() {
        val key = "progress/2026/12/17/7d104472-a9ea-4e5b-813d-543d88ba3994-1.ogg"
        val reader = Reader(); val admission = WithdrawalAdmission(reader)
        val backend = Backend(); val player = ReplyPlayer(backend)
        val output = object : SpeechArbiter.Output {
            override fun play(u: Utterance) { val c = u.parts.single() as SpeechPart.Clip; player.play(u.id, c.bytes, c.ext) }
            override fun halt(u: Utterance, reason: String) { player.stop() }
            override fun decision(d: SpeechDecision) {}
        }
        val queue = SpeechArbiter({ 10_000L }, output)
        val posted = mutableListOf<() -> Unit>()
        val fence = WithdrawalAudioFence(admission, queue) { posted.add(it) }
        val raw = snapshot(1, key = key); reader.raw = raw; fence.snapshot(raw)
        val g = generation(key = key)
        assertTrue(fence.permits(bytes, g, "progress")); assertFalse(fence.permits(bytes, g, "replies"))
        assertFalse(fence.permits(bytes + 1, g, "progress"))
        val clip = SpeechPart.Clip(bytes, "ogg", g)
        queue.offer(Utterance("progress", SpeechKind.PROGRESS, listOf(clip), memoId = "m", seq = 1))
        val sound = backend.clips.last(); sound.prepared(sound); assertEquals(1, sound.starts)
        // Unchanged replay is not a stop.
        fence.snapshot(raw); assertFalse(sound.released); assertNotNull(queue.current)
        val withdrawn = """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"device","revision":2,"active":[],"withdrawals":[{"request_id":"r1","channel":"progress","key":"$key","generation":"g1"}]}"""
        reader.raw = withdrawn; fence.snapshot(withdrawn)
        assertTrue(sound.released); assertNull(queue.current); assertFalse(fence.permits(bytes, g, "progress"))
        sound.prepared(sound); assertEquals(1, sound.starts)
    }
    @Test fun unavailableOnSubsequentAdmissionQuiescesActiveAndQueued() {
        val reader = Reader(); val admission = WithdrawalAdmission(reader)
        val raw = snapshot(1); reader.raw = raw
        val backend = Backend(); val player = ReplyPlayer(backend); val tasks = mutableListOf<() -> Unit>()
        val out = object : SpeechArbiter.Output {
            override fun play(u: Utterance) { val c = u.parts.single() as SpeechPart.Clip; player.play(u.id, c.bytes, c.ext) }
            override fun halt(u: Utterance, reason: String) { player.stop() }
            override fun decision(d: SpeechDecision) {}
        }
        val queue = SpeechArbiter({ 10_000L }, out)
        val fence = WithdrawalAudioFence(admission, queue) { tasks.add(it) }
        fence.snapshot(raw)
        val clip = SpeechPart.Clip(bytes, "ogg", generation())
        queue.offer(Utterance("reply", SpeechKind.REPLY, listOf(clip)))
        val sound = backend.clips.last(); sound.prepared(sound)
        queue.offer(Utterance("waiting", SpeechKind.PROGRESS, listOf(clip), memoId = "m", seq = 1))
        reader.raw = null
        assertFalse(fence.permits(bytes, generation(), "replies"))
        assertFalse(sound.released) // deferred until the caller/player callback unwinds
        tasks.toList().also { tasks.clear() }.forEach { it() }
        assertTrue(sound.released); assertNull(queue.current); assertTrue(queue.queued.isEmpty())
        sound.prepared(sound); assertEquals(1, sound.starts)
        // Repeated invalidation is harmless; the web bridge is allowed to signal loss too.
        fence.invalidate(); assertFalse(fence.permits(bytes, generation(), "replies"))
    }
    @Test fun defaultConstructionDeniesEvenACompletePageSnapshot() {
        val admission = WithdrawalAdmission()
        val backend = Backend(); val player = ReplyPlayer(backend)
        val queue = SpeechArbiter({ 10_000L }, object : SpeechArbiter.Output {
            override fun play(u: Utterance) {}
            override fun halt(u: Utterance, reason: String) { player.stop() }
            override fun decision(d: SpeechDecision) {}
        })
        val tasks = mutableListOf<() -> Unit>()
        val fence = WithdrawalAudioFence(admission, queue) { tasks.add(it) }
        fence.snapshot(snapshot(1)); assertFalse(fence.permits(bytes, generation(), "replies"))
        assertTrue(backend.clips.isEmpty())
    }
    @Test fun explicitInvalidationClearsPlayingAndBufferedButNotLocalCue() {
        val reader = Reader(); val admission = WithdrawalAdmission(reader); val raw = snapshot(1); reader.raw = raw
        val backend = Backend(); val player = ReplyPlayer(backend)
        val queue = SpeechArbiter({ 10_000L }, object : SpeechArbiter.Output {
            override fun play(u: Utterance) { val c = u.parts.single() as SpeechPart.Clip; player.play(u.id, c.bytes, c.ext) }
            override fun playChunk(u: Utterance, index: Int, clip: SpeechPart.Clip) { player.play(u.id, clip.bytes, clip.ext) }
            override fun halt(u: Utterance, reason: String) { player.stop() }
            override fun decision(d: SpeechDecision) {}
        })
        val tasks = mutableListOf<() -> Unit>()
        val fence = WithdrawalAudioFence(admission, queue) { tasks.add(it) }; fence.snapshot(raw)
        val clip = SpeechPart.Clip(bytes, "ogg", generation())
        queue.offerChunk("stream", null, 1, 2, clip)
        val sound = backend.clips.last(); sound.prepared(sound)
        queue.offer(Utterance("progress", SpeechKind.PROGRESS, listOf(clip), memoId = "m", seq = 1))
        queue.offer(Utterance("local", SpeechKind.CUE, listOf(SpeechPart.Say("cue"))))
        fence.invalidate()
        assertTrue(sound.released); assertTrue(queue.queued.any { it.id == "local" })
        assertTrue(queue.queued.none { it.id == "progress" }); assertNull(queue.current)
        assertFalse(fence.permits(bytes, generation(), "replies"))
    }
    @Test fun compiledJavascriptBridgeExposesWithdrawalContract() {
        val bridge = Class.forName("sh.delo.holocene.auto.AgentPadHost\$NativeBridge")
        fun method(name: String, vararg args: Class<*>) {
            val m = bridge.getDeclaredMethod(name, *args)
            assertTrue(m.isAnnotationPresent(android.webkit.JavascriptInterface::class.java))
        }
        val s = String::class.java; val n = Int::class.javaPrimitiveType!!
        method("playReply", s, s, s, s)
        method("playReplyChunk", s, n, n, s, s, s)
        method("speechProgress", s, n, s, s, s)
        method("setWithdrawalSnapshot", s)
        method("revokeGenerations", s)
        method("invalidateWithdrawalAuthority")
    }
    @Test fun queuedAndStreamAudioInvalidationUsesRealArbiter() {
        val reader = Reader(); val gate = WithdrawalAdmission(reader); assertTrue(install(reader, gate, snapshot(1)))
        val backend = Backend(); val player = ReplyPlayer(backend); var halted = 0
        lateinit var arbiter: SpeechArbiter
        val output = object : SpeechArbiter.Output {
            override fun play(u: Utterance) { val c = u.parts.single() as SpeechPart.Clip; player.play(u.id, c.bytes, c.ext, admit = { gate.allows(c.generation, c.bytes) }) }
            override fun playChunk(u: Utterance, index: Int, clip: SpeechPart.Clip) { player.play(u.id, clip.bytes, clip.ext, admit = { gate.allows(clip.generation, clip.bytes) }) }
            override fun halt(u: Utterance, reason: String) { halted++; player.stop() }
            override fun decision(d: SpeechDecision) {}
        }
        arbiter = SpeechArbiter({ 10000L }, output)
        val clip = SpeechPart.Clip(bytes, "ogg", generation())
        arbiter.offerChunk("stream", null, 1, 2, clip)
        val playing = backend.clips.last(); playing.prepared(playing); assertEquals(1, playing.starts)
        arbiter.offer(Utterance("progress", SpeechKind.PROGRESS, listOf(clip), memoId = "other", seq = 1))
        gate.revoke(listOf("g1")); arbiter.invalidateAudio { !gate.allows(it.generation, it.bytes) }
        assertNull(arbiter.current); assertTrue(arbiter.queued.isEmpty()); assertEquals(1, halted)
        playing.prepared(playing); assertEquals(1, playing.starts)
    }
}
