package sh.delo.holocene.auto

import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** One cancellable deadline for a live authenticated lease, NOT a refresh/polling clock. */
internal fun interface WithdrawalDeadlineScheduler {
    fun after(millis: Long, action: () -> Unit): () -> Unit
}

internal object NativeWithdrawalDeadlines : WithdrawalDeadlineScheduler {
    private val executor by lazy {
        Executors.newSingleThreadScheduledExecutor { job ->
            Thread(job, "auto-withdrawal-deadline").apply { isDaemon = true }
        }
    }
    override fun after(millis: Long, action: () -> Unit): () -> Unit {
        val future = executor.schedule(action, millis, TimeUnit.MILLISECONDS)
        return { future.cancel(false); Unit }
    }
}
