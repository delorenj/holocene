package sh.delo.holocene.auto

/** Driver readback is a bounded projection; the exact raw inspector log remains untouched. */
object DriverDiagnostics {
    fun hostStatus(raw: String): String = when {
        raw.startsWith("Host UX requiresDO=") -> if (raw.contains("unrestricted=true"))
            "Host restrictions cleared. Touch, voice and wheel controls are available."
            else "Driving restrictions active. Use voice and wheel controls."
        raw.startsWith("Host UX unavailable") || raw.startsWith("Car connection blocked") || raw == "Car service unavailable" ->
            "Car connection unavailable. Restricted voice and wheel controls remain available."
        else -> raw
    }

    /** The key bindings as a driver hears them, grouped by action, instead of the stored `MEDIA_NEXT=SELECT_NEXT;L...` text. */
    fun bindings(mapping: KeyMapping): String = DriveAction.entries.mapNotNull { action ->
        val press = mapping.shortEntries.filterValues { it == action }.keys.map { words(Keys.name(it)) }
        val hold = mapping.longEntries.filterValues { it == action }.keys.map { words(Keys.name(it)) }
        if (press.isEmpty() && hold.isEmpty()) null
        else "${words(action.name).replaceFirstChar { it.uppercase() }}: " +
            listOfNotNull(press.takeIf { it.isNotEmpty() }?.let { "press ${it.joinToString(", ")}" },
                hold.takeIf { it.isNotEmpty() }?.let { "hold ${it.joinToString(", ")}" }).joinToString("; ")
    }.joinToString(". ").ifBlank { "No key bindings." }

    private fun yesNo(v: Boolean) = if (v) "yes" else "no"

    /** Assistant and recognition facts without the raw `selected=... services=...` package list. */
    fun capabilities(roleAvailable: Boolean, roleHeld: Boolean, recognition: Boolean, onDevice: Boolean, provider: String): String {
        val who = provider.substringBefore('/').substringAfterLast('.').ifBlank { "none selected" }
        return "Assistant role available ${yesNo(roleAvailable)}, held ${yesNo(roleHeld)}. No role change. " +
            "Speech recognition available ${yesNo(recognition)}, on-device ${yesNo(onDevice)}. Recognition service: ${words(who)}."
    }

    /** Install source and the host's restrictions, no package URLs, bit masks or bullet characters. */
    fun host(installer: String, playStore: String, sessionHeld: Boolean, ux: HostUx): String {
        val from = when (installer) { playStore -> "Play Store"; "none" -> "no installer"; "unknown" -> "an unknown installer"; else -> installer.substringAfterLast('.') }
        return "Installed from $from. Wheel session held ${yesNo(sessionHeld)}. Text restricted ${yesNo(ux.noText)}, video ${yesNo(ux.noVideo)}, " +
            "setup ${yesNo(ux.noSetup)}. Maximum items ${ux.maxItems}. Label length ${ux.maxLabel}."
    }

    private fun token(line: String, name: String): String? = Regex("(?:^| )$name=([^ ]+)").find(line)?.groupValues?.get(1)
    private fun words(value: String) = value.lowercase().replace('_', ' ')
    fun recentKeys(lines: List<String>): String {
        val summaries = lines.mapNotNull { line ->
            if (" key route=" in line) {
                val code = token(line, "code")?.toIntOrNull() ?: return@mapNotNull null
                val name = Regex(" code=\\d+ (KEYCODE_[A-Z0-9_]+) ").find(line)?.groupValues?.get(1)?.removePrefix("KEYCODE_") ?: Keys.name(code)
                val route = when {
                    token(line, "route")?.startsWith("session") == true -> "Media session"
                    token(line, "route")?.contains("learn") == true -> "Learning"
                    else -> "Activity"
                }
                val event = when (token(line, "act")) { "DOWN" -> "press"; "UP" -> "release"; else -> "key event" }
                val mapped = token(line, "mapped")
                val action = DriveAction.entries.firstOrNull { it.name == mapped }
                val refusal = Refusal.entries.firstOrNull { "refused:${it.name}" == mapped }
                val outcome = when {
                    action != null -> words(action.name)
                    refusal != null -> "refused, ${words(refusal.name)}"
                    mapped == "swallowed" -> "waiting for key release"
                    else -> "passed to host"
                }
                "$route. ${words(name)} $event. $outcome"
            } else if (" session cb=" in line) {
                val name = token(line, "key")?.takeIf { it.matches(Regex("KEYCODE_[A-Z0-9_]+")) } ?: return@mapNotNull null
                "Media session. ${words(name.removePrefix("KEYCODE_"))}. Transport command"
            } else if (" scroll route=" in line) "Activity. Rotary navigation" else null
        }.takeLast(6)
        return summaries.joinToString(". ").ifBlank { "No key inputs observed." }
    }
}
