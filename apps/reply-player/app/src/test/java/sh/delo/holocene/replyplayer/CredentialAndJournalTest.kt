package sh.delo.holocene.replyplayer

import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Private synthetic bytes, no network, audio, credentials or runtime state. */
class CredentialAndJournalTest {
    private val secret = "synthetic-" + "a".repeat(40)
    private val replacement = "synthetic-" + "b".repeat(40)
    private val key = "replies/test.ogg"
    private fun guard() = ReplyFirstEnrollmentGuard { route, enrollment ->
        check(route == "car" && enrollment == "player"); true
    }
    private val data = "synthetic".toByteArray()
    private fun wire(withdraw: Boolean = false) = if (!withdraw)
        """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"player","revision":1,"active":[{"channel":"replies","key":"$key","generation":"g1","sha256":"${digest(data)}","size":${data.size},"published_at":"2026-12-17T12:00:00.123Z"}],"withdrawals":[]}""".toByteArray()
    else """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"player","revision":2,"active":[],"withdrawals":[{"request_id":"w1","channel":"replies","key":"$key","generation":"g1"}]}""".toByteArray()
    private fun gate() = ReplyCredentialGate.forScope("car", "player").apply { replace(secret) }
    private fun config(gate: ReplyCredentialGate) = ReplyPlayerAuthorityConfig("https://private.invalid/v1/withdrawal", "car", "player", gate)
    private fun dir() = Files.createTempDirectory(File(requireNotNull(System.getenv("TMPDIR"))).toPath(), "reply-journal-").toFile()
    private fun store(dir: File) = AtomicAdmissionStore(File(dir, "withdrawal-ledger"), "car", "player")
    private class Memory : AdmissionStore {
        @Volatile var bytes: ByteArray? = null
        override fun load() = bytes?.copyOf()
        override fun save(bytes: ByteArray) { this.bytes = bytes.copyOf() }
    }
    private class Backend {
        @Volatile var raw = ByteArray(0)
        @Volatile var blockedMethod: String? = null
        @Volatile var entered = CountDownLatch(1)
        @Volatile var release = CountDownLatch(1)
        @Volatile var call: okhttp3.Call? = null
        @Volatile var lastBearer: String? = null
        val client = OkHttpClient.Builder().addInterceptor(Interceptor { chain ->
            val r = chain.request()
            lastBearer = r.header("Authorization")
            if (r.method == blockedMethod) {
                call = chain.call(); entered.countDown()
                check(release.await(4, TimeUnit.SECONDS))
            }
            val result = if (r.method == "POST") Buffer().also { r.body!!.writeTo(it) }.readByteArray() else raw.copyOf()
            Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(result.toResponseBody()).build()
        }).build()
        fun arm(method: String) { entered = CountDownLatch(1); release = CountDownLatch(1); blockedMethod = method; call = null }
    }
    private fun async(block: () -> Boolean): Pair<Thread, AtomicReference<Boolean?>> {
        val result = AtomicReference<Boolean?>()
        val t = Thread { result.set(block()) }.apply { isDaemon = true; start() }
        return t to result
    }
    private fun finish(t: Thread, result: AtomicReference<Boolean?>): Boolean {
        t.join(3000); assertFalse("operation did not complete", t.isAlive); return requireNotNull(result.get())
    }
    @Test fun lateSnapshotsFenceRevokeRotateAndSameCredentialReplacement() {
        for (newValue in listOf<String?>(null, replacement, secret)) {
            val gate = gate(); val backend = Backend().apply { raw = wire() }; val memory = Memory()
            val a = ReplyPlayerComposition.admission(config(gate), memory, backend.client)
            backend.arm("GET")
            val (t, result) = async { a.refresh() }
            assertTrue(backend.entered.await(2, TimeUnit.SECONDS)); gate.replace(newValue)
            assertTrue(backend.call!!.isCanceled()); backend.release.countDown()
            assertFalse(finish(t, result)); assertNull(memory.bytes); assertTrue(a.generations().isEmpty())
            backend.blockedMethod = null
            assertEquals(newValue != null, a.refresh())
            if (newValue != null) {
                assertEquals("Bearer $newValue", backend.lastBearer)
                assertEquals("g1", a.generation(key)?.generation)
                gate.replace(null); assertNull(a.generation(key))
            }
            a.close()
        }
    }
    @Test fun lateReceiptCannotBeAcceptedAfterTransitionButUnchangedCompletes() {
        for (newValue in listOf<String?>(null, replacement, secret)) {
            val gate = gate(); val backend = Backend().apply { raw = wire() }; val memory = Memory()
            val a = ReplyPlayerComposition.admission(config(gate), memory, backend.client)
            assertTrue(a.refresh()); backend.raw = wire(true); assertTrue(a.refresh())
            val w = a.withdrawals().single(); backend.arm("POST")
            val (t, result) = async { a.acknowledge(w) }
            assertTrue(backend.entered.await(2, TimeUnit.SECONDS)); gate.replace(newValue)
            assertTrue(backend.call!!.isCanceled()); backend.release.countDown(); assertFalse(finish(t, result))
            backend.blockedMethod = null
            assertEquals(newValue != null, a.acknowledge(w))
            a.close()
        }
    }
    @Test fun canonicalGateSharesRevocationAcrossCompositionsAndRequiresScopeMatch() {
        val first = gate(); val second = ReplyCredentialGate.forScope("car", "player")
        assertSame(first, second)
        val backend = Backend().apply { raw = wire() }
        val admission = ReplyPlayerComposition.admission(config(first), Memory(), backend.client)
        assertTrue(admission.refresh()); assertNotNull(admission.generation(key))
        second.replace(null); assertNull(admission.generation(key)); assertFalse(admission.refresh())
        val wrong = ReplyPlayerAuthorityConfig("https://private.invalid/v1/withdrawal", "other", "player", first)
        val denied = ReplyPlayerComposition.admission(wrong, Memory(), backend.client)
        assertFalse(denied.refresh()); denied.close(); admission.close()
    }
    @Test fun failedCustodyTransitionLeavesNoCredentialEvenIfReplacementHappenedInside() {
        val gate = gate(); val backend = Backend().apply { raw = wire() }
        val a = ReplyPlayerComposition.admission(config(gate), Memory(), backend.client)
        assertTrue(a.refresh())
        assertThrows(IllegalStateException::class.java) { gate.change { gate.replace(replacement); error("durable custody failed") } }
        assertFalse(a.refresh()); assertNull(a.generation(key)); a.close()
    }
    @Test fun bootstrapLateResponseCannotCreateMarker() {
        val dir = dir(); val gate = gate(); val backend = Backend().apply { raw = wire(); arm("GET") }
        val (t, result) = async {
            try { ReplyPlayerEnrollment.bootstrap(dir, config(gate), backend.client, guard()); true } catch (_: Exception) { false }
        }
        assertTrue(backend.entered.await(2, TimeUnit.SECONDS)); gate.replace(null)
        assertTrue(backend.call!!.isCanceled()); backend.release.countDown(); assertFalse(finish(t, result))
        assertTrue(dir.listFiles()!!.isEmpty())
    }
    @Test fun bootstrapRealFileAndServiceCompositionRestart() {
        val dir = dir(); val gate = gate(); val backend = Backend().apply { raw = wire() }; val cfg = config(gate)
        val before = ReplyPlayerComposition.admission(cfg, store(dir), backend.client)
        assertFalse(before.refresh()); before.close()
        ReplyPlayerEnrollment.bootstrap(dir, cfg, backend.client, guard())
        val a = ReplyPlayerComposition.admission(cfg, store(dir), backend.client)
        assertTrue(a.refresh()); assertEquals("g1", a.generation(key)?.generation); a.close()
        val restarted = ReplyPlayerComposition.admission(cfg, store(dir), backend.client)
        assertTrue(restarted.refresh()); assertEquals("g1", restarted.generation(key)?.generation)
        assertThrows(Exception::class.java) { ReplyPlayerEnrollment.bootstrap(dir, cfg, backend.client, guard()) }
        restarted.close()
    }
    @Test fun missingCorruptPartialOldAndWrongScopeNeverReset() {
        for (damage in listOf("missing", "corrupt", "partial", "old", "wrongscope", "marker")) {
            val dir = dir(); val gate = gate(); val backend = Backend().apply { raw = wire() }; val cfg = config(gate)
            ReplyPlayerEnrollment.bootstrap(dir, cfg, backend.client, guard())
            val file = File(dir, "withdrawal-ledger")
            when (damage) {
                "missing" -> Files.move(file.toPath(), File(dir, "retained-lost").toPath())
                "corrupt" -> file.writeBytes(byteArrayOf(1, 2, 3))
                "partial" -> File(dir, "withdrawal-ledger.new").writeText("partial")
                "old" -> file.writeBytes("reply-ledger-v1".toByteArray())
                "wrongscope" -> File(dir, "withdrawal-ledger.enrollment").writeText("reply-enrollment-v1\ncar\nother\n")
                "marker" -> Files.move(File(dir, "withdrawal-ledger.enrollment").toPath(), File(dir, "retained-marker").toPath())
            }
            val evidence = dir.listFiles()!!.associate { it.name to it.readBytes().toList() }
            val a = ReplyPlayerComposition.admission(cfg, store(dir), backend.client)
            assertFalse("$damage must deny", a.refresh()); a.close()
            assertThrows("$damage must not bootstrap", Exception::class.java) { ReplyPlayerEnrollment.bootstrap(dir, cfg, backend.client, guard()) }
            assertEquals(evidence, dir.listFiles()!!.associate { it.name to it.readBytes().toList() })
        }
    }
    @Test fun retainedExternalOneShotClaimRefusesEvenIfBothLocalFilesDisappear() {
        val root = dir(); val app = File(root, "app").apply { mkdir() }
        val claimFile = File(root, "independent-claim")
        val guard = ReplyFirstEnrollmentGuard { route, enrollment ->
            check(route == "car" && enrollment == "player")
            try { Files.createFile(claimFile.toPath()); true } catch (_: java.nio.file.FileAlreadyExistsException) { false }
        }
        val gate = gate(); val backend = Backend().apply { raw = wire() }; val cfg = config(gate)
        ReplyPlayerEnrollment.bootstrap(app, cfg, backend.client, guard)
        // Preserve both local files in private evidence rather than deleting them.
        Files.move(File(app, "withdrawal-ledger").toPath(), File(root, "lost-ledger").toPath())
        Files.move(File(app, "withdrawal-ledger.enrollment").toPath(), File(root, "lost-marker").toPath())
        assertThrows(Exception::class.java) { ReplyPlayerEnrollment.bootstrap(app, cfg, backend.client, guard) }
        assertTrue(app.listFiles()!!.isEmpty()); assertTrue(claimFile.exists())
    }
    @Test fun inflightSurvivesRestartAndBootstrapCannotReplaceIt() {
        val dir = dir(); val gate = gate(); val backend = Backend().apply { raw = wire() }; val cfg = config(gate)
        ReplyPlayerEnrollment.bootstrap(dir, cfg, backend.client, guard())
        val a = ReplyPlayerComposition.admission(cfg, store(dir), backend.client)
        assertTrue(a.refresh()); val g = a.generation(key)!!; assertTrue(a.reserveOutput("token", g)); a.close()
        val journal = File(dir, "withdrawal-ledger"); val retained = journal.readBytes()
        assertThrows(Exception::class.java) { ReplyPlayerEnrollment.bootstrap(dir, cfg, backend.client, guard()) }
        assertArrayEquals(retained, journal.readBytes())
        backend.raw = wire(true)
        val restarted = ReplyPlayerComposition.admission(cfg, store(dir), backend.client)
        assertTrue(restarted.refresh()); val w = restarted.withdrawals().single()
        assertFalse(restarted.acknowledge(w)); assertFalse(restarted.reserveOutput("other", g))
        restarted.close()
    }
}
