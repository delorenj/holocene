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
