package sh.delo.holocene.auto

/**
 * The tab bar's three destinations. Agent Pad and Wingman share the one [AgentPadHost] WebView (the
 * Wingman tab is the pad URL with `?surface=wingman`); only Diagnostics is a native view. Pure (no
 * android.*) so the navigation rules are JVM tests, same as [PadModes].
 */
enum class PadTab { PAD, WINGMAN, DIAGNOSTICS }

object PadTabs {
    /** Tab order: the pad, its Wingman surface, then the native diagnostics. */
    val ALL: List<PadTab> = listOf(PadTab.PAD, PadTab.WINGMAN, PadTab.DIAGNOSTICS)

    fun title(tab: PadTab): String = when (tab) {
        PadTab.PAD -> "Agent Pad"
        PadTab.WINGMAN -> "Wingman"
        PadTab.DIAGNOSTICS -> "Diagnostics"
    }

    /**
     * Wingman goes everywhere the pad goes: it is the same WebView, and [PadModes] already fails closed
     * to the driving layout for a host that is not provably parked. Diagnostics uses a spoken strategy under restrictions.
     */
    @Suppress("UNUSED_PARAMETER")
    fun allowed(tab: PadTab, mode: PadMode): Boolean = true

    /** The visual tab bar is hidden under restrictions; driving navigation uses SpokenActions instead (see MainActivity.applyMode). */
    fun barVisible(mode: PadMode): Boolean = mode != PadMode.DRIVING
}
