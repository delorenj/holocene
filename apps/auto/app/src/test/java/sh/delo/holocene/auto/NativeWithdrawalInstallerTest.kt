package sh.delo.holocene.auto

import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

internal class NativeWithdrawalInstallerTest {
    @get:Rule val tmp = TemporaryFolder()
    @After fun clear() { NativeWithdrawal.install(null) }
    private val id = "auto-" + "a".repeat(32)
    private val other = "auto-" + "b".repeat(32)
    private val secret = "a".repeat(64)
    private class Store(var value: EnrolledCredential) : EnrolledCredentialStore {
        override fun read() = value
        override fun install(credential: DeviceCredential) = false
    }
    private fun credential(id: String) = requireNotNull(DeviceCredential.orNull(id, secret))
    private fun installer(store: Store, dir: File) = NativeWithdrawalInstaller(store, CredentialResolver {
        (store.value as? EnrolledCredential.Available)?.credential
    }, dir, compose = { id, _, file ->
        val source = object : AutoWithdrawalSource {
            override val routeId = "car"
            override val enrollmentId = id
            override fun snapshot(): String? = null
            override fun receipt(value: NativeWithdrawalReceipt) = false
        }
        NativeWithdrawal.fromSource(source, AutoWithdrawalFileStore(file))
    })

    @Test fun absentUnusableAndSideloadNeverProvision() {
        val dir = tmp.newFolder(); val store = Store(EnrolledCredential.Absent)
        val installer = installer(store, dir)
        assertNull(installer.install())
        store.value = EnrolledCredential.Unusable; assertNull(installer.install())
        store.value = EnrolledCredential.Available(credential("holocene-auto")); assertNull(installer.install())
        assertEquals(0, dir.listFiles()!!.size)
    }

    @Test fun repeatedInstallationKeepsControllerAndReenrollmentIsIsolated() {
        val dir = tmp.newFolder(); val store = Store(EnrolledCredential.Available(credential(id)))
        val installer = installer(store, dir)
        val first = assertNotNullValue(installer.install())
        assertSame(first, installer.install())
        store.value = EnrolledCredential.Available(credential(other))
        val second = assertNotNullValue(installer.install())
        assertNotSame(first, second)
        assertTrue(File(dir, "withdrawal-$id.journal").isFile)
        assertTrue(File(dir, "withdrawal-$other.journal").isFile)
    }

    @Test fun committedMissingCorruptAndForeignJournalsAreNeverReset() {
        for (mode in listOf("missing", "corrupt", "foreign")) {
            val dir = tmp.newFolder(); val store = Store(EnrolledCredential.Available(credential(id)))
            val installer = installer(store, dir); assertNotNull(installer.install())
            val file = File(dir, "withdrawal-$id.journal")
            when (mode) {
                "missing" -> assertTrue(file.delete())
                "corrupt" -> file.writeBytes(byteArrayOf(1, 2, 3))
                else -> file.writeBytes(AutoWithdrawalJournal.initialBytes("car", other))
            }
            val before = if (file.exists()) file.readBytes().toList() else null
            assertNull(mode, installer.install())
            assertEquals(before, if (file.exists()) file.readBytes().toList() else null)
        }
    }

    @Test fun interruptedCreationRecoversButNeverReplacesAChangedPendingJournal() {
        val dir = tmp.newFolder()
        var writes = 0
        val failing = object : DurableFileOps() {
            override fun rename(from: File, to: File) {
                writes++
                if (writes == 3) throw IllegalStateException("interrupted commit")
                super.rename(from, to)
            }
        }
        assertNull(WithdrawalJournalProvisioner(dir, failing).journal(id))
        val file = File(dir, "withdrawal-$id.journal")
        assertTrue(file.exists())
        assertNotNull(WithdrawalJournalProvisioner(dir).journal(id))
        val dir2 = tmp.newFolder(); writes = 0
        assertNull(WithdrawalJournalProvisioner(dir2, failing).journal(id))
        val changed = File(dir2, "withdrawal-$id.journal")
        changed.writeBytes(byteArrayOf(7))
        assertNull(WithdrawalJournalProvisioner(dir2).journal(id))
        assertArrayEquals(byteArrayOf(7), changed.readBytes())
    }

    private fun <T : Any> assertNotNullValue(value: T?): T { assertNotNull(value); return value!! }
}
