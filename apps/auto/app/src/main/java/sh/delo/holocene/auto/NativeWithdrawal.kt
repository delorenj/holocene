package sh.delo.holocene.auto

import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/** The one place a native audio trust root is handed to speech hosts. Null from [controller] means deny. */
internal fun interface NativeWithdrawalProvider { fun controller(): AutoWithdrawalController? }

/**
 * Controllers a scope change replaced. They grant nothing, but a handle they started may still be sounding, so they
 * keep retrying its release, and no host of this process starts a clip until each one is confirmed gone.
 */
internal class RetiredControllers {
    private val held = CopyOnWriteArrayList<AutoWithdrawalController>()

    fun retire(controller: AutoWithdrawalController) { controller.close(); held.addIfAbsent(controller); maintain() }
    /** True while a replaced controller's output is not confirmed released. */
    fun sounding(): Boolean { prune(); return held.any { it.handlesOutstanding() } }
    fun maintain() { prune(); held.forEach { it.maintain() } }
    private fun prune() { for (c in held) if (c.outstandingLeases().none { it.live }) held.remove(c) }
}

/**
 * Explicit native composition. The installer derives scope only from native enrollment and provisions its journal
 * before installing a provider. A missing or invalid provider denies governed audio.
 *
 *  - endpoint, route and enrollment come from native configuration, never from the page;
 *  - the credential is read through the existing [CredentialResolver] seam (custody transitions cancel calls);
 *  - the journal file must already exist and carry this exact scope. It is never created, reset or replaced here.
 */
internal object NativeWithdrawal {
    @Volatile private var installed: NativeWithdrawalProvider? = null
    val retired = RetiredControllers()
    private val listeners = java.util.concurrent.CopyOnWriteArraySet<() -> Unit>()

    fun addListener(listener: () -> Unit) { listeners.add(listener) }
    fun removeListener(listener: () -> Unit) { listeners.remove(listener) }

    /** Explicit native composition only (never the WebView). Pass null to remove it. */
    fun install(provider: NativeWithdrawalProvider?) {
        val previous = current()
        val next = try { provider?.controller() } catch (_: Exception) { null }
        if (previous !== next) previous?.let { retired.retire(it) }
        installed = provider
        listeners.forEach { try { it() } catch (_: Exception) { } }
    }

    /** What a speech host constructed now would use; null denies. */
    fun current(): AutoWithdrawalController? = try { installed?.controller() } catch (_: Exception) { null }

    /**
     * A provider for one configured native scope, or null (deny) when the configuration cannot be trusted:
     * a bad endpoint, an unsafe scheme, or a journal that is missing, corrupt or bound to another scope.
     * One controller per provider, so every speech host in the process shares the same leases and retries.
     *
     * Reads the journal from disk (a replay), so call it from a worker thread during native composition, never from
     * the main thread or from a speech host's constructor. [current] only returns an already composed provider.
     */
    fun configured(endpoint: String, routeId: String, enrollmentId: String,
                   credentials: CredentialResolver, journal: File): NativeWithdrawalProvider? = try {
        fromSource(HttpAutoWithdrawalSource(NativeWithdrawalTransport.configured(endpoint, routeId, enrollmentId, credentials)),
            AutoWithdrawalFileStore(journal))
    } catch (_: Exception) { null }

    /** Explicit V2 opt-in from independently trusted native scope; never provisions or installs it. */
    fun configuredV2(endpoint: String, routeId: String, enrollmentId: String, installationId: String,
                     credentials: CredentialResolver, journal: File): NativeWithdrawalProvider? = try {
        fromSource(HttpAutoWithdrawalSource(NativeWithdrawalTransport.configured(endpoint, routeId, enrollmentId, credentials),
            installationId, "earshot-withdrawal.v2"), AutoWithdrawalFileStore(journal))
    } catch (_: Exception) { null }

    /** Same, for an already built source and store (the unit tests' seam). Never initializes the store. Worker thread only. */
    fun fromSource(source: AutoWithdrawalSource, store: AutoWithdrawalStore): NativeWithdrawalProvider? {
        val controller = AutoWithdrawalController.create(source, store)
        if (controller.outstandingTokens() == null) return null // unreadable, foreign or corrupt journal: deny
        controller.bootstrap()
        return NativeWithdrawalProvider { controller }
    }
}
