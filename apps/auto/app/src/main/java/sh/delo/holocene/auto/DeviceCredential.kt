package sh.delo.holocene.auto

/**
 * The per-device credential of this native host (HOLOC-73): a device id and its bearer secret, for ANY
 * native-host consumer of a private Holocene endpoint. The agent-session digest read is the first
 * consumer; the Wingman session-focus routes of HOLOC-36 are the next. Native-only: nothing here is
 * ever handed to the WebView, the JS bridge, a log or a toString.
 */
class DeviceCredential private constructor(val deviceId: String, internal val secret: String) {
    override fun toString() = "DeviceCredential(deviceId=$deviceId, secret=<redacted>)"

    companion object {
        /** Same floor the server enforces for a device secret and [PadDigestClient] enforces on use. */
        const val MIN_SECRET_LENGTH = 32
        /** The device id this app build is provisioned as. */
        const val AUTO_DEVICE_ID = "holocene-auto"
        private val ID = Regex("[a-z0-9][a-z0-9-]{0,62}")

        fun orNull(deviceId: String?, secret: String?): DeviceCredential? {
            val id = deviceId?.trim().orEmpty()
            val value = secret?.trim().orEmpty()
            if (!ID.matches(id) || value.length < MIN_SECRET_LENGTH) return null
            return DeviceCredential(id, value)
        }
    }
}

/** A device-id to secret map. The build injects one entry today; consumers ask by device id and stay null-safe. */
class DeviceCredentials(entries: Map<String, String>) {
    private val byDevice: Map<String, DeviceCredential> =
        entries.mapNotNull { (id, secret) -> DeviceCredential.orNull(id, secret)?.let { it.deviceId to it } }.toMap()

    operator fun get(deviceId: String): DeviceCredential? = byDevice[deviceId]

    override fun toString() = "DeviceCredentials(devices=${byDevice.keys.sorted()})"

    companion object {
        /** What the build injected (empty, so no entry, when HOLOCENE_AUTO_DEVICE_SECRET was unset). */
        fun fromBuild(): DeviceCredentials = DeviceCredentials(mapOf(BuildConfig.DEVICE_ID to BuildConfig.DEVICE_SECRET))
    }
}
