package sh.delo.holocene.auto

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log

/**
 * Pure start rule for [FocusCapture], kept android-free so the refusal is a JVM test.
 *
 * One capture at a time, and never over the pad's mic: a note arming or recording (the arbiter's mic is
 * not IDLE) or a capture already in flight refuses the start outright. The capture is dropped, never
 * queued; the Wingman surface's typed fallback is the answer. Playback alone (a reply sounding) does
 * not refuse: starting arms the mic through the same [SpeechArbiter] path a pad note uses, which stops
 * what plays first, so a recorder and a player never overlap.
 */
object FocusCapturePolicy {
    fun mayStart(mic: SpeechArbiter.Mic, captureActive: Boolean): Boolean =
        !captureActive && mic == SpeechArbiter.Mic.IDLE
}

/**
 * One spoken session-focus capture for the Wingman surface (HoloceneNative.captureFocus()). A second
 * client of the app's single speech path: the mic is armed through [SpeechHost] exactly like a pad note
 * (whatever plays is stopped first, the queue and the recording audio focus are held while the
 * recognizer listens), so there is never more than one recorder or player. Only a final transcript
 * reaches [onText]; silence, an error and every cancel deliver nothing and the surface's typed fallback
 * serves. Never records in the background: the host cancels on pause, teardown and tab switch,
 * and a pad note starting cancels it first ([AgentPadHost] owns both entry points).
 */
class FocusCapture(
    private val context: Context,
    private val speech: SpeechHost,
    private val onState: (String) -> Unit = {},
    private val permissionReady: () -> Boolean = { true },
    private val permissionLost: () -> Unit = {},
    private val onText: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var armed = false
    private var started = false
    private var token = 0

    val active: Boolean get() = recognizer != null

    /**
     * Start one capture; false refuses ([FocusCapturePolicy]: busy mic, or no installed recognition
     * provider) and nothing is delivered.
     */
    fun start(): Boolean {
        if (!FocusCapturePolicy.mayStart(speech.arbiter.mic, active)) { onState("Capture refused: microphone busy."); return false }
        if (!SpeechRecognizer.isRecognitionAvailable(context)) { onState("Speech recognition unavailable. Nothing captured. Retry after a recognition provider is available."); return false }
        val engine = try {
            SpeechRecognizer.createSpeechRecognizer(context)
        } catch (e: Exception) {
            Log.w(TAG, "recognizer unavailable: ${e.javaClass.simpleName}")
            onState("Speech recognition unavailable. Nothing captured. Retry after a recognition provider is available.")
            return false
        }
        recognizer = engine
        started = false
        armed = true
        val mine = ++token
        // Opening cue and tone finish before the mic opens. The same arbiter holds replies until release.
        speech.arm(listOf(SpeechPart.Say("Opening spoken capture. Speak after the tone. Stop to finish, Cancel to discard."), SpeechPart.Tone(DriveSpeech.Tone.START))) {
            if (recognizer !== engine || token != mine) return@arm
            if (!permissionReady()) { cancel("permission revoked"); permissionLost(); return@arm }
            speech.recordingStarted()
            listen(engine, mine)
        }
        onState("Opening spoken capture…")
        return true
    }

    /** Cancel whatever is in flight (tab switch, pause, driving, a pad note starting); nothing is delivered. */
    fun cancel(reason: String) {
        val engine = recognizer ?: return
        recognizer = null
        token++
        Log.i(TAG, "capture cancelled: $reason")
        try { engine.cancel() } catch (e: Exception) { Log.i(TAG, "recognizer cancel: ${e.javaClass.simpleName}") }
        engine.destroy()
        releaseQueue()
        onState("Capture cancelled; nothing delivered.")
    }

    fun stop() {
        val engine = recognizer ?: return
        if (!started) { cancel("stopped before readiness"); return }
        try { engine.stopListening(); onState("Finishing spoken capture…") }
        catch (_: Exception) { finish(engine, token, null) }
    }

    private fun releaseQueue() {
        if (armed) {
            armed = false
            speech.recordingEnded()
        }
    }

    private fun listen(engine: SpeechRecognizer, mine: Int) {
        started = true
        try {
            engine.setRecognitionListener(object : RecognitionListener {
                private fun live() = recognizer === engine && token == mine
                override fun onReadyForSpeech(params: Bundle?) { if (live()) onState("Listening…") }
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onError(error: Int) {
                    if (!live()) return
                    Log.i(TAG, "capture error=$error; nothing delivered")
                    finish(engine, mine, null)
                }
                override fun onResults(results: Bundle?) {
                    if (!live()) return
                    val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                    finish(engine, mine, text.ifBlank { null })
                }
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            engine.startListening(
                Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false),
            )
            // A stuck recognizer (no endpoint, no error) ends here, undelivered (same bound as the ASR probe).
            main.postDelayed({ if (recognizer === engine && token == mine) finish(engine, mine, null) }, BOUND_MS)
        } catch (e: Exception) {
            Log.w(TAG, "capture start failed: ${e.javaClass.simpleName}")
            finish(engine, mine, null)
        }
    }

    private fun finish(engine: SpeechRecognizer, mine: Int, text: String?) {
        if (recognizer !== engine || token != mine) return
        recognizer = null
        token++
        try { engine.stopListening() } catch (e: Exception) { Log.i(TAG, "recognizer stop: ${e.javaClass.simpleName}") }
        engine.destroy()
        releaseQueue()
        if (text != null) onText(text) else onState("Capture unavailable or no speech heard. Nothing delivered. Record again to retry.")
    }

    private companion object {
        const val TAG = "HoloceneFocus"
        const val BOUND_MS = 15_000L
    }
}
