package sh.delo.holocene.replyplayer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.media.MediaPlayer
import android.os.IBinder
import android.util.AtomicFile
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/** Native shell for the JVM-tested ReplyPipeline. Never streams an object URL to
 * MediaPlayer. Rollout must install an authenticated, enrolled authority and
 * explicitly provision its durable journal; null authority denies every edge.
 */
class ReplyWatcherService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var polling: Job? = null
    private val session = ReplyServiceSession()

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PAUSE -> session.pause()
            ACTION_RESUME -> session.resume()
            ACTION_STOP -> { session.close(); stopSelf(); return START_NOT_STICKY }
        }
        startForeground(NOTIF_ID, buildNotification())
        if (polling?.isActive != true) polling = scope.launch { pollLoop() }
        return START_STICKY
    }

    private suspend fun pollLoop() {
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        val http = OkHttpClient.Builder().callTimeout(2, TimeUnit.SECONDS).build()
        // Explicit native Application opt-in only; no UI, Intent or preference enables it.
        val config = try { (application as? ReplyPlayerAuthorityProvider)?.replyPlayerAuthority() } catch (_: Exception) { null }
        val admission = ReplyPlayerComposition.admission(config,
            AtomicAdmissionStore(File(filesDir, "withdrawal-ledger")), http)
        val engine = createPipeline(admission, HttpReplyObjects(http), LocalPlayback(cacheDir), object : PlayedStore {
            override fun contains(generation: String) = generation in (prefs.getStringSet("completed_generations", emptySet()) ?: emptySet())
            override fun latestKey() = prefs.getString("last_played_key", "") ?: ""
            override fun completed(generation: Generation) {
                val completed = (prefs.getStringSet("completed_generations", emptySet()) ?: emptySet()).toMutableSet()
                completed.add(generation.generation)
                check(prefs.edit().putStringSet("completed_generations", completed)
                    .putString("last_played_key", maxOf(latestKey(), generation.key)).commit())
            }
        })
        if (!session.install(engine)) return
        try {
            while (scope.isActive && !session.isStopped) {
                engine.tick(session.paused)
                // Existing poll invocation also refreshes active/preparing audio;
                // no separate timer, daemon, or authority clock is introduced.
                delay(if (engine.hasPlayback) 250L else POLL_MS)
            }
        } finally { session.uninstall(engine) }
    }

    private fun buildNotification(): Notification {
        val channelId = "reply_player"
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(NotificationChannel(channelId, "Reply Player", NotificationManager.IMPORTANCE_LOW))
        val pi = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, channelId).setContentTitle("Reply Player")
            .setContentText("Watching holocene-auto replies").setSmallIcon(android.R.drawable.ic_media_play)
            .setContentIntent(pi).build()
    }
    override fun onDestroy() { session.close(); scope.cancel(); super.onDestroy() }
    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_PAUSE = "sh.delo.holocene.replyplayer.PAUSE"
        const val ACTION_RESUME = "sh.delo.holocene.replyplayer.RESUME"
        const val ACTION_STOP = "sh.delo.holocene.replyplayer.STOP"
        private const val NOTIF_ID = 42
        private const val PREFS = "reply_player"
        private const val POLL_MS = 15_000L
        /** Same composition used by the service, with private test transports. */
        internal fun createPipeline(admission: ReplyAdmission, objects: ReplyObjects, playback: ReplyPlayback, played: PlayedStore,
                                    nowMillis: () -> Long = { System.nanoTime() / 1_000_000 }) =
            ReplyPipeline(admission, objects, playback, played, nowMillis = nowMillis)
    }
}

private class AtomicAdmissionStore(file: File) : AdmissionStore {
    override val coordinationKey: Any = file.canonicalPath
    private val atomic = AtomicFile(file)
    override fun load(): ByteArray = atomic.openRead().use { input ->
        input.readBytesLimited(32 * 1024 * 1024 + 32)
    }
    override fun save(bytes: ByteArray) {
        val out = atomic.startWrite()
        try { out.write(bytes); out.fd.sync(); atomic.finishWrite(out) }
        catch (e: Exception) { atomic.failWrite(out); throw e }
    }
}
private fun java.io.InputStream.readBytesLimited(limit: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream(); val buffer = ByteArray(8192)
    while (true) {
        val n = read(buffer); if (n < 0) break
        require(out.size() + n <= limit); out.write(buffer, 0, n)
    }
    return out.toByteArray()
}
private class HttpReplyObjects(private val http: OkHttpClient) : ReplyObjects {
    private val bucket = "https://s3.delo.sh/holocene-auto"
    private fun get(url: String, limit: Int): ByteArray = http.newCall(Request.Builder().url(url).get().build()).execute().use { r ->
        check(r.isSuccessful); val body = r.body ?: error("missing body")
        body.byteStream().use { it.readBytesLimited(limit) }
    }
    override fun list(): ByteArray {
        val today = SimpleDateFormat("yyyy/MM/dd", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())
        return get("$bucket?list-type=2&prefix=replies/$today/&max-keys=1000", 1024 * 1024)
    }
    override fun raw(key: String): ByteArray {
        identity("replies", key, "download")
        // Encode each segment, so '?' / '#' / '%' in a valid wire key cannot redirect the GET.
        val path = key.split('/').joinToString("/") { java.net.URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
        return get("$bucket/$path", 50 * 1024 * 1024)
    }
}
private class LocalPlayback(private val cache: File) : ReplyPlayback {
    override fun prepare(audio: VerifiedReply): PlaybackHandle = LocalHandle(cache, audio)
}
private class LocalHandle(cache: File, audio: VerifiedReply) : PlaybackHandle {
    private val mp = MediaPlayer()
    private val file = File.createTempFile("reply-", ".ogg", cache)
    @Volatile private var status = PlayerState.PREPARING
    init {
        try {
            check(audio.valid())
            FileOutputStream(file).use { it.write(audio.copyBytes()) }
            // Check the exact final local payload before passing its descriptor to native.
            FileInputStream(file).use { check(VerifiedReply.capture(audio.generation, it.readBytesLimited(50 * 1024 * 1024)) != null) }
            FileInputStream(file).use { mp.setDataSource(it.fd) }
            mp.setOnPreparedListener { if (status == PlayerState.PREPARING) status = PlayerState.READY }
            mp.setOnCompletionListener { status = PlayerState.FINISHED }
            mp.setOnErrorListener { _, _, _ -> status = PlayerState.FAILED; true }
            mp.prepareAsync()
        } catch (e: Exception) {
            // Only confirmed cleanup may remove the write-ahead output intent. If
            // release throws, retain an uncertain intent rather than a false receipt.
            mp.release(); file.delete(); throw QuiescentPreparationFailure(e)
        }
    }
    override fun state() = status
    override fun start() {
        check(status == PlayerState.READY); status = PlayerState.PLAYING
        try { mp.start() } catch (e: Exception) { status = PlayerState.FAILED; throw e }
    }
    override fun stopAndRelease(): Boolean {
        // release tears down decoding even during prepare; no URL/range requests survive.
        mp.release(); status = PlayerState.FINISHED
        file.delete() // local scratch only, never an authority object deletion
        return true
    }
}
