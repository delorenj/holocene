package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

/** Boundary checks until HOLOC-142 supplies a compiled Summary bridge and HOLOC-144 lands authority. */
internal class WingmanSummaryContractTest : NativeFixture() {
    @Test fun currentReplyBridgeIsNotASummaryBridge() {
        val bridge = Class.forName("sh.delo.holocene.auto.AgentPadHost\$NativeBridge")
        val reply = bridge.declaredMethods.single { it.name == "playReply" }
        assertEquals(4, reply.parameterCount)
        // A later dedicated Summary bridge may exist; reply must never be the page's Summary entrypoint.
        val page = java.io.File("../../agent-pad/src/wingman-summary.ts").readText()
        assertTrue(page.contains("native.playSummaryClip("))
        assertFalse(page.contains("native.playReply("))
    }

    @Test fun pageControllerKeepsTextWhenApiHasNoPublication() {
        val driver = java.io.File("../../agent-pad/tests/wingman-summary-native-probe.mjs").canonicalFile
        val process = ProcessBuilder("node", driver.path, "4").redirectError(ProcessBuilder.Redirect.INHERIT).start()
        try {
            val input = process.outputStream.bufferedWriter()
            val output = process.inputStream.bufferedReader()
            assertTrue(output.readLine().contains("\"ready\""))
            input.write("""{"kind":"run","key":"any-pane","answer":{"status":200,"data":{"ok":true,"text":"Full summary text.","audio_b64":"T2dnUw=="}}}""")
            input.newLine(); input.flush()
            val lines = mutableListOf<String>()
            while (true) {
                val line = output.readLine() ?: error("page controller exited before settling")
                lines.add(line)
                if (line.contains("\"settled\"")) break
            }
            assertTrue(lines.any { it.contains("Full summary text.") })
            assertTrue(lines.any { it.contains("Audio admission is unavailable.") })
            assertFalse(lines.any { it.contains("\"call\"") })
            input.write("""{"kind":"close"}"""); input.newLine(); input.flush()
        } finally {
            if (!process.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }

    @Test fun unpublishedSummaryKeyCannotPlayThroughTheRealReplyControllerAndQueue() {
        val producer = producer()
        val controller = Fx.controller(bridge(producer).source(), AutoWithdrawalFileStore(journalFile()))
        controller.bootstrap()
        val backend = FakeBackend()
        val host = Host(controller, backend, Main())
        val bytes = Fx.audio("unpublished-summary")
        val key = "summary/unpublished.ogg"
        val generation = Fx.generation("unpublished", key, bytes)
        host.reply(key, bytes, generation)
        assertEquals(listOf(NativeAudioPath.UNAVAILABLE), host.denied.toList())
        assertTrue(backend.clips.isEmpty())
        assertNull(host.arbiter.current)
        host.shutdown()
    }
}
