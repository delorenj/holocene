package sh.delo.holocene.auto

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.util.Base64
import android.util.Log
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.net.URI

/** Pure policy for the embedded Agent Pad page; no android.* so it is unit-testable. */
object AgentPadPolicy {
    const val URL = "https://agent-pad.delo.sh/"
    private const val HOST = "agent-pad.delo.sh"

    /** The Wingman surface of the pad app: the same origin, selected by one `?surface=` parameter. */
    const val SURFACE_WINGMAN = "wingman"

    /**
     * The pad URL for a surface ([surface] "" is the pad itself): the surface rides as one `?surface=`
     * query parameter on the production URL or the validated dev URL. The query belongs to the surface
     * selector, so an existing one is replaced, never stacked ([devPadUrlOrNull] already rejects a dev
     * URL with a query, so in practice there is never one).
     */
    fun padUrl(devUrl: String?, surface: String): String {
        val base = devUrl ?: URL
        if (surface.isEmpty()) return base
        return "${base.substringBefore('?')}?surface=$surface"
    }

    private val DEV_URL = Regex("""^http://(localhost|127\.0\.0\.1):([0-9]{1,5})/?$""")

    /**
     * [devUrl] is the one extra origin a debuggable build may load (see [devPadUrlOrNull]); the
     * production check is never loosened, a null [devUrl] is exactly the release policy.
     */
    fun isPadUrl(url: String?, devUrl: String? = null): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = try { URI(url.trim()) } catch (e: Exception) { return false }
        if (uri.rawUserInfo != null) return false
        if (uri.scheme.equals("https", ignoreCase = true) &&
            uri.host.equals(HOST, ignoreCase = true) &&
            (uri.port == -1 || uri.port == 443)
        ) return true
        return devUrl != null && isDevOrigin(uri, devUrl)
    }

    private fun isDevOrigin(uri: URI, devUrl: String): Boolean {
        val dev = try { URI(devUrl) } catch (e: Exception) { return false }
        return uri.scheme.equals("http", ignoreCase = true) &&
            dev.scheme == "http" &&
            uri.host != null && uri.host.equals(dev.host, ignoreCase = true) &&
            uri.port == dev.port
    }

    /**
     * Debug-only Agent Pad dev-server override (intent extra). Returns the normalized
     * `http://localhost:<port>/` or `http://127.0.0.1:<port>/`, or null when the build is not
     * debuggable or the value is anything else. Nothing is persisted by callers.
     */
    fun devPadUrlOrNull(raw: String?, debuggable: Boolean): String? {
        if (!debuggable || raw == null) return null
        val m = DEV_URL.matchEntire(raw) ?: return null
        val port = m.groupValues[2].toIntOrNull() ?: return null
        if (port !in 1..65535) return null
        return "http://${m.groupValues[1]}:$port/"
    }

    fun mayGrantAudio(
        origin: String?,
        requestsAudioOnly: Boolean,
        micPermissionGranted: Boolean,
        padVisible: Boolean,
        devUrl: String? = null,
    ): Boolean = isPadUrl(origin, devUrl) && requestsAudioOnly && micPermissionGranted && padVisible

    // There is deliberately no "is the pad allowed" gate: a restricted or unknown car host gets the driving
    // layout (see [PadModes]), never a teardown. Diagnostics replaces its visual editor with SpokenActions.

    /** The JSON the page reads (HoloceneNative.hostState / window.__hnHost) to choose its layout. */
    fun hostJson(mode: PadMode, ux: HostUx): String =
        "{\"driving\":${mode == PadMode.DRIVING},\"noVideo\":${mode == PadMode.DRIVING || ux.noVideo}," +
            "\"noText\":${ux.noText},\"maxLabel\":${ux.maxLabel},\"maxItems\":${if (ux.limitContent) ux.maxItems else 0},\"mask\":${ux.mask},\"noKeyboard\":${ux.noKeyboard},\"noSetup\":${ux.noSetup}}"
}

/**
 * Pure lifecycle state for [AgentPadHost]: what fills the container, whether a mic is open, and
 * whether a native-mic permission prompt belongs to the page that is still on screen.
 */
class PadState {
    enum class Surface { NONE, WEB, MESSAGE }

    /**
     * What backgrounding does to the page. A note in progress is never thrown away: it is stopped and handed to
     * the page, which keeps running (not paused) until the upload is safe in its outbox or on the server.
     */
    enum class PauseAction { SUSPEND, STOP_NATIVE_NOTE, STOP_PAGE_NOTE }

    fun pauseAction(nativeRecording: Boolean): PauseAction = when {
        !micLive && !nativeRecording -> PauseAction.SUSPEND
        nativeRecording -> PauseAction.STOP_NATIVE_NOTE
        else -> PauseAction.STOP_PAGE_NOTE
    }

    var surface = Surface.NONE
        private set
    var micLive = false
    var nativePending = false
        private set

    /** A message overlay is not a page: only a live WebView means "already showing". */
    fun needsWebView(): Boolean = surface != Surface.WEB
    fun webShown() { surface = Surface.WEB }
    fun messageShown() { surface = Surface.MESSAGE }

    fun requestNative() { nativePending = true }

    /** True only if the page that asked is still the one on screen; consumed either way. */
    fun takeNativePending(): Boolean {
        val was = nativePending && surface == Surface.WEB
        nativePending = false
        return was
    }

    fun reset() {
        surface = Surface.NONE
        micLive = false
        nativePending = false
    }
}

/** Owns one WebView showing Agent Pad inside [container]; torn down whenever the pad is not allowed or visible. */
class AgentPadHost(
    private val activity: Activity,
    private val container: FrameLayout,
    /** Debug-only validated dev-server origin from [AgentPadPolicy.devPadUrlOrNull]; null in release. */
    private val devUrl: String? = null,
    /** The one speech queue of the app: replies, progress, echo and every cue go through it (see [SpeechArbiter]). */
    private val speech: SpeechHost = SpeechHost(activity.applicationContext),
) {
    private var web: WebView? = null
    private var held: PermissionRequest? = null
    private var visible = false
    private var hostJson = AgentPadPolicy.hostJson(PadMode.PARKED, HostUx.PARKED)
    private var startToken = 0
    private var announcing = false
    private var driving = false
    private var restrictions = HostUx.UNKNOWN
    /**
     * Live reads use the build-injected device credential (HOLOC-73) against the Agent Pad origin; without one this is the
     * inert null client. Only a debuggable test host may swap in fixture credentials.
     */
    var digestClient = PadDigestClient.production()
        set(value) {
            check(activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0)
            field = value
        }
    private val digestWorker = java.util.concurrent.ThreadPoolExecutor(1, 1, 0L, java.util.concurrent.TimeUnit.MILLISECONDS,
        java.util.concurrent.ArrayBlockingQueue(2), java.util.concurrent.ThreadPoolExecutor.DiscardOldestPolicy())
    private var digestFocused = false
    private var digestPageNonce: String = java.util.UUID.randomUUID().toString()
    private var summaryAgent = ""
    private val focusClient = SessionFocusClient.production()
    private val focusWorker = java.util.concurrent.Executors.newSingleThreadExecutor()
    private val focusBridge = SessionFocusBridge(
        fetch = focusClient::request, cancel = focusClient::cancel,
        trusted = { nonce -> nonce == digestPageNonce && surface == AgentPadPolicy.SURFACE_WINGMAN && visible && web != null && AgentPadPolicy.isPadUrl(web?.url, devUrl) },
        worker = { task -> focusWorker.execute(task) }, ui = { task -> activity.runOnUiThread(task) },
        show = { id, answer ->
            val envelope = org.json.JSONObject().put("status", answer?.status ?: 0).put("etag", answer?.etag)
            val body = try { org.json.JSONObject(answer?.body ?: "{}") } catch (_: Exception) { org.json.JSONObject() }
            envelope.put("body", body)
            js("window.__hnFocusReply&&window.__hnFocusReply(${org.json.JSONObject.quote(id)},$envelope)")
        }
    )
    private val digestBridge = PadDigestBridge(
        fetch = { path -> digestClient.get(path)?.let { o ->
            PadDigestPayload(o.optString("agentId"), o.optString("status"), o.optString("sourceSessionId"),
                o.optString("digestId"), o.optString("sourceAt"), o.optString("text"),
                if (o.has("audio")) try { Base64.decode(o.optString("audio"), Base64.DEFAULT) } catch (_: Exception) { null } else null,
                o.optLong("expiresAt", 0))
        } },
        worker = { task -> digestWorker.execute(task) }, ui = { task -> activity.runOnUiThread(task) },
        trusted = { nonce -> nonce == digestPageNonce && visible && web != null && AgentPadPolicy.isPadUrl(web?.url, devUrl) },
        busy = { state.micLive || state.nativePending || announcing }, stop = { speech.stopSummary() },
        play = { id, bytes, expiry ->
            speech.onSummaryPhase = { phase -> js("window.__hnSummary&&window.__hnSummary(${org.json.JSONObject.quote(summaryAgent)},${org.json.JSONObject.quote(phase)})") }
            speech.summary(id, bytes, "ogg", expiry)
        },
        show = { agent, d ->
            val result = org.json.JSONObject().put("agentId", agent).put("status", d?.status ?: "unavailable")
                .put("sourceSessionId", d?.session).put("sourceAt", d?.sourceAt).put("digestId", d?.version).put("text", d?.text)
            js("window.__hnDigest&&window.__hnDigest(${org.json.JSONObject.quote(agent)},$result)")
        }, phase = { agent, phase ->
            summaryAgent = agent
            js("window.__hnSummary&&window.__hnSummary(${org.json.JSONObject.quote(agent)},${org.json.JSONObject.quote(phase)})")
        }
    )

    /** Selection / recording / send events from the page, for spoken and audible feedback. */
    var onPadEvent: ((PadEvent) -> Unit)? = null

    /**
     * Called when the page wants to open the mic. Return true if you took over (announcing first) and will call
     * `go` once it is safe to record; return false to start immediately.
     */
    var beforeRecord: ((name: String, go: () -> Unit) -> Boolean)? = null

    /** Whether local TTS feedback (the heard echo) may speak right now; the host's spoken-feedback rule. */
    var echoAllowed: () -> Boolean = { true }
    private val state = PadState()
    /** Which surface of the pad app the WebView shows ("" the pad itself, [AgentPadPolicy.SURFACE_WINGMAN]). */
    private var surface = ""
    /** A mic permission grant the Wingman capture asked for, consumed once by the result. */
    private var focusPending = false
    init {
        speech.onReplyPhase = { id, phase, detail -> js("window.__hnPlayback&&window.__hnPlayback(${org.json.JSONObject.quote(id)},'$phase',${org.json.JSONObject.quote(detail)})") }
        speech.onDecision = { json -> js("window.__hnSpeech&&window.__hnSpeech($json)") }
    }
    private val prefs = PadPrefs.forContext(activity)
    private val recorder = NativeRecorder(activity.applicationContext).also { rec ->
        rec.onAutoStopped = { activity.runOnUiThread { finishNative() } }
        // Live input level for the page's meter: 0..1 about every 100 ms while a note is being recorded.
        rec.onLevel = { level -> js(String.format(java.util.Locale.ROOT, "window.__hnLevel&&window.__hnLevel(%.3f)", level)) }
    }
    /**
     * The Wingman surface's spoken capture (?surface=wingman; HoloceneNative.captureFocus). It runs on
     * the app's one speech path ([speech]): armed like a pad note, so a recorder and a player never
     * overlap. Its transcript goes to window.__hnWingmanCapture as editable text; a refusal or cancel
     * delivers nothing and the surface's typed fallback serves.
     */
    private fun focusCaptureState(message: String) {
        js("window.__hnFocusCaptureState&&window.__hnFocusCaptureState(${org.json.JSONObject.quote(message)})")
        onPadEvent?.invoke(PadEvent(if (capture.active) "focus_recording" else "focus_idle"))
        if (!capture.active && visible) speakUi(message)
    }
    private val capture = FocusCapture(activity.applicationContext, speech, ::focusCaptureState) { text ->
        onPadEvent?.invoke(PadEvent("focus_idle"))
        js("window.__hnWingmanCapture&&window.__hnWingmanCapture(${org.json.JSONObject.quote(text)})")
    }

    /**
     * Switch the pad surface ([AgentPadPolicy.SURFACE_WINGMAN] for the Wingman tab, "" for the pad
     * itself). A live page is torn down and rebuilt by the next [show] on the new URL: same WebView,
     * same lifecycle, never a second one.
     */
    fun setSurface(next: String) {
        if (next == surface) return
        surface = next
        if (!state.needsWebView()) teardown()
    }

    fun show() {
        if (!state.needsWebView()) return
        // A "parked only" or "unreachable" message is not a page; drop it before building one.
        if (state.surface == PadState.Surface.MESSAGE) teardown()
        val view = try {
            makeWebView()
        } catch (e: Exception) {
            Log.w(TAG, "WebView unavailable: ${e.javaClass.simpleName}")
            message("Agent Pad needs the Android System WebView, which is not available on this device.", retry = false)
            return
        }
        web = view
        state.webShown()
        container.removeAllViews()
        container.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        visible = true
        view.loadUrl(AgentPadPolicy.padUrl(devUrl, surface))
    }

    fun message(text: String, retry: Boolean) {
        teardown()
        val box = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(48, 48, 48, 48)
            setBackgroundColor(Color.rgb(11, 16, 32))
            addView(TextView(activity).apply {
                this.text = text
                textSize = 20f
                gravity = Gravity.CENTER
                setTextColor(Color.rgb(238, 243, 255))
            })
            if (retry) addView(Button(activity).apply {
                this.text = "Retry"
                isAllCaps = false
                minHeight = 56
                setOnClickListener { teardown(); show() }
            })
        }
        state.messageShown()
        container.removeAllViews()
        container.addView(box, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    fun teardown() {
        visible = false
        focusBridge.interrupt()
        focusPending = false
        capture.cancel("teardown")
        digestPageNonce = java.util.UUID.randomUUID().toString()
        digestBridge.interrupt()
        speech.stopSummary()
        startToken++
        announcing = false
        state.reset()
        recorder.cancel()
        speech.reset()
        held?.let { try { it.deny() } catch (e: RuntimeException) { Log.i(TAG, "Held request already gone") } }
        held = null
        web?.let {
            try {
                it.stopLoading()
                it.loadUrl("about:blank")
                it.onPause()
                it.removeAllViews()
                // destroy() on a still-attached WebView logs a warning and kills the renderer mid-frame.
                (it.parent as? ViewGroup)?.removeView(it)
                it.destroy()
            } catch (e: RuntimeException) { Log.i(TAG, "WebView teardown: ${e.javaClass.simpleName}") }
        }
        web = null
        container.removeAllViews()
    }

    fun onResume() {
        val view = web ?: return
        view.onResume()
        view.resumeTimers()
        visible = true
    }

    /**
     * Backgrounding must not leave the mic open, and must not lose the note either (a Maps prompt, a call or the
     * Honda Source key can pause us mid-dictation): the note is stopped and handed to the page, which is left
     * running so its upload (or its IndexedDB outbox write) completes in the background. Otherwise just pause it.
     */
    fun onPause() {
        val view = web ?: return
        visible = false
        focusBridge.interrupt()
        capture.cancel("pause")
        digestBridge.interrupt()
        speech.stopSummary()
        when (state.pauseAction(recorder.active)) {
            PadState.PauseAction.STOP_NATIVE_NOTE -> { Log.i(TAG, "paused mid-note: stopping and handing the note to the page"); finishNative(); return }
            PadState.PauseAction.STOP_PAGE_NOTE -> { Log.i(TAG, "paused mid-note (page mic): asking the page to stop and send"); js("window.__hnControl&&window.__hnControl({action:'stop',via:'pause'})"); return }
            PadState.PauseAction.SUSPEND -> {}
        }
        // No pauseTimers(): it is process-global and a teardown while paused would leave a later
        // page with frozen timers (the 15s reply poll). onPause() already stops rendering.
        view.onPause()
    }

    fun destroy() { teardown(); digestWorker.shutdownNow(); focusWorker.shutdownNow() }

    fun goBack(): Boolean {
        val view = web ?: return false
        if (digestFocused) {
            js("window.__hnControl&&window.__hnControl({action:'back',via:'host'})")
            return true
        }
        if (!view.canGoBack()) return false
        view.goBack()
        return true
    }

    fun onPermissionsResult(requestCode: Int, grants: IntArray) {
        if (requestCode == REQUEST_FOCUS_MIC) {
            val ok = grants.isNotEmpty() && grants[0] == PackageManager.PERMISSION_GRANTED
            // Only the capture that asked (page still on screen) may start; a stale grant is dropped.
            val wanted = focusPending
            focusPending = false
            if (ok && wanted && web != null && surface == AgentPadPolicy.SURFACE_WINGMAN && AgentPadPolicy.isPadUrl(web?.url, devUrl)) focusCaptureState("Microphone granted. Ready; explicitly retry spoken capture.")
            else if (wanted) focusCaptureState("Capture permission denied or page no longer available.")
            return
        }
        if (requestCode == REQUEST_NATIVE_MIC) {
            val ok = grants.isNotEmpty() && grants[0] == PackageManager.PERMISSION_GRANTED
            // Only the page that asked (still on screen) gets an answer; a stale result is dropped.
            if (!state.takeNativePending() || web == null) return
            if (ok) {
                // A grant is consent, not an implicit Record click. Avoid recording on a changed page/mode.
                speakUi("Microphone granted. Ready; explicitly retry recording.")
                js("window.__hnStarted && window.__hnStarted(false, 'permission_granted_retry')")
            } else js("window.__hnStarted && window.__hnStarted(false, 'permission_denied')")
            return
        }
        if (requestCode != REQUEST_AUDIO) return
        val request = held ?: return
        held = null
        val granted = grants.isNotEmpty() && grants[0] == PackageManager.PERMISSION_GRANTED
        // The system dialog paused the activity (visible=false) and the result is delivered before
        // onResume, so judge by "page still alive", not by the momentary visible flag.
        resolve(request, granted, web != null)
    }

    private fun resolve(request: PermissionRequest, micGranted: Boolean, padAlive: Boolean = visible && web != null) {
        val ok = AgentPadPolicy.mayGrantAudio(request.origin.toString(), audioOnly(request), micGranted, padAlive, devUrl)
        try {
            if (ok) { state.micLive = true; speech.recordingStarted(); request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) } else request.deny()
        } catch (e: RuntimeException) { Log.i(TAG, "Permission request already resolved") }
    }

    private fun js(script: String) { web?.evaluateJavascript(script, null) }

    /** Tell the page which layout to use and which UX restrictions apply (also re-sent when a page finishes loading). */
    fun setHost(mode: PadMode, ux: HostUx) {
        val next = AgentPadPolicy.hostJson(mode, ux)
        if (next != hostJson) { digestBridge.interrupt(); speech.stopSummary() }
        hostJson = next
        driving = mode == PadMode.DRIVING
        restrictions = ux
        // Changing modality never cancels or changes the target of a consented capture.
        pushHost()
    }

    private fun pushHost() {
        if (AgentPadPolicy.isPadUrl(web?.url, devUrl)) js("window.__hnDigestNonce=${org.json.JSONObject.quote(digestPageNonce)}")
        js("window.__hnHost&&window.__hnHost($hostJson)")
    }

    /** Drive the page's own selection / record controls (steering wheel, rotary). The page stays the source of truth. */
    fun control(action: DriveAction, via: String) {
        js("window.__hnControl&&window.__hnControl({action:'${action.js}',via:'$via'})")
    }

    fun recordingLive(): Boolean = state.micLive || announcing || state.nativePending || focusPending || capture.active

    fun retry() { if (!recordingLive()) { teardown(); show() } }

    private fun speakUi(text: String) {
        speech.cue("ui:${android.os.SystemClock.elapsedRealtime()}", SpeechKind.CUE,
            UiReadback.parts(text), SpeechArbiter.CUE_WAIT_MS, group = "ui", deferrable = false)
    }

    /** The host stopped waiting (backgrounded mid-announcement): release a page that is still arming. */
    fun interruptStart() {
        if (!announcing) return
        announcing = false
        startToken++
        speech.recordingEnded()
        js("window.__hnStarted && window.__hnStarted(false, 'interrupted')")
    }

    private fun startNative() {
        startToken++
        val err = recorder.start()
        state.micLive = err == null
        if (err == null) speech.recordingStarted() else speech.recordingEnded()
        js("window.__hnStarted && window.__hnStarted(${err == null}, '${err ?: ""}')")
    }

    /** Native capture for the pad: WebView getUserMedia loops on AAudio disconnects on the Honda audio stack. */
    private inner class NativeBridge {
        @JavascriptInterface fun start() = startFor("")

        /** Same as [start], naming the agent so the host can announce "Recording for X" before the mic opens. */
        @JavascriptInterface fun startFor(name: String) {
            activity.runOnUiThread {
                if (web == null || !visible || !AgentPadPolicy.isPadUrl(web?.url, devUrl)) return@runOnUiThread
                // A pad note takes the mic: a Wingman capture in flight ends first, undelivered.
                capture.cancel("recording")
                digestBridge.interrupt()
                speech.stopSummary()
                if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    val token = ++startToken
                    val go = { if (web != null && startToken == token) { announcing = false; startNative() } }
                    // The announcement is spoken first so it is never recorded into the memo, and the speech queue is
                    // held from here until the mic closes: nothing may play into a note.
                    announcing = true
                    if (beforeRecord?.invoke(name, go) != true) speech.arm(null, go)
                } else if (restrictions.noSetup) {
                    // A grant remains usable in motion; only acquisition is blocked by NO_SETUP.
                    speakUi(MicrophoneAccess.BLOCKED)
                    announcing = false
                    js("window.__hnStarted && window.__hnStarted(false, 'permission_needed')")
                } else {
                    state.requestNative()
                    activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_NATIVE_MIC)
                }
            }
        }

        @JavascriptInterface fun cancelStart() { activity.runOnUiThread {
            state.takeNativePending()
            interruptStart()
        } }

        @JavascriptInterface fun stop() {
            activity.runOnUiThread { finishNative() }
        }

        /**
         * The Wingman surface's Record button (?surface=wingman): one bounded spoken capture through the
         * app's single speech path ([FocusCapture]); the transcript comes back as editable text on
         * window.__hnWingmanCapture. A busy mic (a pad note arming/recording, a capture in flight)
         * refuses outright instead of queueing; no recognition provider, or no mic permission while
         * NO_SETUP, also delivers nothing; a grant acquired earlier remains usable in motion. Never
         * records in the background: pause, teardown and tab switch cancel it; a mode change does not.
         */
        @JavascriptInterface fun captureFocus() {
            activity.runOnUiThread {
                if (web == null || !visible || surface != AgentPadPolicy.SURFACE_WINGMAN || !AgentPadPolicy.isPadUrl(web?.url, devUrl)) {
                    focusCaptureState("Capture refused while page hidden or untrusted."); return@runOnUiThread
                }
                if (capture.active) { focusCaptureState("Capture already listening."); return@runOnUiThread }
                digestBridge.interrupt()
                speech.stopSummary()
                if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    capture.start()
                } else if (!restrictions.noSetup) {
                    // A permission dialog is a setup flow: asked only while parked, like the pad's mic.
                    focusPending = true
                    activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_FOCUS_MIC)
                } else focusCaptureState(MicrophoneAccess.BLOCKED)
            }
        }

        @JavascriptInterface fun stopFocus() { activity.runOnUiThread { capture.stop() } }
        @JavascriptInterface fun cancelFocus() { activity.runOnUiThread {
            focusPending = false
            capture.cancel("operator")
        } }

        /** Local interface readback only; never assigns or synthesizes an agent reply voice. */
        @JavascriptInterface fun speakUi(text: String) { activity.runOnUiThread {
            if (visible && AgentPadPolicy.isPadUrl(web?.url, devUrl)) this@AgentPadHost.speakUi(text)
        } }

        /**
         * Play a reply natively (assistant speech, transient may-duck focus) instead of in the WebView `<audio>`
         * element, which would take permanent music focus away from the radio. [id] comes back in __hnPlayback.
         */
        @JavascriptInterface fun playReply(id: String, b64: String, ext: String) {
            val bytes = try { Base64.decode(b64, Base64.DEFAULT) } catch (e: IllegalArgumentException) { null }
            activity.runOnUiThread {
                speech.stopSummary()
                digestBridge.interrupt()
                if (web == null) return@runOnUiThread
                if (bytes == null || bytes.isEmpty()) js("window.__hnPlayback&&window.__hnPlayback(${org.json.JSONObject.quote(id)},'error','bad_audio')")
                else speech.reply(id, bytes, ext)
            }
        }

        /**
         * Chunk [index] of [total] of the reply [id] (its full key): the watcher uploads a long reply sentence by sentence
         * while it renders the rest. The chunks play back to back as one reply through the speech queue; the page sends
         * them in order as they arrive, and again from chunk 1 after a recording stopped the reply.
         */
        @JavascriptInterface fun playReplyChunk(id: String, index: Int, total: Int, b64: String, ext: String) {
            val bytes = try { Base64.decode(b64, Base64.DEFAULT) } catch (e: IllegalArgumentException) { null }
            if (bytes == null || bytes.isEmpty()) return
            activity.runOnUiThread { if (web != null) { speech.stopSummary(); digestBridge.interrupt(); speech.replyChunk(id, index, total, bytes, ReplyFocus.ext(ext)) } }
        }

        @JavascriptInterface fun stopReply() {
            activity.runOnUiThread { speech.stopReply(null) }
        }

        /** Speech queue protocol version; the page feature-detects the calls below with it. */
        /** 2: playReplyChunk (chunked replies). */
        @JavascriptInterface fun speechVersion(): Int = 2

        /** The transcript is back: "<Agent> heard: <first words>", once per memo, through the speech queue. */
        @JavascriptInterface fun speechEcho(memoId: String, name: String, heard: String) {
            if (!SpeechArbiter.validMemoId(memoId)) return
            val text = DriveSpeech.heardEcho(name.take(60), heard.take(400)) ?: return
            activity.runOnUiThread { if (web != null && echoAllowed()) speech.echo(memoId, text) }
        }

        /** A progress narration clip for an in-flight memo (newest wins, dropped once the memo has its reply). */
        @JavascriptInterface fun speechProgress(memoId: String, seq: Int, b64: String, ext: String) {
            if (!SpeechArbiter.validMemoId(memoId)) return
            val bytes = try { Base64.decode(b64, Base64.DEFAULT) } catch (e: IllegalArgumentException) { null }
            if (bytes == null || bytes.isEmpty()) return
            activity.runOnUiThread { if (web != null) speech.progress(memoId, seq, bytes, ReplyFocus.ext(ext)) }
        }

        /** The memo has its reply (or failed): nothing more about its progress is said. */
        @JavascriptInterface fun speechMemoFinal(memoId: String) {
            if (!SpeechArbiter.validMemoId(memoId)) return
            activity.runOnUiThread { speech.memoFinal(memoId) }
        }

        /** The layout and UX flags for this moment, as JSON; the page also receives later changes through __hnHost. */
        @JavascriptInterface fun hostState(): String = hostJson

        /** Durable page state that must outlive a cold start (the WebView's localStorage does not); see [PadPrefs]. */
        @JavascriptInterface fun getPref(key: String): String = prefs.get(key)

        @JavascriptInterface fun setPref(key: String, value: String): Boolean = prefs.set(key, value)

        @JavascriptInterface fun focusRequest(id: String, method: String, path: String, body: String, etag: String, nonce: String) {
            activity.runOnUiThread { focusBridge.request(id, method, path, body.ifBlank { null }, etag.ifBlank { null }, nonce) }
        }

        /** All private reads use the same origin/generation boundary exercised by PadDigestBridgeTest. */
        @JavascriptInterface fun selectDigest(agent: String, nonce: String) {
            activity.runOnUiThread { if (trustedPage(nonce)) { digestFocused = true; digestBridge.select(agent, nonce) } }
        }
        @JavascriptInterface fun refreshDigest(agent: String, nonce: String) {
            activity.runOnUiThread { digestBridge.select(agent, nonce, refresh = true) }
        }
        @JavascriptInterface fun interruptSummary(nonce: String) {
            activity.runOnUiThread { if (trustedPage(nonce)) digestBridge.interrupt() }
        }
        @JavascriptInterface fun clearDigest(nonce: String) {
            activity.runOnUiThread { if (trustedPage(nonce)) { digestFocused = false; digestBridge.clear(nonce) } }
        }
        @JavascriptInterface fun playSummary(agent: String, session: String, version: String, nonce: String) {
            activity.runOnUiThread { digestBridge.summary(agent, session, version, nonce) }
        }
        private fun trustedPage(nonce: String): Boolean = nonce == digestPageNonce && visible && web != null && AgentPadPolicy.isPadUrl(web?.url, devUrl)

        /** The page reports what happened (selected, recording, sent...) as JSON; the host speaks and plays tones. */
        @JavascriptInterface fun padEvent(json: String) {
            val ev = try {
                val o = org.json.JSONObject(json)
                PadEvent(o.optString("t"), o.optString("id"), o.optString("name").take(60), o.optString("reason").take(40))
            } catch (e: Exception) { return }
            if (ev.type.isEmpty()) return
            activity.runOnUiThread { if (web != null) onPadEvent?.invoke(ev) }
        }

        /** Fallback getUserMedia path: the page reports its stream closed so backgrounding stops reloading it. */
        @JavascriptInterface fun micClosed() {
            activity.runOnUiThread { state.micLive = false; speech.recordingEnded() }
        }
    }

    private fun finishNative() {
        val bytes = recorder.stop()
        state.micLive = false
        speech.recordingEnded()
        val b64 = if (bytes == null) "" else Base64.encodeToString(bytes, Base64.NO_WRAP)
        // Third argument: peak/rms in dBFS so the page can refuse a recording that heard nothing.
        val capture = recorder.lastSummary?.toJson() ?: "null"
        js("window.__hnStopped && window.__hnStopped('$b64', 'audio/ogg', $capture)")
    }

    private fun audioOnly(request: PermissionRequest) =
        request.resources.size == 1 && request.resources[0] == PermissionRequest.RESOURCE_AUDIO_CAPTURE

    @SuppressLint("SetJavaScriptEnabled")
    private fun makeWebView(): WebView = WebView(activity).apply {
        // Debuggable builds only: lets chrome://inspect on the host attach to this WebView.
        if (activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        setBackgroundColor(Color.rgb(11, 16, 32))
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        addJavascriptInterface(NativeBridge(), "HoloceneNative")
        webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                digestFocused = false
                focusBridge.interrupt()
                digestPageNonce = java.util.UUID.randomUUID().toString()
                digestBridge.interrupt()
                speech.stopSummary()
            }
            override fun onPageFinished(view: WebView, url: String?) { if (view === web) pushHost() }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !AgentPadPolicy.isPadUrl(request.url.toString(), devUrl)

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) failed("error ${error.errorCode}")
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame) failed("HTTP ${response.statusCode}")
            }

            /** Without this a renderer crash or OOM-kill takes the whole app down; show Retry instead. */
            override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                Log.w(TAG, "Agent Pad renderer gone, crashed=${detail.didCrash()}")
                if (view === web) container.post { if (web === view) message("Agent Pad stopped unexpectedly", retry = true) }
                return true
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                activity.runOnUiThread {
                    val ok = AgentPadPolicy.isPadUrl(request.origin.toString(), devUrl) && audioOnly(request) && visible && web != null
                    if (!ok) { request.deny(); return@runOnUiThread }
                    held?.deny()
                    if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        resolve(request, true)
                    } else if (restrictions.noSetup) {
                        speakUi(MicrophoneAccess.BLOCKED)
                        request.deny() // NO_SETUP forbids acquisition, not a previously consented mic
                    } else {
                        held = request
                        activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_AUDIO)
                    }
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (held === request) held = null
            }
        }
    }

    private fun failed(why: String) {
        Log.w(TAG, "Agent Pad load failed: $why")
        container.post { if (web != null) message("Agent Pad unreachable ($why)", retry = true) }
    }

    companion object {
        const val REQUEST_AUDIO = 2
        const val REQUEST_NATIVE_MIC = 3
        const val REQUEST_FOCUS_MIC = 5
        private const val TAG = "HoloceneAgentPad"
    }
}
