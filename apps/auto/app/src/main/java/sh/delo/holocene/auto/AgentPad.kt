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

    /** Root query selects strict v1 without changing the origin, shell, or hashed-asset paths. */
    fun padUrl(devUrl: String?, surface: String): String {
        val base = (devUrl ?: URL).substringBefore('?')
        val selector = if (surface.isEmpty()) "" else "&surface=$surface"
        return "$base?nav=1$selector"
    }

    /** Explicit legacy URL only; a missing/unknown strict handshake never downgrades. */
    fun isLegacyPage(url: String?): Boolean {
        val uri = try { URI(url ?: return false) } catch (_: Exception) { return false }
        return uri.rawQuery?.split('&')?.none {
            try { java.net.URLDecoder.decode(it.substringBefore('='), "UTF-8") == "nav" } catch (_: Exception) { false }
        } ?: true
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
    private val microphoneConsent: MicrophoneConsent = MicrophoneConsent(),
    /** Answering a reply with the car's own voice assistant when this app has no microphone (HOLOC-97). */
    private val driveReplies: DriveReplyPort = DriveReplyPort.None,
) {
    var onMicrophoneRefused: (() -> Unit)? = null
    private var web: WebView? = null
    private var held: PermissionRequest? = null
    private var heldOwner: String? = null
    // Browser starts carry an attempt id across the asynchronous permission and failure callbacks.
    @Volatile private var webCaptureAttempt: String? = null
    private var heldWebAttempt: String? = null
    private val webPermissionResults = mutableSetOf<String>()
    private var focusPermissionOwner: String? = null
    private var visible = false
    private var hostJson = AgentPadPolicy.hostJson(PadMode.PARKED, HostUx.PARKED)
    private var startToken = 0
    private var uiSpeechSeq = 0L
    private var captureAttempt: String? = null
    private var correlatedCapture = false
    private var legacySequence = 0L
    /** Kept until the platform answers, even after Cancel/teardown. Never reuse the dialog for B. */
    private var nativePermissionAttempt: String? = null
    private data class ConsentPage(val request: MicrophoneConsent.Request, val page: WebView, val nonce: String)
    private var nativeConsentPage: ConsentPage? = null
    private var consentPaused = false
    private var deferredConsent: Pair<MicrophoneConsent.Request, Boolean>? = null
    private val cancelledAttempts = LinkedHashSet<String>()
    private var announcing = false
    private var driving = false
    private var restrictions = HostUx.UNKNOWN
    /**
     * All private native reads resolve the application-owned credential on each request (HOLOC-107).
     * Enrolled wins; only an absent enrollment permits the sideload build fallback.
     */
    var digestClient = PadDigestClient.production(activity.applicationContext)
        set(value) {
            check(activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0)
            field = value
        }
    private val digestWorker = java.util.concurrent.ThreadPoolExecutor(1, 1, 0L, java.util.concurrent.TimeUnit.MILLISECONDS,
        java.util.concurrent.ArrayBlockingQueue(2), java.util.concurrent.ThreadPoolExecutor.DiscardOldestPolicy())
    private var digestFocused = false
    @Volatile private var digestPageNonce: String = java.util.UUID.randomUUID().toString()
    private var summaryAgent = ""
    private val focusClient = SessionFocusClient.production(activity.applicationContext)
    // A pool, not one thread: a slow Wingman summary must not hold up the pane list or a send behind it.
    private val focusWorker = java.util.concurrent.Executors.newFixedThreadPool(4)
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
            if (d == null && AutoNativeAccess.from(activity.applicationContext).coordinator.snapshot().access != NativeAccessState.AVAILABLE) onEnrollmentNeeded?.invoke()
        }, phase = { agent, phase ->
            summaryAgent = agent
            js("window.__hnSummary&&window.__hnSummary(${org.json.JSONObject.quote(agent)},${org.json.JSONObject.quote(phase)})")
        }
    )

    /** Selection / recording / send events from the page, for spoken and audible feedback. */
    var onPadEvent: ((PadEvent) -> Unit)? = null
    internal var onNativeGrantCue: (() -> Unit)? = null
    internal var onMicrophoneResult: ((String) -> Unit)? = null
    internal var onEnrollmentNeeded: (() -> Unit)? = null

    /**
     * The live page has reported its menu state ([PadEvent] type `menu_state`; the Wingman page does since HOLOC-95 F-Q5, older
     * pages never do). It describes one page instance, so it clears when a new page starts (reload, retry, surface change) and
     * on teardown, but not when the tab that is already showing is selected again (HOLOC-95 FQ5-RESELECT, NIT-MENU-REPORTED).
     */
    var menuReported = false
        private set
    /**
     * The owner re-derives anything built from [menuReported] when the report is dropped (a page started or was torn down), so a
     * stale "the page reports its menu" never outlives its page (HOLOC-95 R4-MENU-REPORT-NO-RECOMPUTE, R4-MENU-REPORT-TAB-LEAK).
     */
    var onMenuReportChanged: (() -> Unit)? = null
    private var navigationToken: String? = null
    private var navigationCueId: String? = null
    private var navigationHeard = false
    private var navigationGeneration = 0L
    private var legacyMenuActive = false
    private var legacyReadbackExpected = false
    // The WebView bridge consumes this on its own thread. No UI calls, waits or check-then-clear race.
    private val legacyMenuConfirmation = java.util.concurrent.atomic.AtomicReference<Pair<String, String>?>(null)

    /** Menu speech is a one-use capability for this exact renderer selection, never generic UI speech. */
    fun invalidateNavigation() {
        legacyMenuConfirmation.set(null)
        legacyReadbackExpected = false
        val token = navigationToken
        val cue = navigationCueId
        navigationToken = null
        navigationCueId = null
        navigationHeard = false
        navigationGeneration++
        if (cue != null) speech.arbiter.cancel(cue, "navigation_changed")
        if (token != null) js("window.__hnNavigationState&&window.__hnNavigationState(${org.json.JSONObject.quote(token)},'invalidated')")
    }

    fun onNavigationSpeechDecision(d: SpeechDecision) {
        if (d.action == "start") legacyMenuConfirmation.set(null)
        if (navigationToken == null) return
        if ((d.action == "start" && d.id != navigationCueId) ||
            (d.id == navigationCueId && (d.action in setOf("drop", "halt") ||
                (d.action == "end" && d.reason.isNotEmpty())))) invalidateNavigation()
    }

    private fun navigationCue(nonce: String, token: String, text: String) {
        if (nonce != digestPageNonce || !visible || !AgentPadPolicy.isPadUrl(web?.url, devUrl) ||
            recordingLive() || token.isBlank() || token.length > 1024 || text.isBlank() || text.length > 2048) return
        invalidateNavigation()
        val generation = navigationGeneration
        val page = web
        navigationToken = token
        val id = "page-navigation:${++uiSpeechSeq}:$generation"
        navigationCueId = id
        speech.cue(id, SpeechKind.CUE, UiReadback.parts(text), SpeechArbiter.CUE_WAIT_MS,
            group = "navigation", deferrable = false, replaceCurrentGroup = true, readback = true,
            stillValid = { visible && web === page && digestPageNonce == nonce &&
                navigationGeneration == generation && navigationToken == token && !recordingLive() }) {
            if (visible && web === page && digestPageNonce == nonce && navigationGeneration == generation &&
                navigationToken == token && navigationCueId == id && !recordingLive()) {
                navigationHeard = true
                js("window.__hnNavigationState&&window.__hnNavigationState(${org.json.JSONObject.quote(token)},'heard')")
            }
        }
    }

    fun confirmNavigation() {
        val token = navigationToken ?: return
        if (!navigationHeard || !visible || recordingLive() || !AgentPadPolicy.isPadUrl(web?.url, devUrl)) return
        // Spend before crossing the asynchronous bridge. This command has NO recording or send interpretation.
        navigationHeard = false
        navigationToken = null
        navigationCueId = null
        navigationGeneration++
        js("window.__hnControl&&window.__hnControl({action:'navigation_confirm',token:${org.json.JSONObject.quote(token)},nonce:${org.json.JSONObject.quote(digestPageNonce)}})")
    }

    /** The live page reported its menu state (any value): the Wingman page does since HOLOC-95 F-Q5. */
    fun pageReportedMenu(open: Boolean) {
        menuReported = true
        if (!open) { legacyMenuActive = false; invalidateNavigation() }
    }

    private fun dropMenuReport() {
        legacyMenuActive = false
        invalidateNavigation()
        menuReported = false
        // Even an optimistic MENU handoff that never reported "open" belongs to the page being discarded.
        onMenuReportChanged?.invoke()
    }

    /**
     * Called when the page wants to open the mic. Return true if you took over (announcing first) and will call
     * `go` once it is safe to record; return false to start immediately.
     */
    var beforeRecord: ((name: String, go: () -> Unit) -> Boolean)? = null

    /** Whether local TTS feedback (the heard echo) may speak right now; the host's spoken-feedback rule. */
    var echoAllowed: () -> Boolean = { true }
    private val state = PadState()
    private val driveMemoSent: () -> Unit = {
        activity.runOnUiThread { if (visible) js("window.__holoceneDriveMemos&&window.__holoceneDriveMemos()") }
    }
    /** Which surface of the pad app the WebView shows ("" the pad itself, [AgentPadPolicy.SURFACE_WINGMAN]). */
    private var surface = ""
    /** A mic permission grant the Wingman capture asked for, consumed once by the result. */
    private var focusPending = false
    init {
        speech.onPrivatePhase = { id, phase -> js("window.__hnPrivateUi&&window.__hnPrivateUi(${org.json.JSONObject.quote(id)},${org.json.JSONObject.quote(phase)})") }
        speech.onReplyPhase = { id, phase, detail -> js("window.__hnPlayback&&window.__hnPlayback(${org.json.JSONObject.quote(id)},'$phase',${org.json.JSONObject.quote(detail)})") }
        speech.onGovernedPhase = { page, request, handle, phase ->
            if (page == digestPageNonce && visible && web != null && AgentPadPolicy.isPadUrl(web?.url, devUrl)) {
                js("if(window.__hnDigestNonce===${org.json.JSONObject.quote(page)})window.__hnGovernedReply&&window.__hnGovernedReply(${org.json.JSONObject.quote(request)},${org.json.JSONObject.quote(handle)},${org.json.JSONObject.quote(phase)})")
            }
        }
        speech.onGovernedSummaryPhase = { page, request, handle, phase ->
            if (page == digestPageNonce && visible && web != null && AgentPadPolicy.isPadUrl(web?.url, devUrl)) {
                js("if(window.__hnDigestNonce===${org.json.JSONObject.quote(page)}&&window.HoloceneNative&&window.HoloceneNative.isDigestPageCurrent(${org.json.JSONObject.quote(page)}))window.__hnGovernedSummary&&window.__hnGovernedSummary(${org.json.JSONObject.quote(request)},${org.json.JSONObject.quote(handle)},${org.json.JSONObject.quote(phase)})")
            }
        }
        speech.onDecision = { json -> js("window.__hnSpeech&&window.__hnSpeech($json)") }
    }
    private val prefs = PadPrefs.forContext(activity)
    private val recorder = makeRecorder()
    private fun makeRecorder() = NativeRecorder(activity.applicationContext).also { rec ->
        rec.onAutoStopped = { attempt -> activity.runOnUiThread { finishNative(attempt) } }
        // Live input level for the page's meter: 0..1 about every 100 ms while a note is being recorded.
        rec.onLevel = { level -> js(String.format(java.util.Locale.ROOT, "window.__hnLevel&&window.__hnLevel(%.3f)", level)) }
    }
    /**
     * The Wingman surface's spoken capture (?surface=wingman; HoloceneNative.captureFocus). It runs on
     * the app's one speech path ([speech]): armed like a pad note, so a recorder and a player never
     * overlap. Its transcript goes to window.__hnWingmanCapture as editable text; a refusal or cancel
     * delivers nothing and the surface's typed fallback serves.
     */
    @JvmOverloads private fun focusCaptureState(message: String, alreadySpoken: Boolean = false) {
        // One owner speaks: when the host says this message natively, the page is told so and does not say its note again
        // (HOLOC-95 F-Q3). A message the host does not speak (the capture is listening, or the page is hidden) is left to the page.
        val hostSpeaks = alreadySpoken || !capture.active && visible
        js("window.__hnFocusCaptureState&&window.__hnFocusCaptureState(${org.json.JSONObject.quote(message)},$hostSpeaks)")
        onPadEvent?.invoke(PadEvent(if (capture.active) "focus_recording" else "focus_idle"))
        if (hostSpeaks && !alreadySpoken) speakUi(message)
    }
    private fun focusPermissionRefused() {
        // The visible page owns this message; never claim native has already spoken a queued cue.
        js("window.__hnFocusCaptureState&&window.__hnFocusCaptureState(${org.json.JSONObject.quote(MicrophoneAccess.BLOCKED)},false)")
        onPadEvent?.invoke(PadEvent("focus_idle"))
        if (!visible) onMicrophoneRefused?.invoke()
    }

    private val capture = FocusCapture(activity.applicationContext, speech, { focusCaptureState(it) }, permissionReady = {
        activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    }, permissionLost = {
        focusPermissionRefused()
    }) { text ->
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

    fun enrollmentMessage(text: String, actionLabel: String, enabled: Boolean, action: () -> Unit) {
        message(text, retry = false)
        val box = container.getChildAt(0) as? LinearLayout ?: return
        if (!enabled) return
        box.addView(Button(activity).apply {
            this.text = actionLabel
            isAllCaps = false
            minHeight = 56
            setOnClickListener { action() }
        })
    }

    fun teardown() {
        webCaptureAttempt = null
        heldWebAttempt = null
        webPermissionResults.clear()
        visible = false
        dropMenuReport()
        speech.clearPrivate()
        focusBridge.interrupt()
        focusPending = false
        capture.cancel("teardown")
        speech.governedAttempts.cancelPage(digestPageNonce)
        speech.governedSummaryAttempts.cancelPage(digestPageNonce)
        digestPageNonce = java.util.UUID.randomUUID().toString()
        digestBridge.interrupt()
        speech.stopSummary()
        startToken++
        captureAttempt = null
        nativeConsentPage = null
        consentPaused = false
        deferredConsent = null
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
        driveReplies.watch(driveMemoSent)
        val view = web ?: return
        view.onResume()
        view.resumeTimers()
        visible = true
        val result = deferredConsent
        deferredConsent = null
        if (result != null) completeNativeConsent(result.first, result.second)
        consentPaused = false
    }

    /**
     * A new page started loading in the live WebView: everything bound to the old page identity ends (its attempt, its
     * consent claim, its private readbacks, its digest nonce). Only the WebView on screen counts: a stale or torn-down
     * view's late callback must not cancel the live page's attempt (HOLOC-95 QR-5). Its own method so the boundary probe
     * drives the real code.
     */
    private fun pageStarted(view: WebView) {
        if (view !== web) return
        webCaptureAttempt = null
        heldWebAttempt = null
        webPermissionResults.clear()
        dropMenuReport()
        captureAttempt?.let { cancelNativeAttempt(it) }
        nativeConsentPage = null
        digestFocused = false
        speech.clearPrivate()
        focusBridge.interrupt()
        speech.governedAttempts.cancelPage(digestPageNonce)
        speech.governedSummaryAttempts.cancelPage(digestPageNonce)
        digestPageNonce = java.util.UUID.randomUUID().toString()
        digestBridge.interrupt()
        speech.stopSummary()
    }

    /** Only the exact dispatched consent request/page may survive a temporary permission overlay. */
    private fun sameConsentPage(request: MicrophoneConsent.Request): Boolean {
        val owner = nativeConsentPage ?: return false
        return owner.request === request && owner.page === web && owner.nonce == digestPageNonce &&
            captureAttempt == request.owner && nativePermissionAttempt == request.owner && state.nativePending &&
            web != null && AgentPadPolicy.isPadUrl(web?.url, devUrl)
    }

    fun onPause() {
        legacyMenuActive = false
        invalidateNavigation()
        val request = microphoneConsent.pending
        consentPaused = visible && !activity.isFinishing && !activity.isChangingConfigurations && request != null &&
            request.code == REQUEST_NATIVE_MIC && sameConsentPage(request) && !announcing && !recorder.active
        if (!consentPaused && !recorder.active) interruptStart()
        visible = false
        speech.clearPrivate()
        focusBridge.interrupt()
        capture.cancel("pause")
        digestBridge.interrupt()
        speech.stopSummary()
        // Preserve the established live-note handoff. Only pending/announcing starts are discarded.
        when (state.pauseAction(recorder.active)) {
            PadState.PauseAction.STOP_NATIVE_NOTE -> { finishNative(); return }
            PadState.PauseAction.STOP_PAGE_NOTE -> {
                js("window.__hnControl&&window.__hnControl({action:'stop',via:'pause'})")
                return
            }
            PadState.PauseAction.SUSPEND -> {}
        }
        web?.onPause()
    }

    /** onStop distinguishes true background from the temporary pause of a permission overlay. */
    fun onStop() {
        consentPaused = false
        deferredConsent = null
        captureAttempt?.let { cancelNativeAttempt(it) }
        nativeConsentPage = null
    }

    private fun completeNativeConsent(request: MicrophoneConsent.Request, granted: Boolean) {
        if (!sameConsentPage(request)) return
        state.takeNativePending()
        nativePermissionAttempt = null
        nativeConsentPage = null
        consentPaused = false
        startResult(false, if (granted) "permission_granted_retry" else "permission_denied")
    }

    fun destroy() { driveReplies.unwatch(driveMemoSent); teardown(); digestWorker.shutdownNow(); focusWorker.shutdownNow() }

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
            val answered = microphoneConsent.resolve(requestCode, ok) ?: return
            val wanted = focusPending && answered.owner == focusPermissionOwner && answered.owner == digestPageNonce
            focusPending = false
            focusPermissionOwner = null
            if (ok && wanted && web != null && surface == AgentPadPolicy.SURFACE_WINGMAN && AgentPadPolicy.isPadUrl(web?.url, devUrl)) {
                val message = "Microphone granted. Ready; explicitly retry spoken capture."
                onMicrophoneResult?.invoke(message)
                focusCaptureState(message, alreadySpoken = true)
            } else if (wanted) {
                val message = "Capture permission denied or page no longer available."
                onMicrophoneResult?.invoke(message)
                focusCaptureState(message, alreadySpoken = true)
            }
            return
        }
        if (requestCode == REQUEST_NATIVE_MIC) {
            val ok = grants.isNotEmpty() && grants[0] == PackageManager.PERMISSION_GRANTED
            // Resolve the original dialog, not whichever capture is current when Android replies.
            val answered = microphoneConsent.resolve(requestCode, ok) ?: return
            if (!sameConsentPage(answered)) {
                if (captureAttempt == answered.owner) cancelNativeAttempt(answered.owner)
                if (nativePermissionAttempt == answered.owner) nativePermissionAttempt = null
                return
            }
            if (visible || consentPaused) onMicrophoneResult?.invoke(if (ok) DriveSpeech.MIC_GRANTED_RETRY else "Microphone permission denied. Nothing recorded.")
            if (visible) completeNativeConsent(answered, ok)
            else if (consentPaused) deferredConsent = answered to ok
            else captureAttempt?.let { cancelNativeAttempt(it) }
            return
        }
        if (requestCode != REQUEST_AUDIO) return
        val granted = grants.isNotEmpty() && grants[0] == PackageManager.PERMISSION_GRANTED
        val answered = microphoneConsent.resolve(requestCode, granted) ?: return
        val request = held ?: return
        held = null
        if (answered.owner != heldOwner || answered.owner != digestPageNonce) { heldOwner = null; request.deny(); return }
        heldOwner = null
        heldWebAttempt?.let {
            webPermissionResults.add(it)
            while (webPermissionResults.size > 32) webPermissionResults.remove(webPermissionResults.first())
        }
        heldWebAttempt = null
        // Permission consent never grants a waiting getUserMedia request: the page must retry.
        request.deny()
        onMicrophoneResult?.invoke(if (granted) DriveSpeech.MIC_GRANTED_RETRY else "Microphone permission denied. Nothing recorded.")
    }

    private fun resolve(request: PermissionRequest, micGranted: Boolean, padAlive: Boolean = visible && web != null) {
        val ok = AgentPadPolicy.mayGrantAudio(request.origin.toString(), audioOnly(request), micGranted &&
            activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED, padAlive, devUrl)
        try {
            if (ok) { state.micLive = true; speech.recordingStarted(); request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) } else request.deny()
        } catch (e: RuntimeException) { Log.i(TAG, "Permission request already resolved") }
    }

    private fun js(script: String) { web?.evaluateJavascript(script, null) }

    /** Tell the page which layout to use and which UX restrictions apply (also re-sent when a page finishes loading). */
    fun setHost(mode: PadMode, ux: HostUx) {
        val next = AgentPadPolicy.hostJson(mode, ux)
        if (next != hostJson) { invalidateNavigation(); digestBridge.interrupt(); speech.stopSummary() }
        hostJson = next
        driving = mode == PadMode.DRIVING
        restrictions = ux
        // Changing modality never cancels or changes the target of a consented capture.
        pushHost()
    }

    private fun pushHost() {
        if (AgentPadPolicy.isPadUrl(web?.url, devUrl)) {
            val nonce = org.json.JSONObject.quote(digestPageNonce)
            js("if(window.HoloceneNative&&window.HoloceneNative.isDigestPageCurrent($nonce))window.__hnDigestNonce=$nonce")
        }
        js("window.__hnHost&&window.__hnHost($hostJson)")
    }

    /** Keep pre-v1 rendering, but fence its context-dependent toggle at DELIVERY, not merely dispatch. */
    fun confirmPageMenu() {
        if (AgentPadPolicy.isPadUrl(web?.url, devUrl) && AgentPadPolicy.isLegacyPage(web?.url)) {
            val token = navigationToken ?: return
            if (!legacyMenuActive || !navigationHeard || !visible || recordingLive()) return
            val nonce = digestPageNonce
            navigationHeard = false
            navigationToken = null
            navigationCueId = null
            navigationGeneration++
            legacyMenuConfirmation.set(nonce to token)
            // Even an old renderer needs no new handler. Cancel/selection/reopen/lifetime changes revoke
            // this native one-use claim before a queued script can reinterpret the toggle as idle Record.
            js("if(window.__hnDigestNonce===${org.json.JSONObject.quote(nonce)}&&window.HoloceneNative&&" +
                "window.HoloceneNative.consumeLegacyMenuConfirmation(${org.json.JSONObject.quote(nonce)},${org.json.JSONObject.quote(token)}))" +
                "window.__hnControl&&window.__hnControl({action:'toggle_record',via:'menu'})")
        } else confirmNavigation()
    }

    /** Drive the page's own selection / record controls (steering wheel, rotary). The page stays the source of truth. */
    fun control(action: DriveAction, via: String) {
        if (action == DriveAction.TOGGLE_RECORD && navigationToken != null) { confirmPageMenu(); return }
        if (action in listOf(DriveAction.SELECT_PREV, DriveAction.SELECT_NEXT, DriveAction.CANCEL, DriveAction.MENU)) invalidateNavigation()
        if (action == DriveAction.CANCEL) legacyMenuActive = false
        if (action == DriveAction.MENU) legacyMenuActive = AgentPadPolicy.isLegacyPage(web?.url)
        if (legacyMenuActive && action in listOf(DriveAction.MENU, DriveAction.SELECT_PREV, DriveAction.SELECT_NEXT)) {
            legacyReadbackExpected = true
        }
        js("window.__hnControl&&window.__hnControl({action:'${action.js}',via:'$via'})")
    }

    fun recordingLive(): Boolean = state.micLive || announcing || state.nativePending || focusPending || capture.active

    fun retry() { if (!recordingLive()) { teardown(); show() } }

    private fun speakUi(text: String) {
        if (legacyMenuActive && AgentPadPolicy.isLegacyPage(web?.url)) {
            if (legacyReadbackExpected) {
                navigationCue(digestPageNonce, "legacy:${java.util.UUID.randomUUID()}", text)
                return
            }
            invalidateNavigation() // Unrelated status speech cannot lend readiness to a menu selection.
        }
        speech.cue("ui:${android.os.SystemClock.elapsedRealtime()}:${++uiSpeechSeq}", SpeechKind.CUE,
            UiReadback.parts(text), SpeechArbiter.CUE_WAIT_MS, group = "navigation", deferrable = false, replaceCurrentGroup = true)
    }

    /** Cancellation owns the entire attempt, including a live mic whose success is still queued to JS. */
    private fun cancelNativeAttempt(attempt: String) {
        if (captureAttempt == attempt) {
            startToken++
            announcing = false
            state.takeNativePending()
            nativeConsentPage = null
            consentPaused = false
            deferredConsent = null
            recorder.cancel() // DISCARD: never finishNative / Stop & Send
            state.micLive = false
            captureAttempt = null
            speech.recordingEnded()
            cancelledAttempts += attempt
            while (cancelledAttempts.size > 32) cancelledAttempts.remove(cancelledAttempts.first())
        }
        // An old cancel acknowledges only that old attempt; never stop a newer one.
        js("window.__hnCaptureCancelled&&window.__hnCaptureCancelled(${org.json.JSONObject.quote(attempt)})")
    }

    fun interruptStart() {
        if (!announcing && !state.nativePending) return
        val attempt = captureAttempt ?: return
        cancelNativeAttempt(attempt)
        if (!correlatedCapture) js("window.__hnStarted&&window.__hnStarted(false,'interrupted')")
    }

    private fun startResult(ok: Boolean, reason: String = "") {
        val attempt = captureAttempt ?: return
        if (correlatedCapture) js("window.__hnCaptureStarted&&window.__hnCaptureStarted(${org.json.JSONObject.quote(attempt)},$ok,${org.json.JSONObject.quote(reason)})")
        else js("window.__hnStarted&&window.__hnStarted($ok,${org.json.JSONObject.quote(reason)})")
        if (!ok) { captureAttempt = null; announcing = false }
    }

    private fun startNative() {
        val attempt = captureAttempt ?: return
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            microphoneConsent.request(REQUEST_NATIVE_MIC, attempt, false, restrictions.noSetup, explicit = false)
            speech.recordingEnded()
            startResult(false, "permission_needed")
            return
        }
        val err = recorder.start(attempt)
        state.micLive = err == null
        if (err == null) speech.recordingStarted() else speech.recordingEnded()
        startResult(err == null, err ?: "")
    }

    private fun beginNativeAttempt(attempt: String, name: String, correlated: Boolean) {
        if (web == null || !visible || !AgentPadPolicy.isPadUrl(web?.url, devUrl)) return
        if (!Regex("[A-Za-z0-9:_-]{1,120}").matches(attempt) || attempt in cancelledAttempts) return
        if (captureAttempt != null) return // no implicit cancel/replacement of somebody else's mic
        val consent = microphoneConsent.request(REQUEST_NATIVE_MIC, attempt,
            activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED, restrictions.noSetup)
        if (consent == MicrophoneConsent.Step.PENDING) {
            // Any surface's original dialog owns the slot until Android resolves it.
            if (correlated) js("window.__hnCaptureStarted&&window.__hnCaptureStarted(${org.json.JSONObject.quote(attempt)},false,'permission_pending_retry')")
            else js("window.__hnStarted&&window.__hnStarted(false,'permission_pending_retry')")
            return
        }
        captureAttempt = attempt
        correlatedCapture = correlated
        capture.cancel("recording")
        digestBridge.interrupt()
        speech.stopSummary()
        if (consent == MicrophoneConsent.Step.READY) {
            val token = ++startToken
            val go = { if (web != null && startToken == token && captureAttempt == attempt) { announcing = false; startNative() } }
            announcing = true
            if (beforeRecord?.invoke(name, go) != true) speech.arm(null, go)
        } else if (consent == MicrophoneConsent.Step.BLOCKED) {
            startResult(false, "permission_needed")
        } else {
            state.requestNative()
            nativePermissionAttempt = attempt
            nativeConsentPage = ConsentPage(checkNotNull(microphoneConsent.pending), checkNotNull(web), digestPageNonce)
            activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_NATIVE_MIC)
            // The system dialog is now the driver's to answer, not a start that went quiet: the page suspends its start
            // watchdog (HOLOC-95 SR-2). Native still ends the attempt: a result, Cancel, teardown or a real background.
            if (correlated) js("window.__hnCapturePermission&&window.__hnCapturePermission(${org.json.JSONObject.quote(attempt)},'pending')")
        }
    }

    /** Version 2 correlates start, discard, stop and completion across the asynchronous renderer boundary. */
    private fun deliverPadEvent(ev: PadEvent, page: WebView?, nonce: String) {
        if (page == null || page !== web || nonce != digestPageNonce) return
        val correlated = ev.type == "failed" && ev.reason == "NotAllowedError" && ev.id.isNotEmpty() && webPermissionResults.remove(ev.id)
        onPadEvent?.invoke(if (correlated) ev.copy(reason = "web_permission_result") else ev)
    }

    private inner class NativeBridge {
        /** Synchronous one-use delivery fence, including on old pages with no strict navigation handler. */
        @JavascriptInterface fun consumeLegacyMenuConfirmation(nonce: String, token: String): Boolean {
            val claim = legacyMenuConfirmation.get() ?: return false
            return claim.first == nonce && claim.second == token && legacyMenuConfirmation.compareAndSet(claim, null)
        }
        /** Synchronous, read-only fence for scripts that execute after a navigation has rotated native ownership. */
        @JavascriptInterface fun isDigestPageCurrent(nonce: String): Boolean = nonce == digestPageNonce
        @JavascriptInterface fun beginWebCapture(attempt: String) {
            if (attempt.isNotEmpty() && attempt.length <= 120) webCaptureAttempt = attempt
        }
        @JavascriptInterface fun captureVersion(): Int = 2
        @JavascriptInterface fun beginCapture(attempt: String, name: String) { activity.runOnUiThread { beginNativeAttempt(attempt, name, true) } }
        @JavascriptInterface fun cancelCapture(attempt: String) { activity.runOnUiThread { cancelNativeAttempt(attempt) } }
        @JavascriptInterface fun stopCapture(attempt: String) { activity.runOnUiThread { if (captureAttempt == attempt) finishNative() } }
        @JavascriptInterface fun start() = startFor("")
        @JavascriptInterface fun startFor(name: String) { activity.runOnUiThread {
            // Legacy operations have no attempt id: they must never mutate a v2 owner/token.
            if (captureAttempt == null) beginNativeAttempt("legacy:${++legacySequence}", name, false)
        } }
        @JavascriptInterface fun cancelStart() { activity.runOnUiThread {
            if (!correlatedCapture) captureAttempt?.let { cancelNativeAttempt(it) }
        } }

        @JavascriptInterface fun stop() {
            activity.runOnUiThread { if (!correlatedCapture) finishNative() }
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
                when (microphoneConsent.request(REQUEST_FOCUS_MIC, digestPageNonce,
                    activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED, restrictions.noSetup)) {
                    MicrophoneConsent.Step.READY -> capture.start()
                    MicrophoneConsent.Step.REQUEST -> {
                        focusPending = true
                        focusPermissionOwner = digestPageNonce
                        activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_FOCUS_MIC)
                    }
                    MicrophoneConsent.Step.PENDING -> focusCaptureState("Microphone permission is awaiting an answer. Retry explicitly after it closes.")
                    MicrophoneConsent.Step.BLOCKED -> focusPermissionRefused()
                }
            }
        }

        @JavascriptInterface fun stopFocus() { activity.runOnUiThread { capture.stop() } }
        @JavascriptInterface fun cancelFocus() { activity.runOnUiThread {
            focusPending = false
            capture.cancel("operator")
        } }

        @JavascriptInterface fun privateSpeechAdmission(json: String, nonce: String) { activity.runOnUiThread {
            if (!trustedPage(nonce)) return@runOnUiThread
            try {
                val o = org.json.JSONObject(json)
                val a = o.optJSONArray("transitions")
                val transitions = (0 until minOf(a?.length() ?: 0, 4)).map { index ->
                    val edge = a!!.getJSONObject(index)
                    PrivateAdmission.Transition(edge.getLong("at"), edge.getBoolean("allowed"))
                }
                speech.updatePrivateAdmission(o.getBoolean("ready"), o.getBoolean("allowed"), transitions)
            } catch (_: Exception) { speech.updatePrivateAdmission(false, false, emptyList()) }
        } }
        @JavascriptInterface fun speakPrivateUi(id: String, text: String, nonce: String) { activity.runOnUiThread {
            // Not the trusted, visible page: nothing is spoken. The current page instance is told so instead of waiting forever
            // (F-Q8). A caller holding any other nonce (a stale or foreign page) gets nothing: its ids are only unique within
            // its own page instance, so a report addressed to the current page could land on one of that page's live requests
            // (HOLOC-95 FQ8-IDCOLLIDE).
            if (trustedPage(nonce)) speech.privateReadback(id, text) else if (nonce == digestPageNonce) speech.onPrivatePhase?.invoke(id, "dropped")
        } }
        @JavascriptInterface fun cancelPrivateUi(id: String, nonce: String) { activity.runOnUiThread {
            if (trustedPage(nonce)) speech.cancelPrivate(id)
        } }

        /** Local interface readback only; never assigns or synthesizes an agent reply voice. */
        @JavascriptInterface fun speakUi(text: String) {
            legacyMenuConfirmation.set(null) // A renderer selection/readback change revokes even before its UI post.
            activity.runOnUiThread {
                if (visible && AgentPadPolicy.isPadUrl(web?.url, devUrl)) this@AgentPadHost.speakUi(text)
            }
        }
        @JavascriptInterface fun navigationCue(nonce: String, token: String, text: String) { activity.runOnUiThread {
            this@AgentPadHost.navigationCue(nonce, token, text)
        } }
        @JavascriptInterface fun cancelNavigation(nonce: String, token: String) { activity.runOnUiThread {
            if (nonce == digestPageNonce && token == navigationToken) invalidateNavigation()
        } }

        /**
         * Play a reply natively (assistant speech, transient may-duck focus) instead of in the WebView `<audio>`
         * element, which would take permanent music focus away from the radio. [id] comes back in __hnPlayback.
         */
        @JavascriptInterface fun playReply(id: String, b64: String, ext: String, generation: String?) {
            val bytes = try { Base64.decode(b64, Base64.DEFAULT) } catch (e: IllegalArgumentException) { null }
            activity.runOnUiThread {
                if (web == null) return@runOnUiThread
                if (bytes == null || bytes.isEmpty()) js("window.__hnPlayback&&window.__hnPlayback(${org.json.JSONObject.quote(id)},'error','bad_audio')")
                else {
                    // Admission is native and asynchronous (fresh snapshot + durable token before the clip is queued):
                    // the summary is interrupted only once the reply is really admitted, and a denial is reported then.
                    speech.reply(id, bytes, ext, WithdrawalAdmission.metadata(generation),
                        beforeOffer = { speech.stopSummary(); digestBridge.interrupt() },
                        denied = { js("window.__hnPlayback&&window.__hnPlayback(${org.json.JSONObject.quote(id)},'error','withdrawal_authority_unavailable')") })
                }
            }
        }

        /**
         * Chunk [index] of [total] of the reply [id] (its full key): the watcher uploads a long reply sentence by sentence
         * while it renders the rest. The chunks play back to back as one reply through the speech queue; the page sends
         * them in order as they arrive, and again from chunk 1 after a recording stopped the reply.
         */
        @JavascriptInterface fun playReplyChunk(id: String, index: Int, total: Int, b64: String, ext: String, generation: String?) {
            val bytes = try { Base64.decode(b64, Base64.DEFAULT) } catch (e: IllegalArgumentException) { null }
            if (bytes == null || bytes.isEmpty()) return
            activity.runOnUiThread {
                if (web != null) speech.replyChunk(id, index, total, bytes, ReplyFocus.ext(ext), WithdrawalAdmission.metadata(generation),
                    beforeOffer = { speech.stopSummary(); digestBridge.interrupt() },
                    // A denied first chunk means nothing was queued: the page must hear it, not wait for a phase that never comes.
                    denied = { js("window.__hnPlayback&&window.__hnPlayback(${org.json.JSONObject.quote(id)},'error','withdrawal_authority_unavailable')") })
            }
        }

        @JavascriptInterface fun setWithdrawalSnapshot(raw: String) {
            activity.runOnUiThread { speech.withdrawalSnapshot(raw) }
        }

        @JavascriptInterface fun invalidateWithdrawalAuthority() {
            activity.runOnUiThread { speech.invalidateWithdrawalAuthority() }
        }

        @JavascriptInterface fun revokeGenerations(ids: String) {
            activity.runOnUiThread { speech.revokeGenerations(ids) }
        }

        @JavascriptInterface fun stopReply() {
            activity.runOnUiThread { speech.stopReply(null) }
        }

        /** Versioned, handle-correlated governed REPLY protocol; it does not authorize SUMMARY audio. */
        @JavascriptInterface fun governedReplyVersion(): Int = 1

        @JavascriptInterface fun offerGovernedReply(request: String, b64: String, ext: String, generation: String?, nonce: String) {
            val bytes = if (b64.length <= 3_000_000) try { Base64.decode(b64, Base64.DEFAULT) } catch (_: Exception) { null } else null
            activity.runOnUiThread {
                if (!trustedPage(nonce)) return@runOnUiThread
                val metadata = WithdrawalAdmission.metadata(generation)
                val usable = bytes?.takeIf { it.isNotEmpty() && it.size <= 2 * 1024 * 1024 } ?: byteArrayOf()
                speech.governedAttempts.offer(nonce, request, usable, ReplyFocus.ext(ext), metadata)
            }
        }

        @JavascriptInterface fun cancelGovernedReply(handle: String, nonce: String) { activity.runOnUiThread {
            if (trustedPage(nonce)) speech.governedAttempts.cancel(nonce, handle)
        } }

        /** Distinct Summary channel: generation metadata is only a claim checked against native V2 authority. */
        @JavascriptInterface fun governedSummaryVersion(): Int = 1

        @JavascriptInterface fun offerGovernedSummary(request: String, b64: String, ext: String, generation: String?, nonce: String) {
            val bytes = if (b64.length <= 3_000_000) try { Base64.decode(b64, Base64.DEFAULT) } catch (_: Exception) { null } else null
            activity.runOnUiThread {
                if (!trustedPage(nonce)) return@runOnUiThread
                val usable = bytes?.takeIf { it.isNotEmpty() && it.size <= 2 * 1024 * 1024 } ?: byteArrayOf()
                speech.governedSummaryAttempts.offer(nonce, request, usable, ReplyFocus.ext(ext), WithdrawalAdmission.metadata(generation))
            }
        }

        @JavascriptInterface fun cancelGovernedSummary(handle: String, nonce: String) { activity.runOnUiThread {
            if (trustedPage(nonce)) speech.governedSummaryAttempts.cancel(nonce, handle)
        } }

        /** HOLOC-97: an agent's settled reply may be answered through the car's assistant; see [DriveReplyPort]. */
        @JavascriptInterface fun driveReplyVersion(): Int = 1
        @JavascriptInterface fun offerDriveReply(json: String, nonce: String) { activity.runOnUiThread {
            if (json.length <= 4096 && trustedPage(nonce)) driveReplies.offer(json)
        } }
        /** Taking a card down is safe from a page that is just leaving, so it needs the page's nonce but not its screen. */
        @JavascriptInterface fun withdrawDriveReply(replyKey: String, nonce: String) { activity.runOnUiThread {
            if (nonce == digestPageNonce) driveReplies.withdraw(replyKey)
        } }
        /** Synchronous, so off the UI thread: only the unguessable nonce of the live pad page is checked. */
        @JavascriptInterface fun pendingDriveMemos(nonce: String): String = if (nonce == digestPageNonce) driveReplies.pending() else "[]"
        @JavascriptInterface fun ackDriveMemo(memoId: String, nonce: String) { if (nonce == digestPageNonce) driveReplies.acknowledge(memoId) }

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
        @JavascriptInterface fun speechProgress(memoId: String, seq: Int, b64: String, ext: String, generation: String?) {
            if (!SpeechArbiter.validMemoId(memoId)) return
            val bytes = try { Base64.decode(b64, Base64.DEFAULT) } catch (e: IllegalArgumentException) { null }
            if (bytes == null || bytes.isEmpty()) return
            activity.runOnUiThread { if (web != null) speech.progress(memoId, seq, bytes, ReplyFocus.ext(ext), WithdrawalAdmission.metadata(generation)) }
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
            val page = web
            val nonce = digestPageNonce
            if ((ev.type == "menu_state" && ev.reason != "open") ||
                ev.type in setOf("selected", "recording", "focus_recording", "cancelled")) legacyMenuConfirmation.set(null)
            activity.runOnUiThread { deliverPadEvent(ev, page, nonce) }
        }

        /** Fallback getUserMedia path: the page reports its stream closed so backgrounding stops reloading it. */
        @JavascriptInterface fun micClosed() {
            activity.runOnUiThread { state.micLive = false; speech.recordingEnded() }
        }
    }

    private fun finishNative(expected: String? = captureAttempt) {
        val attempt = expected ?: return
        if (captureAttempt != attempt || !recorder.active) return
        val correlated = correlatedCapture
        val bytes = recorder.stop()
        state.micLive = false
        captureAttempt = null
        speech.recordingEnded()
        val b64 = if (bytes == null) "" else Base64.encodeToString(bytes, Base64.NO_WRAP)
        val capture = recorder.lastSummary?.toJson() ?: "null"
        if (correlated) js("window.__hnCaptureStopped&&window.__hnCaptureStopped(${org.json.JSONObject.quote(attempt)},'$b64','audio/ogg',$capture)")
        else js("window.__hnStopped&&window.__hnStopped('$b64','audio/ogg',$capture)")
    }

    /** Shared consent slot also covers the legacy WebView getUserMedia path. */
    private fun requestWebAudio(request: PermissionRequest) {
        val attempt = webCaptureAttempt
        webCaptureAttempt = null
        when (microphoneConsent.request(REQUEST_AUDIO, digestPageNonce,
            activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED, restrictions.noSetup)) {
            MicrophoneConsent.Step.READY -> resolve(request, true)
            MicrophoneConsent.Step.REQUEST -> {
                held = request
                heldWebAttempt = attempt
                heldOwner = digestPageNonce
                activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_AUDIO)
            }
            MicrophoneConsent.Step.BLOCKED -> { onMicrophoneRefused?.invoke() ?: speakUi(MicrophoneAccess.BLOCKED); request.deny() }
            MicrophoneConsent.Step.PENDING -> { request.deny() } // never replace the original request/page
        }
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
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) { pageStarted(view) }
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
                    requestWebAudio(request)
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
