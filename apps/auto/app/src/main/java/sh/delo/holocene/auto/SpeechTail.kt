package sh.delo.holocene.auto

/**
 * When a sound the app made has really left the speakers, and so when a mic may open. Pure, so the rules are tested.
 *
 * Measured on the Honda sim (2026-10-20, tools/sim_audio_tap.py against logcat): the output path is ~0.3 s long. An
 * earcon whose end was timed from `play()` (its length + 40 ms) was therefore still fully audible when the mic opened:
 * the START beep played 214-231 ms into every recording. AudioTrack's presentation timestamps are the better clock, but
 * on the sim they ran 65-263 ms ahead of the speakers (the emulator's host audio path adds latency the HAL does not
 * report; it grew over a 90-minute session), so 4 of 7 recordings still caught 35-95 ms of the beep.
 *
 * So: a tone is over when its last frame is reported presented ([ToneEnd]); that is enough between two sounds, which
 * leave one mixer in order. Only a mic waits longer: [micSettleMs] after the arming prompt ended, or, with no prompt,
 * until the speakers have been quiet for [DRAIN_MS] ([SpeechArbiter.quietLeftMs]).
 */
object SpeechTail {
    /** Re-check a playing tone this often. */
    const val POLL_MS = 20L
    /** No usable presentation timestamps: how long after its own length a tone may still be coming out. */
    const val TONE_TAIL_MS = 600L
    /** Without a prompt, the mic waits until nothing has sounded for this long (a halted clip drains its whole path). */
    const val DRAIN_MS = 450L
    /** Emulator: its host audio path adds up to 263 ms the HAL does not report (300 covers it with margin). */
    const val MIC_SETTLE_EMULATOR_MS = 300L
    /**
     * Hardware: timestamps should be close to the truth, but an amplifier or DSP after the HAL is not in them. Kept
     * short because the driver starts talking after the beep: the mic must not open much later than it is heard.
     */
    const val MIC_SETTLE_MS = 150L

    /**
     * No prompt, and other media was playing when the recording took its exclusive focus: the head unit needs a moment
     * to pause it (a Bluetooth stream goes through AVRCP to the phone). A judgment, not a measurement; with a prompt the
     * prompt itself (~1.5 s) is that moment.
     */
    const val MEDIA_PAUSE_MS = 400L

    /** How long the mic waits after the arming prompt (ending in the START beep) reported its end. */
    fun micSettleMs(emulator: Boolean): Long = if (emulator) MIC_SETTLE_EMULATOR_MS else MIC_SETTLE_MS

    /**
     * When one playing tone is over. [over] is called every [POLL_MS] with the time since `play()` and the frames the
     * platform reports as presented (AudioTrack.getTimestamp), or null when it gave no timestamp this time.
     */
    class ToneEnd(private val durationMs: Long, private val frames: Int) {
        private var sawTimestamp = false

        /** presented | no_timestamp | stalled, once [over] returned true. */
        var reason = ""
            private set

        fun over(elapsedMs: Long, presented: Long?): Boolean {
            if (presented != null) sawTimestamp = true
            reason = when {
                presented != null && presented >= frames -> "presented"
                // Timestamps that stop short of the last frame (a HAL that retires a finished static track early) get
                // the same fallback as none at all, never a longer one: a late mic loses the driver's first words.
                elapsedMs >= durationMs + TONE_TAIL_MS -> if (sawTimestamp) "stalled" else "no_timestamp"
                else -> ""
            }
            return reason.isNotEmpty()
        }
    }

    /** First look at a spoken phrase that has not reported its end. */
    const val SPEECH_CHECK_MS = 4_000L
    /** Then look again this often while the engine still speaks. */
    const val SPEECH_RECHECK_MS = 250L
    /**
     * The floor of the "stuck engine" budget: a short phrase still being spoken after this long is cut (the engine is
     * stuck). Under the 15 s arming watchdog, so a prompt whose end was lost still reaches the open mic instead of
     * being disarmed. Longer phrases get a budget proportional to their length ([speechMaxMs]): the Honda sim speaks
     * a 160-190 character readback in over 10 s, and a flat 10 s cut it mid-sentence and then reported it incomplete.
     */
    const val SPEECH_MAX_MS = 10_000L
    /** Slack on top of the per-character allowance: engine start, the focus handover and a slow first word. */
    const val SPEECH_SLACK_MS = 4_000L
    /** About 10 characters a second: slower than the stock voice, so only a stuck engine ever reaches the cut. */
    const val SPEECH_MS_PER_CHAR = 100L
    /** No readback chunk may hold the queue longer than this, however long its text (UiReadback chunks are 160). */
    const val SPEECH_CAP_MS = 30_000L
    /** An arming prompt plays under the recording's focus and must stay below SpeechHost.ARM_MAX_MS (15 s). */
    const val ARMING_SPEECH_CAP_MS = 14_000L

    /** How long a phrase of [chars] characters may take before an engine that still speaks counts as stuck. */
    fun speechMaxMs(chars: Int, cap: Long = SPEECH_CAP_MS): Long =
        (SPEECH_SLACK_MS + chars.coerceAtLeast(0) * SPEECH_MS_PER_CHAR).coerceIn(SPEECH_MAX_MS, maxOf(SPEECH_MAX_MS, cap))

    /**
     * Whether the end of a spoken part must be confirmed by the engine ("Readback incomplete" when it is not).
     * Only a readback is held to that: a private one, one the caller marked as content the driver relies on ([readback], however short: HOLOC-95 F1), or a long one split into several parts. A short cue (a grant or
     * denial, "Cancelled.", a selection) was heard whether or not the engine's end callback survived the system
     * permission window churn, and must never be followed by a false "Readback incomplete" (HOLOC-95 N1). The arming
     * prompt keeps its deliberate readiness fallback.
     */
    fun confirmedCompletion(arming: Boolean, privateReadback: Boolean, spokenParts: Int, readback: Boolean = false): Boolean =
        !arming && (privateReadback || readback || spokenParts > 1)

    /**
     * A phrase whose end must be confirmed ([confirmedCompletion]) and whose engine already looks idle may still have its
     * end on the way: `isSpeaking()` turns false when the audio is handed to the mixer, while `onDone` crosses binder and
     * then waits its turn on the main looper. The phrase is given this long, from the first idle look, for that end to
     * arrive before it counts as unconfirmed. Without it a readback that was heard in full could be reported "Readback
     * incomplete" when the guard looked in that gap (HOLOC-95 F-Q4, the idle-DONE window).
     */
    const val SPEECH_DONE_GRACE_MS = 1_000L

    enum class Guard { WAIT, DONE, CUT }

    /**
     * A phrase whose end the TTS engine did not report. A silent or broken engine must never hold the queue (or a mic
     * start) hostage: DONE. One that is still speaking must never have the next sound started over it: WAIT, and past
     * [maxMs] (see [speechMaxMs]) CUT it (stop the engine first, then go on). The old rule moved on after 4 s whatever the
     * engine did; on the sim a 4.45 s echo ("Holocene heard: Driving timing test, check the date with a") outlived it.
     * A [strict] phrase (its end must be confirmed) that has been idle for [idleForMs] waits until [SPEECH_DONE_GRACE_MS]
     * for its end callback before DONE: a lost end is still reported, a late one no longer is. A cue that is not strict
     * goes on at once (its DONE reports success anyway; the arming prompt must not delay the mic).
     */
    fun speechGuard(elapsedMs: Long, speaking: Boolean, maxMs: Long = SPEECH_MAX_MS, strict: Boolean = false, idleForMs: Long = 0L): Guard = when {
        !speaking -> if (strict && idleForMs < SPEECH_DONE_GRACE_MS) Guard.WAIT else Guard.DONE
        elapsedMs >= maxMs -> Guard.CUT
        else -> Guard.WAIT
    }
}
