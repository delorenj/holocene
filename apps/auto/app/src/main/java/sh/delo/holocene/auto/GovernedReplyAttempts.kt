package sh.delo.holocene.auto

import java.util.UUID

/** Main-thread owner of private, generation-bound governed REPLY attempts; not a Summary admission authority. */
internal class GovernedReplyAttempts(
    private val allowed: () -> Boolean,
    private val reserve: (String, ByteArray, String, AudioGeneration?, () -> Boolean, (String) -> Unit) -> Unit,
    private val stop: (String) -> Unit,
    private val emit: (String, String, String, String) -> Unit,
) {
    private class Attempt(val page: String, val request: String, val handle: String)
    private val active = LinkedHashMap<String, Attempt>()

    fun offer(page: String, request: String, bytes: ByteArray, ext: String, generation: AudioGeneration?): String? {
        if (!request.matches(Regex("[A-Za-z0-9_-]{1,80}")) || active.values.any { it.page == page && it.request == request }) return null
        val handle = "attempt-${UUID.randomUUID()}"
        val a = Attempt(page, request, handle)
        active[handle] = a
        // Acceptance of a handle never means that authority, privacy, queue or player admission succeeded.
        emit(page, request, handle, "reserved")
        if (!allowed()) { terminal(a, "unavailable"); return handle }
        reserve(handle, bytes, ext, generation, { active[handle] === a && allowed() }) { terminal(a, "unavailable") }
        return handle
    }

    private fun terminal(a: Attempt, phase: String) {
        if (active.remove(a.handle) !== a) return
        emit(a.page, a.request, a.handle, phase)
    }

    fun phase(handle: String, phase: String): Boolean {
        val a = active[handle] ?: return false
        when (phase) {
            "started" -> emit(a.page, a.request, handle, "started")
            "ended" -> terminal(a, "ended")
            "error" -> terminal(a, "unavailable")
        }
        return true
    }

    fun decision(d: SpeechDecision) {
        val a = active[d.id] ?: return
        if (d.action == "halt" || d.action == "drop" || (d.action == "end" && d.reason.isNotEmpty())) terminal(a, "interrupted")
    }

    fun cancel(page: String, handle: String) {
        val a = active[handle] ?: return
        if (a.page != page) return
        terminal(a, "cancelled")
        stop(handle)
    }

    fun cancelHandle(handle: String) {
        val a = active[handle] ?: return
        cancel(a.page, handle)
    }

    private fun cancelSelected(attempts: List<Attempt>) {
        // Revoke every selected permit before stopping any current item: stop can pump the queue synchronously.
        attempts.forEach { terminal(it, "cancelled") }
        attempts.forEach { stop(it.handle) }
    }

    fun cancelPage(page: String) {
        cancelSelected(active.values.filter { it.page == page })
    }

    fun cancelAll() {
        cancelSelected(active.values.toList())
    }
}
