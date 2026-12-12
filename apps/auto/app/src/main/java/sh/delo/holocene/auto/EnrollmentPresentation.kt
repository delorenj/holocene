package sh.delo.holocene.auto

/** Native-only presentation; the enrollment code never enters the WebView. */
internal enum class NativeAccessState { AVAILABLE, ENROLLMENT_NEEDED, RECOVERY_NEEDED }

internal object EnrollmentPresentation {
    const val NEEDED = "This install is not enrolled yet"
    fun message(access: NativeAccessState, view: EnrollmentView): String = when (access) {
        NativeAccessState.AVAILABLE -> "Enrollment complete. Private features are ready."
        NativeAccessState.RECOVERY_NEEDED -> "Enrollment credentials are unavailable. Operator recovery may be required; private features remain unavailable."
        NativeAccessState.ENROLLMENT_NEEDED -> when (view.phase) {
            EnrollmentPhase.PENDING -> code(view.code)
            EnrollmentPhase.RETRY -> if (view.code != null) code(view.code) else "$NEEDED. Enrollment service could not be reached. Start enrollment again."
            EnrollmentPhase.UNAVAILABLE -> "$NEEDED. Enrollment service is unavailable. Contact the operator."
            EnrollmentPhase.DENIED -> "$NEEDED. Enrollment was denied. Contact the operator."
            EnrollmentPhase.EXPIRED -> "$NEEDED. Enrollment expired. Contact the operator to reset the request."
            EnrollmentPhase.INVALID_RESPONSE -> "$NEEDED. Enrollment service returned an invalid response. Contact the operator."
            EnrollmentPhase.STORAGE_UNUSABLE, EnrollmentPhase.IDENTITY_UNUSABLE, EnrollmentPhase.RECOVERY_REQUIRED, EnrollmentPhase.RESET_REQUIRED ->
                "Enrollment needs operator recovery. Private features remain unavailable."
            else -> "$NEEDED. Start enrollment, then approve the short code on your phone."
        }
    }
    private fun code(code: String?): String = if (code == null) "$NEEDED. Enrollment code unavailable; contact the operator."
        else "$NEEDED. On your phone open holocene dot delo dot sh slash auto slash enroll and approve code ${code.toCharArray().joinToString(" ")}. Then check enrollment."
    fun checkAction(view: EnrollmentView): Boolean = view.code != null || view.phase == EnrollmentPhase.RECOVERY_REQUIRED
}
