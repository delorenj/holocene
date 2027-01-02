package sh.delo.holocene.auto

/** Coordinates audible admission and ownership of enrollment's wheel menu on the Activity thread. */
internal class EnrollmentWheelCoordinator(
    private val menu: SpokenActions,
    private val speak: (String, () -> Unit) -> Unit,
    private val changed: () -> Unit,
) {
    private var generation = 0L
    private var owned: List<SpokenActions.Item>? = null
    private var admission: (() -> Boolean)? = null

    fun notice(snapshot: EnrollmentSnapshot) {
        speak(snapshot.message + ". Open the menu and choose Wingman for enrollment actions.") { }
    }

    fun interrupt() { generation++; admission = null }

    /** Enrollment's completed guidance admits only its own exact, still-current selection, once. */
    fun canConfirm(): Boolean = isOwned() && admission?.invoke() == true

    fun takeConfirmation(): String? {
        val id = if (canConfirm()) menu.selected?.id else null
        admission = null
        return id
    }

    fun resume(snapshot: EnrollmentSnapshot, eligible: Boolean, stillCurrent: () -> Boolean) {
        if (eligible && snapshot.access != NativeAccessState.AVAILABLE && !menu.open) guidance(snapshot, stillCurrent)
    }

    fun guidance(snapshot: EnrollmentSnapshot, stillCurrent: () -> Boolean) {
        admission = null
        val token = ++generation
        val item = EnrollmentPresentation.spokenItem(snapshot.action)
        speak(snapshot.message + ". Confirm for ${item.label}.") {
            if (token != generation || !stillCurrent() || menu.open) return@speak
            val items = listOf(item)
            owned = items
            menu.enter(items)
            admission = { token == generation && menu.items === items && menu.selected === item && stillCurrent() }
            changed()
        }
    }

    fun isOwned(): Boolean = owned != null && menu.items === owned

    fun closeOwned() {
        interrupt()
        if (isOwned()) { menu.close(); changed() }
        owned = null
    }

    /** Activity completion: the page refresh may reset speech, so it must finish before any result cue. */
    fun completeAfterRefresh(snapshot: EnrollmentSnapshot, refreshVisible: Boolean, eligible: Boolean,
        refresh: () -> Unit, ready: (String) -> Unit, stillCurrent: () -> Boolean) {
        if (refreshVisible) refresh()
        complete(snapshot, eligible, stillCurrent)
        if (eligible && snapshot.access == NativeAccessState.AVAILABLE) ready(snapshot.message)
    }

    fun complete(snapshot: EnrollmentSnapshot, eligible: Boolean, stillCurrent: () -> Boolean) {
        if (snapshot.access == NativeAccessState.AVAILABLE) closeOwned()
        else if (eligible) replaceOwnedGuidance(snapshot, stillCurrent)
    }

    fun replaceOwnedGuidance(snapshot: EnrollmentSnapshot, stillCurrent: () -> Boolean) {
        if (!isOwned()) return
        closeOwned()
        guidance(snapshot, stillCurrent)
    }
}
