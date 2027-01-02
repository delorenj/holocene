package sh.delo.holocene.auto

import android.content.Context
import java.util.concurrent.Executor

/** Called from the framework-stub probe, never from the Android JUnit runner. */
internal class SummaryHostFixture(context: Context) {
    private val wall = System.currentTimeMillis()
    private val clock = object : WithdrawalClock {
        override fun wallMillis() = wall
        override fun elapsedMillis() = 1000L
    }
    val bytes = "private-summary-fixture".toByteArray()
    val generation = Fx.generation("g1", "summary/private.ogg", bytes)
    private val wire = """{"version":"earshot-withdrawal.v2","route_id":"car","enrollment_id":"device","installation_id":"installation","revision":1,"issued_at":$wall,"current_until":${wall + 5000},"active":[{"channel":"summary","key":"${generation.key}","generation":"g1","sha256":"${Fx.sha(bytes)}","size":${bytes.size},"published_at":"2026-12-17T00:00:00Z","expires_at":${wall / 1000 + 120}}],"withdrawals":[]}"""
    private val source = object : AutoWithdrawalSource {
        override val routeId = "car"; override val enrollmentId = "device"
        override val wireVersion = "earshot-withdrawal.v2"; override val installationId = "installation"
        override fun snapshot(): String? = null
        override fun timedSnapshot() = TimedWithdrawalSnapshot(wire, WithdrawalTiming.start(clock))
        override fun receipt(value: NativeWithdrawalReceipt) = true
    }
    private val store = object : AutoWithdrawalStore {
        override val coordinationKey = Any()
        var data = AutoWithdrawalJournal.initialBytes("car", "device")
        override fun load() = data.copyOf()
        override fun save(bytes: ByteArray) { data = bytes.copyOf() }
    }
    val controller = AutoWithdrawalController(AutoWithdrawalJournal(source, store), "car", "device", Fx.inline, Fx.inline,
        object : WithdrawalDeadlineScheduler { override fun after(millis: Long, action: () -> Unit): () -> Unit = {} })
    val main = Main()
    val backend = FakeBackend()
    val player = ReplyPlayer(backend, { 0L }, Executor { it.run() }, main.post)
    val host = SpeechHost(context, controller)
    val arbiter = host.arbiter
    val path = NativeAudioPath(arbiter, controller, player, main.post, RetiredControllers())
    val phases = mutableListOf<String>()
    init {
        set("player", player); set("audio", path)
        arbiter.privateAllowed = { true }
        host.onGovernedSummaryPhase = { page, request, handle, phase -> phases.add("$page:$request:$handle:$phase") }
        val clip = SpeechHost::class.java.getDeclaredMethod("onClip", String::class.java, String::class.java, String::class.java).also { it.isAccessible = true }
        player.onPhase = { id, phase, detail -> clip.invoke(host, id, phase, detail) }
        controller.bootstrap(); settle()
    }
    private fun set(name: String, value: Any) { SpeechHost::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(host, value) }
    fun settle() { repeat(4) { main.pump() } }
    fun offer(page: String, request: String): String = host.governedSummaryAttempts.offer(page, request, bytes, "ogg", generation)!!
    fun cancel(page: String, id: String) { host.governedSummaryAttempts.cancel(page, id) }
    fun phases(id: String): List<String> = phases.filter { it.contains(":$id:") }.map { it.substringAfterLast(':') }
    fun complete(n: Int) { backend.clips[n].complete(); settle() }
    fun count() = backend.clips.size
    fun focusCallback(): (Int) -> Unit = backend.focusCallback!!
    fun prepared(n: Int) { backend.clips[n].reportPrepared(); settle() }
    fun starts(n: Int) = backend.clips[n].started.get()
    fun releases(n: Int) = backend.clips[n].releases.get()
    fun metadata(): String = """{"generation_id":"${generation.generationId}","key":"${generation.key}","sha256":"${generation.sha256}","size":${generation.size},"route_id":"car","enrollment_id":"device","revision":0}"""
    fun encoded(): String = java.util.Base64.getEncoder().encodeToString(bytes)
    fun allow() { arbiter.privateAllowed = { true } }
    fun advance() { arbiter.tick(); settle() }
    fun verify(): String {
        val old = offer("old", "same"); settle()
        check(phases(old) == listOf("reserved", "started")) { "old=${phases(old)}" }
        check(count() == 1)
        cancel("old", old); settle()
        check(phases(old) == listOf("reserved", "started", "cancelled"))
        android.os.SystemClock::class.java.getField("now").setLong(null, 10000L)
        advance()
        val next = offer("new", "same"); settle()
        check(arbiter.current?.id == next) { "next did not start: ${phases(next)}" }
        cancel("old", next); cancel("old", old); complete(0)
        check(arbiter.current?.id == next)
        complete(1)
        check(phases(next) == listOf("reserved", "started", "ended")) { "next=${phases(next)}" }
        val interrupted = offer("new", "recorded"); settle()
        check(phases(interrupted) == listOf("reserved", "started"))
        host.recordingStarted(); settle()
        check(phases(interrupted) == listOf("reserved", "started", "cancelled"))
        host.recordingEnded()
        android.os.SystemClock::class.java.getField("now").setLong(null, 20000L)
        advance()
        val successor = offer("new", "recorded"); settle()
        complete(2); cancel("new", interrupted)
        check(arbiter.current?.id == successor)
        complete(3)
        check(phases(successor) == listOf("reserved", "started", "ended"))
        check(phases.none { it.contains("private-summary-fixture") || it.contains(generation.key) })
        return "real SpeechHost summary attempt same-key cancellation and stale completion"
    }
}

/**
 * The lifecycle join attaches ONLY fake transport/storage/player effects to the onCreate-owned SpeechHost.
 * In particular it does not replace privateAllowed, completion, page trust, or either governed attempt owner.
 */
internal class LifecyclePlaybackFixture(private val host: SpeechHost, pad: AgentPadHost) {
    private val bytes = "lifecycle-playback-fixture".toByteArray()
    private val replyKey = "replies/2027/01/01/000000Z-alpha-f753985b-d3fb-5836-9db4-f9fb8e7dbe6b.ogg"
    private val expires = System.currentTimeMillis() / 1000 + 600
    private val main = Main()
    private val backend = FakeBackend()
    private val player = ReplyPlayer(backend, { System.currentTimeMillis() }, Executor { it.run() }, main.post)
    val requests = mutableListOf<String>()
    private val source = object : AutoWithdrawalSource {
        override val routeId = "car"; override val enrollmentId = "device"
        override val wireVersion = "earshot-withdrawal.v2"; override val installationId = "installation"
        override fun snapshot(): String? = null
        override fun timedSnapshot(): TimedWithdrawalSnapshot {
            val now = System.currentTimeMillis()
            val active = listOf("summary" to "summary/lifecycle.ogg", "replies" to replyKey).joinToString(",") { (channel, key) ->
                """{"channel":"$channel","key":"$key","generation":"${if (channel == "summary") "s1" else "r1"}","sha256":"${Fx.sha(bytes)}","size":${bytes.size},"published_at":"2027-01-01T00:00:00Z"${if (channel == "summary") ",\"expires_at\":$expires" else ""}}"""
            }
            return TimedWithdrawalSnapshot("""{"version":"earshot-withdrawal.v2","route_id":"car","enrollment_id":"device","installation_id":"installation","revision":1,"issued_at":$now,"current_until":${now + 5000},"active":[$active],"withdrawals":[]}""", WithdrawalTiming.start(object : WithdrawalClock { override fun wallMillis() = System.currentTimeMillis(); override fun elapsedMillis() = android.os.SystemClock.elapsedRealtime() }))
        }
        override fun receipt(value: NativeWithdrawalReceipt) = true
    }
    private val store = object : AutoWithdrawalStore {
        override val coordinationKey = Any()
        private var data = AutoWithdrawalJournal.initialBytes("car", "device")
        override fun load() = data.copyOf()
        override fun save(bytes: ByteArray) { data = bytes.copyOf() }
    }
    private val controller = AutoWithdrawalController(AutoWithdrawalJournal(source, store), "car", "device", Fx.inline, Fx.inline,
        object : WithdrawalDeadlineScheduler { override fun after(millis: Long, action: () -> Unit): () -> Unit = {} })
    init {
        NativeWithdrawal.install(NativeWithdrawalProvider { controller })
        set(host, "player", player)
        set(host, "audio", NativeAudioPath(host.arbiter, controller, player, main.post, NativeWithdrawal.retired))
        val clip = SpeechHost::class.java.getDeclaredMethod("onClip", String::class.java, String::class.java, String::class.java).also { it.isAccessible = true }
        player.onPhase = { id, phase, detail -> clip.invoke(host, id, phase, detail) }
        controller.bootstrap(); settle()
        // Preserve the production PadDigestBridge (including selection, freshness, trust and playback lambdas).
        val bridge = AgentPadHost::class.java.getDeclaredField("digestBridge").also { it.isAccessible = true }.get(pad)!!
        set(bridge, "fetch", { path: String ->
            requests.add(path)
            PadDigestPayload("alpha", "available", "session-159", "a".repeat(64),
                java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC).toString(), "Fixture session summary.",
                if (path.startsWith("/v1/pad-summary?")) bytes else null, System.currentTimeMillis() + 60_000)
        })
        set(pad, "digestWorker", object : java.util.concurrent.ThreadPoolExecutor(1, 1, 0, java.util.concurrent.TimeUnit.MILLISECONDS,
            java.util.concurrent.ArrayBlockingQueue(2)) { override fun execute(command: Runnable) { command.run() } })
    }
    private fun set(target: Any, name: String, value: Any) { target.javaClass.getDeclaredField(name).also { it.isAccessible = true }.set(target, value) }
    fun settle() { repeat(8) { main.pump() } }
    fun count() = backend.clips.size
    fun starts(n: Int) = backend.clips[n].started.get()
    fun complete(n: Int) { backend.clips[n].complete(); settle() }
    fun encoded() = java.util.Base64.getEncoder().encodeToString(bytes)
    fun replyKey() = replyKey
    fun metadata(reply: Boolean): String =
        """{"generation_id":"${if (reply) "r1" else "s1"}","key":"${if (reply) replyKey else "summary/lifecycle.ogg"}","sha256":"${Fx.sha(bytes)}","size":${bytes.size},"route_id":"car","enrollment_id":"device","revision":0}"""
}
