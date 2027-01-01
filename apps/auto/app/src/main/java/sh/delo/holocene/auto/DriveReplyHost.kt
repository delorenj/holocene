package sh.delo.holocene.auto

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.RemoteInput
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Answering an agent while driving without our own microphone (HOLOC-97): one real messaging notification per agent. The
 * car's assistant reads it out, listens with its own microphone, reads the words back and fires REPLY only after a spoken
 * yes. The card says only that the agent replied, never what it said, so no private text reaches the assistant.
 */
internal class DriveReplyHost private constructor(private val context: Context) : DriveReplyPort {
    private val prefs = context.getSharedPreferences("drive-replies", Context.MODE_PRIVATE)
    private val replies = DriveReplies(object : DriveReplies.Store {
        override fun read(): String? = prefs.getString("state", null)
        override fun write(value: String): Boolean = prefs.edit().putString("state", value).commit()
    })
    private val client by lazy { SessionFocusClient.production(context) }
    private val worker = Executors.newSingleThreadExecutor()
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val jobs = context.getSystemService(JobScheduler::class.java)
    @Volatile private var changed: (() -> Unit)? = null

    init {
        notifications.createNotificationChannel(NotificationChannel(CHANNEL, "Agent replies", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Answer an agent with the car's voice assistant while driving"
            setSound(null, null) // the agent's spoken reply was the alert; a chime would only land on the next one
        })
    }

    private fun microphoneGranted() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun notificationsAllowed(): Boolean = notifications.areNotificationsEnabled() &&
        notifications.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE

    override fun offer(json: String) {
        // A grant records our own audio exactly as before, and a card nobody can see is never counted as an offer.
        if (microphoneGranted() || !notificationsAllowed()) return
        val offer = try {
            val o = org.json.JSONObject(json)
            replies.offer(o.getString("memo_id"), o.getString("reply_key"), o.getString("agent"), o.getString("agent_name"),
                o.getString("device"), o.getLong("replied_at"), System.currentTimeMillis())
        } catch (_: org.json.JSONException) { null } ?: return
        post(offer)
    }

    override fun withdraw(replyKey: String) { replies.close(replyKey)?.let { takeDown(it) } }
    override fun pending(): String = replies.pending(System.currentTimeMillis())
    override fun acknowledge(memoId: String) = replies.acknowledge(memoId)

    override fun watch(changed: () -> Unit) {
        this.changed = changed
        refresh()
        if (replies.unsent().isNotEmpty()) worker.execute { deliver(null) }
    }

    /** A newer screen may already be watching; only its own watcher leaves with it. */
    override fun unwatch(changed: () -> Unit) { if (this.changed === changed) this.changed = null }

    /** The microphone grant may have changed while another screen was in front. */
    fun refresh() { if (microphoneGranted()) replies.closeAll().forEach { notifications.cancel(card(it), CARD) } }

    /** The sentence that tells the driver how to answer now, only while such a card is really posted. */
    fun hint(): String? {
        val shown = notifications.activeNotifications.filter { it.id == CARD }.map { it.tag }.toSet()
        return replies.openOffers(System.currentTimeMillis()).firstOrNull { card(it.agent) in shown }?.let { DriveReplies.hint(it.agentName) }
    }

    /** The answer is stored before anything else happens. False when there is nothing to send. */
    fun answered(requestId: String, words: String): Boolean {
        val offer = replies.find(requestId)
        // The retry job comes first: if the process dies right after the words are stored, something still sends them.
        // Without a stored answer that job finds nothing to do.
        val now = System.currentTimeMillis()
        offer?.takeIf { it.state == DriveReplies.State.OPEN || it.state == DriveReplies.State.CLOSED }?.let { schedule(it.copy(spokenAt = now), null) }
        return when (replies.answer(requestId, words, now)) {
            DriveReplies.Answer.STORED -> { offer?.let { takeDown(it.agent) }; true }
            DriveReplies.Answer.REPEATED -> false
            DriveReplies.Answer.REFUSED -> { notSent(offer); false }
        }
    }

    /** First attempt now, within the time a broadcast has; the job behind it finishes the work if the process does not. */
    fun sendNow(done: () -> Unit) {
        val ended = AtomicBoolean()
        val finish = { if (ended.compareAndSet(false, true)) done() }
        Handler(Looper.getMainLooper()).postDelayed({ finish() }, BROADCAST_BUDGET_MS)
        worker.execute { deliver(null); finish() }
    }

    fun sendFromJob(running: Int, done: () -> Unit) = worker.execute { deliver(running); done() }

    private fun deliver(running: Int?) {
        for (offer in replies.unsent()) {
            try { deliver(offer) } catch (e: RuntimeException) { Log.w(TAG, "Answer not delivered yet: ${e.javaClass.simpleName}") }
        }
        val left = replies.unsent()
        if (left.isEmpty()) JOBS.filter { it != running }.forEach { jobs.cancel(it) }
        else schedule(left.maxBy { it.spokenAt }, running)
    }

    private fun deliver(offer: DriveReplies.Offer) {
        // Checked before the send as well as after it: words that are 15 minutes old are no longer an answer.
        if (DriveReplies.overdue(offer, System.currentTimeMillis())) { fail(offer); return }
        val answer = client.request("POST", DriveReplies.PATH, offer.body, null)
        when (DriveReplies.outcome(answer?.status)) {
            DriveReplies.Outcome.RETRY -> Unit
            DriveReplies.Outcome.REFUSED -> fail(offer)
            DriveReplies.Outcome.ACCEPTED -> {
                val memo = try {
                    val o = org.json.JSONObject(answer?.body.orEmpty())
                    DriveReplies.Sent(o.getString("memo_id"), o.getString("key"), o.getString("agent"), o.getString("agent_name"), offer.spokenAt)
                } catch (_: org.json.JSONException) { return } // unreadable receipt: the same bytes again answer "duplicate"
                if (replies.accepted(offer.requestId, memo)) changed?.invoke()
            }
        }
    }

    private fun fail(offer: DriveReplies.Offer) { if (replies.failed(offer.requestId)) notSent(offer) }

    /** One-shot, never periodic. The deadline runs it without a network too, so an answer that cannot go out is reported. */
    private fun schedule(offer: DriveReplies.Offer, running: Int?) {
        val now = System.currentTimeMillis()
        val wait = DriveReplies.retryDelay(offer, now)
        val last = (offer.spokenAt + DriveReplies.SEND_LIFETIME_MS + 1_000L - now).coerceAtLeast(wait + 1_000L)
        // The running job must not replace itself: that would stop it. Two ids take turns.
        val id = JOBS.first { it != running }
        jobs.schedule(JobInfo.Builder(id, ComponentName(context, DriveReplyJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setMinimumLatency(wait).setOverrideDeadline(last).build())
    }

    /** The agent's card goes, unless a newer reply of the same agent is what it shows. */
    private fun takeDown(agent: String) {
        val current = replies.card(agent, System.currentTimeMillis())
        val shown = notifications.activeNotifications.firstOrNull { it.id == CARD && it.tag == card(agent) } ?: return
        if (current == null || shown.notification.extras.getString(EXTRA_REQUEST) != current.requestId) notifications.cancel(card(agent), CARD)
    }

    private fun action(offer: DriveReplies.Offer, name: String): PendingIntent {
        // The identifier keeps every offer's intent its own: an older card still in the assistant's hands answers its own reply.
        val intent = Intent(context, DriveReplyReceiver::class.java).setAction(name).setIdentifier(offer.requestId)
        val mutability = if (name == ACTION_REPLY) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or mutability)
    }

    private fun post(offer: DriveReplies.Offer) {
        // Without this the car shows two plain buttons and Reply arrives with no words.
        val quiet = Bundle().apply { putBoolean("android.support.action.showsUserInterface", false) }
        val reply = Notification.Action.Builder(null, "Reply", action(offer, ACTION_REPLY)).addExtras(quiet)
            .setSemanticAction(Notification.Action.SEMANTIC_ACTION_REPLY)
            .addRemoteInput(RemoteInput.Builder(KEY_WORDS).setLabel("Reply").build()).build()
        val read = Notification.Action.Builder(null, "Mark as read", action(offer, ACTION_READ)).addExtras(quiet)
            .setSemanticAction(Notification.Action.SEMANTIC_ACTION_MARK_AS_READ).build()
        val time = android.text.format.DateFormat.getTimeFormat(context).format(java.util.Date(offer.repliedAt))
        val agent = Person.Builder().setName(offer.agentName).setKey(offer.agent).build()
        val style = Notification.MessagingStyle(Person.Builder().setName("You").setKey("me").build())
            .addMessage(DriveReplies.notice(time), offer.repliedAt, agent)
        notifications.cancel(offer.agent, FAILURE)
        notifications.notify(card(offer.agent), CARD, Notification.Builder(context, CHANNEL).setSmallIcon(android.R.drawable.sym_action_chat)
            .setCategory(Notification.CATEGORY_MESSAGE).setStyle(style).addAction(reply).addAction(read)
            .addExtras(Bundle().apply { putString(EXTRA_REQUEST, offer.requestId) })
            .setTimeoutAfter((offer.repliedAt + DriveReplies.OFFER_LIFETIME_MS - System.currentTimeMillis()).coerceAtLeast(1L)).build())
    }

    private fun notSent(offer: DriveReplies.Offer?) {
        notifications.notify(offer?.agent, FAILURE, Notification.Builder(context, CHANNEL).setSmallIcon(android.R.drawable.stat_notify_error)
            .setContentTitle("Holocene Auto").setContentText(DriveReplies.notSent(offer?.agentName))
            .setCategory(Notification.CATEGORY_ERROR).setTimeoutAfter(DriveReplies.OFFER_LIFETIME_MS).build())
    }

    companion object {
        const val ACTION_READ = "sh.delo.holocene.auto.DRIVE_READ"
        const val ACTION_REPLY = "sh.delo.holocene.auto.DRIVE_REPLY"
        const val KEY_WORDS = "reply_text"
        private const val TAG = "HoloceneDriveReply"
        private const val CHANNEL = "agent-replies"
        private const val EXTRA_REQUEST = "sh.delo.holocene.auto.request"
        private const val CARD = 97
        private const val FAILURE = 98
        private const val BROADCAST_BUDGET_MS = 8_000L
        private val JOBS = listOf(9701, 9702)
        private fun card(agent: String) = "reply:$agent"
        @Volatile private var instance: DriveReplyHost? = null
        @Synchronized fun from(context: Context): DriveReplyHost =
            instance ?: DriveReplyHost(context.applicationContext).also { instance = it }
    }
}

/** Unexported: only the card's own intents reach it. */
class DriveReplyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // The assistant marks a message read BEFORE it asks for the answer, so READ changes nothing.
        if (intent.action != DriveReplyHost.ACTION_REPLY) return
        val request = intent.identifier ?: return
        val words = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(DriveReplyHost.KEY_WORDS)?.toString() ?: return
        val host = DriveReplyHost.from(context)
        if (!host.answered(request, words)) return
        val pending = goAsync()
        host.sendNow { pending.finish() }
    }
}

/** One delayed attempt for an answer that could not be sent at once. */
class DriveReplyJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        DriveReplyHost.from(this).sendFromJob(params.jobId) { jobFinished(params, false) }
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean = true
}
