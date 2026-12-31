package sh.delo.holocene.auto

import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.PrintWriter
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Actual web controller and governed Summary owner over the real V2 producer and native audio path. */
internal class WingmanSummaryContractTest : NativeFixture() {
    private class Page(private val stopNative: (String, String) -> Unit = { _, _ -> }, completionMs: Int = 90000,
                       arityDelta: Int = 0) : AutoCloseable {
        val arity: Int
        private val process: Process
        private val input: PrintWriter
        private val output: java.io.BufferedReader
        val seen = mutableListOf<Map<*, *>>()
        init {
            val bridge = Class.forName("sh.delo.holocene.auto.AgentPadHost\$NativeBridge")
            val offer = bridge.declaredMethods.single { it.name == "offerGovernedSummary" }
            arity = offer.parameterCount
            assertEquals(List(5) { String::class.java }, offer.parameterTypes.toList())
            assertEquals(List(2) { String::class.java }, bridge.declaredMethods.single { it.name == "cancelGovernedSummary" }.parameterTypes.toList())
            val driver = File("../../agent-pad/tests/wingman-summary-native-probe.mjs").canonicalFile
            require(driver.isFile)
            process = ProcessBuilder("node", driver.path, arity.toString(), completionMs.toString(), (arity + arityDelta).toString()).redirectError(ProcessBuilder.Redirect.INHERIT).start()
            input = PrintWriter(process.outputStream, true)
            output = process.inputStream.bufferedReader()
            receive("ready")
        }
        private fun send(json: String) = input.println(json)
        private fun receive(kind: String): Map<*, *> {
            while (true) {
                val value = StrictJson.parse(output.readLine() ?: error("web driver exited: ${process.waitFor()}")) as Map<*, *>
                seen.add(value)
                if (value["kind"] == "stop") {
                    val args = value["args"] as List<*>
                    stopNative(args[0] as String, args[1] as String)
                }
                if (value["kind"] == kind) return value
            }
        }
        fun run(bytes: ByteArray, generation: AudioGeneration?, expectOffer: Boolean = generation != null,
                audioJson: String? = "\"${Base64.getEncoder().encodeToString(bytes)}\""): List<*>? {
            val from = seen.size
            val meta = generation?.let { ",\"generation\":${wire(it)}" } ?: ""
            val audio = audioJson?.let { ",\"audio_b64\":$it" } ?: ""
            send("""{"kind":"run","key":"green-in-between","answer":{"status":200,"data":{"ok":true,"text":"The complete project summary.","ext":"ogg"$audio$meta}}}""")
            receive("settled")
            val calls = seen.drop(from).filter { it["kind"] == "call" }
            assertEquals(if (expectOffer) 1 else 0, calls.size)
            val call = calls.singleOrNull()?.get("args") as List<*>?
            if (call == null) assertFalse(seen.drop(from).any { it["kind"] == "call" })
            else { assertEquals(arity, call.size); assertEquals("test-page", call[4]); assertFalse(seen.drop(from).any { it["text"] == "Reading summary." }) }
            return call
        }
        fun phase(request: String, handle: String, phase: String) {
            send("""{"kind":"phase","request":"$request","handle":"$handle","phase":"$phase"}"""); receive("settled")
        }
        fun remount() { send("""{"kind":"remount"}"""); receive("settled") }
        fun cancel() { send("""{"kind":"cancel"}"""); receive("settled") }
        fun waitFor(ms: Int) { send("""{"kind":"wait","ms":$ms}"""); receive("settled") }
        override fun close() {
            try { send("""{"kind":"close"}""") } finally {
                input.close(); if (!process.waitFor(3, TimeUnit.SECONDS)) process.destroyForcibly(); output.close()
            }
        }
        companion object {
            fun wire(g: AudioGeneration) = """{"generation_id":"${g.generationId}","key":"${g.key}","sha256":"${g.sha256}","size":${g.size},"route_id":"${g.routeId}","enrollment_id":"${g.enrollmentId}","revision":${g.revision}}"""
        }
    }

    private class Producer : AutoCloseable {
        private val root = File("../../..").canonicalFile
        private val process = ProcessBuilder("bwrap", "--unshare-user", "--unshare-net", "--die-with-parent", "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64", "--ro-bind", root.path, "/source", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/scratch", "--clearenv", "--setenv", "HOME", "/scratch", "--setenv", "TMPDIR", "/scratch", "/usr/bin/python3", "-B", "/source/apps/auto/tests/native_summary_v2_fixture.py", "--serve", Fx.TOKEN).redirectError(ProcessBuilder.Redirect.INHERIT).start()
        private val input = process.outputStream.bufferedWriter()
        private val output = process.inputStream.bufferedReader()
        @Synchronized fun call(s: String): Map<*, *> { input.write(s); input.newLine(); input.flush(); return StrictJson.parse(output.readLine() ?: error("producer exited")) as Map<*, *> }
        fun publish(key: String, bytes: ByteArray): AudioGeneration = Fx.generation(call("""{"op":"publish","key":"$key","audio":"${Base64.getEncoder().encodeToString(bytes)}","deadline":200}""")["generation"] as String, key, bytes)
        fun withdraw(g: AudioGeneration) { assertNotNull(call("""{"op":"withdraw","key":"${g.key}","generation":"${g.generationId}"}""")["request_id"]) }
        override fun close() { try { call("""{"op":"quit"}""") } finally { process.destroyForcibly() } }
    }
    private class Bridge(private val producer: Producer) : AutoCloseable {
        val server = MockWebServer()
        @Volatile var gate: CountDownLatch? = null
        @Volatile var waiting = false
        val clock = object : WithdrawalClock { override fun wallMillis() = 100000L; override fun elapsedMillis() = 1000L }
        init {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(r: RecordedRequest): MockResponse {
                    gate?.let { waiting = true; check(it.await(8, TimeUnit.SECONDS)); waiting = false }
                    val result = producer.call("""{"op":"http","method":"${r.method}","auth":"${r.getHeader("Authorization") ?: ""}","body":"${Base64.getEncoder().encodeToString(r.body.readByteArray())}","version":"earshot-withdrawal.v2"}""")
                    return MockResponse().setResponseCode((result["code"] as String).toInt()).setBody(String(Base64.getDecoder().decode(result["body"] as String)))
                }
            }
            server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
        }
        fun source(): AutoWithdrawalSource = HttpAutoWithdrawalSource(NativeWithdrawalTransport.fixture(server.url("/v1/withdrawal").toString().replace("localhost", "127.0.0.1"), "car", "device", CredentialResolver { DeviceCredential.orNull("holocene-auto", Fx.TOKEN) }), "installation", "earshot-withdrawal.v2", clock)
        override fun close() = server.shutdown()
    }
    private inner class Rig(async: Boolean = false) {
        val producer = own(Producer())
        val bridge = own(Bridge(producer))
        val io = if (async) pool("summary-contract") else null
        val controller = Fx.controller(bridge.source(), AutoWithdrawalFileStore(journalFile()), io = io ?: Fx.inline)
        val host = Host(controller, FakeBackend(), Main(), wallClock = { bridge.clock.wallMillis() })
        val events = mutableListOf<Triple<String, String, String>>()
        val owner = GovernedReplyAttempts({ true },
            { id, bytes, ext, generation, allowed, denied -> host.path.summary(id, bytes, ext, generation, allowed, denied) },
            { id -> host.path.noteStop(id); host.arbiter.cancel(id) },
            { _, request, handle, phase -> events.add(Triple(request, handle, phase)) })
        init { host.observeDecision = { owner.decision(it) }; host.observePhase = { id, phase -> owner.phase(id, phase) }; controller.bootstrap(); settle() }
        fun settle() { repeat(3) { io?.let { drain(it) }; host.main.pump() } }
        fun offer(call: List<*>): String {
            assertEquals("ogg", call[2]); val generation = WithdrawalAdmission.metadata(call[3] as String)
            return owner.offer(call[4] as String, call[0] as String, Base64.getDecoder().decode(call[1] as String), call[2] as String, generation)!!
        }
        fun deliver(page: Page, from: Int = 0) { events.drop(from).forEach { (request, handle, phase) -> page.phase(request, handle, phase) } }
    }

    @Test(timeout = 30000) fun renderWithoutPublicationNeverCallsNative() {
        Page().use { p -> assertNull(p.run("OggS".toByteArray(), null)); assertTrue(p.seen.any { it["text"].toString().contains("Audio admission is unavailable.") }) }
    }
    private fun assertTextOnly(p: Page) {
        assertEquals(listOf("The complete project summary."), p.seen.filter { it["kind"] == "text" }.map { it["text"] })
        assertFalse(p.seen.any { it["kind"] == "call" || it["kind"] == "local-tts" })
        assertFalse(p.seen.any { it["text"] == "Reading summary." || it["text"] == "Summary read." })
        assertEquals("", p.seen.last { it["kind"] == "busy" }["key"])
    }
    @Test(timeout = 30000) fun missingNullOrEmptyVoxAudioRetainsTextWithoutPlaybackOrLocalTts() {
        val r = Rig(); val bytes = Fx.audio("summary"); val g = r.producer.publish("summary/test.ogg", bytes)
        try {
            for (audio in listOf(null, "null", "\"\"")) {
                Page().use { p ->
                    assertNull(p.run(bytes, g, expectOffer = false, audioJson = audio))
                    assertTrue(p.seen.any { it["kind"] == "status" && it["text"].toString().contains("Vox audio is unavailable.") })
                    for (phase in listOf("reserved", "started", "ended")) p.phase("unoffered", "late", phase)
                    assertTextOnly(p)
                }
            }
            r.settle(); assertTrue(r.events.isEmpty()); assertTrue(r.host.backend.clips.isEmpty())
            assertTrue(r.controller.outstandingTokens()!!.isEmpty())
        } finally { r.host.shutdown() }
    }
    @Test(timeout = 30000) fun strictIncompatibleBridgeArityRetainsTextWithoutPlaybackOrLocalTts() {
        val r = Rig(); val bytes = Fx.audio("summary"); val g = r.producer.publish("summary/test.ogg", bytes)
        try {
            // Derive incompatible signatures from the actual reflected native bridge, not a generic injected throw.
            // This tests our strict JS/JVM harness, not Android WebView argument mismatch semantics.
            for (delta in listOf(-1, 1)) {
                Page(stopNative = { handle, page -> r.owner.cancel(page, handle) }, arityDelta = delta).use { p ->
                    assertNull(p.run(bytes, g, expectOffer = false))
                    val rejection = p.seen.single { it["kind"] == "arity-rejected" }
                    assertEquals((p.arity + delta).toString(), rejection["expected"])
                    assertEquals(p.arity.toString(), rejection["actual"])
                    val args = rejection["args"] as List<*>
                    assertEquals(p.arity, args.size); assertEquals(g, WithdrawalAdmission.metadata(args[3] as String))
                    assertTrue(p.seen.any { it["kind"] == "status" && it["text"].toString().contains("Audio playback could not start.") })
                    for (phase in listOf("reserved", "started", "ended")) p.phase(args[0] as String, "late", phase)
                    assertEquals(listOf(listOf("late", "test-page")), p.seen.filter { it["kind"] == "stop" }.map { it["args"] })
                    assertTextOnly(p)
                }
            }
            r.settle(); assertTrue(r.events.isEmpty()); assertTrue(r.host.backend.clips.isEmpty())
            assertTrue(r.controller.outstandingTokens()!!.isEmpty())
        } finally { r.host.shutdown() }
    }
    @Test(timeout = 30000) fun realSummaryPublicationAdmissionAndCompletion() {
        val r = Rig(); val bytes = Fx.audio("summary"); val g = r.producer.publish("summary/test.ogg", bytes)
        Page().use { p ->
            val call = p.run(bytes, g)!!; assertEquals(g, WithdrawalAdmission.metadata(call[3] as String))
            val handle = r.offer(call); r.settle(); assertEquals(listOf("reserved", "started"), r.events.map { it.third }); assertEquals(handle, r.host.arbiter.current?.id)
            r.deliver(p); assertTrue(p.seen.any { it["text"] == "Reading summary." })
            r.host.backend.clips.single().complete(); r.settle(); r.deliver(p, 2)
            assertEquals("ended", r.events.last().third); assertTrue(p.seen.any { it["text"] == "Summary read." }); r.host.shutdown()
        }
    }
    @Test(timeout = 30000) fun withdrawnGenerationIsDenied() {
        val r = Rig(); val bytes = Fx.audio("summary"); val g = r.producer.publish("summary/test.ogg", bytes); r.producer.withdraw(g)
        Page().use { p ->
            val call = p.run(bytes, g)!!; r.offer(call); r.settle(); assertEquals(listOf("reserved", "unavailable"), r.events.map { it.third }); assertTrue(r.host.backend.clips.isEmpty())
            r.deliver(p); assertTrue(p.seen.any { it["text"].toString().contains("Audio admission was denied.") }); r.host.shutdown()
        }
    }
    @Test(timeout = 30000) fun remountCancelsPendingAndSameKeyNewGenerationIsIndependent() {
        val r = Rig(async = true); val bytes = Fx.audio("old"); val g = r.producer.publish("summary/test.ogg", bytes)
        Page(stopNative = { handle, page -> r.owner.cancel(page, handle) }).use { p ->
            val old = p.run(bytes, g)!!; val gate = CountDownLatch(1); r.bridge.gate = gate
            try {
                val handle = r.offer(old); p.phase(old[0] as String, handle, "reserved"); awaitTrue("V2 reservation waiting") { r.bridge.waiting }
                p.remount(); assertEquals("cancelled", r.events.last().third)
            } finally { r.bridge.gate = null; gate.countDown() }
            r.settle(); assertTrue(r.host.backend.clips.isEmpty()); assertTrue(r.controller.outstandingTokens()!!.isEmpty())
            r.producer.withdraw(g); r.controller.maintain(); r.settle()
            val newer = r.producer.publish(g.key, bytes); assertNotEquals(g.generationId, newer.generationId)
            val next = p.run(bytes, newer)!!; val mark = r.events.size; val nextHandle = r.offer(next); r.settle(); r.deliver(p, mark)
            p.phase(old[0] as String, r.events[0].second, "ended"); assertEquals(nextHandle, r.host.arbiter.current?.id)
            r.host.backend.clips.single().complete(); r.settle(); r.deliver(p, mark + 2)
            assertEquals(1, p.seen.count { it["text"] == "Summary read." }); r.host.shutdown(); r.settle()
        }
    }
    @Test(timeout = 30000) fun lostCompletionCancelsRealPlayerAndReleasesBusy() {
        val r = Rig(); val bytes = Fx.audio("timeout"); val g = r.producer.publish("summary/timeout.ogg", bytes)
        Page(stopNative = { handle, page -> r.owner.cancel(page, handle); r.settle() }, completionMs = 100).use { p ->
            val call = p.run(bytes, g)!!; r.offer(call); r.settle(); r.deliver(p); val clip = r.host.backend.clips.single()
            p.waitFor(250); assertTrue(p.seen.any { it["text"].toString().contains("Audio did not finish.") }); assertNull(r.host.arbiter.current); assertEquals(1, clip.releases.get()); assertTrue(r.controller.outstandingTokens()!!.isEmpty()); assertEquals("", p.seen.last { it["kind"] == "busy" }["key"]); r.host.shutdown()
        }
    }
}
