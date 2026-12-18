package sh.delo.holocene.replyplayer

import okhttp3.Call
import okhttp3.Callback
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.Timeout
import okio.buffer
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.attribute.BasicFileAttributes
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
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
    private fun dir() = Files.createTempDirectory(File(System.getenv("TMPDIR") ?: System.getProperty("java.io.tmpdir")).toPath(), "reply-journal-").toFile()
    private fun store(dir: File, beforeCommit: () -> Unit = {}) = AtomicAdmissionStore(File(dir, "withdrawal-ledger"), "car", "player", beforeCommit)
    private fun admission(config: ReplyPlayerAuthorityConfig, store: AdmissionStore, client: OkHttpClient) = ReplyPlayerComposition.admission(config, store, client)
    private fun generation() = decodeSnapshot(wire(), "car", "player").active.getValue("g1")
    private class Memory : AdmissionStore {
        @Volatile var bytes: ByteArray? = null
        /** Runs inside save, i.e. inside the gate fence that commits a snapshot. */
        @Volatile var onSave: (() -> Unit)? = null
        override fun load() = bytes?.copyOf()
        override fun save(bytes: ByteArray) { this.bytes = bytes.copyOf(); onSave?.invoke() }
    }
    /** Fires [onEof] when the body source first reports end of stream: the response is fully read,
     * and decode and commit have not started. A transition here is invisible to OkHttp's own
     * post-interceptor cancel check only if the gate fence is what rejects it. */
    private class EofBody(val bytes: ByteArray, val onEof: (() -> Unit)?) : ResponseBody() {
        override fun contentType(): MediaType? = null
        override fun contentLength() = bytes.size.toLong()
        override fun source(): BufferedSource = object : ForwardingSource(Buffer().write(bytes)) {
            var fired = false
            override fun read(sink: Buffer, byteCount: Long): Long {
                val n = super.read(sink, byteCount)
                if (n < 0 && !fired) { fired = true; onEof?.invoke() }
                return n
            }
        }.buffer()
    }
    private class Backend {
        @Volatile var raw = ByteArray(0)
        @Volatile var blockedMethod: String? = null
        @Volatile var entered = CountDownLatch(1)
        @Volatile var release = CountDownLatch(1)
        @Volatile var call: okhttp3.Call? = null
        @Volatile var lastBearer: String? = null
        @Volatile var eofMethod: String? = null
        @Volatile var onEof: (() -> Unit)? = null
        val posts = AtomicInteger()
        val client = OkHttpClient.Builder().addInterceptor(Interceptor { chain ->
            val r = chain.request()
            lastBearer = r.header("Authorization")
            if (r.method == "POST") posts.incrementAndGet()
            if (r.method == blockedMethod) {
                call = chain.call(); entered.countDown()
                check(release.await(4, TimeUnit.SECONDS))
            }
            val result = if (r.method == "POST") Buffer().also { r.body!!.writeTo(it) }.readByteArray() else raw.copyOf()
            val hook = if (r.method == eofMethod) onEof else null
            Response.Builder().request(r).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(EofBody(result, hook)).build()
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
        for (damage in listOf("missing", "corrupt", "partialBackup", "old", "wrongscope", "marker")) {
            val dir = dir(); val gate = gate(); val backend = Backend().apply { raw = wire() }; val cfg = config(gate)
            ReplyPlayerEnrollment.bootstrap(dir, cfg, backend.client, guard())
            val file = File(dir, "withdrawal-ledger")
            when (damage) {
                "missing" -> Files.move(file.toPath(), File(dir, "retained-lost").toPath())
                "corrupt" -> file.writeBytes(byteArrayOf(1, 2, 3))
                // A lone `.new` beside a valid marker and ledger is recoverable crash residue (see the
                // stale-residue tests below); a `.bak` never is.
                "partialBackup" -> File(dir, "withdrawal-ledger.bak").writeText("partial")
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

    // ---- HOLOC-119 M-2: the gate fence itself, not OkHttp's own post-interceptor cancel check ----
    @Test fun lateSnapshotAfterBodyReadButBeforeDecodeAndCommitIsRejected() {
        for (newValue in listOf<String?>(null, replacement, secret)) {
            val gate = gate(); val backend = Backend().apply { raw = wire(); eofMethod = "GET" }; val memory = Memory(); val fired = AtomicInteger()
            backend.onEof = { backend.onEof = null; fired.incrementAndGet(); gate.replace(newValue) }
            val a = admission(config(gate), memory, backend.client)
            assertFalse("late snapshot accepted after replace($newValue)", a.refresh())
            assertEquals("the transition must land in the body-read window", 1, fired.get())
            assertNull("late snapshot durably committed after replace($newValue)", memory.bytes)
            assertTrue(a.generations().isEmpty()); assertNull(a.generation(key))
            backend.eofMethod = null
            assertEquals(newValue != null, a.refresh()) // only a usable credential recovers, with a fresh response
            a.close()
        }
    }
    @Test fun unchangedCredentialInTheSameBodyReadWindowCommitsSnapshot() {
        val gate = gate(); val backend = Backend().apply { raw = wire(); eofMethod = "GET" }; val memory = Memory(); val fired = AtomicInteger()
        backend.onEof = { fired.incrementAndGet() } // the same moment, with no transition
        val a = admission(config(gate), memory, backend.client)
        assertTrue(a.refresh()); assertEquals(1, fired.get())
        assertNotNull(memory.bytes); assertEquals("g1", a.generation(key)?.generation); assertTrue(a.permits(generation()))
        a.close()
    }
    @Test fun lateReceiptAfterBodyReadButBeforeAcceptanceIsRejected() {
        for (newValue in listOf<String?>(null, replacement, secret)) {
            val gate = gate(); val backend = Backend().apply { raw = wire() }; val fired = AtomicInteger()
            val a = admission(config(gate), Memory(), backend.client)
            assertTrue(a.refresh()); backend.raw = wire(true); assertTrue(a.refresh())
            val w = a.withdrawals().single()
            backend.eofMethod = "POST"; backend.onEof = { backend.onEof = null; fired.incrementAndGet(); gate.replace(newValue) }
            assertFalse("late receipt accepted after replace($newValue)", a.acknowledge(w))
            assertEquals(1, fired.get()); assertEquals(1, backend.posts.get())
            backend.eofMethod = null
            assertEquals(newValue != null, a.acknowledge(w))
            a.close()
        }
    }
    @Test fun unchangedCredentialInTheSameBodyReadWindowAcceptsReceipt() {
        val gate = gate(); val backend = Backend().apply { raw = wire() }; val fired = AtomicInteger()
        val a = admission(config(gate), Memory(), backend.client)
        assertTrue(a.refresh()); backend.raw = wire(true); assertTrue(a.refresh())
        val w = a.withdrawals().single()
        backend.eofMethod = "POST"; backend.onEof = { fired.incrementAndGet() }
        assertTrue(a.acknowledge(w)); assertEquals(1, fired.get()); assertEquals(1, backend.posts.get())
        a.close()
    }
    @Test fun lateBootstrapResponseAfterBodyReadClaimsNothingAndCreatesNothing() {
        for (newValue in listOf<String?>(null, replacement, secret)) {
            val dir = dir(); val gate = gate(); val backend = Backend().apply { raw = wire(); eofMethod = "GET" }
            val claims = AtomicInteger(); val fired = AtomicInteger()
            backend.onEof = { backend.onEof = null; fired.incrementAndGet(); gate.replace(newValue) }
            assertThrows("bootstrap accepted a late response after replace($newValue)", Exception::class.java) {
                ReplyPlayerEnrollment.bootstrap(dir, config(gate), backend.client, ReplyFirstEnrollmentGuard { _, _ -> claims.incrementAndGet(); true })
            }
            assertEquals(1, fired.get())
            assertEquals("one-shot claim consumed by a late response", 0, claims.get())
            assertTrue("files created: ${dir.list()?.toList()}", dir.listFiles()!!.isEmpty())
        }
    }
    @Test fun unchangedCredentialInTheSameBodyReadWindowBootstrapsOnceWithOneClaim() {
        val dir = dir(); val gate = gate(); val backend = Backend().apply { raw = wire(); eofMethod = "GET" }
        val claims = AtomicInteger(); val fired = AtomicInteger()
        backend.onEof = { fired.incrementAndGet() }
        ReplyPlayerEnrollment.bootstrap(dir, config(gate), backend.client, ReplyFirstEnrollmentGuard { _, _ -> claims.incrementAndGet(); true })
        assertEquals(1, fired.get()); assertEquals(1, claims.get())
        assertEquals(setOf("withdrawal-ledger", "withdrawal-ledger.enrollment"), dir.list()!!.toSet())
    }
    @Test fun publishedSnapshotIsDeniedAfterRotationAndAfterSameValueReplacement() {
        for (newValue in listOf(replacement, secret)) {
            val gate = gate(); val backend = Backend().apply { raw = wire() }
            val a = admission(config(gate), Memory(), backend.client)
            assertTrue(a.refresh()); val g = a.generation(key)!!
            assertTrue(a.permits(g)); assertEquals(setOf(key), a.generations().keys) // positive control, unchanged credential
            gate.replace(newValue)
            assertNull("stale generation survived replace(<${if (newValue == secret) "same" else "new"} value>)", a.generation(key))
            assertFalse("stale permit survived replace", a.permits(g)); assertTrue(a.generations().isEmpty())
            assertTrue(a.refresh()); assertEquals("Bearer $newValue", backend.lastBearer) // a fresh response under the new epoch
            assertTrue(a.permits(g)); assertNotNull(a.generation(key)); a.close()
        }
    }
    @Test fun publicationFenceDeniesATransitionInsideTheCommitWindow() {
        for (newValue in listOf<String?>(null, replacement, secret)) {
            val gate = gate(); val backend = Backend().apply { raw = wire() }; val memory = Memory(); val fired = AtomicInteger()
            memory.onSave = { memory.onSave = null; fired.incrementAndGet(); gate.replace(newValue) }
            val a = admission(config(gate), memory, backend.client)
            assertFalse("refresh published across replace($newValue)", a.refresh())
            assertEquals(1, fired.get())
            assertNull(a.generation(key)); assertTrue(a.generations().isEmpty()); assertTrue(a.withdrawals().isEmpty())
            a.close()
        }
    }
    @Test fun unchangedCredentialInsideTheCommitWindowPublishes() {
        val gate = gate(); val backend = Backend().apply { raw = wire() }; val memory = Memory(); val fired = AtomicInteger()
        memory.onSave = { memory.onSave = null; fired.incrementAndGet() }
        val a = admission(config(gate), memory, backend.client)
        assertTrue(a.refresh()); assertEquals(1, fired.get()); assertEquals("g1", a.generation(key)?.generation); a.close()
    }

    // ---- HOLOC-119 L-2: revocation lands before any cancel, and a throwing cancel cannot undo it ----
    private class StubCall(private val onCancel: () -> Unit) : Call {
        @Volatile var canceled = false
        override fun request(): Request = Request.Builder().url("https://private.invalid/").build()
        override fun execute(): Response = throw UnsupportedOperationException()
        override fun enqueue(responseCallback: Callback) = throw UnsupportedOperationException()
        // Cancellation state flips only after the hook, so the hook observes the gate's own fence.
        override fun cancel() { try { onCancel() } finally { canceled = true } }
        override fun isExecuted() = false
        override fun isCanceled() = canceled
        override fun timeout(): Timeout = Timeout.NONE
        override fun clone(): Call = StubCall(onCancel)
    }
    @Test fun throwingCancelCannotLeaveARevokedCredentialUsable() {
        for (newValue in listOf<String?>(null, replacement, secret)) {
            val gate = gate(); val during = mutableListOf<String>(); lateinit var leaseA: CredentialLease
            val bad = StubCall {
                during += if (runCatching { gate.admit { StubCall {} } }.isSuccess) "secret-admissible" else "secret-revoked"
                during += if (runCatching { leaseA.current { } }.isSuccess) "lease-current" else "lease-fenced"
                throw IllegalStateException("cancel failed")
            }
            val other = StubCall {}
            leaseA = gate.admit { bad }; val leaseB = gate.admit { other }
            assertThrows(IllegalStateException::class.java) { gate.replace(newValue) }
            assertEquals("revocation must precede every cancel", listOf("secret-revoked", "lease-fenced"), during)
            assertTrue("a failed cancel must not stop the remaining cancels", other.canceled)
            assertThrows("revoked secret admissible after a failed cancel", IllegalStateException::class.java) { gate.admit { StubCall {} } }
            assertThrows(IllegalStateException::class.java) { leaseA.current { } }
            assertThrows(IllegalStateException::class.java) { leaseB.current { } }
            gate.replace(replacement) // the gate is not wedged: custody can retry once nothing throws
            gate.admit { StubCall {} }.close()
        }
    }
    @Test fun throwingCancelDuringAFailedCustodyTransitionStillLeavesNoCredential() {
        val gate = gate()
        val failure = assertThrows(IllegalStateException::class.java) {
            gate.change { gate.replace(replacement); gate.admit { StubCall { throw IllegalStateException("cancel failed") } }; error("durable custody failed") }
        }
        assertEquals("durable custody failed", failure.message)
        assertTrue(failure.suppressed.any { it.message == "cancel failed" })
        assertThrows(IllegalStateException::class.java) { gate.admit { StubCall {} } }
    }

    // ---- HOLOC-119 M-1: crash residue from an ordinary save must not wedge the journal ----
    private class Fixture(val dir: File, val gate: ReplyCredentialGate, val backend: Backend, val cfg: ReplyPlayerAuthorityConfig) {
        val ledger = File(dir, "withdrawal-ledger"); val marker = File(dir, "withdrawal-ledger.enrollment")
        val pending = File(dir, "withdrawal-ledger.new"); val backup = File(dir, "withdrawal-ledger.bak")
        val initial: ByteArray = ledger.readBytes()
        val markerBytes: ByteArray = marker.readBytes()
    }
    private fun fixture(): Fixture {
        val dir = dir(); val gate = gate(); val backend = Backend().apply { raw = wire() }; val cfg = config(gate)
        ReplyPlayerEnrollment.bootstrap(dir, cfg, backend.client, guard())
        return Fixture(dir, gate, backend, cfg)
    }
    /** The ledger a real reserveOutput produces: a valid ledger that differs from the initial one. */
    private fun reservedLedger(): ByteArray {
        val fx = fixture(); val a = admission(fx.cfg, store(fx.dir), fx.backend.client)
        assertTrue(a.refresh()); assertTrue(a.reserveOutput("t", generation())); a.close()
        return fx.ledger.readBytes().also { assertFalse(it.contentEquals(fx.initial)) }
    }
    private fun evidence(dir: File) = dir.listFiles()!!.sortedBy { it.name }.associate { f ->
        f.name to when {
            Files.isSymbolicLink(f.toPath()) -> "symlink->" + Files.readSymbolicLink(f.toPath())
            f.isDirectory -> "dir:" + f.list()!!.sorted()
            else -> "file:" + digest(f.readBytes())
        }
    }
    /** Computed once per test instance; every test that uses residues touches it before arranging gate state. */
    private val nextLedger: ByteArray by lazy { reservedLedger() }
    private fun residue(fx: Fixture, kind: String) = when (kind) {
        "partial" -> fx.pending.writeBytes(fx.initial.copyOf(100))
        "empty" -> fx.pending.writeBytes(ByteArray(0))
        "complete" -> fx.pending.writeBytes(fx.initial)
        "complete-next" -> fx.pending.writeBytes(nextLedger)
        "garbage" -> fx.pending.writeBytes(ByteArray(64) { (it * 7).toByte() })
        else -> error(kind)
    }
    private val residues = listOf("partial", "empty", "complete", "complete-next", "garbage")
    private fun assertDenied(fx: Fixture, label: String) {
        val before = evidence(fx.dir)
        val a = admission(fx.cfg, store(fx.dir), fx.backend.client)
        assertFalse("$label: refresh", a.refresh())
        assertFalse("$label: reserve", a.reserveOutput("t", generation()))
        assertFalse("$label: clear", a.clearOutput("t", generation())); a.close()
        assertThrows("$label: load", Exception::class.java) { store(fx.dir).load() }
        assertThrows("$label: save", Exception::class.java) { store(fx.dir).save(fx.initial) }
        assertThrows("$label: bootstrap", Exception::class.java) { ReplyPlayerEnrollment.bootstrap(fx.dir, fx.cfg, fx.backend.client, guard()) }
        assertEquals("$label: denial must leave every file as found", before, evidence(fx.dir))
    }

    @Test fun staleNewResidueBesideValidMarkerAndLedgerRecoversThroughRefresh() {
        nextLedger
        for (kind in residues) {
            val fx = fixture(); residue(fx, kind); val markerBefore = fx.markerBytes
            val a = admission(fx.cfg, store(fx.dir), fx.backend.client)
            assertTrue("$kind: refresh must recover", a.refresh())
            assertFalse("$kind: residue must be gone", fx.pending.exists())
            assertArrayEquals("$kind: nothing adopted, ledger unchanged", fx.initial, fx.ledger.readBytes())
            assertArrayEquals(markerBefore, fx.marker.readBytes())
            assertEquals(setOf("withdrawal-ledger", "withdrawal-ledger.enrollment"), fx.dir.list()!!.toSet())
            assertEquals("g1", a.generation(key)?.generation)
            for (i in 1..3) assertTrue("$kind: poll $i", a.refresh()) // and keeps working
            a.close()
        }
    }
    @Test fun staleNewResidueRecoversThroughReserveClearAndRestart() {
        nextLedger
        for (kind in residues) {
            val fx = fixture(); val a = admission(fx.cfg, store(fx.dir), fx.backend.client); val g = generation()
            assertTrue(a.refresh())
            residue(fx, kind); assertTrue("$kind: reserve", a.reserveOutput("token", g))
            assertFalse(fx.pending.exists()); assertFalse(fx.ledger.readBytes().contentEquals(fx.initial)) // the reserve really committed
            residue(fx, kind); assertTrue("$kind: clear", a.clearOutput("token", g)); assertFalse(fx.pending.exists())
            a.close()
            residue(fx, kind) // crash residue left across a process restart
            val restarted = admission(fx.cfg, store(fx.dir), fx.backend.client)
            assertTrue("$kind: restart refresh", restarted.refresh()); assertFalse(fx.pending.exists())
            assertTrue(restarted.reserveOutput("again", g)); assertTrue(restarted.clearOutput("again", g)); restarted.close()
        }
    }
    @Test fun staleNewResidueRecoversThroughDirectLoadAndSave() {
        val next = nextLedger
        for (kind in residues) {
            val fx = fixture()
            residue(fx, kind); assertArrayEquals("$kind: load", fx.initial, store(fx.dir).load()); assertFalse(fx.pending.exists())
            residue(fx, kind); store(fx.dir).save(next)
            assertFalse("$kind: save", fx.pending.exists()); assertArrayEquals(next, fx.ledger.readBytes())
            assertArrayEquals(next, store(fx.dir).load())
        }
    }
    @Test fun staleNewResidueRecoversThroughAcknowledgeWhichOnlyLoads() {
        nextLedger
        for (kind in residues) {
            val fx = fixture(); val a = admission(fx.cfg, store(fx.dir), fx.backend.client)
            assertTrue(a.refresh()); fx.backend.raw = wire(true); assertTrue(a.refresh())
            val w = a.withdrawals().single(); residue(fx, kind)
            assertTrue("$kind: acknowledge", a.acknowledge(w)); assertFalse(fx.pending.exists()); assertEquals(1, fx.backend.posts.get())
            a.close()
        }
    }
    @Test fun sameJournalObjectRecoversFromResidueThatAppearsMidLife() {
        val next = nextLedger
        val fx = fixture(); val s = store(fx.dir)
        assertArrayEquals(fx.initial, s.load())
        residue(fx, "complete-next"); s.save(next); assertFalse(fx.pending.exists())
        residue(fx, "partial"); s.save(next) // identical bytes plus residue: residue goes, nothing is rewritten
        assertFalse(fx.pending.exists()); assertArrayEquals(next, fx.ledger.readBytes())
    }

    @Test fun newResidueBesideAnInvalidMarkerOrLedgerStillDeniesAndIsRetained() {
        nextLedger
        val damages = listOf("markerMissing", "markerEmpty", "markerPartial", "markerWrongEnrollment", "markerWrongRoute", "markerTrailingByte", "markerIsDirectory",
            "ledgerMissing", "ledgerEmpty", "ledgerCorrupt", "ledgerTruncated", "ledgerTrailingByte", "ledgerDigestFlip", "ledgerBodyFlip", "ledgerV1", "ledgerIsDirectory")
        for (damage in damages) for (kind in listOf("partial", "complete")) {
            val fx = fixture(); val m = fx.marker; val l = fx.ledger
            when (damage) {
                "markerMissing" -> Files.move(m.toPath(), File(fx.dir, "retained-marker").toPath())
                "markerEmpty" -> m.writeBytes(ByteArray(0))
                "markerPartial" -> m.writeBytes(fx.markerBytes.copyOf(10))
                "markerWrongEnrollment" -> m.writeText("reply-enrollment-v1\ncar\nother\n")
                "markerWrongRoute" -> m.writeText("reply-enrollment-v1\nbus\nplayer\n")
                "markerTrailingByte" -> m.writeBytes(fx.markerBytes + 0)
                "markerIsDirectory" -> { m.delete(); m.mkdir() }
                "ledgerMissing" -> Files.move(l.toPath(), File(fx.dir, "retained-lost").toPath())
                "ledgerEmpty" -> l.writeBytes(ByteArray(0))
                "ledgerCorrupt" -> l.writeBytes(byteArrayOf(1, 2, 3))
                "ledgerTruncated" -> l.writeBytes(fx.initial.copyOf(fx.initial.size - 1))
                "ledgerTrailingByte" -> l.writeBytes(fx.initial + 0)
                "ledgerDigestFlip" -> l.writeBytes(fx.initial.copyOf().also { it[it.size - 1] = (it[it.size - 1].toInt() xor 1).toByte() })
                "ledgerBodyFlip" -> l.writeBytes(fx.initial.copyOf().also { it[it.size / 2] = (it[it.size / 2].toInt() xor 1).toByte() })
                "ledgerV1" -> l.writeBytes("reply-ledger-v1".toByteArray())
                "ledgerIsDirectory" -> { l.delete(); l.mkdir() }
            }
            residue(fx, kind)
            assertDenied(fx, "$damage + $kind .new")
            assertTrue("$damage + $kind: .new must be retained as evidence", Files.exists(fx.pending.toPath(), LinkOption.NOFOLLOW_LINKS))
        }
    }
    @Test fun backupAlwaysDeniesWithOrWithoutNewResidueAndIsNeverTouched() {
        nextLedger
        for (withNew in listOf(false, true)) for (backupKind in listOf("partial", "empty", "complete")) {
            val fx = fixture()
            when (backupKind) { "partial" -> fx.backup.writeBytes(fx.initial.copyOf(100)); "empty" -> fx.backup.writeBytes(ByteArray(0)); else -> fx.backup.writeBytes(fx.initial) }
            if (withNew) residue(fx, "complete")
            assertDenied(fx, ".bak($backupKind) withNew=$withNew")
            assertTrue(fx.backup.exists()); assertEquals(withNew, fx.pending.exists())
        }
    }
    @Test fun backupDeniesAcknowledgeAndNoReceiptIsSent() {
        for (withNew in listOf(false, true)) {
            val fx = fixture(); val a = admission(fx.cfg, store(fx.dir), fx.backend.client)
            assertTrue(a.refresh()); fx.backend.raw = wire(true); assertTrue(a.refresh())
            val w = a.withdrawals().single(); fx.backup.writeText("partial"); if (withNew) residue(fx, "partial")
            val before = evidence(fx.dir)
            assertFalse("acknowledge with .bak withNew=$withNew", a.acknowledge(w)); assertEquals(0, fx.backend.posts.get())
            assertEquals(before, evidence(fx.dir)); a.close()
        }
    }
    @Test fun markerOrLedgerDamageDeniesAcknowledgeAndNoReceiptIsSent() {
        for (damage in listOf("markerMissing", "ledgerMissing")) {
            val fx = fixture(); val a = admission(fx.cfg, store(fx.dir), fx.backend.client)
            assertTrue(a.refresh()); fx.backend.raw = wire(true); assertTrue(a.refresh())
            val w = a.withdrawals().single(); residue(fx, "complete")
            Files.move((if (damage == "markerMissing") fx.marker else fx.ledger).toPath(), File(fx.dir, "retained").toPath())
            val before = evidence(fx.dir)
            assertFalse(damage, a.acknowledge(w)); assertEquals(0, fx.backend.posts.get()); assertEquals(before, evidence(fx.dir)); a.close()
        }
    }
    @Test fun nonRegularNewIsDeniedAndRetained() {
        for (kind in listOf("directory", "symlink", "danglingSymlink")) {
            val fx = fixture()
            when (kind) {
                "directory" -> { fx.pending.mkdir(); File(fx.pending, "inner").writeText("x") }
                "symlink" -> Files.createSymbolicLink(fx.pending.toPath(), fx.ledger.toPath())
                else -> Files.createSymbolicLink(fx.pending.toPath(), File(fx.dir, "nowhere").toPath())
            }
            assertDenied(fx, kind)
            assertTrue(kind, Files.exists(fx.pending.toPath(), LinkOption.NOFOLLOW_LINKS))
        }
    }

    @Test fun nonKillFailureBeforeTheRenameRemovesItsOwnNewAndLeavesTheLedgerUntouched() {
        val next = nextLedger; val fx = fixture(); val attempts = AtomicInteger()
        val s = store(fx.dir) { if (attempts.incrementAndGet() == 1) throw IOException("injected EIO") }
        val failure = assertThrows(IOException::class.java) { s.save(next) }
        assertEquals("injected EIO", failure.message)
        assertEquals(1, attempts.get()); assertFalse("failed save left its .new behind", fx.pending.exists())
        assertArrayEquals("failed save changed the committed ledger", fx.initial, fx.ledger.readBytes())
        assertEquals(setOf("withdrawal-ledger", "withdrawal-ledger.enrollment"), fx.dir.list()!!.toSet())
        s.save(next) // not wedged: the very next ordinary save commits
        assertEquals(2, attempts.get()); assertArrayEquals(next, fx.ledger.readBytes()); assertFalse(fx.pending.exists())
        val a = admission(fx.cfg, store(fx.dir), fx.backend.client); assertTrue(a.refresh()); a.close()
    }
    @Test fun nonKillFailureDuringFirstEnrollmentCleansItsNewButStaysPoisoned() {
        val dir = dir(); val gate = gate(); val backend = Backend().apply { raw = wire() }; val cfg = config(gate)
        val s = store(dir) { throw IOException("injected EIO") }
        val validator = ReplyAdmission("car", "player", null, s)
        assertThrows(IOException::class.java) { s.bootstrap { commit -> commit(validator.initialLedger(wire())) } }
        assertEquals(setOf("withdrawal-ledger.enrollment"), dir.list()!!.toSet()) // marker only; no `.new`
        val a = admission(cfg, store(dir), backend.client); assertFalse(a.refresh()); a.close()
        assertThrows(Exception::class.java) { store(dir).load() }
        assertThrows(Exception::class.java) { ReplyPlayerEnrollment.bootstrap(dir, cfg, backend.client, guard()) }
        assertEquals(setOf("withdrawal-ledger.enrollment"), dir.list()!!.toSet())
    }
    @Test fun identicalBytesAreNeitherRewrittenNorFsynced() {
        val next = nextLedger; val fx = fixture(); val commits = AtomicInteger()
        val s = store(fx.dir) { commits.incrementAndGet() }
        val before = Files.readAttributes(fx.ledger.toPath(), BasicFileAttributes::class.java).fileKey()
        s.save(s.load()); s.save(fx.initial)
        assertEquals("unchanged bytes must not reach the commit path", 0, commits.get()); assertFalse(fx.pending.exists())
        assertEquals(before, Files.readAttributes(fx.ledger.toPath(), BasicFileAttributes::class.java).fileKey())
        s.save(next); assertEquals(1, commits.get()); assertArrayEquals(next, fx.ledger.readBytes())
        s.save(next); assertEquals("a repeated identical save is a no-op", 1, commits.get())
        val a = admission(fx.cfg, s, fx.backend.client); assertTrue(a.refresh()); assertTrue(a.refresh())
        assertEquals("unchanged polls must not commit", 1, commits.get()); a.close()
        fx.backend.raw = wire(true); val b = admission(fx.cfg, s, fx.backend.client)
        assertTrue(b.refresh()); assertEquals("a changed snapshot must commit", 2, commits.get()); b.close()
    }

    /** Real SIGKILL of a real JVM running ordinary saves against the real store, repeated. */
    @Test fun processKilledDuringOrdinarySavesNeverWedgesTheJournal() {
        val classpath = listOf(ReplyAdmission::class.java, kotlin.Unit::class.java, OkHttpClient::class.java, Buffer::class.java, JournalKillChild::class.java)
            .map { File(it.protectionDomain!!.codeSource!!.location.toURI()).path }.distinct().joinToString(File.pathSeparator)
        val javaBin = File(System.getProperty("java.home"), "bin/java").path
        val random = java.util.Random(119); val g = generation()
        repeat(10) { trial ->
            val fx = fixture(); val ready = File(fx.dir.parentFile, fx.dir.name + ".ready"); val out = File(fx.dir.parentFile, fx.dir.name + ".out")
            val process = ProcessBuilder(javaBin, "-Xshare:auto", "-XX:TieredStopAtLevel=1", "-cp", classpath,
                JournalKillChild::class.java.name, fx.dir.path, ready.path).redirectErrorStream(true).redirectOutput(out).start()
            try {
                val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
                while (!ready.exists() && System.nanoTime() < deadline) Thread.sleep(2)
                assertTrue("trial $trial: child never started saving: ${out.readText().take(400)}", ready.exists())
                Thread.sleep(random.nextInt(25).toLong(), random.nextInt(1_000_000))
            } finally { process.destroyForcibly(); assertTrue(process.waitFor(10, TimeUnit.SECONDS)) }
            val layout = fx.dir.list()!!.sorted()
            // Ordinary recovery only: no manual step, no bootstrap, no deletion by the test.
            val a = admission(fx.cfg, store(fx.dir), fx.backend.client)
            assertTrue("trial $trial: wedged after kill, layout=$layout", a.refresh())
            assertTrue(a.clearOutput("t", g)); assertTrue(a.reserveOutput("t", g)); assertTrue(a.clearOutput("t", g)); a.close()
            assertEquals("trial $trial", setOf("withdrawal-ledger", "withdrawal-ledger.enrollment"), fx.dir.list()!!.toSet())
            assertThrows("trial $trial: bootstrap must stay refused", Exception::class.java) { ReplyPlayerEnrollment.bootstrap(fx.dir, fx.cfg, fx.backend.client, guard()) }
        }
    }
}

/** Child JVM for the SIGKILL test: reserve/clear ordinary saves in a tight loop until killed. */
object JournalKillChild {
    @JvmStatic fun main(args: Array<String>) {
        val dir = File(args[0]); val ready = File(args[1]); val data = "synthetic".toByteArray()
        val g = Generation("replies", "replies/test.ogg", "g1", digest(data), data.size.toLong(), "2026-12-17T12:00:00.123Z")
        val a = ReplyAdmission("car", "player", null, AtomicAdmissionStore(File(dir, "withdrawal-ledger"), "car", "player"))
        var n = 0
        while (true) {
            check(a.reserveOutput("t", g)); check(a.clearOutput("t", g))
            if (n++ == 2) ready.writeText("ready")
        }
    }
}
