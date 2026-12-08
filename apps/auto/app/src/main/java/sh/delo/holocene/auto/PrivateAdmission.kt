package sh.delo.holocene.auto

/** Admission decisions and their exact deadline transitions are supplied by the shared JS callhold owner.
 * Native does not reinterpret provider call/presence data. It enforces that admission at every queue/chunk boundary.
 */
class PrivateAdmission {
    data class Transition(val at: Long, val allowed: Boolean)
    private var ready = false
    private var initial = false
    private var transitions = emptyList<Transition>()
    fun update(ready: Boolean, allowed: Boolean, transitions: List<Transition>) {
        this.ready = ready
        initial = allowed
        this.transitions = transitions.sortedBy { it.at }
    }
    fun allows(now: Long): Boolean = ready && (transitions.lastOrNull { it.at <= now }?.allowed ?: initial)
}
