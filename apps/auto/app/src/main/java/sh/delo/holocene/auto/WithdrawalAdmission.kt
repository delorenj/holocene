package sh.delo.holocene.auto

/** No trusted, generation-bound authority transport is installed yet. Never infer a grant from the page. */
object WithdrawalAdmission {
    fun allows(): Boolean = false
}
