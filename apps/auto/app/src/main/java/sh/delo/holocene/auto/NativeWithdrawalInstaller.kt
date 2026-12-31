package sh.delo.holocene.auto

import java.io.File

/** Native enrollment is the sole source of scope; invoke on a worker, never from a page. */
internal class NativeWithdrawalInstaller(
    private val enrolled: EnrolledCredentialStore,
    private val credentials: CredentialResolver,
    directory: File,
    io: DurableFileOps = DurableFileOps(),
    private val compose: (String, CredentialResolver, File) -> NativeWithdrawalProvider? = { id, resolver, file ->
        NativeWithdrawal.configuredV2(ENDPOINT, "car", id, id, resolver, file)
    },
) {
    private val provisioner = WithdrawalJournalProvisioner(directory, io)
    private var scope: String? = null
    private var provider: NativeWithdrawalProvider? = null

    @Synchronized fun install(): AutoWithdrawalController? {
        val id = try { (enrolled.read() as? EnrolledCredential.Available)?.credential?.deviceId } catch (_: Exception) { null }
        val valid = id?.takeIf { Regex("auto-[a-f0-9]{32}").matches(it) }
        if (valid != scope || valid == null) {
            provider?.controller()?.close()
            provider = null
            scope = valid
            NativeWithdrawal.install(null)
        }
        if (valid == null) return null
        val file = provisioner.journal(valid)
        if (file == null) {
            provider?.controller()?.close(); provider = null
            NativeWithdrawal.install(null)
            return null
        }
        // Even an existing provider must not retain trust after disk damage.
        if (provider?.controller()?.outstandingTokens() == null) {
            provider?.controller()?.close()
            provider = compose(valid, ScopedCredentialResolver(credentials, valid), file)
        }
        NativeWithdrawal.install(provider)
        return provider?.controller()
    }

    private companion object { const val ENDPOINT = "https://agent-pad.delo.sh/v1/withdrawal" }
}
