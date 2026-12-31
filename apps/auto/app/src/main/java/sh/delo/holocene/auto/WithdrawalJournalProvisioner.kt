package sh.delo.holocene.auto

import java.io.File

/** Crash-safe first creation of a scope ledger. A committed marker never permits replacement. */
internal class WithdrawalJournalProvisioner(private val directory: File, private val io: DurableFileOps = DurableFileOps()) {
    fun journal(scope: String): File? = synchronized(lock) {
        try {
            require(Regex("auto-[a-f0-9]{32}").matches(scope) && directory.isDirectory)
            val file = File(directory, "withdrawal-$scope.journal")
            val marker = DurableCredentialRecord(File(directory, "withdrawal-$scope.marker"), io)
            val initial = AutoWithdrawalJournal.initialBytes("car", scope)
            val pending = "pending:$scope".toByteArray(Charsets.US_ASCII)
            val committed = "committed:$scope".toByteArray(Charsets.US_ASCII)
            when (val state = marker.read()) {
                null -> {
                    // An unmarked pre-existing file cannot be proven to be a new journal.
                    require(!file.exists())
                    marker.write(pending)
                }
                else -> require(state.contentEquals(pending) || state.contentEquals(committed))
            }
            val state = requireNotNull(marker.read())
            if (state.contentEquals(pending)) {
                if (file.exists()) require(file.isFile && file.readBytes().contentEquals(initial))
                else DurableCredentialRecord(file, io).write(initial)
                // Re-acknowledge file and directory durability even after an interrupted rename.
                requireNotNull(DurableCredentialRecord(file, io).read()).also { require(it.contentEquals(initial)) }
                marker.write(committed)
            }
            require(file.isFile)
            file
        } catch (_: Exception) { null }
    }

    private companion object { val lock = Any() }
}
