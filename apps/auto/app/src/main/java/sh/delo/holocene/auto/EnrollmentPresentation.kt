package sh.delo.holocene.auto

/** Native-only UI model. No bearer, proof, request id or code crosses into the WebView. */
internal enum class NativeAccessState { AVAILABLE, ENROLLMENT_NEEDED, RECOVERY_NEEDED }
internal enum class EnrollmentAction { START, CHECK, RESET, NONE }

internal object EnrollmentPresentation {
    const val NEEDED = "This install is not enrolled yet"
    fun access(credentialAvailable: Boolean, stage: CustodyStage?, readable: Boolean): NativeAccessState = when {
        credentialAvailable -> NativeAccessState.AVAILABLE
        !readable -> NativeAccessState.RECOVERY_NEEDED
        stage == null || stage == CustodyStage.READY || stage == CustodyStage.PENDING -> NativeAccessState.ENROLLMENT_NEEDED
        else -> NativeAccessState.RECOVERY_NEEDED
    }
    fun action(access: NativeAccessState, phase: EnrollmentPhase, stage: CustodyStage?): EnrollmentAction = when {
        access == NativeAccessState.AVAILABLE -> EnrollmentAction.NONE
        stage in setOf(CustodyStage.UNCERTAIN, CustodyStage.RECOVERY) -> EnrollmentAction.CHECK
        phase == EnrollmentPhase.RECOVERY_REQUIRED -> EnrollmentAction.CHECK
        stage == CustodyStage.PENDING -> EnrollmentAction.CHECK
        stage in setOf(CustodyStage.CONFIRMING, CustodyStage.CHALLENGED, CustodyStage.ABANDONED, CustodyStage.RESETTING) -> EnrollmentAction.RESET
        phase in setOf(EnrollmentPhase.RESET_REQUIRED, EnrollmentPhase.IDENTITY_UNUSABLE) -> EnrollmentAction.RESET
        phase == EnrollmentPhase.STORAGE_UNUSABLE || stage == CustodyStage.ENROLLED -> EnrollmentAction.NONE
        access == NativeAccessState.RECOVERY_NEEDED -> EnrollmentAction.NONE
        else -> EnrollmentAction.START
    }
    fun spokenItem(action: EnrollmentAction): SpokenActions.Item = SpokenActions.Item(when (action) {
        EnrollmentAction.START -> "enrollment-start"
        EnrollmentAction.CHECK -> "enrollment-check"
        EnrollmentAction.RESET -> "enrollment-reset"
        EnrollmentAction.NONE -> "enrollment-help"
    }, label(action))
    fun label(action: EnrollmentAction): String = when (action) {
        EnrollmentAction.START -> "Start enrollment"
        EnrollmentAction.CHECK -> "Check enrollment"
        EnrollmentAction.RESET -> "Reset enrollment request"
        EnrollmentAction.NONE -> "Enrollment help"
    }
    fun message(access: NativeAccessState, view: EnrollmentView, action: EnrollmentAction): String {
        if (access == NativeAccessState.AVAILABLE) return "Private features are ready."
        if (action == EnrollmentAction.RESET) {
            val outcome = when (view.phase) {
                EnrollmentPhase.DENIED -> "Enrollment was denied. "
                EnrollmentPhase.EXPIRED -> "Enrollment expired. "
                else -> ""
            }
            return outcome + "Enrollment needs a local reset before starting again. Confirm reset to continue. Unresolved issuance cannot be reset."
        }
        if (access == NativeAccessState.RECOVERY_NEEDED) return if (action == EnrollmentAction.CHECK)
            "Enrollment needs recovery. Check enrollment status; contact the operator if recovery is still required. Private features remain unavailable."
        else "Enrollment credentials are unavailable. Contact the operator for recovery. Private features remain unavailable."
        val next = when (view.phase) {
            EnrollmentPhase.PENDING -> code(view.code)
            EnrollmentPhase.RETRY -> if (view.code != null) "Enrollment status check failed. Retry check enrollment. ${code(view.code)}" else "Enrollment service could not be reached. Start enrollment again."
            EnrollmentPhase.UNAVAILABLE -> "Enrollment service is unavailable. Contact the operator."
            EnrollmentPhase.DENIED -> "Enrollment was denied. Contact the operator."
            EnrollmentPhase.EXPIRED -> "Enrollment expired. Contact the operator."
            EnrollmentPhase.INVALID_RESPONSE -> "Enrollment service returned an invalid response. Contact the operator."
            else -> "Start enrollment, then approve the short code on your phone."
        }
        return "$NEEDED. $next"
    }
    private fun code(code: String?): String = if (code == null) "Enrollment code unavailable; contact the operator."
        else "On your phone open holocene dot delo dot sh slash auto slash enroll and approve code ${code.toCharArray().joinToString(" ")}. Then check enrollment."
}

internal data class EnrollmentSnapshot(val access: NativeAccessState, val view: EnrollmentView, val stage: CustodyStage?) {
    val action get() = EnrollmentPresentation.action(access, view.phase, stage)
    val message get() = EnrollmentPresentation.message(access, view, action)
}

/** Shared production seam, also used with real controller/store/client fixtures. */
internal class EnrollmentCoordinator(private val resolver: CredentialResolver, private val store: EncryptedCredentialStore,
    private val controller: AutoEnrollmentController) {
    fun snapshot(): EnrollmentSnapshot {
        val view = controller.state()
        if (resolver.resolve() != null) return EnrollmentSnapshot(NativeAccessState.AVAILABLE, view, null)
        return try {
            val stage = store.custody()?.stage
            val readable = store.read() !is EnrolledCredential.Unusable ||
                (stage == CustodyStage.READY && store.ready()) || stage in setOf(CustodyStage.PENDING, CustodyStage.UNCERTAIN, CustodyStage.RECOVERY, CustodyStage.RESETTING, CustodyStage.ABANDONED, CustodyStage.CONFIRMING, CustodyStage.CHALLENGED)
            EnrollmentSnapshot(EnrollmentPresentation.access(false, stage, readable), view, stage)
        } catch (_: Exception) { EnrollmentSnapshot(NativeAccessState.RECOVERY_NEEDED, view, null) }
    }
    fun perform(action: EnrollmentAction) {
        if (action == EnrollmentAction.NONE || snapshot().action != action) return
        when (action) {
            EnrollmentAction.START -> controller.start()
            EnrollmentAction.CHECK -> controller.check()
            EnrollmentAction.RESET -> controller.resetDamagedIdentity()
            EnrollmentAction.NONE -> Unit
        }
    }
}
