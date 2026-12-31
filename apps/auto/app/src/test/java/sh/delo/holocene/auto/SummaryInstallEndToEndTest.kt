package sh.delo.holocene.auto

import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.Base64

/**
 * A Summary from the server's own publisher to a started player, over real HTTP and in real time:
 * registry + setup + bridge + service on one side, enrollment + installer + controller + output path on the other.
 * Only the vault, the bucket process, the phone's audio device and its boot clock are stand-ins.
 */
internal class SummaryInstallEndToEndTest : NativeFixture() {
    private object JvmClock : WithdrawalClock {
        override fun wallMillis() = System.currentTimeMillis()
        override fun elapsedMillis() = System.nanoTime() / 1_000_000
    }
    private class Server : AutoCloseable {
        private val process = ProcessBuilder("/usr/bin/python3", "-B", File("../tests/native_summary_install_fixture.py").absolutePath)
            .redirectError(ProcessBuilder.Redirect.INHERIT).start()
        private val to = process.outputStream.bufferedWriter()
        private val from = process.inputStream.bufferedReader()
        @Synchronized fun call(command: String): Map<*, *> {
            to.write(command); to.newLine(); to.flush()
            return StrictJson.parse(from.readLine() ?: error("server fixture ended")) as Map<*, *>
        }
        fun enroll(phone: Phone) { assertEquals("0", call("""{"op":"enroll","device":"${phone.id}","secret":"${phone.secret}"}""")["code"]) }
        val port: String by lazy { call("""{"op":"serve"}""")["port"] as String }
        /** One Summary press by [phone]; null when the server refused it. */
        fun press(phone: Phone, audio: ByteArray, pane: String = "0"): AudioGeneration? {
            val g = call("""{"op":"press","bearer":"${phone.secret}","pane":"$pane","audio":"${Base64.getEncoder().encodeToString(audio)}"}""")
            fun text(name: String) = g[name] as String
            if (g["generation_id"] == null) return null
            return AudioGeneration(text("generation_id"), text("key"), text("sha256"), text("size").toLong(),
                text("route_id"), text("enrollment_id"), text("revision").toLong())
        }
        fun cancel(g: AudioGeneration) { assertEquals("True", call("""{"op":"cancel","generation":"${g.generationId}"}""")["ok"]) }
        fun revoke(phone: Phone) { assertEquals("revoked", call("""{"op":"revoke","device":"${phone.id}"}""")["ok"]) }
        fun receipts(phone: Phone) = (call("""{"op":"receipts","device":"${phone.id}"}""")["count"] as String).toInt()
        override fun close() { try { call("""{"op":"quit"}""") } catch (_: Exception) { } finally { process.destroyForcibly() } }
    }
    private class Phone(letter: Char) {
        val id = "auto-" + letter.toString().repeat(32)
        val secret = letter.toString().repeat(48)
    }
    /** [shared]: false composes outside the process-wide provider, so two phones can exist in one test process. */
    private inner class App(server: Server, phone: Phone, shared: Boolean = true) {
        val main = Main()
        private val store = object : EnrolledCredentialStore {
            override fun read(): EnrolledCredential = EnrolledCredential.Available(DeviceCredential.orNull(phone.id, phone.secret)!!)
            override fun install(credential: DeviceCredential) = false
        }
        private val credentials = AutoCredentialResolver(store) { null }
        private val compose = { id: String, resolver: CredentialResolver, journal: File ->
            NativeWithdrawal.fromSource(HttpAutoWithdrawalSource(NativeWithdrawalTransport.fixture(
                "http://127.0.0.1:${server.port}/v1/withdrawal", "car", id, resolver), id, "earshot-withdrawal.v2", JvmClock),
                AutoWithdrawalFileStore(journal))
        }
        val controller = (if (shared) NativeWithdrawalInstaller(store, credentials, tmp.newFolder(), compose = compose).install()
            else compose(phone.id, ScopedCredentialResolver(credentials, phone.id), journalFile("car", phone.id))?.controller())
            ?: error("the enrolled install composed no controller")
        val host = Host(controller, FakeBackend(), main)
        val clips get() = host.backend.clips
        fun play(g: AudioGeneration, bytes: ByteArray) { host.path.summary(g.generationId, bytes, "ogg", g, { true }) { host.denied.add(it) }; main.pump() }
        fun until(what: String, timeoutMs: Long = 8000, condition: () -> Boolean) = awaitTrue(what, timeoutMs) { main.pump(); condition() }
        fun playing(g: AudioGeneration, bytes: ByteArray): FakeBackend.Clip {
            val before = clips.size
            play(g, bytes)
            until("the Summary started") { clips.size == before + 1 && clips.last().started.get() == 1 }
            return clips.last()
        }
        /** Pumps the main thread in real time and fails as soon as playback stops. */
        fun keepsPlaying(ms: Long) {
            val end = System.nanoTime() + ms * 1_000_000
            while (System.nanoTime() < end) { main.pump(); assertTrue("still playing", host.player.playing); Thread.sleep(20) }
        }
    }
    @After fun noController() { NativeWithdrawal.install(null) }

    @Test fun aSummaryOutlivesItsLeaseAndAWithdrawalStopsItWithAReceipt() {
        val server = own(Server()); val car = Phone('a'); server.enroll(car)
        val app = App(server, car); val bytes = Fx.audio("summary")
        val clip = app.playing(server.press(car, bytes)!!.also { assertEquals(car.id, it.enrollmentId) }, bytes)
        app.keepsPlaying(7000) // longer than any one lease, so the real service renewed it
        clip.complete(); app.until("the finished clip released its token") { app.controller.outstandingTokens()!!.isEmpty() }

        app.host.advance(SpeechArbiter.HALT_DRAIN_MS + 1)
        val next = server.press(car, bytes)!!
        val second = app.playing(next, bytes)
        server.cancel(next)
        app.until("the withdrawn clip stopped within one lease", 5500) { second.releases.get() > 0 && !app.host.player.playing }
        app.controller.maintain()
        app.until("the server holds the phone's receipts") { server.receipts(car) >= 1 }
        val clips = app.clips.size
        app.play(next, bytes); app.until("a withdrawn Summary is refused") { app.host.denied.isNotEmpty() }
        assertEquals(clips, app.clips.size)
    }

    @Test fun aNewPressReplacesThePlayingSummary() {
        val server = own(Server()); val car = Phone('a'); server.enroll(car)
        val app = App(server, car); val bytes = Fx.audio("first"); val newer = Fx.audio("second")
        val first = app.playing(server.press(car, bytes)!!, bytes)
        val replacement = server.press(car, newer)!!
        app.until("the replaced Summary stopped", 5500) { first.releases.get() > 0 }
        app.host.advance(SpeechArbiter.HALT_DRAIN_MS + 1)
        assertEquals(0, app.playing(replacement, newer).releases.get())
    }

    @Test fun revokingOneInstallStopsItAndLeavesTheOtherPlaying() {
        val server = own(Server()); val car = Phone('a'); val spare = Phone('b')
        server.enroll(car); server.enroll(spare)
        val bytes = Fx.audio("shared")
        val first = App(server, car, shared = false); val live = App(server, spare, shared = false)
        val g = server.press(spare, bytes, pane = "1")!!
        val clip = live.playing(g, bytes)
        val mine = server.press(car, bytes)!!
        server.revoke(car)
        assertNull("a revoked phone gets no Summary audio", server.press(car, bytes))
        first.play(mine, bytes); first.until("a revoked phone plays nothing") { first.host.denied.isNotEmpty() }
        assertTrue(first.clips.isEmpty())
        live.keepsPlaying(6000)
        server.revoke(spare)
        live.until("revocation stopped the clip within one lease", 5500) { clip.releases.get() > 0 && !live.host.player.playing }
    }

    @Test fun anotherInstallsGrantNeverPlaysHere() {
        val server = own(Server()); val car = Phone('a'); val spare = Phone('b')
        server.enroll(car); server.enroll(spare)
        val bytes = Fx.audio("theirs")
        val theirs = server.press(spare, bytes)!!
        val app = App(server, car)
        app.play(theirs, bytes); app.until("a grant for another install is refused") { app.host.denied.isNotEmpty() }
        assertTrue(app.clips.isEmpty())
        assertEquals(1, app.playing(server.press(car, bytes, pane = "2")!!, bytes).started.get())
    }
}
