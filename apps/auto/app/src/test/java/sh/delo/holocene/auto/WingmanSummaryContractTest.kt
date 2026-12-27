package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test
import java.io.BufferedReader
import java.io.File
import java.io.PrintWriter
import java.util.Base64
import java.util.concurrent.CountDownLatch

/**
 * Real web controller -> exact Android bridge signature -> real native admission/queue/player -> async web callback.
 * Only the audio backend is fake; a producer fixture issues the admitted generation. No device or speaker is used.
 */
internal class WingmanSummaryContractTest : NativeFixture() {
    private class Page(private val stopNative: () -> Unit = {}, completionMs: Int = 90000) : AutoCloseable {
        val arity: Int
        private val process: Process
        private val input: PrintWriter
        private val output: BufferedReader
        val seen = mutableListOf<Map<*, *>>()
        var stops = 0
            private set
        init {
            val bridge = Class.forName("sh.delo.holocene.auto.AgentPadHost\$NativeBridge")
            val method = bridge.declaredMethods.single { it.name == "playReply" }
            arity = method.parameterCount
            assertEquals(listOf(String::class.java, String::class.java, String::class.java, String::class.java), method.parameterTypes.toList())
            val driver = File("../../agent-pad/tests/wingman-summary-native-probe.mjs").canonicalFile
            require(driver.isFile)
            process = ProcessBuilder("node", driver.path, arity.toString(), completionMs.toString()).redirectError(ProcessBuilder.Redirect.INHERIT).start()
            input = PrintWriter(process.outputStream, true)
            output = process.inputStream.bufferedReader()
            receive("ready")
        }
        fun send(json: String) = input.println(json)
        fun receive(kind: String): Map<*, *> {
            while (true) {
                // The enclosing test has a timeout; an exited child is an immediate failure, not a silent green.
                val value = StrictJson.parse(output.readLine() ?: error("web driver exited: ${process.waitFor()}")) as Map<*, *>
                seen.add(value)
                if (value["kind"] == "stop") { stops++; stopNative() }
                if (value["kind"] == kind) return value
            }
        }
        fun run(bytes: ByteArray, meta: String?, expectOffer: Boolean = meta != null): List<*>? {
            val from = seen.size
            val generation = meta?.let { ""","generation":$it""" } ?: ""
            send("""{"kind":"run","key":"green-in-between","answer":{"status":200,"data":{"ok":true,"text":"The complete project summary.","audio_b64":"${Base64.getEncoder().encodeToString(bytes)}","ext":"ogg"$generation}}}""")
            if (!expectOffer) {
                receive("settled")
                assertFalse("no native offer expected", seen.drop(from).any { it["kind"] == "call" })
                return null
            }
            val call = receive("call")["args"] as List<*>
            receive("settled")
            assertEquals(arity, call.size)
            assertFalse(seen.drop(from).any { it["text"] == "Reading summary." || it["text"] == "Summary read." })
            return call
        }
        fun remount() { send("""{"kind":"remount"}"""); receive("settled") }
        fun waitFor(ms: Int) { send("""{"kind":"wait","ms":$ms}"""); receive("settled") }
        fun phase(id: String, phase: String, detail: String = "") {
            // All fields here are synthetic fixture identifiers, not arbitrary external prose.
            send("""{"kind":"phase","id":"$id","phase":"$phase","detail":"$detail"}""")
            receive("settled")
        }
        override fun close() {
            try { send("""{"kind":"close"}""") } finally {
                input.close()
                if (!process.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) process.destroyForcibly()
                output.close()
            }
        }
    }

    private fun wire(g: AudioGeneration) =
        """{"generation_id":"${g.generationId}","key":"${g.key}","sha256":"${g.sha256}","size":${g.size},"route_id":"${g.routeId}","enrollment_id":"${g.enrollmentId}","revision":${g.revision}}"""

    @Test(timeout = 30000) fun currentWingmanRenderWithoutPublicationNeverCallsNative() {
        Page().use { page ->
            assertNull(page.run("OggS".toByteArray(), null))
            assertTrue(page.seen.any { it["kind"] == "text" && it["text"] == "The complete project summary." })
            assertTrue(page.seen.any { it["text"].toString().contains("Audio admission is unavailable.") })
            assertFalse(page.seen.any { it["kind"] == "call" })
        }
    }

    @Test(timeout = 30000) fun admittedOwnerGenerationRoundTripsThroughActualNativePath() {
        val producer = producer(); val bridge = bridge(producer)
        val bytes = Fx.audio("summary")
        val key = "replies/test-summary.ogg"
        val id = producer.publish("replies", key, bytes)
        val generation = Fx.generation(id, key, bytes)
        val controller = Fx.controller(bridge.source(), AutoWithdrawalFileStore(journalFile()))
        controller.bootstrap()
        val backend = FakeBackend().also { it.deferPrepared = true }
        val host = Host(controller, backend, Main())
        Page().use { page ->
            val call = page.run(bytes, wire(generation))!!
            val parsed = WithdrawalAdmission.metadata(call[3] as String)
            assertEquals(generation, parsed)
            host.reply(call[0] as String, Base64.getDecoder().decode(call[1] as String), parsed)
            assertTrue(host.denied.isEmpty())
            assertEquals(1, backend.clips.size)
            assertEquals(0, backend.clips.single().started.get())
            backend.clips.single().reportPrepared(); host.main.pump()
            assertEquals(1, backend.clips.single().started.get())
            assertTrue(host.phases.any { it.startsWith("$key:started:") })
            page.phase(key, "started")
            assertTrue(page.seen.any { it["text"] == "Reading summary." })
            backend.clips.single().complete(); host.main.pump()
            assertTrue(host.phases.any { it.startsWith("$key:ended:") })
            page.phase(key, "ended")
            assertTrue(page.seen.any { it["text"] == "Summary read." })
            host.shutdown()
        }
    }

    @Test(timeout = 30000) fun wellShapedButUnpublishedGenerationIsReallyDeniedAndReportedAsAudioFailure() {
        val producer = producer(); val bridge = bridge(producer)
        val controller = Fx.controller(bridge.source(), AutoWithdrawalFileStore(journalFile()))
        controller.bootstrap()
        val host = Host(controller, FakeBackend(), Main())
        val bytes = Fx.audio("summary")
        val generation = Fx.generation("unpublished", "replies/test-summary.ogg", bytes)
        Page().use { page ->
            val call = page.run(bytes, wire(generation))!!
            host.reply(call[0] as String, Base64.getDecoder().decode(call[1] as String), WithdrawalAdmission.metadata(call[3] as String))
            assertEquals(listOf(NativeAudioPath.UNAVAILABLE), host.denied.toList())
            assertTrue(host.backend.clips.isEmpty())
            page.phase(call[0] as String, "error", host.denied.single())
            assertTrue(page.seen.any { it["text"].toString().contains("Audio admission was denied.") })
            assertFalse(page.seen.any { it["text"].toString().startsWith("Summary unavailable") })
            host.shutdown()
        }
    }

    @Test(timeout = 30000) fun remountStopsPendingReservationAndRefusesSameKeyNewOwnerGeneration() {
        val producer = producer(); val bridge = bridge(producer)
        val source = GatedSource(bridge.source())
        val io = pool("summary-reservation")
        val controller = Fx.controller(source, AutoWithdrawalFileStore(journalFile()), io = io)
        val key = "replies/remount-summary.ogg"
        val bytes = Fx.audio("old-summary")
        val g1 = producer.publish("replies", key, bytes)
        controller.bootstrap(); drain(io)
        val host = Host(controller, FakeBackend(), Main())
        fun settle() { drain(io); host.main.pump(); drain(io); host.main.pump() }
        val gate = CountDownLatch(1)
        Page(stopNative = { host.stopReply(key) }).use { page ->
            val old = page.run(bytes, wire(Fx.generation(g1, key, bytes)))!!
            val entered = source.snapshotsEntered.get()
            source.snapshotGate = gate
            try {
                host.reply(old[0] as String, Base64.getDecoder().decode(old[1] as String), WithdrawalAdmission.metadata(old[3] as String))
                awaitTrue("native reservation is actually blocked") { source.snapshotsEntered.get() > entered }
                // An out-of-order end cannot clear the page's ownership of this pending admission.
                page.phase(key, "ended")
                assertFalse(page.seen.any { it["text"] == "Summary read." })
                page.remount() // close requests stopReply, forwarded into the real path before the gate opens
                assertEquals(1, page.stops)
            } finally { gate.countDown() }
            settle()
            assertTrue(host.backend.clips.isEmpty())
            assertNull(host.arbiter.current)
            assertTrue(controller.outstandingTokens()!!.isEmpty())

            // Obtain an actual second generation from the SAME producer, not made-up metadata.
            producer.withdraw("replies", key, g1)
            controller.maintain(); settle()
            val newer = Fx.audio("new-summary")
            val g2 = producer.publish("replies", key, newer)
            assertNotEquals(g1, g2)
            assertNull(page.run(newer, wire(Fx.generation(g2, key, newer)), expectOffer = false))
            page.phase(key, "ended"); page.phase(key, "started")
            assertEquals(1, page.seen.count { it["kind"] == "call" })
            assertFalse(page.seen.any { it["text"] == "Summary read." })
            assertTrue(host.backend.clips.isEmpty())

            // A new key is not wedged by the conservative same-key fence.
            val otherKey = "replies/different-summary.ogg"
            val g3 = producer.publish("replies", otherKey, newer)
            val next = page.run(newer, wire(Fx.generation(g3, otherKey, newer)))!!
            host.reply(next[0] as String, Base64.getDecoder().decode(next[1] as String), WithdrawalAdmission.metadata(next[3] as String))
            settle()
            assertEquals(1, host.backend.clips.single().started.get())
            page.phase(key, "ended") // old key still cannot finish the new delivery
            assertFalse(page.seen.any { it["text"] == "Summary read." })
            assertTrue(host.phases.any { it.startsWith("$otherKey:started:") })
            page.phase(otherKey, "started")
            host.backend.clips.single().complete(); host.main.pump()
            assertTrue(host.phases.any { it.startsWith("$otherKey:ended:") })
            page.phase(otherKey, "ended")
            assertEquals(1, page.seen.count { it["text"] == "Summary read." })
            host.shutdown(); settle()
        }
    }

    @Test(timeout = 30000) fun lostCompletionStopsTheRealPlayerAndReleasesBusy() {
        val producer = producer(); val bridge = bridge(producer)
        val bytes = Fx.audio("lost-completion")
        val key = "replies/lost-completion.ogg"
        val gen = producer.publish("replies", key, bytes)
        val controller = Fx.controller(bridge.source(), AutoWithdrawalFileStore(journalFile()))
        controller.bootstrap()
        val host = Host(controller, FakeBackend(), Main())
        Page(stopNative = { host.stopReply(key) }, completionMs = 20).use { page ->
            val call = page.run(bytes, wire(Fx.generation(gen, key, bytes)))!!
            host.reply(call[0] as String, Base64.getDecoder().decode(call[1] as String), WithdrawalAdmission.metadata(call[3] as String))
            val clip = host.backend.clips.single()
            assertEquals(1, clip.started.get())
            assertTrue(host.phases.any { it.startsWith("$key:started:") })
            page.phase(key, "started")
            page.waitFor(60) // deliberately omit the real backend's completion callback
            assertTrue(page.seen.any { it["text"].toString().contains("Audio did not finish.") })
            assertEquals(1, page.stops)
            assertNull(host.arbiter.current)
            assertEquals(1, clip.releases.get())
            assertTrue(controller.outstandingTokens()!!.isEmpty())
            assertEquals("", page.seen.last { it["kind"] == "busy" }["key"])
            page.phase(key, "ended")
            assertFalse(page.seen.any { it["text"] == "Summary read." })
            host.shutdown()
        }
    }
}
