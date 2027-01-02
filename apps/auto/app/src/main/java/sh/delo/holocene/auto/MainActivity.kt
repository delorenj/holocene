package sh.delo.holocene.auto

import android.Manifest
import android.app.Activity
import android.app.role.RoleManager
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.widget.EditText
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.concurrent.thread

class MainActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private val timers = Handler(Looper.getMainLooper())
    private val session = DiagnosticSession()
    private val preview get() = session.preview
    private lateinit var body: LinearLayout
    private lateinit var status: TextView
    private lateinit var content: FrameLayout
    private lateinit var scroll: ScrollView
    private lateinit var pad: AgentPadHost
    private var tab = PadTab.PAD
    private var showingPad = true
    private val nativeAccess by lazy { AutoNativeAccess.from(applicationContext) }
    private val enrollmentWorker = java.util.concurrent.Executors.newSingleThreadExecutor()
    private var enrollmentBusy = false
    private var carHost: CarHost? = null
    private var unrestricted = false
    private var hostUx = HostUx.UNKNOWN // fail closed until the car host reports

    // Steering-wheel control (see DriveControls): pure state machine plus the Android plumbing around it.
    private lateinit var tabs: LinearLayout
    private lateinit var settings: DriveSettings
    private lateinit var inspector: KeyInspector
    private val controls = DriveControls()
    // Every sound the app makes goes through this one queue (SpeechArbiter): wheel cues, the instant ack, the heard
    // echo, progress narration and replies. Created in onCreate and shared with the pad.
    private lateinit var voice: SpeechHost
    private var wheelSession: WheelSession? = null
    private var resumed = false
    private var lastWheelAt = 0L
    private var learning: DriveAction? = null
    private val learnSwallowed = HashSet<Int>()
    private val microphoneConsent = MicrophoneConsent()
    private var driveReplies: DriveReplyHost? = null // created in onCreate and shared with the pad
    private val microphoneReadiness = MicrophoneReadiness()
    private var microphoneOfferId: String? = null
    private var microphoneOfferGeneration = 0
    private var microphoneRecoveryScheduled = false
    private var microphoneRecoveryGeneration = 0
    private var permissionResultBeforeResume = false
    private var permissionResultId: String? = null
    private var permissionResultGranted = false
    // Pending is not delivered: only a completed, still-current grant cue owns the epoch.
    private var permissionGrantCueReported = false
    private var permissionGrantCuePending: String? = null
    private var permissionGrantCuePendingAt = 0L
    private var permissionGrantCueGeneration = 0
    private val spokenActions = SpokenActions()
    private var navigationOfferId: String? = null
    private var navigationOfferGeneration = 0
    private var twoButtonNavigation = false
    private var navigationKeys: KeyMapping.NavigationKeys? = null
    private var navigationButton: Button? = null
    private var menuSelection: TextView? = null
    private var menuNext: Button? = null
    private var menuChoose: Button? = null
    private var menuCancel: Button? = null
    private var menuHelpOffered = false
    private var nativeMenuDepth = 1
    private var navigationMenuReady = false
    private var navigationMenuGeneration = 0
    private var navigationMenuSpeechId: String? = null
    private var drivingGuidanceOffered = false
    private var drivingGuidanceHeard = false
    private var enrollmentGuidanceId: String? = null
    private val enrollmentWheel by lazy {
        EnrollmentWheelCoordinator(spokenActions, { text, heard ->
            val id = "enrollment-guidance:${SystemClock.elapsedRealtime()}:${++actionSpeechSeq}"
            enrollmentGuidanceId = id
            voice.cue(id, SpeechKind.CUE, UiReadback.parts(text), SpeechArbiter.CUE_WAIT_MS,
                group = "navigation", deferrable = false, replaceCurrentGroup = true, readback = true) {
                if (enrollmentGuidanceId == id) enrollmentGuidanceId = null
                heard()
            }
        }, { recomputeNavigation() })
    }
    private fun enrollmentCanOwnWheel() = microphoneOfferId == null && !microphoneReadiness.offerOpen

    private fun cancelEnrollmentGuidance() {
        enrollmentWheel.interrupt()
        val id = enrollmentGuidanceId
        enrollmentGuidanceId = null
        if (id != null) voice.arbiter.cancel(id, "wheel_owner_changed")
    }
    private var learnHold = false
    private var pendingLearn: Pair<Int, DriveAction>? = null
    private var inspectingKeys = false
    private var pageMenu = false
    /**
     * Whether the page on screen reports its menu state (the Wingman page does since HOLOC-95 F-Q5); older pages never do.
     * It belongs to the live page, not to the tab: [AgentPadHost.menuReported] clears when a page starts or is torn down,
     * so a reload or retry that swaps in an older page re-learns it, and re-selecting the tab that is already showing keeps it.
     */
    private val pageMenuReported get() = pad.menuReported
    /** Saved bindings could not be operated and were replaced by the defaults: said once, when the screen is up (HOLOC-95 SR-3). */
    private var mappingRepairNotice: String? = null
    private var pageTextFocus = false
    private var diagnosticArming = false
    private var diagnosticStartToken = 0
    private var diagnosticAckId: String? = null
    private var privacyReadToken = 0
    private var actionSpeechSeq = 0L
    private var inspectorLog: TextView? = null
    private var inspectorInfo: TextView? = null
    private var recognizer: SpeechRecognizer? = null
    private var recorder: AudioRecord? = null
    @Volatile private var capturing = false
    private var audio: AudioManager? = null
    private var focus: AudioFocusRequest? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        audio = getSystemService(AudioManager::class.java)
        scroll = ScrollView(this)
        body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 16, 24, 24)
            setBackgroundColor(Color.rgb(11, 16, 32))
        }
        scroll.addView(body)
        content = FrameLayout(this)
        // Debug builds only: a validated localhost dev-server origin from the launch intent, never persisted.
        val debuggable = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val devUrl = AgentPadPolicy.devPadUrlOrNull(intent.getStringExtra(EXTRA_PAD_URL), debuggable)
        voice = SpeechHost(this)
        enrollmentWorker.execute { nativeAccess.withdrawalInstaller.install() }
        voice.onArbiterDecision = ::onMicrophoneSpeechDecision
        val replies = DriveReplyHost.from(this).also { driveReplies = it }
        pad = AgentPadHost(this, content, devUrl, voice, microphoneConsent, replies)
        settings = DriveSettings(this)
        val loadedMapping = settings.loadMapping()
        controls.mapping = loadedMapping.mapping
        mappingRepairNotice = loadedMapping.repairNotice()
        inspector = KeyInspector(this).also {
            it.meta = { mapOf("mapping" to controls.mapping.serialize(), "installer" to installSource(), "session" to (wheelSession?.held == true).toString()) }
            it.onChanged = { refreshInspector() }
        }
        pad.onPadEvent = { ev -> onPadEvent(ev) }
        pad.onNativeGrantCue = { offerGrantCue(DriveSpeech.MIC_GRANTED_RETRY) }
        pad.onMicrophoneResult = { text -> speakMicrophoneResult(text) }
        pad.onMicrophoneRefused = { microphoneRefused() }
        pad.onEnrollmentNeeded = {
            val snapshot = nativeAccess.coordinator.snapshot()
            if (snapshot.access != NativeAccessState.AVAILABLE && resumed && tab == PadTab.PAD) {
                if (mode() == PadMode.DRIVING) {
                    enrollmentWheel.notice(snapshot)
                } else android.app.AlertDialog.Builder(this).setMessage(snapshot.message)
                    .setPositiveButton("Enrollment") { _, _ -> showView(PadTab.WINGMAN) }
                    .setNegativeButton("Close", null).show()
            }
        }
        bindPadMenuReport()
        pad.beforeRecord = { name, go -> announceRecording(name, go) }
        pad.echoAllowed = { speaking() }
        tabs = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(Color.rgb(11, 16, 32))
            for (destination in PadTabs.ALL) {
                addView(Button(this@MainActivity).apply {
                    text = PadTabs.title(destination)
                    isAllCaps = false
                    // Car touch targets: at least 76 px tall with 22 sp text (was 56 px / 14 sp).
                    minHeight = 80
                    minimumHeight = 80
                    textSize = 22f
                    setOnClickListener { showView(destination) }
                }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            }
            if (CarHost.isCarHostAvailable(this@MainActivity) && installSource() != PLAY_STORE) addView(TextView(this@MainActivity).apply {
                text = "SIDELOAD: blocked while driving"
                textSize = 14f
                gravity = android.view.Gravity.CENTER
                setPadding(16, 0, 16, 0)
                setTextColor(Color.BLACK)
                setBackgroundColor(Color.rgb(255, 152, 0))
            }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.MATCH_PARENT))
            if (devUrl != null) addView(TextView(this@MainActivity).apply {
                text = "DEV $devUrl"
                textSize = 14f
                gravity = android.view.Gravity.CENTER
                setPadding(16, 0, 16, 0)
                setTextColor(Color.BLACK)
                setBackgroundColor(Color.rgb(255, 193, 7))
            }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.MATCH_PARENT))
        }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(11, 16, 32))
            // targetSdk 35 is edge-to-edge: keep the tabs out from under the status/navigation bars.
            setOnApplyWindowInsetsListener { v, insets ->
                val bars = insets.getInsets(android.view.WindowInsets.Type.systemBars())
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                android.view.WindowInsets.CONSUMED
            }
            addView(tabs, LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            addView(makeAppMenuControls(), LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            addView(content, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        })
        status = label("Host UX unknown; capture and detail disabled", 18f)
        connectHost()
        scheduleDiagnosticIntent(intent)
        showView(PadTab.PAD)
        applyMode()
    }

    private fun mode(): PadMode = PadModes.of(packageManager.hasSystemFeature(PackageManager.FEATURE_AUTOMOTIVE), hostUx)

    private fun showView(destination: PadTab) {
        if (controls.locked(SystemClock.uptimeMillis()) || pad.recordingLive()) {
            sayAction("Recording. Stop or cancel before changing surface."); return
        }
        if (!PadTabs.allowed(destination, mode())) return
        cancelDrivingOffer()
        invalidateNativeNavigation()
        twoButtonNavigation = false
        navigationKeys = null
        pad.invalidateNavigation()
        enrollmentWheel.closeOwned()
        spokenActions.close()
        recomputeNavigation()
        // Only a real surface change clears the page menu: re-selecting the tab on screen does not reload its page, so a
        // menu the page reports open stays open (HOLOC-95 FQ5-RESELECT; the page's report, not this flag, is the truth).
        if (destination != tab) pageMenu = false
        tab = destination
        privacyReadToken++
        pageTextFocus = false
        showingPad = destination != PadTab.DIAGNOSTICS
        syncWheel()
        if (showingPad) {
            pad.setSurface(if (destination == PadTab.WINGMAN) AgentPadPolicy.SURFACE_WINGMAN else "")
            refreshPad()
        } else {
            pad.teardown()
            content.removeAllViews()
            content.addView(scroll)
        }
    }

    private fun refreshPad() {
        if (!showingPad) return
        // Never torn down for driving: the page switches to its driving layout instead.
        pad.setHost(mode(), hostUx)
        if (tab == PadTab.WINGMAN && nativeAccess.coordinator.snapshot().access != NativeAccessState.AVAILABLE) {
            showEnrollment()
        } else pad.show()
    }

    private fun showEnrollment() {
        val snapshot = nativeAccess.coordinator.snapshot()
        if (mode() == PadMode.DRIVING) pad.message("", retry = false)
        else pad.enrollmentMessage(snapshot.message, EnrollmentPresentation.label(snapshot.action), snapshot.action != EnrollmentAction.NONE) { runEnrollment(snapshot.action) }
    }

    private fun runEnrollment(action: EnrollmentAction) {
        if (enrollmentBusy) { sayAction("Enrollment is already in progress."); return }
        val current = nativeAccess.coordinator.snapshot()
        if (current.access == NativeAccessState.AVAILABLE) { enrollmentWheel.closeOwned(); refreshPad(); sayAction("Private features are ready."); return }
        if (action == EnrollmentAction.NONE || current.action != action) { refreshPad(); sayReadback(current.message); return }
        val initiatedTab = tab
        enrollmentBusy = true
        sayAction("${EnrollmentPresentation.label(action)} in progress.")
        enrollmentWorker.execute {
            nativeAccess.coordinator.perform(action)
            nativeAccess.withdrawalInstaller.install()
            main.post {
                enrollmentBusy = false
                if (isFinishing || isDestroyed) return@post
                val snapshot = nativeAccess.coordinator.snapshot()
                val eligible = showingPad && tab == initiatedTab && resumed && mode() == PadMode.DRIVING && enrollmentCanOwnWheel()
                enrollmentWheel.completeAfterRefresh(snapshot, showingPad && tab == initiatedTab && tab == PadTab.WINGMAN,
                    eligible, { refreshPad(); if (resumed) refreshMicrophoneReadiness() }, { sayReadback(it) }) {
                    resumed && showingPad && tab == initiatedTab && mode() == PadMode.DRIVING &&
                        nativeAccess.coordinator.snapshot() == snapshot && !pad.recordingLive() && enrollmentCanOwnWheel()
                }
            }
        }
    }

    private fun openEnrollmentActions(snapshot: EnrollmentSnapshot = nativeAccess.coordinator.snapshot()) {
        if (!enrollmentCanOwnWheel()) return
        enrollmentWheel.closeOwned()
        spokenActions.close()
        recomputeNavigation()
        enrollmentWheel.guidance(snapshot) {
            resumed && showingPad && tab == PadTab.WINGMAN && mode() == PadMode.DRIVING &&
                nativeAccess.coordinator.snapshot() == snapshot && !pad.recordingLive() && enrollmentCanOwnWheel()
        }
    }

    private fun resumeEnrollmentGuidance() {
        if (!resumed || !showingPad || tab != PadTab.WINGMAN || mode() != PadMode.DRIVING || !enrollmentCanOwnWheel()) return
        val snapshot = nativeAccess.coordinator.snapshot()
        enrollmentWheel.resume(snapshot, !pad.recordingLive()) {
            resumed && showingPad && tab == PadTab.WINGMAN && mode() == PadMode.DRIVING &&
                nativeAccess.coordinator.snapshot() == snapshot && !pad.recordingLive() && enrollmentCanOwnWheel()
        }
    }

    private fun cancelDrivingOffer() {
        navigationOfferGeneration++
        val id = navigationOfferId
        navigationOfferId = null
        if (id != null) {
            drivingGuidanceOffered = false
            voice.arbiter.cancel(id, "navigation_offer_cancelled")
        }
    }

    private fun offerDrivingNavigation() {
        if (!resumed || mode() != PadMode.DRIVING || drivingGuidanceOffered || spokenActions.open ||
            microphoneReadiness.offerOpen || microphoneOfferId != null || pad.recordingLive() ||
            controls.locked(SystemClock.uptimeMillis())) return
        drivingGuidanceOffered = true
        val mapping = controls.mapping
        val text = if (AppMenuUi.controlsAllowed(hostUx)) AppMenuUi.OFFER else AppMenuUi.UNAVAILABLE
        val generation = ++navigationOfferGeneration
        val id = "driving-navigation:$generation:${++actionSpeechSeq}"
        navigationOfferId = id
        voice.cue(id, SpeechKind.CUE, UiReadback.parts(text), SpeechArbiter.CUE_WAIT_MS,
            group = "driving-navigation", deferrable = true, readback = true,
            stillValid = { resumed && mode() == PadMode.DRIVING && controls.mapping == mapping &&
                !spokenActions.open && !pad.recordingLive() && !controls.locked(SystemClock.uptimeMillis()) &&
                navigationOfferGeneration == generation }) {
            if (navigationOfferGeneration == generation && navigationOfferId == id &&
                resumed && mode() == PadMode.DRIVING && controls.mapping == mapping && !spokenActions.open &&
                !pad.recordingLive() && !controls.locked(SystemClock.uptimeMillis())) {
                navigationOfferId = null
                drivingGuidanceHeard = true
            }
        }
    }

    /** An explicit, persistent app action is consent. Neither a cue completion nor a selection key is consent. */
    private fun makeNavigationButton() = Button(this).apply {
        text = "App menu"
        contentDescription = "App menu"
        isAllCaps = false
        minHeight = 80
        textSize = 22f
        setOnClickListener { if (AppMenuUi.controlsAllowed(hostUx)) beginDrivingNavigation() }
    }

    /** The production layout helper is also used by the fake-View joined tests. */
    private fun makeAppMenuControls() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        navigationButton = makeNavigationButton()
        addView(navigationButton)
        menuSelection = TextView(this@MainActivity).apply {
            textSize = 20f
            setTextColor(Color.rgb(238, 243, 255))
        }
        addView(menuSelection)
        fun control(title: String, action: DriveAction) = Button(this@MainActivity).apply {
            text = title
            contentDescription = title
            isAllCaps = false
            minHeight = 80
            textSize = 22f
            setOnClickListener { menuInput(action) }
            addView(this)
        }
        menuNext = control("Next", DriveAction.SELECT_NEXT)
        menuChoose = control("Choose", DriveAction.TOGGLE_RECORD)
        menuCancel = control("Cancel", DriveAction.CANCEL)
        refreshAppMenuControls()
    }

    /** A stale click can NEVER become the page's context-dependent Record/Send input. */
    private fun menuInput(action: DriveAction) {
        if (!AppMenuUi.controlsAllowed(hostUx, pageMenu, nativeMenuDepth) || !resumed ||
            (!spokenActions.open && !pageMenu) || controls.locked(SystemClock.uptimeMillis()) ||
            pad.recordingLive() || diagnosticArming || session.phase == DiagnosticPhase.CAPTURING ||
            microphoneOfferId != null || microphoneReadiness.offerOpen) return
        performFrom(DriveResult(true, action), null)
    }

    private fun refreshAppMenuControls() {
        if (navigationButton == null && menuSelection == null) return
        val open = spokenActions.open || pageMenu
        val allowed = AppMenuUi.controlsAllowed(hostUx, pageMenu, nativeMenuDepth)
        val locked = controls.locked(SystemClock.uptimeMillis()) || diagnosticArming ||
            session.phase == DiagnosticPhase.CAPTURING || (::pad.isInitialized && pad.recordingLive()) ||
            microphoneOfferId != null || microphoneReadiness.offerOpen
        navigationButton?.apply {
            visibility = if (AppMenuUi.controlsAllowed(hostUx)) android.view.View.VISIBLE else android.view.View.GONE
            isEnabled = resumed && !locked
        }
        menuSelection?.apply {
            // Never copy private page readback into native text; the page owns its bounded action label.
            val title = when {
                !allowed -> "App menu controls unavailable"
                spokenActions.open -> spokenActions.selected?.label.orEmpty()
                pageMenu -> "Current page actions"
                else -> ""
            }
            text = if (hostUx.maxLabel > 0) title.take(hostUx.maxLabel) else title
            contentDescription = text
            visibility = if (allowed && open) android.view.View.VISIBLE else android.view.View.GONE
        }
        for (button in listOfNotNull(menuNext, menuChoose, menuCancel)) {
            button.visibility = if (open && allowed) android.view.View.VISIBLE else android.view.View.GONE
            button.isEnabled = resumed && !locked
        }
        menuChoose?.isEnabled = resumed && !locked && (if (spokenActions.open) nativeSelectionReady() else pageMenu)
    }

    private fun enrollmentRouteSelected() = when (spokenActions.selected?.id?.let { SpokenRouting.route(it) }) {
        SpokenRoute.ENROLLMENT_START, SpokenRoute.ENROLLMENT_CHECK,
        SpokenRoute.ENROLLMENT_RESET, SpokenRoute.ENROLLMENT_HELP -> true
        else -> false
    }

    private fun nativeSelectionReady() =
        if (enrollmentRouteSelected()) enrollmentWheel.canConfirm() else navigationMenuReady

    private fun beginDrivingNavigation() {
        if (!resumed || controls.locked(SystemClock.uptimeMillis()) || pad.recordingLive() ||
            diagnosticArming || session.phase == DiagnosticPhase.CAPTURING) return
        cancelDrivingOffer()
        cancelMicrophoneOffer()
        cancelEnrollmentGuidance()
        pad.invalidateNavigation()
        if (showingPad && pageMenu) pad.control(DriveAction.CANCEL, "navigation")
        pageMenu = false
        navigationKeys = if (mode() == PadMode.DRIVING) controls.mapping.navigationKeys() else null
        twoButtonNavigation = navigationKeys != null
        openActions()
    }

    /** Parked shows the tabs; driving shows only the pad. */
    private fun applyMode() {
        if (mode() == PadMode.DRIVING) pageTextFocus = false
        tabs.visibility = if (PadTabs.barVisible(mode())) android.view.View.VISIBLE else android.view.View.GONE
        refreshAppMenuControls()
        // Mode changes never navigate, reload, or retarget a recording.
        if (!showingPad) render()
        syncWheel()
    }

    private fun label(text: String, size: Float = 16f): TextView = TextView(this).apply {
        this.text = text
        textSize = size
        setTextColor(Color.rgb(238, 243, 255))
        setPadding(0, 8, 0, 8)
        body.addView(this)
    }

    private fun button(text: String, action: () -> Unit) {
        body.addView(Button(this).apply {
            this.text = text
            isAllCaps = false
            minHeight = 56
            setOnClickListener { action() }
        })
    }

    private fun scheduleDiagnosticIntent(intent: Intent, attempt: Int = 0) {
        val mic = intent.getBooleanExtra(EXTRA_RUN_MIC, false)
        val asr = intent.getBooleanExtra(EXTRA_RUN_ASR, false)
        if (mic == asr) return
        timers.postDelayed({
            // A car host reports "restricted" first and "unrestricted" a moment later (about 1.7 s after start on the
            // Honda image, just after HOST_SETTLE_MS). Wait for it instead of refusing the probe in that gap, which made
            // auto:sim:mic-check time out as INCONCLUSIVE.
            if (!unrestricted && attempt < HOST_WAIT_ATTEMPTS) { scheduleDiagnosticIntent(intent, attempt + 1); return@postDelayed }
            probe("diagnostic_intent", "mic=$mic asr=$asr unrestricted=$unrestricted attempt=$attempt")
            when {
                mic && unrestricted -> microphoneProbe()
                asr && unrestricted -> recognitionProbe()
                else -> report("Diagnostic intent refused: host restricted or unknown")
            }
        }, if (attempt == 0) HOST_SETTLE_MS else HOST_WAIT_STEP_MS)
    }

    private fun probe(event: String, detail: String = "") {
        Log.i(TAG, "event=$event t=${SystemClock.elapsedRealtime()} gen=${session.generation} $detail".trim())
    }

    private fun report(message: String, driverMessage: String = message) {
        Log.i(TAG, message)
        status.text = if (mode() == PadMode.DRIVING && hostUx.noText) "" else if (hostUx.maxLabel > 0) message.take(hostUx.maxLabel) else message
        if (!showingPad && mode() == PadMode.DRIVING) sayAction(driverMessage)
    }

    @Suppress("DEPRECATION") // The int-flags overload also works on the Honda's Android 12L.
    private fun recognitionProvider(): String {
        val selected = Settings.Secure.getString(contentResolver, "voice_recognition_service").orEmpty()
        val services = packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
            .joinToString(",") { "${it.serviceInfo.packageName}/${it.serviceInfo.name}" }
        return "selected=$selected services=$services"
    }

    private fun render() {
        body.removeAllViews()
        if (mode() == PadMode.DRIVING) {
            status = label("", 18f) // no restricted detail, editor, keyboard, or animation
            if (!spokenActions.open && !showingPad) openDiagnostics()
            return
        }
        label("Holocene Auto · FIXTURE", 26f)
        label("Emulator diagnostic only · no live agents · not driving approved")
        val hostConnected = carHost?.connected == true
        status = label(
            when {
                unrestricted -> "Host unrestricted; diagnostic controls only"
                hostConnected -> "Host restricted/unknown; no detail, capture or playback"
                else -> "Not a car host; fixture availability shown read-only, diagnostics disabled"
            },
        )
        val roles = getSystemService(RoleManager::class.java)
        label("Assistant role available=${roles.isRoleAvailable(RoleManager.ROLE_ASSISTANT)}, held=${roles.isRoleHeld(RoleManager.ROLE_ASSISTANT)}; no role change")
        label("Recognition provider=${SpeechRecognizer.isRecognitionAvailable(this)}; on-device=${SpeechRecognizer.isOnDeviceRecognitionAvailable(this)}")
        val isAutomotiveDevice = packageManager.hasSystemFeature(PackageManager.FEATURE_AUTOMOTIVE)
        if (unrestricted || !isAutomotiveDevice) {
            button("Open privacy policy in browser") {
                openPrivacyPolicy()
            }
        }
        if (carHost == null || unrestricted) body.addView(buildInspector())
        if (!unrestricted) return
        for (agent in Fixtures.agents) {
            label("FIXTURE · ${agent.employee} · ${agent.state}\n${agent.runtime} / ${agent.nativeSession}\nObserved ${agent.observedAt} · read-only")
        }
        button("Preview canned input (never send)") {
            preview.select("fixture-thread-1")
            preview.finalTranscript("Summarize recent work")
            report("${preview.preview}\n${preview.state}")
        }
        button("Probe microphone for 6 seconds (no audio saved)") { microphoneProbe() }
        button("Probe final ASR + local diagnostic acknowledgement") { recognitionProbe() }
        button("Cancel diagnostic capture / playback / unsent preview") { cancelDiagnostic("Cancelled by screen; nothing published", "screen") }
        for (event in Fixtures.normalized(Fixtures.events)) label(event)
    }

    private fun openPrivacyPolicy() {
        if (packageManager.hasSystemFeature(PackageManager.FEATURE_AUTOMOTIVE) && !unrestricted) {
            sayReadback(AUTO_PRIVACY_NOTICE)
            return
        }
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(PRIVACY_POLICY_URL)))
        } catch (e: android.content.ActivityNotFoundException) {
            report("No browser available to open privacy policy")
        }
    }

    private fun connectHost() {
        if (!CarHost.isCarHostAvailable(this)) {
            carHost = null
            hostUx = if (packageManager.hasSystemFeature(PackageManager.FEATURE_AUTOMOTIVE)) HostUx.UNKNOWN else HostUx.PARKED
            unrestricted = hostUx.unrestricted
            status.text = "Not a car host; fixture availability shown read-only, diagnostics disabled"
            render()
            return
        }
        val host = createCarHost()
        carHost = host
        host.connect(this, main)
    }

    private fun createCarHost(): CarHost {
        var first = true
        var modeChanged = true
        return CarHost(
            onUnrestrictedChange = { free ->
                unrestricted = free
                applyMode()
                if (first || modeChanged) {
                    enrollmentWheel.closeOwned()
                    refreshPad()
                } else if (showingPad) {
                    // Limits still reach the page; do not tear down the same enrollment surface.
                    pad.setHost(mode(), hostUx)
                }
                first = false
                // Reread OS consent for every host callback, after any necessary teardown.
                if (resumed) refreshMicrophoneReadiness()
                if (modeChanged) {
                    if (mode() == PadMode.DRIVING) { drivingGuidanceHeard = false; drivingGuidanceOffered = false; offerDrivingNavigation() }
                    else { cancelDrivingOffer(); twoButtonNavigation = false; drivingGuidanceHeard = false; drivingGuidanceOffered = false }
                    resumeEnrollmentGuidance()
                }
            },
            onStatus = { message ->
                if (::status.isInitialized) reportHostStatus(message)
            },
            onUx = { ux ->
                val before = mode()
                if (hostUx != ux) {
                    invalidateNativeNavigation()
                    pad.invalidateNavigation()
                }
                hostUx = ux
                modeChanged = first || before != mode()
            },
        )
    }

    private fun reportHostStatus(message: String) = report(message, DriverDiagnostics.hostStatus(message))

    private fun microphoneGranted(): Boolean {
        val granted = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (permissionResultId != null && permissionResultGranted != granted) cancelPermissionResult()
        if (!granted) {
            permissionGrantCueReported = false
            val pending = permissionGrantCuePending
            permissionGrantCuePending = null
            permissionGrantCuePendingAt = 0L
            permissionGrantCueGeneration++
            if (pending != null) voice.arbiter.cancel(pending, "grant_revoked")
        }
        return granted
    }

    private fun offerGrantCue(text: String) {
        if (!speaking() || !microphoneGranted() || permissionGrantCueReported || permissionResultId != null) return
        val pending = permissionGrantCuePending
        if (pending != null) {
            // The arbiter prunes waiting speech only when idle. A long reply must not make an expired grant
            // own this epoch forever. Cancel only that waiting id, never the reply or a grant already speaking.
            if (!voice.arbiter.queuedWaitExpired(pending)) return
            permissionGrantCuePending = null
            permissionGrantCuePendingAt = 0L
            permissionGrantCueGeneration++ // invalidate its heard callback before cancel emits a decision
            voice.arbiter.cancel(pending, "grant_expired")
        }
        val generation = ++permissionGrantCueGeneration
        val id = "permission-grant:$generation"
        permissionGrantCuePending = id
        permissionGrantCuePendingAt = SystemClock.elapsedRealtime()
        voice.cue(id, SpeechKind.CUE, UiReadback.parts(text), SpeechArbiter.CUE_WAIT_MS, deferrable = false, readback = true) {
            if (generation == permissionGrantCueGeneration && permissionGrantCuePending == id && microphoneGranted()) {
                permissionGrantCuePending = null
                permissionGrantCuePendingAt = 0L
                permissionGrantCueReported = true
            }
        }
    }

    private fun cancelPermissionResult() {
        val id = permissionResultId ?: return
        permissionResultId = null
        voice.arbiter.cancel(id, "permission_changed")
    }

    private fun speakMicrophoneResult(text: String) {
        cancelPermissionResult()
        permissionGrantCuePending?.let {
            permissionGrantCuePending = null
            permissionGrantCuePendingAt = 0L
            permissionGrantCueGeneration++
            voice.arbiter.cancel(it, "explicit_result")
        }
        if (!speaking()) return // speaking() is the driving/feedback preference, not audio activity.
        val granted = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val id = "permission-result:${SystemClock.elapsedRealtime()}:${++actionSpeechSeq}"
        permissionResultId = id
        permissionResultGranted = granted
        voice.cue(id, SpeechKind.CUE, listOf(SpeechPart.Say(text)), SpeechArbiter.CUE_WAIT_MS,
            deferrable = false, stillValid = {
                permissionResultId == id && speaking() &&
                    (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) == granted
            })
    }

    private fun cancelMicrophoneOffer() {
        microphoneOfferGeneration++
        val id = microphoneOfferId
        microphoneOfferId = null
        if (id != null) microphoneReadiness.failed()
        microphoneReadiness.cancel()
        if (id != null) voice.arbiter.cancel(id, "offer_invalidated")
        recomputeNavigation()
    }

    private fun onMicrophoneSpeechDecision(d: SpeechDecision) {
        try { handleMicrophoneSpeechDecision(d) } finally { refreshAppMenuControls() }
    }

    private fun handleMicrophoneSpeechDecision(d: SpeechDecision) {
        if (::pad.isInitialized) pad.onNavigationSpeechDecision(d)
        if (d.id == enrollmentGuidanceId && (d.action in setOf("drop", "halt") ||
            (d.action == "end" && d.reason.isNotEmpty()))) cancelEnrollmentGuidance()
        if (d.action == "start" && enrollmentWheel.isOwned()) enrollmentWheel.interrupt()
        if (spokenActions.open && ((d.action == "start" && d.id != navigationMenuSpeechId) ||
            (d.id == navigationMenuSpeechId && (d.action in setOf("drop", "halt") ||
                (d.action == "end" && d.reason.isNotEmpty()))))) {
            invalidateNativeNavigation()
        }
        if (d.id == navigationOfferId && (d.action == "drop" || d.action == "halt" || (d.action == "end" && d.reason.isNotEmpty()))) {
            navigationOfferId = null
            drivingGuidanceOffered = false
        }
        if (d.id == permissionResultId && d.action in setOf("end", "drop", "halt")) {
            permissionResultId = null
            if (d.action == "end" && d.reason.isEmpty() && permissionResultGranted) permissionGrantCueReported = true
            return
        }
        if (d.id == permissionGrantCuePending && d.at < permissionGrantCuePendingAt) return
        if (d.id == permissionGrantCuePending && (d.action == "drop" || d.action == "halt" || (d.action == "end" && d.reason.isNotEmpty()))) {
            permissionGrantCuePending = null
            permissionGrantCuePendingAt = 0L
            permissionGrantCueGeneration++
            return // A later explicit event may retry; failed speech never retries itself.
        }
        if (d.id == microphoneOfferId && (d.action == "drop" || d.action == "halt" || (d.action == "end" && d.reason.isNotEmpty()))) {
            microphoneOfferId = null
            microphoneOfferGeneration++
            microphoneReadiness.failed()
            // Never immediately retry a failed TTS/focus attempt: wait for a separate state edge or observation.
            return
        }
        if ((d.action == "mic" && d.mic == "idle") ||
            (d.action in setOf("end", "halt", "drop") && !d.id.startsWith("microphone-offer:"))) {
            // Coalesce a mutation's terminal decisions. The post observes the final queue, never interrupts its next
            // item; a subsequent offer failure or lifecycle/input invalidation invalidates the whole pending recovery.
            microphoneRecoveryGeneration = microphoneOfferGeneration
            if (!microphoneRecoveryScheduled) {
                microphoneRecoveryScheduled = true
                main.post {
                    microphoneRecoveryScheduled = false
                    if (microphoneRecoveryGeneration == microphoneOfferGeneration && resumed &&
                        voice.arbiter.mic == SpeechArbiter.Mic.IDLE && voice.arbiter.current == null &&
                        voice.arbiter.queued.isEmpty()) refreshMicrophoneReadiness()
                }
            }
        }
    }

    private fun showMicrophoneNotice(notice: MicrophoneReadiness.Notice) {
        when (notice) {
            MicrophoneReadiness.Notice.PARKED_OFFER -> {
                cancelEnrollmentGuidance()
                enrollmentWheel.closeOwned()
                val generation = ++microphoneOfferGeneration
                val id = "microphone-offer:$generation"
                microphoneOfferId = id
                voice.cue(id, SpeechKind.CUE, UiReadback.parts("Microphone access is off. Press Confirm to allow it before you drive, or Cancel to dismiss."),
                    SpeechArbiter.CUE_WAIT_MS, group = "microphone-offer", deferrable = false, readback = true) {
                    if (generation == microphoneOfferGeneration && resumed && voice.arbiter.mic == SpeechArbiter.Mic.IDLE &&
                        !pad.recordingLive() && microphoneReadiness.heard(microphoneGranted(), hostUxForPermission().noSetup)) {
                        microphoneOfferId = null
                        recomputeNavigation()
                    }
                }
            }
            MicrophoneReadiness.Notice.MOVING_REFUSAL -> sayAction(withReplyHint(MicrophoneAccess.BLOCKED))
            MicrophoneReadiness.Notice.NONE -> Unit
        }
        refreshAppMenuControls()
    }

    private fun refreshMicrophoneReadiness() {
        val granted = microphoneGranted()
        val noSetup = hostUxForPermission().noSetup
        if (granted || noSetup) cancelMicrophoneOffer()
        if (!granted && !noSetup && (voice.arbiter.mic != SpeechArbiter.Mic.IDLE || pad.recordingLive())) return
        showMicrophoneNotice(microphoneReadiness.observe(granted, noSetup))
    }

    /** The refusal keeps its words; while an agent's reply card is really up, the driver also hears how to answer it. */
    private fun withReplyHint(text: String) = listOfNotNull(text, driveReplies?.hint()).joinToString(" ")

    /** Called only by its own menu entry: never on resume, and never as a second dialog behind another one. */
    private fun carVoiceReplies() {
        val how = "When an agent has replied while you drive, press the car's voice button and say, read my messages."
        when {
            microphoneGranted() -> sayAction("The microphone is granted. Record your answer to an agent directly.")
            driveReplies?.notificationsAllowed() == true -> sayAction("Car voice replies are on. $how")
            hostUxForPermission().noSetup -> sayAction("Car voice replies need notifications. Choose this again when parked.")
            microphoneConsent.pending != null -> sayAction("Microphone permission is awaiting an answer. Retry explicitly after it closes.")
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED -> {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_CAR_VOICE)
                sayAction("Notification permission requested, for answering agents by car voice.")
            }
            else -> sayAction("Notifications are off for Holocene Auto. Turn them on in the car's settings.")
        }
    }

    private fun microphoneRefused() {
        showMicrophoneNotice(microphoneReadiness.refusedMoving(microphoneGranted(), hostUxForPermission().noSetup))
    }

    /** Called only by a deliberate menu/probe/access action, never by resume. */
    private fun hasMicPermission(): Boolean = when (microphoneConsent.request(REQUEST_PREGRANT_MIC, "diagnostics",
        checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED, hostUxForPermission().noSetup)) {
        MicrophoneConsent.Step.READY -> true
        MicrophoneConsent.Step.REQUEST -> {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_PREGRANT_MIC)
            sayAction("Microphone permission requested. Grant consent, then explicitly retry.")
            false
        }
        MicrophoneConsent.Step.PENDING -> { sayAction("Microphone permission is awaiting an answer. Retry explicitly after it closes."); false }
        MicrophoneConsent.Step.BLOCKED -> { microphoneRefused(); false }
    }

    private fun requestFocus(gain: Int, usage: Int, content: Int, stopsOnLoss: Boolean): Boolean {
        val request = AudioFocusRequest.Builder(gain)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(usage).setContentType(content).build())
            .setOnAudioFocusChangeListener { change ->
                probe("audio_focus_change", "change=$change")
                if (change <= 0 && stopsOnLoss) cancelDiagnostic("Focus lost; diagnostic cancelled", "focus-loss")
            }.build()
        focus = request
        val result = audio!!.requestAudioFocus(request)
        probe("audio_focus_request", "gain=$gain result=$result")
        return result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    private fun beginDiagnostic(): Int? {
        if (pad.recordingLive() || voice.arbiter.mic != SpeechArbiter.Mic.IDLE) {
            report("Microphone busy. Stop or cancel first."); return null
        }
        val token = session.begin(true)
        if (token == null) {
            probe("begin_refused", "phase=${session.phase} unrestricted=$unrestricted")
            report("Diagnostic busy or host restricted; use Cancel first")
            return null
        }
        if (!requestFocus(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE, AudioAttributes.USAGE_ASSISTANT, AudioAttributes.CONTENT_TYPE_SPEECH, true)) {
            cancelDiagnostic("Capture focus denied", "focus-denied")
            return null
        }
        voice.recordingStarted()
        controls.onPadEvent("focus_recording")
        refreshAppMenuControls()
        return token
    }

    private fun microphoneProbe(explicit: Boolean = true) {
        if (explicit) { if (!hasMicPermission()) return }
        else if (!microphoneGranted()) { microphoneRefused(); return }
        val token = beginDiagnostic() ?: return
        try {
            val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val record = AudioRecord.Builder()
                .setAudioSource(MediaRecorder.AudioSource.MIC)
                .setAudioFormat(AudioFormat.Builder().setSampleRate(SAMPLE_RATE).setChannelMask(AudioFormat.CHANNEL_IN_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(maxOf(minimum, 6400)).build()
            recorder = record
            if (record.state != AudioRecord.STATE_INITIALIZED) {
                cancelDiagnostic("AudioRecord initialization failed", "mic-init")
                return
            }
            capturing = true
            record.startRecording()
            probe("mic_started", "rate=$SAMPLE_RATE channels=1 encoding=pcm16 bound_ms=$MIC_WINDOW_MS")
            report("AudioRecord started; bounded 6-second capture; no persistence/upload")
            thread(name = "holocene-mic-probe") {
                val stats = PcmStats()
                var readError = 0
                val buffer = ShortArray(1600)
                try {
                    while (capturing && stats.samples < SAMPLE_RATE * MIC_WINDOW_MS / 1000) {
                        val count = record.read(buffer, 0, buffer.size)
                        if (count <= 0) { readError = count; break }
                        stats.add(buffer, count)
                    }
                } catch (error: Exception) { readError = AudioRecord.ERROR_INVALID_OPERATION }
                main.post {
                    if (session.isCapturing(token) && recorder === record) {
                        probe("mic_result", "${stats.summary()} readError=$readError envelope_100ms=${stats.envelope.joinToString(",")}")
                        session.endCapture(token)
                        releaseAll("Mic capture ${stats.summary()}, readError=$readError; silence is not real speech")
                    } else {
                        probe("mic_result_ignored", "late=true samples=${stats.samples}")
                    }
                }
            }
            timers.postDelayed({
                if (session.isCapturing(token) && recorder === record) cancelDiagnostic("Mic probe timed out; no transcript", "mic-timeout")
            }, MIC_WINDOW_MS + 1500L)
        } catch (error: SecurityException) {
            cancelDiagnostic("Microphone permission revoked or unavailable", "mic-permission")
        } catch (error: Exception) { cancelDiagnostic("Mic blocked: ${error.javaClass.simpleName}", "mic-error") }
    }

    private fun recognitionProbe(explicit: Boolean = true) {
        if (explicit) { if (!hasMicPermission()) return }
        else if (!microphoneGranted()) { microphoneRefused(); return }
        probe("asr_provider", recognitionProvider())
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            probe("asr_blocked", "reason=no_installed_recognition_provider")
            report("ASR blocked: no installed recognition provider")
            return
        }
        val token = beginDiagnostic() ?: return
        val started = SystemClock.elapsedRealtime()
        try {
            val engine = SpeechRecognizer.createSpeechRecognizer(this)
            recognizer = engine
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) try {
                engine.checkRecognitionSupport(intent, mainExecutor, object : RecognitionSupportCallback {
                    override fun onSupportResult(support: RecognitionSupport) {
                        if (!session.isCapturing(token) || recognizer !== engine) {
                            probe("asr_support_ignored", "origin_gen=$token online=${support.onlineLanguages} installed=${support.installedOnDeviceLanguages}")
                            return
                        }
                        probe("asr_support", "online=${support.onlineLanguages} installed=${support.installedOnDeviceLanguages} pending=${support.pendingOnDeviceLanguages} supported=${support.supportedOnDeviceLanguages}")
                    }
                    override fun onError(error: Int) {
                        if (!session.isCapturing(token) || recognizer !== engine) {
                            probe("asr_support_error_ignored", "origin_gen=$token error=$error")
                            return
                        }
                        probe("asr_support_error", "origin_gen=$token error=$error")
                    }
                })
            } catch (error: Exception) { probe("asr_support_exception", "type=${error.javaClass.simpleName} message=${error.message}") }
            else { probe("asr_support_unavailable", "sdk=${Build.VERSION.SDK_INT}; provider preflight requires API 33") }
            engine.setRecognitionListener(object : RecognitionListener {
                private fun live() = session.isCapturing(token) && recognizer === engine
                override fun onReadyForSpeech(params: Bundle?) {
                    if (!live()) { probe("asr_ready_ignored"); return }
                    probe("asr_ready", "since_start_ms=${SystemClock.elapsedRealtime() - started}")
                    report("ASR ready; intentional diagnostic capture")
                }
                override fun onBeginningOfSpeech() {
                    if (!live()) { probe("asr_begin_ignored"); return }
                    probe("asr_speech_begin", "since_start_ms=${SystemClock.elapsedRealtime() - started}")
                    report("Speech began")
                }
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {
                    if (!live()) { probe("asr_end_ignored"); return }
                    probe("asr_endpoint", "since_start_ms=${SystemClock.elapsedRealtime() - started}")
                    report("ASR endpoint reported; awaiting final transcript")
                }
                override fun onError(error: Int) {
                    if (!live()) { probe("asr_error_ignored", "error=$error"); return }
                    probe("asr_error", "error=$error since_start_ms=${SystemClock.elapsedRealtime() - started}")
                    session.endCapture(token)
                    releaseAll("ASR error=$error; no transcript/dispatch")
                }
                override fun onResults(results: Bundle?) {
                    if (!live()) { probe("asr_results_ignored"); return }
                    val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                    probe("asr_final", "since_start_ms=${SystemClock.elapsedRealtime() - started} transcript=\"$text\"")
                    val ack = session.accept(token, text)
                    releaseAll("ASR final result accepted=${ack != null}; diagnostic only", clearPreview = ack == null)
                    if (ack != null) {
                        report("Actual provider transcript: $text; ${preview.state}")
                        speakAcknowledgement(token, ack)
                    }
                }
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            engine.startListening(intent)
            timers.postDelayed({
                if (session.isCapturing(token) && recognizer === engine) {
                    probe("asr_timeout", "bound_ms=$ASR_BOUND_MS")
                    cancelDiagnostic("ASR 15-second timeout; no final transcript", "asr-timeout")
                }
            }, ASR_BOUND_MS)
        } catch (error: Exception) { cancelDiagnostic("ASR blocked: ${error.javaClass.simpleName}", "asr-error") }
    }

    private fun speakAcknowledgement(token: Int, ack: Acknowledgement) {
        if (!session.isAcknowledging(token)) return
        // Diagnostic feedback is not an agent reply and shares the one arbiter.
        val id = "diagnostic-ack:$token"
        diagnosticAckId = id
        voice.cue(id, SpeechKind.CUE, listOf(SpeechPart.Say(ack.spoken)), SpeechArbiter.CUE_WAIT_MS, deferrable = false)
        session.completeAcknowledgement(token)
    }

    private fun cancelDiagnostic(reason: String, source: String) {
        val wasActive = session.cancel()
        diagnosticAckId?.let { voice.arbiter.cancel(it) }
        diagnosticAckId = null
        probe("cancel", "source=$source was_active=$wasActive")
        releaseAll(reason)
    }

    private fun releaseAll(reason: String, clearPreview: Boolean = true) {
        val hadCapture = diagnosticArming || capturing || recognizer != null || recorder != null
        diagnosticArming = false
        diagnosticStartToken++
        capturing = false
        timers.removeCallbacksAndMessages(null)
        recorder?.let {
            try { it.stop() } catch (error: IllegalStateException) { Log.i(TAG, "Recorder already stopped") }
            it.release()
        }
        recorder = null
        recognizer?.cancel()
        recognizer?.destroy()
        recognizer = null
        if (hadCapture) { voice.recordingEnded(); controls.onPadEvent("focus_idle") }
        focus?.let { audio?.abandonAudioFocusRequest(it) }
        focus = null
        if (clearPreview) preview.cancel()
        probe("released", "reason=\"$reason\"")
        if (::status.isInitialized) report(reason)
        refreshAppMenuControls()
    }

    private fun installSource(): String = try {
        packageManager.getInstallSourceInfo(packageName).installingPackageName ?: "none"
    } catch (e: Exception) { "unknown" }

    /**
     * Anything derived from "the page reports its menu" (the idle-Wingman Cancel hand-back) is recomputed the moment the report is
     * dropped, not at the next consumed key: a tab change, reload or retry that ends the reporting page must not leave a stale
     * [DriveControls.cancelIdle] behind (HOLOC-95 R4-MENU-REPORT-NO-RECOMPUTE, R4-MENU-REPORT-TAB-LEAK).
     */
    private fun bindPadMenuReport() { pad.onMenuReportChanged = {
        pageMenu = false
        recomputeNavigation()
    } }

    /** Foreground activity input survives switching surfaces and disabling the optional media route. */
    private fun recomputeNavigation() {
        // The key inspector counts as a flow on purpose (NIT-INSPECT-NAV): it is a spoken mode that Cancel leaves (performInput
        // ends it on Cancel with the menu closed, and the menu's Cancel clears it with the menu open), so a mapped Cancel must
        // reach it instead of being handed back to the radio.
        val flow = navigationOfferId != null || twoButtonNavigation || microphoneReadiness.offerOpen ||
            spokenActions.open || pageMenu || learning != null || pendingLearn != null || inspectingKeys
        controls.navigating = flow || tab == PadTab.WINGMAN
        // Wingman in front with nothing open, and a page that reports its menu: a mapped Cancel has nothing to cancel (F-Q5).
        controls.cancelIdle = !flow && tab == PadTab.WINGMAN && pageMenuReported
        refreshAppMenuControls()
    }

    private fun syncWheel() {
        if (!::settings.isInitialized) return
        // The activity route is always available, even after MediaSession has been switched off.
        val on = DriveRoutes.activity(resumed)
        if (controls.active != on) controls.reset()
        controls.active = on
        recomputeNavigation()
        // The MediaSession is the price of getting media keys on a car that routes them there: held only in front.
        val wantSession = DriveRoutes.media(resumed, settings.wheelControl, CarHost.isCarHostAvailable(this))
        if (wantSession) {
            val s = wheelSession ?: WheelSession(this, ::sessionKey, ::sessionCallback).also { wheelSession = it }
            s.acquire()
        } else {
            wheelSession?.release()
        }
        inspectorInfo?.text = inspectorInfoText()
    }

    private fun wheelRecent() = SystemClock.elapsedRealtime() - lastWheelAt < WHEEL_RECENT_MS

    private fun speaking() = mode() == PadMode.DRIVING || DriveSpeech.shouldSpeak(settings.spokenFeedback, carHost != null, wheelRecent())

    private fun describe(r: DriveResult): String? = when {
        r.action != null -> r.action.name
        r.refusal != null -> "refused:${r.refusal.name}"
        r.consumed -> "swallowed"
        else -> null
    }

    private fun textFieldFocused() = currentFocus is EditText

    override fun dispatchKeyEvent(e: KeyEvent): Boolean {
        val now = SystemClock.uptimeMillis()
        val typing = mode() == PadMode.PARKED && (textFieldFocused() || pageTextFocus)
        if (typing) return super.dispatchKeyEvent(e)
        inspectKey(e.keyCode, e.action, "activity", e.repeatCount)
        if (learning != null && e.keyCode == Keys.ESCAPE) {
            if (e.action == KeyEvent.ACTION_DOWN) { learning = null; recomputeNavigation(); sayAction("Learning cancelled. Mapping unchanged.") }
            return true
        }
        val target = learning
        if (target != null && !typing && e.action == KeyEvent.ACTION_DOWN && e.repeatCount == 0 && e.keyCode !in Keys.PROTECTED) {
            inspector.key(e, "learn", target.name)
            learnKey(e.keyCode, target)
            learnSwallowed += e.keyCode
            return true
        }
        if (e.action == KeyEvent.ACTION_UP && learnSwallowed.remove(e.keyCode)) return true
        val result = when (e.action) {
            KeyEvent.ACTION_DOWN -> controls.onKeyDown(e.keyCode, e.repeatCount, now)
            KeyEvent.ACTION_UP -> controls.onKeyUp(e.keyCode, now)
            else -> DriveResult.PASS
        }
        if (!typing) {
            inspector.key(e, "activity", describe(result))
            if (!showingPad) inspector.scheduleAutoUpload()
        }
        if (result.consumed) {
            performFrom(result, e.keyCode)
            return true
        }
        return super.dispatchKeyEvent(e)
    }

    override fun dispatchGenericMotionEvent(ev: MotionEvent): Boolean {
        if (ev.action == MotionEvent.ACTION_SCROLL) {
            inspector.scroll(ev, "activity")
            if (!showingPad) inspector.scheduleAutoUpload()
            val rotary = ev.getAxisValue(MotionEvent.AXIS_SCROLL)
            val delta = if (rotary != 0f) rotary else if (ev.source and InputDevice.SOURCE_ROTARY_ENCODER != 0) ev.getAxisValue(MotionEvent.AXIS_HSCROLL) else 0f
            if (delta != 0f) {
                val r = controls.onScroll(delta, SystemClock.uptimeMillis())
                if (r.consumed) {
                    perform(r)
                    return true
                }
            }
        }
        return super.dispatchGenericMotionEvent(ev)
    }

    /** MediaSession media-button route: same state machine, same swallow rules. */
    private fun sessionKey(code: Int, action: Int, repeat: Int, ev: KeyEvent): Boolean {
        if (mode() == PadMode.PARKED && (textFieldFocused() || pageTextFocus)) return false
        val now = SystemClock.uptimeMillis()
        inspectKey(code, action, "MediaSession", repeat)
        if (learning != null && code == Keys.ESCAPE) {
            if (action == KeyEvent.ACTION_DOWN) { learning = null; recomputeNavigation(); sayAction("Learning cancelled. Mapping unchanged.") }
            return true
        }
        val target = learning
        if (target != null && action == KeyEvent.ACTION_DOWN && repeat == 0 && code !in Keys.PROTECTED) {
            inspector.key(ev, "session-learn", target.name)
            learnKey(code, target)
            learnSwallowed += code
            return true
        }
        if (action == KeyEvent.ACTION_UP && learnSwallowed.remove(code)) return true
        val result = when (action) {
            KeyEvent.ACTION_DOWN -> controls.onKeyDown(code, repeat, now)
            KeyEvent.ACTION_UP -> controls.onKeyUp(code, now)
            else -> DriveResult.PASS
        }
        inspector.key(ev, "session", describe(result))
        if (!showingPad) inspector.scheduleAutoUpload()
        if (result.consumed) performFrom(result, code)
        return result.consumed
    }

    /** Transport-control callbacks (the car's own media UI pressing our session): log, and treat as a press. */
    private fun sessionCallback(name: String, code: Int?) {
        inspector.session(name, code)
        if (!showingPad) inspector.scheduleAutoUpload()
        if (code == null || mode() == PadMode.PARKED && (textFieldFocused() || pageTextFocus)) return
        inspectKey(code, KeyEvent.ACTION_DOWN, "MediaSession callback")
        val target = learning
        if (target != null && code !in Keys.PROTECTED) { learnKey(code, target); return }
        val r = controls.onCommand(code, SystemClock.uptimeMillis())
        if (r.consumed) performFrom(r, code)
    }

    private fun perform(r: DriveResult) {
        performFrom(r, null) // Rotary has no nominated key: counterclockwise always remains Previous.
    }

    private fun performFrom(r: DriveResult, code: Int?) {
        try { performInput(r, code) } finally {
            recomputeNavigation()
            // A page may never answer a failed start. Expiry of the existing arming guard is also a UI transition.
            if (controls.arming(SystemClock.uptimeMillis())) main.postDelayed({
                refreshAppMenuControls()
            }, DriveControls.ARMING_MAX_MS)
        }
    }

    private fun performInput(r: DriveResult, code: Int?) {
        lastWheelAt = SystemClock.elapsedRealtime()
        var action = r.action
        if (action != null) {
            if (navigationOfferId != null) cancelDrivingOffer()
            if (action == DriveAction.CANCEL) {
                twoButtonNavigation = false
                navigationKeys = null
                invalidateNativeNavigation()
                pad.invalidateNavigation()
            } else if (twoButtonNavigation && (spokenActions.open || pageMenu) &&
                code != null && code == navigationKeys?.previous && action == DriveAction.SELECT_PREV) {
                // Only the explicitly nominated key, only in the chosen navigation flow. Never a rotary/custom alias.
                action = DriveAction.TOGGLE_RECORD
            }
            val enrollmentSelection = if (action == DriveAction.TOGGLE_RECORD) enrollmentWheel.takeConfirmation() else null
            enrollmentWheel.interrupt()
            if ((diagnosticArming || session.phase == DiagnosticPhase.CAPTURING) && action in listOf(DriveAction.CANCEL, DriveAction.TOGGLE_RECORD)) {
                cancelMicrophoneOffer()
                cancelDiagnostic("Diagnostic cancelled; nothing published", "wheel"); return
            }
            if (microphoneReadiness.offerOpen && !pad.recordingLive() && voice.arbiter.mic == SpeechArbiter.Mic.IDLE) {
                when (action) {
                    DriveAction.CANCEL -> { cancelMicrophoneOffer(); sayAction("Microphone offer dismissed. Nothing recorded."); return }
                    DriveAction.TOGGLE_RECORD -> {
                        val allowed = microphoneReadiness.confirm(microphoneGranted(), hostUxForPermission().noSetup)
                        cancelMicrophoneOffer()
                        if (allowed) hasMicPermission() else sayAction("Microphone offer no longer available. Nothing recorded.")
                        return
                    }
                    else -> cancelMicrophoneOffer()
                }
            } else if (microphoneOfferId != null || microphoneReadiness.offerOpen) cancelMicrophoneOffer()
            if (action == DriveAction.MENU) {
                if (pad.recordingLive()) { sayAction("Microphone busy. Stop or cancel first."); return }
                openActions(); return
            }
            // Key inspection promises "Cancel leaves": with the spoken menu closed Cancel ends the inspection itself (R4-INSPECT-RATIONALE),
            // except while a note is being recorded, where Cancel is the page's to cancel it. With the menu open Cancel closes both below.
            if (inspectingKeys && action == DriveAction.CANCEL && !spokenActions.open && !pad.recordingLive()) {
                inspectingKeys = false; recomputeNavigation(); sayAction("Key inspection off."); return
            }
            if (inspectingKeys && action != DriveAction.CANCEL) return
            if (spokenActions.open) {
                when (action) {
                    DriveAction.SELECT_PREV -> moveNativeMenu(-1)
                    DriveAction.SELECT_NEXT -> moveNativeMenu(1)
                    DriveAction.CANCEL -> { spokenActions.close(); learning = null; inspectingKeys = false; recomputeNavigation(); sayAction("Menu cancelled.") }
                    DriveAction.TOGGLE_RECORD -> {
                        val id = spokenActions.selected?.id ?: return
                        // Enrollment can never borrow a generic menu cue, including for identical item values.
                        val admitted = if (enrollmentRouteSelected()) enrollmentSelection == id else navigationMenuReady
                        if (admitted) {
                            invalidateNativeNavigation()
                            executeAction(id)
                        }
                    }
                    else -> Unit
                }
                return
            }
            if (!showingPad) { openDiagnostics(); return }
            if (pageMenu && action == DriveAction.TOGGLE_RECORD) {
                pad.confirmPageMenu() // Strict v1 uses a one-use confirm; explicit legacy pages retain their old menu protocol.
                return
            }
            if (action == DriveAction.TOGGLE_RECORD && tab == PadTab.WINGMAN &&
                nativeAccess.coordinator.snapshot().access != NativeAccessState.AVAILABLE) {
                if (!microphoneGranted() && hostUxForPermission().noSetup) microphoneRefused()
                else sayAction("Wingman is not enrolled. Nothing recorded.")
                return
            }
            pad.control(action, "wheel")
            if (action == DriveAction.CANCEL) pageMenu = false
            return
        }
        if (r.refusal == null) return // A consumed DOWN/repeat awaiting its UP is not an input decision.
        if (microphoneOfferId != null || microphoneReadiness.offerOpen) cancelMicrophoneOffer()
        if (r.refusal == Refusal.NOT_RECORDING && speaking()) {
            // A held Cancel with no note, menu or capture open used to vanish; the driver hears that nothing was cancelled.
            voice.cue("cue:idle-cancel:${SystemClock.elapsedRealtime()}", SpeechKind.CUE, listOf(SpeechPart.Say("Nothing to cancel.")),
                2_000L, group = "refused")
        }
        if (r.refusal == Refusal.RECORDING_LOCKED && speaking()) {
            // Never deferred: said after the note it would be nonsense, said during it, it would be in the memo.
            voice.cue("cue:locked:${SystemClock.elapsedRealtime()}", SpeechKind.CUE,
                listOf(SpeechPart.Tone(DriveSpeech.Tone.ERROR), SpeechPart.Say("Recording. Stop first.")), 2_000L, group = "locked", deferrable = false)
        }
    }

    private fun hostUxForPermission() = if (packageManager.hasSystemFeature(PackageManager.FEATURE_AUTOMOTIVE)) hostUx else HostUx.PARKED

    private fun sayAction(text: String) = say(text, readback = false)

    /**
     * The SR-3 repair notice is kept until it has actually been played to its end, not merely offered: leaving the screen drops
     * queued cues, and a slow TTS start drops one that waited too long, so an unheard notice is said again on the next resume
     * (HOLOC-95 NIT-REPAIR-NOTICE). It is a readback: its end must be confirmed, so a TTS engine that never became ready,
     * a refused audio focus or a lost end never count as heard.
     */
    private fun speakRepairNotice() {
        val notice = mappingRepairNotice ?: return
        voice.cue("mapping-repair:${SystemClock.elapsedRealtime()}:${++actionSpeechSeq}", SpeechKind.CUE, UiReadback.parts(notice),
            SpeechArbiter.CUE_WAIT_MS, group = "navigation", deferrable = true, replaceCurrentGroup = true, readback = true) {
            if (mappingRepairNotice == notice) mappingRepairNotice = null
        }
    }

    /** Content the driver relies on hearing whole (host text, bindings, results): a lost end is "Readback incomplete" (HOLOC-95 F1). */
    private fun sayReadback(text: String, heard: (() -> Unit)? = null) = say(text, readback = true, heard = heard)

    private fun say(text: String, readback: Boolean, heard: (() -> Unit)? = null) {
        voice.cue("action:${SystemClock.elapsedRealtime()}:${++actionSpeechSeq}", SpeechKind.CUE, UiReadback.parts(text),
            SpeechArbiter.CUE_WAIT_MS, group = "navigation", deferrable = false, replaceCurrentGroup = true, readback = readback, heard = heard)
    }

    private fun readPrivacyPolicy() {
        val token = ++privacyReadToken
        sayAction("Reading the current privacy policy.")
        thread(name = "holocene-privacy-read") {
            val text = try {
                val connection = java.net.URL(PRIVACY_POLICY_URL).openConnection() as java.net.HttpURLConnection
                connection.connectTimeout = 5000
                connection.readTimeout = 5000
                connection.instanceFollowRedirects = false
                try {
                    check(connection.responseCode == 200)
                    val html = connection.inputStream.bufferedReader().use { reader ->
                        val out = StringBuilder()
                        val buffer = CharArray(4096)
                        while (out.length < 131072) {
                            val n = reader.read(buffer, 0, minOf(buffer.size, 131072 - out.length))
                            if (n < 0) break
                            out.append(buffer, 0, n)
                        }
                        out.toString()
                    }
                    check(html.contains("</main>"))
                    val mainText = html.substringAfter("<main", "").substringAfter('>').substringBefore("</main>")
                    check(mainText.isNotBlank())
                    val withoutScripts = mainText.replace(Regex("<(script|style)\\b[^>]*>.*?</\\1>",
                        setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)), "")
                    android.text.Html.fromHtml(withoutScripts, android.text.Html.FROM_HTML_MODE_LEGACY).toString()
                } finally { connection.disconnect() }
            } catch (_: Exception) {
                "Full policy unavailable. Summary only: $AUTO_PRIVACY_NOTICE"
            }
            main.post { if (token == privacyReadToken && resumed && tab == PadTab.DIAGNOSTICS) sayReadback(text) }
        }
    }

    private fun moveNativeMenu(delta: Int) {
        if (enrollmentWheel.isOwned()) {
            // Enrollment has one snapshot-owned item. Re-read its current guidance, not a generic label.
            invalidateNativeNavigation()
            openEnrollmentActions()
        } else announceMenuSelection(spokenActions.move(delta))
    }

    private fun announceMenuSelection(text: String) {
        invalidateNativeNavigation()
        val generation = ++navigationMenuGeneration
        val selected = spokenActions.selected?.id
        val mapping = controls.mapping
        val id = "navigation-menu:$generation:${++actionSpeechSeq}"
        navigationMenuSpeechId = id
        voice.cue(id, SpeechKind.CUE, UiReadback.parts(text), SpeechArbiter.CUE_WAIT_MS,
            group = "navigation", deferrable = false, replaceCurrentGroup = true, readback = true,
            stillValid = { resumed && spokenActions.open && generation == navigationMenuGeneration &&
                spokenActions.selected?.id == selected && controls.mapping == mapping &&
                !controls.locked(SystemClock.uptimeMillis()) && !pad.recordingLive() }) {
            if (resumed && spokenActions.open && generation == navigationMenuGeneration &&
                navigationMenuSpeechId == id && spokenActions.selected?.id == selected && controls.mapping == mapping &&
                !controls.locked(SystemClock.uptimeMillis()) && !pad.recordingLive()) {
                navigationMenuReady = true
                refreshAppMenuControls()
            }
        }
        refreshAppMenuControls()
    }

    private fun invalidateNativeNavigation() {
        navigationMenuGeneration++
        navigationMenuReady = false
        val id = navigationMenuSpeechId
        navigationMenuSpeechId = null
        if (id != null) voice.arbiter.cancel(id, "navigation_changed")
        refreshAppMenuControls()
    }

    private fun enterActions(items: List<SpokenActions.Item>, depth: Int = 3) {
        nativeMenuDepth = depth
        val label = spokenActions.enter(items)
        recomputeNavigation()
        val help = if (!menuHelpOffered) {
            menuHelpOffered = true
            ". " + AppMenuUi.instruction(AppMenuUi.controlsAllowed(hostUx, nativeDepth = nativeMenuDepth), twoButtonNavigation)
        } else ""
        announceMenuSelection(label + help)
    }

    private fun openActions() {
        learning = null; pendingLearn = null; inspectingKeys = false
        enterActions(DrivingDiagnostics.mainMenu, depth = 1)
    }

    private fun openDiagnostics() = enterActions(DrivingDiagnostics.items +
        controls.mapping.shortEntries.map { (code, action) -> SpokenActions.Item("unbind:$code:press", "Remove ${Keys.name(code)} press binding for ${action.name}") } +
        controls.mapping.longEntries.map { (code, action) -> SpokenActions.Item("unbind:$code:hold", "Remove ${Keys.name(code)} hold binding for ${action.name}") }, depth = 2)

    /** Spoken key inspection names a key once per press: a held key's auto-repeats are not read again (HOLOC-95 F-Q7). */
    private fun inspectKey(code: Int, action: Int, route: String, repeat: Int = 0) {
        if (inspectingKeys && action == KeyEvent.ACTION_DOWN && repeat == 0) {
            sayAction("$route. ${Keys.name(code)}. " + if (code in Keys.PROTECTED) "Reserved for the host."
                else "Press ${controls.mapping.short(code)?.name ?: "unmapped"}. Hold ${controls.mapping.long(code)?.name ?: "unmapped"}.")
        }
    }

    private fun executeAction(id: String) {
        try { executeSelectedAction(id) } finally { recomputeNavigation() }
    }

    private fun executeSelectedAction(id: String) {
        // Exhaustive over SpokenRoute: a menu entry without a handler is a compile error, not a silent no-op (HOLOC-95 R4).
        when (SpokenRouting.route(id) ?: return) {
            SpokenRoute.TAB -> {
                val destination = PadTab.valueOf(id.substringAfter(':'))
                showView(destination)
                if (tab != destination) return
                if (destination == PadTab.DIAGNOSTICS) openDiagnostics()
                else if (destination == PadTab.WINGMAN && nativeAccess.coordinator.snapshot().access != NativeAccessState.AVAILABLE) {
                    val snapshot = nativeAccess.coordinator.snapshot()
                    openEnrollmentActions(snapshot)
                } else sayAction(PadTabs.title(destination))
            }
            SpokenRoute.UNBIND_CONFIRM -> {
                val parts = id.split(':')
                if (!applyMapping(controls.mapping.unbind(parts[1].toInt(), parts[2] == "hold"))) return
                spokenActions.close(); recomputeNavigation()
                sayAction("Binding removed. Other bindings unchanged. ${controls.mapping.navigationGuidance()}")
            }
            SpokenRoute.UNBIND -> {
                val binding = id.substringAfter(':')
                enterActions(listOf(SpokenActions.Item("unbind-confirm:$binding", "Confirm remove binding $binding"), SpokenActions.Item("diagnostics", "Cancel removing binding")))
            }
            SpokenRoute.LEARN -> {
                val parts = id.split(':')
                learning = DriveAction.valueOf(parts[1]); learnHold = parts[2] == "hold"
                spokenActions.close(); recomputeNavigation()
                sayAction("Press the key to bind ${learning?.name}, ${parts[2]}. Escape cancels. Reserved keys stay with the car. ${controls.mapping.navigationGuidance()}")
            }
            SpokenRoute.LEARN_CONFIRM -> confirmLearn()
            SpokenRoute.LEARN_CANCEL -> { pendingLearn = null; sayAction("Binding cancelled. Mapping unchanged."); openDiagnostics() }
            SpokenRoute.PAGE -> {
                if (tab == PadTab.WINGMAN && nativeAccess.coordinator.snapshot().access != NativeAccessState.AVAILABLE) {
                    val snapshot = nativeAccess.coordinator.snapshot()
                    openEnrollmentActions(snapshot)
                } else { spokenActions.close(); pageMenu = true; recomputeNavigation(); pad.control(DriveAction.MENU, "wheel") }
            }
            SpokenRoute.MICROPHONE -> { if (hasMicPermission()) sayAction("Microphone granted and ready. Start recording explicitly.") }
            SpokenRoute.CAR_VOICE -> carVoiceReplies()
            SpokenRoute.RELOAD -> {
                spokenActions.close(); pageMenu = false; recomputeNavigation()
                if (!showingPad) sayAction("Choose Agent Pad or Wingman first.")
                else if (tab == PadTab.WINGMAN && nativeAccess.coordinator.snapshot().access != NativeAccessState.AVAILABLE) {
                    val snapshot = nativeAccess.coordinator.snapshot(); openEnrollmentActions(snapshot)
                } else pad.retry()
            }
            SpokenRoute.INSPECT -> { inspectingKeys = !inspectingKeys; sayAction("Key inspection ${if (inspectingKeys) "on" else "off"}. Keys keep their normal routing. Cancel leaves.") }
            SpokenRoute.RECENT_KEYS -> sayReadback(DriverDiagnostics.recentKeys(inspector.buffer.recent(24)))
            SpokenRoute.CAPABILITIES -> {
                val roles = getSystemService(RoleManager::class.java)
                sayReadback(DriverDiagnostics.capabilities(roles.isRoleAvailable(RoleManager.ROLE_ASSISTANT), roles.isRoleHeld(RoleManager.ROLE_ASSISTANT),
                    SpeechRecognizer.isRecognitionAvailable(this), SpeechRecognizer.isOnDeviceRecognitionAvailable(this),
                    Settings.Secure.getString(contentResolver, "voice_recognition_service").orEmpty()))
            }
            SpokenRoute.MAPPING -> sayReadback(DriverDiagnostics.bindings(controls.mapping))
            SpokenRoute.RESET -> enterActions(listOf(SpokenActions.Item("reset-confirm", "Confirm reset mapping to defaults"), SpokenActions.Item("diagnostics", "Cancel reset")))
            SpokenRoute.RESET_CONFIRM -> {
                resetMapping()
                // The confirmation was the end of that submenu: closed, so Cancel and the keys are the page's again (HOLOC-95 R6).
                spokenActions.close(); recomputeNavigation()
                sayAction("Mapping reset to defaults.")
            }
            SpokenRoute.FEEDBACK -> { settings.spokenFeedback = !settings.spokenFeedback; sayAction("Drive feedback ${if (settings.spokenFeedback) "on" else "off"}. Menu feedback remains available."); render() }
            SpokenRoute.MEDIA -> { settings.wheelControl = !settings.wheelControl; syncWheel(); sayAction("Media session ${if (settings.wheelControl) "on" else "off"}. Activity navigation remains available."); render() }
            SpokenRoute.UPLOAD -> inspector.upload { result -> sayReadback(result) }
            SpokenRoute.HOST -> sayReadback(DriverDiagnostics.host(installSource(), PLAY_STORE, wheelSession?.held == true, hostUx))
            SpokenRoute.FIXTURES -> sayReadback(Fixtures.agents.joinToString(". ") { "Fixture ${it.employee}, ${it.state}, ${it.runtime}, ${it.nativeSession}, observed ${it.observedAt}" } + ". " + Fixtures.normalized(Fixtures.events).joinToString(". "))
            SpokenRoute.PREVIEW -> { preview.select("fixture-thread-1"); preview.finalTranscript("Summarize recent work"); sayReadback("Diagnostic preview: ${preview.preview}. ${preview.state}. Never sent.") }
            SpokenRoute.PROBE -> {
                spokenActions.close(); recomputeNavigation()
                if (!hasMicPermission()) return
                // Use the same pre-capture drain and readiness tone as notes, then acquire the probe mic.
                diagnosticArming = true
                val token = ++diagnosticStartToken
                controls.onPadEvent("focus_recording")
                refreshAppMenuControls()
                voice.arm(listOf(SpeechPart.Say("Opening diagnostic microphone. Nothing sent."), SpeechPart.Tone(DriveSpeech.Tone.START))) {
                    if (diagnosticArming && diagnosticStartToken == token && resumed && tab == PadTab.DIAGNOSTICS) {
                        diagnosticArming = false
                        voice.recordingEnded()
                        controls.onPadEvent("focus_idle")
                        refreshAppMenuControls()
                        if (id == "mic-probe") microphoneProbe(explicit = false) else recognitionProbe(explicit = false)
                    }
                }
            }
            SpokenRoute.CANCEL_PROBE -> cancelDiagnostic("Diagnostic cancelled; nothing published", "menu")
            SpokenRoute.PRIVACY -> readPrivacyPolicy()
            SpokenRoute.DIAGNOSTICS -> openDiagnostics()
            SpokenRoute.ENROLLMENT_START -> runEnrollment(EnrollmentAction.START)
            SpokenRoute.ENROLLMENT_CHECK -> runEnrollment(EnrollmentAction.CHECK)
            SpokenRoute.ENROLLMENT_RESET -> runEnrollment(EnrollmentAction.RESET)
            SpokenRoute.ENROLLMENT_HELP -> sayReadback(nativeAccess.coordinator.snapshot().message)
        }
    }

    private fun onPadEvent(ev: PadEvent) {
        if (ev.type == "text_focus") { pageTextFocus = ev.reason == "on"; return }
        if (ev.type in setOf("recording", "focus_recording")) {
            invalidateNativeNavigation()
            enrollmentWheel.interrupt()
        }
        if (ev.type in setOf("selected", "recording", "focus_recording", "cancelled")) pad.invalidateNavigation()
        if (ev.type == "menu_state") {
            pageMenu = ev.reason == "open"
            if (!pageMenu) {
                if (!spokenActions.open) { twoButtonNavigation = false; navigationKeys = null }
                pad.invalidateNavigation()
            }
            pad.pageReportedMenu(pageMenu)
            controls.onPadEvent("navigation")
            recomputeNavigation()
            syncWheel()
            return
        }
        if (ev.type != "refused" || ev.reason != "recording") controls.onPadEvent(ev.type)
        refreshAppMenuControls() // Before every early return, including permission-result and silent events.
        if (ev.type == "ready" && ev.reason == "permission_granted_retry") return
        if (ev.type == "failed" && ev.reason == "web_permission_result") {
            // The page still gets its failure/status and the error tone; Android owns result speech.
            if (speaking()) voice.cue("cue:web-permission:${SystemClock.elapsedRealtime()}", SpeechKind.CUE,
                listOf(SpeechPart.Tone(DriveSpeech.Tone.ERROR)), SpeechArbiter.CUE_WAIT_MS)
            return
        }
        if (ev.type == "failed" && ev.reason == "permission_denied") {
            // Keep the page's existing error tone, but the Android result owns all speech.
            if (speaking() && !microphoneGranted()) voice.cue("cue:permission-denied:${SystemClock.elapsedRealtime()}", SpeechKind.CUE,
                listOf(SpeechPart.Tone(DriveSpeech.Tone.ERROR)), SpeechArbiter.CUE_WAIT_MS)
            return
        }
        val permissionFailure = ev.type == "failed" && ev.reason.startsWith("permission")
        val pageGrant = ev.type == "ready" && ev.reason == "permission_granted_retry"
        // Page results can arrive after a grant or revoke. Keep their lock update above, but never
        // let stale page wording contradict the OS. Native consent owns the first matching cue.
        val granted = if (permissionFailure || pageGrant) microphoneGranted() else false
        if (permissionFailure && !granted && ev.reason == MicrophoneAccess.BLOCKED_ANNOUNCED) return
        if (!speaking()) return
        val parts = ArrayList<SpeechPart>()
        if (granted && (permissionFailure || pageGrant)) {
            offerGrantCue(DriveSpeech.MIC_GRANTED_RETRY)
            return
        } else {
            val truthfulEvent = if (pageGrant) ev.copy(type = "failed", reason = "permission_needed") else ev
            DriveSpeech.toneFor(truthfulEvent)?.let { parts += SpeechPart.Tone(it) }
            DriveSpeech.forEvent(truthfulEvent)?.let { parts += SpeechPart.Say(if (it == MicrophoneAccess.BLOCKED) withReplyHint(it) else it) }
        }
        if (parts.isEmpty()) return
        val id = "${ev.type}:${SystemClock.elapsedRealtime()}"
        // A note that ends queued, silent or rejected has no SENT tone: its token is spent, or it would hand the next
        // note's SENT tone to nobody and the next note's own would wait behind it.
        if (DriveSpeech.endsNote(ev)) voice.arbiter.noteAnswered()
        when (ev.type) {
            // The instant ack: queued while the mic is still closing, said the moment it is closed (no server).
            // Both belong to the note just recorded (STOP tone + "Got it", then the SENT tone): they go before what the
            // recording held back, however long the upload took. A "sent" with no open note is an older note's retry.
            "stopped" -> voice.cue("ack:$id", SpeechKind.ACK, parts, SpeechArbiter.ACK_WAIT_MS, note = voice.arbiter.noteStopped())
            "sent" -> {
                val note = if (ev.reason == "retry") null else voice.arbiter.noteSent()
                voice.cue("ack:$id", SpeechKind.ACK, parts, if (note != null) SpeechArbiter.SENT_WAIT_MS else SpeechArbiter.ACK_WAIT_MS, note = note)
            }
            // A newer selection replaces an older one that has not been said yet; a stale name is dropped.
            "sound" -> voice.cue("cue:$id", SpeechKind.CUE, parts, SpeechArbiter.CUE_WAIT_MS, group = "sound-status")
            "selected" -> voice.cue("cue:$id", SpeechKind.CUE, parts, SpeechArbiter.SELECT_WAIT_MS, group = "select")
            // "Recording. Stop first." belongs to the moment; it is never said into or after the note.
            "refused" -> voice.cue("cue:$id", SpeechKind.CUE, parts, 2_000L, group = "refused", deferrable = ev.reason != "recording")
            else -> voice.cue("cue:$id", SpeechKind.CUE, parts, SpeechArbiter.CUE_WAIT_MS)
        }
    }

    /**
     * Say "Recording for X" and beep, then let the page open the mic: the announcement must not end up in the memo.
     * Either way the speech queue is held (anything playing stops) from now until the mic closes.
     */
    private fun announceRecording(name: String, go: () -> Unit): Boolean {
        val prompt = if (speaking()) listOf(SpeechPart.Say(DriveSpeech.recordingStart(name)), SpeechPart.Tone(DriveSpeech.Tone.START)) else null
        voice.arm(prompt, go)
        return true
    }

    private fun learnKey(code: Int, action: DriveAction) {
        learning = null
        pendingLearn = code to action
        enterActions(listOf(SpokenActions.Item("learn-confirm", "Confirm ${Keys.name(code)} ${if (learnHold) "hold" else "press"} for ${action.name}"),
            SpokenActions.Item("learn-cancel", "Cancel binding, keep mapping")))
    }

    /** Every settings path uses the same reachability invariant before persisting a destructive update. */
    private fun applyMapping(next: KeyMapping): Boolean {
        if (!next.operationComplete()) {
            sayAction("Binding unchanged: keep menu entry, selection, Confirm and Cancel bindings. ${controls.mapping.navigationGuidance()}")
            return false
        }
        if (controls.mapping != next) { cancelDrivingOffer(); twoButtonNavigation = false }
        controls.mapping = next
        settings.mapping = next
        recomputeNavigation()
        return true
    }

    /** Reset removes the stored mapping instead of saving a copy of today's defaults, so later default changes reach this driver (QR-3). */
    private fun resetMapping() {
        settings.resetMapping()
        controls.mapping = KeyMapping.DEFAULT
        recomputeNavigation()
    }

    /** The parked Reset button: the same removal as the spoken route, never a saved snapshot of today's defaults (HOLOC-95 QR3-PARKED). */
    private fun resetMappingFromScreen(): String {
        resetMapping()
        return "Mapping reset"
    }

    private fun confirmLearn() {
        val (code, action) = pendingLearn ?: return
        pendingLearn = null
        spokenActions.close()
        if (!applyMapping(controls.mapping.bind(code, action, learnHold))) return
        inspector.note("learned ${KeyEvent.keyCodeToString(code)} -> ${action.name}")
        render()
        report("${KeyEvent.keyCodeToString(code)} now means ${action.name}")
        sayAction("${Keys.name(code)} ${if (learnHold) "hold" else "press"} now means ${action.name}.")
        inspector.scheduleAutoUpload()
    }

    private fun inspectorInfoText() =
        "Install source: ${installSource()} (distraction-optimized only honoured from ${PLAY_STORE}) · session held: ${wheelSession?.held == true}"

    private fun refreshInspector() {
        inspectorInfo?.text = inspectorInfoText()
        inspectorLog?.text = inspector.buffer.recent(LOG_LINES).asReversed().joinToString("\n") { it.substringAfter('T').take(200) }
    }

    private fun buildInspector(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, 16, 0, 16)
        fun text(t: String, size: Float = 16f) = TextView(this@MainActivity).apply {
            this.text = t
            textSize = size
            setTextColor(Color.rgb(238, 243, 255))
            setPadding(0, 8, 0, 8)
        }
        fun btn(t: String, action: () -> Unit) = Button(this@MainActivity).apply {
            text = t
            isAllCaps = false
            minHeight = 56
            setOnClickListener { action() }
        }
        addView(text("Steering wheel control", 22f))
        addView(btn("Wheel control + media session: ${if (settings.wheelControl) "ON" else "OFF"}") {
            settings.wheelControl = !settings.wheelControl
            syncWheel()
            render()
        })
        addView(btn("Spoken feedback: ${if (settings.spokenFeedback) "ON" else "OFF"}") {
            settings.spokenFeedback = !settings.spokenFeedback
            render()
        })
        inspectorInfo = text(inspectorInfoText())
        addView(inspectorInfo)
        addView(text("Key inspector: press every wheel button once. Lines are logged (tag HoloceneKeys) and uploaded after 6 s of quiet."))
        addView(text(if (learning != null) "Press the wheel button for ${learning?.name} now…" else "Learn a button:"))
        for ((label, action) in listOf("Previous agent" to DriveAction.SELECT_PREV, "Next agent" to DriveAction.SELECT_NEXT, "Record / stop" to DriveAction.TOGGLE_RECORD, "Cancel note" to DriveAction.CANCEL)) {
            addView(btn("Learn: $label") {
                learning = action
                render()
            })
        }
        val editor = EditText(this@MainActivity).apply {
            setText(controls.mapping.serialize().replace(";", "\n"))
            textSize = 14f
            typeface = android.graphics.Typeface.MONOSPACE
            setTextColor(Color.rgb(238, 243, 255))
            setBackgroundColor(Color.rgb(24, 32, 56))
            setPadding(16, 12, 16, 12)
            minLines = 4
            isSingleLine = false
        }
        addView(editor)
        addView(btn("Save mapping text (KEY=ACTION, L prefix = hold)") {
            val parsed = KeyMapping.parse(editor.text.toString())
            if (!applyMapping(parsed.mapping)) return@btn
            inspector.note("mapping saved")
            render()
            report(if (parsed.errors.isEmpty()) "Mapping saved" else "Mapping saved; skipped: ${parsed.errors.joinToString("; ")}")
        })
        addView(btn("Reset mapping to defaults") {
            val message = resetMappingFromScreen()
            render()
            report(message)
        })
        addView(btn("Upload key log now") {
            inspector.upload { result -> report(result) }
        })
        inspectorLog = TextView(this@MainActivity).apply {
            textSize = 11f
            typeface = android.graphics.Typeface.MONOSPACE
            setTextColor(Color.rgb(170, 200, 255))
        }
        addView(inspectorLog)
        refreshInspector()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (StopKeys.isStop(keyCode) && session.phase in listOf(DiagnosticPhase.CAPTURING, DiagnosticPhase.ACKNOWLEDGING)) {
            probe("key_stop", "key=${KeyEvent.keyCodeToString(keyCode)} simulated_diagnostic=true")
            cancelDiagnostic("Stopped by key ${KeyEvent.keyCodeToString(keyCode)}; nothing published", "key")
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        pad.onResume()
        refreshPad()
        syncWheel()
        if (!permissionResultBeforeResume) refreshMicrophoneReadiness()
        else {
            microphoneReadiness.observe(microphoneGranted(), hostUxForPermission().noSetup)
            microphoneReadiness.cancel()
            permissionResultBeforeResume = false
        }
        if (carHost != null && settings.spokenFeedback) voice.feedback.prepare()
        // Consent is explicit-only. Resume, denial and host changes never request a dialog.
        speakRepairNotice()
        offerDrivingNavigation()
        if (spokenActions.open) announceMenuSelection(spokenActions.selected?.label.orEmpty())
        resumeEnrollmentGuidance()
    }

    override fun onPause() {
        enrollmentWheel.closeOwned()
        cancelDrivingOffer()
        invalidateNativeNavigation()
        pad.invalidateNavigation()
        twoButtonNavigation = false
        navigationKeys = null
        if (!drivingGuidanceHeard) drivingGuidanceOffered = false
        navigationMenuGeneration++
        resumed = false
        cancelMicrophoneOffer()
        syncWheel() // hands the media keys back to the radio
        voice.dropFeedback()
        // Leaving the screen (a wheel "Source" key opening the car's own UI, say) must not strand the lines just
        // pressed: send them now instead of waiting for a timer that onPause would cancel.
        inspector.cancelAutoUpload()
        if (inspector.buffer.hasPending()) inspector.upload(null)
        cancelDiagnostic("Activity paused; capture cancelled", "pause")
        pad.onPause()
        super.onPause()
    }

    override fun onStop() {
        // A permission overlay may pause us without stopping us. True background/departure invalidates its page claim.
        pad.onStop()
        super.onStop()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (!resumed && microphoneConsent.pending?.code == requestCode) permissionResultBeforeResume = true
        pad.onPermissionsResult(requestCode, grantResults)
        if (requestCode == REQUEST_PREGRANT_MIC && microphoneConsent.resolve(requestCode, grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) != null) {
            val result = if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED)
                "Microphone permission granted. Ready; explicitly start recording." else "Microphone permission denied. Nothing recorded. Retry microphone access after consent is available."
            val other = if (!microphoneGranted() && driveReplies?.notificationsAllowed() == false) " To answer agents by car voice instead, choose Car voice replies in the menu." else ""
            speakMicrophoneResult(result + other)
        }
        if (requestCode == REQUEST_CAR_VOICE) sayAction(
            if (driveReplies?.notificationsAllowed() == true) "Car voice replies are on. When an agent has replied while you drive, press the car's voice button and say, read my messages."
            else "Notifications stay off. If the car asks no more, turn them on for Holocene Auto in its settings.")
        refreshAppMenuControls()
    }

    @Suppress("DEPRECATION") // Plain Activity back handling; no AndroidX OnBackPressedDispatcher.
    override fun onBackPressed() {
        if (showingPad && pad.goBack()) return
        super.onBackPressed()
    }

    override fun onDestroy() {
        enrollmentWorker.shutdown()
        wheelSession?.release()
        voice.shutdown()
        inspector.shutdown()
        pad.destroy()
        session.cancel()
        releaseAll("Activity destroyed")
        main.removeCallbacksAndMessages(null)
        carHost?.disconnect()
        carHost = null
        super.onDestroy()
    }

    private companion object {
        const val TAG = "HoloceneProbe"
        const val PRIVACY_POLICY_URL = "https://holocene.delo.sh/auto/privacy"
        const val PLAY_STORE = "com.android.vending"
        const val WHEEL_RECENT_MS = 4000L
        const val LOG_LINES = 25
        const val REQUEST_PREGRANT_MIC = 4
        const val REQUEST_CAR_VOICE = 6
        const val EXTRA_PAD_URL = "sh.delo.holocene.extra.PAD_URL"
        const val EXTRA_RUN_MIC = "sh.delo.holocene.extra.RUN_MIC"
        const val EXTRA_RUN_ASR = "sh.delo.holocene.extra.RUN_ASR"
        const val SAMPLE_RATE = 16000
        const val MIC_WINDOW_MS = 6000L
        const val HOST_SETTLE_MS = 1500L
        const val HOST_WAIT_STEP_MS = 500L
        const val HOST_WAIT_ATTEMPTS = 12 // 6 s more
        const val ASR_BOUND_MS = 15000L
        const val TTS_BOUND_MS = 10000L
    }
}
