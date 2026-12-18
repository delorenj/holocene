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
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/** Real Python Coordinator/Authority/Adapter in private user+network namespaces; no socket or device. */
class ProducerInteropTest {
    private val secret = "synthetic-token-" + "x".repeat(40)
    private fun gate(route: String = "car", enrollment: String = "player", token: String? = secret) =
        ReplyCredentialGate.forScope(route, enrollment).apply { replace(token) }
    private val key = "replies/2026/12/17/a.ogg"
    private val bytes = "synthetic not audio".toByteArray()
    private val stamp = "2026-12-17T12:00:00.123Z"
    private val appDir = File(requireNotNull(System.getProperty("user.dir"))).let { if (File(it, "producer_fixture.py").exists()) it else requireNotNull(it.parentFile) }.canonicalFile
    private val root = Files.createTempDirectory(File(requireNotNull(System.getenv("TMPDIR"))).toPath(), "reply-producer-").toFile()
    private val fixture = File(appDir, "producer_fixture.py").canonicalFile
    private val watcher = File(appDir, "../../services/inbox-watcher").canonicalFile
    private fun python(vararg args: String, input: ByteArray = byteArrayOf()): ByteArray {
        val cmd = mutableListOf("bwrap", "--unshare-user", "--unshare-net", "--die-with-parent",
            "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
            "--proc", "/proc", "--dev", "/dev", "--dir", "/home", "--bind", root.path, "/work",
            "--ro-bind", watcher.path, "/source", "--ro-bind", fixture.path, "/fixture.py",
            "--setenv", "HOME", "/work", "--setenv", "XDG_CONFIG_HOME", "/work", "--setenv", "XDG_CACHE_HOME", "/work",
            "--setenv", "TMPDIR", "/work", "--setenv", "PYTHONPATH", "/source", "--setenv", "PYTHONDONTWRITEBYTECODE", "1",
            "/usr/bin/python3", "/fixture.py")
        cmd.addAll(args)
        val p = ProcessBuilder(cmd).redirectErrorStream(false).start()
        p.outputStream.use { it.write(input) }
        val out = p.inputStream.readBytes(); val err = p.errorStream.readBytes().toString(Charsets.UTF_8)
        check(p.waitFor(10, TimeUnit.SECONDS) && p.exitValue() == 0) { "private producer failed: $err" }
        return out
    }
    private class Store : AdmissionStore {
        @Volatile var data: ByteArray? = null
        override fun load() = data?.copyOf()
        override fun save(bytes: ByteArray) { data = bytes.copyOf() }
    }
    private class Player : ReplyPlayback {
        val handles = CopyOnWriteArrayList<Handle>()
        val payloads = CopyOnWriteArrayList<ByteArray>()
        override fun prepare(audio: VerifiedReply): PlaybackHandle {
            payloads.add(audio.copyBytes()); return Handle().also { handles.add(it) }
        }
    }
    private class Handle : PlaybackHandle {
        @Volatile var status = PlayerState.READY
        @Volatile var releases = 0
        override fun state() = status
        override fun start() { status = PlayerState.PLAYING }
        override fun stopAndRelease(): Boolean { releases++; status = PlayerState.FINISHED; return true }
    }
    private class Played : PlayedStore {
        override fun contains(generation: String) = false
        override fun latestKey() = ""
        override fun completed(generation: Generation) = Unit
    }
    private fun eventually(test: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(15)
        while (!test()) { if (System.nanoTime() > end) fail("condition timed out"); Thread.sleep(10) }
    }
    @Test fun realProducerThroughServiceCompositionStopsAndReceiptsThenReusesSameKey() {
        val first = python("init").toString(Charsets.UTF_8)
        var offline = false
        var replay: ByteArray? = null
        val posts = CopyOnWriteArrayList<Pair<ByteArray, ByteArray>>()
        var receiptGate: (() -> Unit)? = null
        val bridge = Interceptor { chain ->
            val request = chain.request()
            check(request.url.toString() == "https://private.invalid/v1/withdrawal")
            val authorization = request.header("Authorization") ?: ""
            if (offline) throw java.io.IOException("synthetic offline")
            if (request.method == "POST") receiptGate?.invoke()
            val input = Buffer().also { request.body?.writeTo(it) }.readByteArray()
            val result = if (request.method == "GET" && replay != null) replay!!.copyOf()
                         else python(request.method, authorization, input = input)
            if (request.method == "POST") posts.add(input to result)
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(result.toResponseBody()).build()
        }
        val http = OkHttpClient.Builder().addInterceptor(bridge).build()
        val config = ReplyPlayerAuthorityConfig("https://private.invalid/v1/withdrawal", "car", "player", gate())
        val claim = java.util.concurrent.atomic.AtomicBoolean(false)
        ReplyPlayerEnrollment.bootstrap(root, config, http, ReplyFirstEnrollmentGuard { _, _ -> claim.compareAndSet(false, true) })
        fun store() = AtomicAdmissionStore(File(root, "withdrawal-ledger"), "car", "player")
        val player = Player(); val played = Played()
        val objects = object : ReplyObjects {
            override fun list() = "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>$key</Key><Size>${bytes.size}</Size><LastModified>$stamp</LastModified></Contents></ListBucketResult>".toByteArray()
            override fun raw(key: String) = File(root, "object").readBytes()
        }
        fun engine() = ReplyWatcherService.createPipeline(ReplyPlayerComposition.admission(config, store(), http), objects, player, played)
        val session = ReplyServiceSession()
        var p = engine(); assertTrue(session.install(p))
        val stale = python("GET", "Bearer $secret")
        assertEquals(first, p.listing().single().generation.generation)
        p.tick(); eventually { player.handles.isNotEmpty() }; val h = player.handles.first()
        eventually { p.tick(); h.status == PlayerState.PLAYING }
        assertArrayEquals(bytes, player.payloads.first())
        offline = true; p.tick(); eventually { h.releases > 0 }
        assertTrue(posts.isEmpty()); offline = false
        eventually { p.tick(); player.handles.size >= 2 }; val h2 = player.handles.last()
        eventually { p.tick(); h2.status == PlayerState.PLAYING }
        receiptGate = { check(h2.releases > 0 && h2.status == PlayerState.FINISHED) }
        val request = python("withdraw", first).toString(Charsets.UTF_8)
        eventually { p.tick(); posts.isNotEmpty() }
        assertTrue(h2.releases > 0)
        val w = Withdrawal(request, "replies", key, first)
        assertTrue(receiptMatches(posts.first().first, w, "car", "player"))
        assertTrue(receiptMatches(posts.first().second, w, "car", "player"))
        val repeated = HttpReplyAuthority(config, http).receipt(posts.first().first)
        assertArrayEquals(posts.first().second, repeated)
        assertArrayEquals(posts.first().first, posts.last().first)
        val second = python("reuse").toString(Charsets.UTF_8)
        assertNotEquals(first, second)
        session.uninstall(p)
        p = engine(); assertTrue(session.install(p))
        replay = stale; assertTrue(p.listing().isEmpty())
        replay = null; assertEquals(second, p.listing().single().generation.generation)
        eventually { p.tick(); player.handles.size >= 3 }
        val h3 = player.handles.last(); eventually { p.tick(); h3.status == PlayerState.PLAYING }
        assertArrayEquals(bytes, player.payloads.last())
        session.close()
    }
    @Test fun transportEnforcesBearerAndRejectsErrorsRedirectsAndOversize() {
        var code = 200
        var raw = "{}".toByteArray()
        var calls = 0
        val http = OkHttpClient.Builder().addInterceptor(Interceptor { c ->
            calls++
            assertEquals("Bearer $secret", c.request().header("Authorization"))
            assertEquals("no-store", c.request().header("Cache-Control"))
            Response.Builder().request(c.request()).protocol(Protocol.HTTP_1_1).code(code).message("synthetic")
                .header("Location", "https://other.invalid/").body(raw.toResponseBody()).build()
        }).build()
        val config = ReplyPlayerAuthorityConfig("https://private.invalid/v1/withdrawal", "car", "player", gate())
        val authority = HttpReplyAuthority(config, http)
        code = 302
        assertThrows(Exception::class.java) { authority.snapshot() }
        assertEquals(1, calls)
        code = 401
        assertThrows(Exception::class.java) { authority.snapshot() }
        code = 200; raw = ByteArray(1024 * 1024 + 1)
        assertThrows(Exception::class.java) { authority.snapshot() }
        val missing = HttpReplyAuthority(ReplyPlayerAuthorityConfig("https://private.invalid/v1/withdrawal", "car", "player", gate(token = null)), http)
        val before = calls
        assertThrows(Exception::class.java) { missing.snapshot() }
        assertEquals(before, calls)
    }
    @Test fun missingOrInvalidConfigAndForeignScopeDenyWithoutListing() {
        val http = OkHttpClient.Builder().addInterceptor(Interceptor { error("no request expected") }).build()
        for (config in listOf(null, ReplyPlayerAuthorityConfig("http://private.invalid/v1/withdrawal", "car", "player", gate()),
            ReplyPlayerAuthorityConfig("https://private.invalid/other", "car", "player", gate()))) {
            val a = ReplyPlayerComposition.admission(config, Store(), http)
            assertFalse(a.refresh()); a.close()
        }
        val foreign = python("init").toString(Charsets.UTF_8)
        assertTrue(foreign.isNotEmpty())
        val bridge = OkHttpClient.Builder().addInterceptor(Interceptor { c ->
            val raw = python("GET", "Bearer $secret")
            Response.Builder().request(c.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(raw.toResponseBody()).build()
        }).build()
        val a = ReplyPlayerComposition.admission(ReplyPlayerAuthorityConfig("https://private.invalid/v1/withdrawal", "foreign", "player", gate("foreign")), Store(), bridge)
        assertFalse(a.refresh()); a.close()
    }
}
