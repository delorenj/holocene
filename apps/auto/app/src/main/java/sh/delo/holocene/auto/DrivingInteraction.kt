package sh.delo.holocene.auto

/** One nonvisual strategy for existing operations. The Activity supplies effects, never menu policy. */
class SpokenActions {
    data class Item(val id: String, val label: String)
    var items: List<Item> = emptyList()
        private set
    var index = 0
        private set
    val open: Boolean get() = items.isNotEmpty()
    val selected: Item? get() = items.getOrNull(index)

    fun enter(next: List<Item>): String {
        items = next
        index = 0
        return selected?.label ?: "No actions available."
    }
    fun move(delta: Int): String {
        if (open) index = Math.floorMod(index + delta, items.size)
        return selected?.label ?: "No actions available."
    }
    fun close() { items = emptyList(); index = 0 }
}

/** Bounded navigation controls, not messages, editors or setup. Unknown content limits fail closed.
 * This describes what we may construct, NOT proof that a vehicle delivers touch or wheel input.
 */
object AppMenuUi {
    const val OFFER = "App menu opens Agent Pad, Wingman, Diagnostics and current page actions."
    const val UNAVAILABLE = "App menu controls unavailable under current host limits. Saved wheel or rotary controls work only if delivered by the car."
    fun controlsAllowed(ux: HostUx, page: Boolean = false, nativeDepth: Int = 1): Boolean =
        ux != HostUx.UNKNOWN && (!ux.limitContent ||
            (ux.maxItems >= 5 && ux.maxDepth >= (if (page) 2 else nativeDepth))) &&
            (ux.mask and HostUx.LIMIT_STRING_LENGTH == 0 || ux.maxStringLength >= 8)
    fun instruction(allowed: Boolean, paired: Boolean): String = when {
        allowed -> "Next changes the option. Choose opens it after speech finishes. Cancel closes the menu."
        paired -> "If delivered, your saved next control changes the option; saved previous chooses after speech finishes. Your saved cancel closes the menu."
        else -> "If delivered, use saved selection or rotary controls, then saved confirm after speech finishes. Your saved cancel closes the menu."
    }
}

/** Permission is consent, not a layout flag. NO_SETUP blocks a dialog, never an existing grant. */
object MicrophoneAccess {
    enum class Step { RECORD, REQUEST, BLOCKED_NO_SETUP }
    fun step(granted: Boolean, ux: HostUx): Step = when {
        granted -> Step.RECORD
        ux.noSetup -> Step.BLOCKED_NO_SETUP
        else -> Step.REQUEST
    }
    const val BLOCKED_ANNOUNCED = "permission_needed_announced"
    const val BLOCKED = "Microphone access is off. Nothing recorded. Access will be offered when parked."
}

/** Every spoken menu entry has exactly one route; MainActivity handles each with an exhaustive `when` (HOLOC-95 R4). */
enum class SpokenRoute {
    TAB, UNBIND_CONFIRM, UNBIND, LEARN, LEARN_CONFIRM, LEARN_CANCEL, PAGE, MICROPHONE, RELOAD, INSPECT, RECENT_KEYS,
    CAR_VOICE, CAPABILITIES, MAPPING, RESET, RESET_CONFIRM, FEEDBACK, MEDIA, UPLOAD, HOST, FIXTURES, PREVIEW, PROBE, CANCEL_PROBE,
    PRIVACY, DIAGNOSTICS, ENROLLMENT_START, ENROLLMENT_CHECK, ENROLLMENT_RESET, ENROLLMENT_HELP
}

object SpokenRouting {
    fun route(id: String): SpokenRoute? = when {
        id.startsWith("tab:") -> SpokenRoute.TAB
        id.startsWith("unbind-confirm:") -> SpokenRoute.UNBIND_CONFIRM
        id.startsWith("unbind:") -> SpokenRoute.UNBIND
        id.startsWith("learn:") -> SpokenRoute.LEARN
        else -> when (id) {
            "learn-confirm" -> SpokenRoute.LEARN_CONFIRM
            "learn-cancel" -> SpokenRoute.LEARN_CANCEL
            "page" -> SpokenRoute.PAGE
            "microphone" -> SpokenRoute.MICROPHONE
            "car-voice" -> SpokenRoute.CAR_VOICE
            "reload" -> SpokenRoute.RELOAD
            "inspect" -> SpokenRoute.INSPECT
            "recent-keys" -> SpokenRoute.RECENT_KEYS
            "capabilities" -> SpokenRoute.CAPABILITIES
            "mapping" -> SpokenRoute.MAPPING
            "reset" -> SpokenRoute.RESET
            "reset-confirm" -> SpokenRoute.RESET_CONFIRM
            "feedback" -> SpokenRoute.FEEDBACK
            "media" -> SpokenRoute.MEDIA
            "upload" -> SpokenRoute.UPLOAD
            "host" -> SpokenRoute.HOST
            "fixtures" -> SpokenRoute.FIXTURES
            "preview" -> SpokenRoute.PREVIEW
            "mic-probe", "asr-probe" -> SpokenRoute.PROBE
            "cancel-probe" -> SpokenRoute.CANCEL_PROBE
            "privacy" -> SpokenRoute.PRIVACY
            "diagnostics" -> SpokenRoute.DIAGNOSTICS
            "enrollment-start" -> SpokenRoute.ENROLLMENT_START
            "enrollment-check" -> SpokenRoute.ENROLLMENT_CHECK
            "enrollment-reset" -> SpokenRoute.ENROLLMENT_RESET
            "enrollment-help" -> SpokenRoute.ENROLLMENT_HELP
            else -> null
        }
    }
}

object DrivingDiagnostics {
    /** The wheel menu: every surface, then the page's own actions, microphone access and the page retry. */
    val mainMenu: List<SpokenActions.Item> = PadTabs.ALL.map { SpokenActions.Item("tab:${it.name}", PadTabs.title(it)) } + listOf(
        SpokenActions.Item("page", "Current page actions"),
        SpokenActions.Item("microphone", "Microphone access and retry"),
        SpokenActions.Item("car-voice", "Car voice replies"),
        SpokenActions.Item("reload", "Retry unreachable page"),
    )

    val items = listOf(
        SpokenActions.Item("host", "Inspect host, installer and restrictions"),
        SpokenActions.Item("capabilities", "Read assistant and recognition capabilities"),
        SpokenActions.Item("inspect", "Toggle spoken key inspection"),
        SpokenActions.Item("recent-keys", "Read recent key diagnostics"),
        SpokenActions.Item("mapping", "Read current key bindings"),
        SpokenActions.Item("reset", "Reset key bindings"),
        SpokenActions.Item("feedback", "Toggle drive feedback"),
        SpokenActions.Item("media", "Toggle MediaSession"),
        SpokenActions.Item("microphone", "Microphone access"),
        SpokenActions.Item("upload", "Upload key log"),
        SpokenActions.Item("fixtures", "Read diagnostic fixtures and events"),
        SpokenActions.Item("preview", "Preview canned input, never send"),
        SpokenActions.Item("mic-probe", "Six second microphone probe, no audio saved"),
        SpokenActions.Item("asr-probe", "Final speech recognition probe and local acknowledgement"),
        SpokenActions.Item("cancel-probe", "Cancel diagnostic capture and preview"),
        SpokenActions.Item("privacy", "Read privacy notice"),
    ) + DriveAction.entries.flatMap { action -> listOf("press", "hold").map { kind ->
        SpokenActions.Item("learn:${action.name}:$kind", "Learn or rebind ${action.name}, $kind")
    } }
}

object DriveRoutes {
    fun activity(resumed: Boolean): Boolean = resumed
    fun media(resumed: Boolean, enabled: Boolean, automotive: Boolean): Boolean = resumed && enabled && automotive
}

/** Android TTS has a per-call size bound. Readback keeps every character, without assigning a reply voice. */
object UiReadback {
    fun parts(text: String): List<SpeechPart> {
        val parts = mutableListOf<SpeechPart>()
        var start = 0
        while (start < text.length) {
            var end = minOf(start + 160, text.length)
            if (end < text.length) {
                val space = text.substring(start, end).indexOfLast { it.isWhitespace() }
                if (space >= 0) end = start + space + 1
            }
            parts += SpeechPart.Say(text.substring(start, end))
            start = end
        }
        return parts
    }
}

const val AUTO_PRIVACY_NOTICE = "Holocene Auto records microphone audio only after explicit recording input and microphone consent. " +
    "Agent Pad notes are uploaded to the selected agent. Wingman speech becomes a draft; saving focus is a separate confirmation. " +
    "Diagnostic microphone probes do not save audio. Key diagnostics record input metadata. Cancel discards the active capture. " +
    "The full privacy policy is at holocene dot delo dot sh slash auto slash privacy."
