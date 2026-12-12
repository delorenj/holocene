package sh.delo.holocene.auto

import android.app.Activity
import android.app.Instrumentation
import android.os.Bundle
import android.os.Process
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileOutputStream
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.KeyGenerator

/**
 * Debug-only instrumentation runner, selected by a verification init script (no release config edit).
 * Run ONLY on a fresh isolated scratch AVD. No Activity, networking, microphone, accounts or grants.
 * Two separate invocations with force-stop between them prove actual provider/process reopening.
 */
class NativeEnrollmentInstrumentation : Instrumentation() {
    private var stage = ""
    private var count = 0
    private var lastCheck = "startup"
    private val cipherAlias = "holoc107.synthetic.cipher"
    private val proofAlias = "holoc107.synthetic.proof"
    private val token = "synthetic-android-only-" + "k".repeat(40)
    override fun onCreate(arguments: Bundle?) {
        stage = arguments?.getString("stage").orEmpty()
        super.onCreate(arguments)
        start()
    }
    private fun verify(label: String, result: Boolean) {
        lastCheck = label
        check(result) { "Synthetic native instrumentation check failed" }
        count++
    }
    override fun onStart() {
        val result = Bundle()
        try {
            when (stage) { "persist" -> persist(); "reopen" -> reopen(); else -> error("Unknown synthetic stage") }
            result.putString("holoc107.result", "PASS")
            result.putString("stream", "OK ($count native Android checks)\n")
            result.putInt("holoc107.checks", count)
            result.putInt("holoc107.pid", Process.myPid())
            finish(Activity.RESULT_OK, result)
        } catch (failure: Throwable) {
            result.putString("holoc107.result", "FAIL")
            result.putString("holoc107.step", lastCheck)
            result.putString("stream", "Native synthetic check failed: ${failure.javaClass.simpleName}\n")
            finish(Activity.RESULT_CANCELED, result) // never stringify a cause, key, bearer or proof
        }
    }
    private fun folder(): File = File(targetContext.noBackupFilesDir, "holoc107-synthetic").also {
        if (!it.exists()) {
            check(it.mkdir())
            AndroidDurableFileOps().syncDirectory(targetContext.noBackupFilesDir)
        }
    }
    private fun store(dir: File, cipher: AndroidCredentialCipher = AndroidCredentialCipher(cipherAlias)) =
        EncryptedCredentialStore(DurableCredentialRecord(File(dir, "payload"), AndroidDurableFileOps()), cipher,
            DurableCredentialRecord(File(dir, "custody"), AndroidDurableFileOps()))
    private fun identity() = AndroidEnrollmentIdentity(proofAlias)
    private fun controller(store: EncryptedCredentialStore) = AutoEnrollmentController(identity(),
        EnrollmentTransport { _, _ -> error("Instrumentation must not network") }, store)
    private fun credential(id: Char) = DeviceCredential.orNull("auto-" + id.toString().repeat(32), token)!!

    private fun persist() {
        val dir = folder()
        verify("fresh-no-data", dir.listFiles()!!.isEmpty())
        val identity = identity()
        val publicKey = identity.publicKey()
        val transcript = EnrollmentProof.transcript("create", "a".repeat(32), Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32)))
        val proof = Base64.getUrlDecoder().decode(identity.sign(transcript))
        val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.getUrlDecoder().decode(publicKey)))
        verify("real-keystore-der-signature", Signature.getInstance("SHA256withECDSA").run { initVerify(key); update(transcript); verify(proof) })
        val store = store(dir)
        verify("initially-absent", store.read() === EnrolledCredential.Absent)
        val id = "a".repeat(32)
        val challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32))
        store.begin(id, System.currentTimeMillis() + 600_000, challenge)
        store.confirming(id)
        store.confirmed(id, challenge, "87654321")
        store.uncertain(id)
        verify("real-keystore-install", store.installRedeemed(id, credential('a')))
        verify("real-keystore-encrypted-reopen", (store(dir).read() as? EnrolledCredential.Available)?.credential?.deviceId == credential('a').deviceId)
        verify("no-plaintext-payload", !String(File(dir, "payload").readBytes(), Charsets.ISO_8859_1).contains(token))
        verify("no-plaintext-journal", !String(File(dir, "custody").readBytes(), Charsets.ISO_8859_1).contains(token))
        DurableCredentialRecord(File(dir, "pid"), AndroidDurableFileOps()).write(Process.myPid().toString().toByteArray())
        DurableCredentialRecord(File(dir, "public"), AndroidDurableFileOps()).write(publicKey.toByteArray()) // public only
    }
    private fun reopen() {
        val dir = folder()
        verify("different-android-process", File(dir, "pid").readText().toInt() != Process.myPid())
        var store = store(dir)
        verify("credential-after-process-death", (store.read() as? EnrolledCredential.Available)?.credential?.secret == token)
        val proof = identity()
        verify("signing-alias-after-process-death", proof.publicKey() == File(dir, "public").readText())
        val cipher = AndroidCredentialCipher(cipherAlias)
        cipher.delete() // actual provider loss, only this synthetic alias
        verify("lost-android-key-denies", store.read() === EnrolledCredential.Unusable)
        verify("lost-android-key-explicit-reset", controller(store).resetDamagedIdentity().phase == EnrollmentPhase.IDLE)
        verify("reset-does-not-fallback", AutoCredentialResolver(store) { credential('a') }.resolve() == null)
        verify("proof-alias-rotated", proof.publicKey() != File(dir, "public").readText())
        verify("old-install-handle-preserved", store.handles().any { it.requestId == "a".repeat(32) })
        verify("re-enroll-after-real-key-loss", store.install(credential('b')))
        cipher.delete()
        cipher.encrypt("synthetic replacement key".toByteArray()) // new actual key invalidates old GCM ciphertext
        verify("actual-replaced-key-denies", store(dir).read() === EnrolledCredential.Unusable)
        verify("replaced-key-explicit-reset", controller(store).resetDamagedIdentity().phase == EnrollmentPhase.IDLE)
        verify("re-enroll-after-key-replacement", store.install(credential('c')))
        DurableCredentialRecord(File(dir, "payload"), AndroidDurableFileOps()).write(byteArrayOf(1, 2, 3))
        verify("corrupt-actual-file-denies", store.read() === EnrolledCredential.Unusable)
        verify("corrupt-file-explicit-reset", controller(store).resetDamagedIdentity().phase == EnrollmentPhase.IDLE)

        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(proofAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
        verify("wrong-type-proof-alias-detected", controller(store).start().phase == EnrollmentPhase.IDENTITY_UNUSABLE)
        verify("wrong-type-proof-alias-reset", controller(store).resetDamagedIdentity().phase == EnrollmentPhase.IDLE)
        verify("real-proof-key-recreated", identity().publicKey().isNotEmpty())

        verify("seed-reset-interruption", store.install(credential('d')))
        cipher.delete()
        verify("synthetic-reset-fault", !store.reset { throw java.io.IOException("synthetic reset fault") })
        store = store(dir)
        verify("durable-reset-marker", store.custody()!!.stage == CustodyStage.RESETTING)
        verify("marker-denies-after-reopen", AutoCredentialResolver(store) { credential('a') }.resolve() == null)
        verify("interrupted-reset-retry", controller(store).resetDamagedIdentity().phase == EnrollmentPhase.IDLE)

        for (edge in listOf("rename-before", "rename-after", "dir-before", "dir-after")) {
            val child = File(dir, "journal-$edge")
            check(child.mkdir()); AndroidDurableFileOps().syncDirectory(dir)
            val keys = AndroidCredentialCipher("holoc107.synthetic.journal.$edge")
            var enrolledWrite = false
            var reached = false
            val fault = object : AndroidDurableFileOps() {
                override fun write(stream: FileOutputStream, bytes: ByteArray) {
                    enrolledWrite = String(bytes, Charsets.ISO_8859_1).contains("ENROLLED")
                    super.write(stream, bytes)
                }
                override fun rename(from: File, to: File) {
                    if (enrolledWrite && edge == "rename-before") { reached = true; throw java.io.IOException() }
                    super.rename(from, to)
                    if (enrolledWrite && edge == "rename-after") { reached = true; throw java.io.IOException() }
                }
                override fun syncDirectory(directory: File) {
                    if (enrolledWrite && edge == "dir-before") { reached = true; throw java.io.IOException() }
                    super.syncDirectory(directory)
                    if (enrolledWrite && edge == "dir-after") { reached = true; throw java.io.IOException() }
                }
            }
            val payload = File(child, "payload"); val journal = File(child, "custody")
            val failed = EncryptedCredentialStore(DurableCredentialRecord(payload, AndroidDurableFileOps()), keys,
                DurableCredentialRecord(journal, fault))
            verify("$edge-final-journal-failed", !failed.install(credential('f')) && reached)
            for (recoveryEdge in listOf("file", "dir")) {
                var confirming = false
                val deniedOps = object : AndroidDurableFileOps() {
                    override fun syncExisting(file: File) {
                        if (file.name == "custody") {
                            confirming = true
                            if (recoveryEdge == "file") throw java.io.IOException()
                        }
                        super.syncExisting(file)
                    }
                    override fun syncDirectory(directory: File) {
                        if (confirming && recoveryEdge == "dir") throw java.io.IOException()
                        super.syncDirectory(directory)
                    }
                }
                val denied = EncryptedCredentialStore(DurableCredentialRecord(payload, AndroidDurableFileOps()), keys,
                    DurableCredentialRecord(journal, deniedOps))
                verify("$edge-$recoveryEdge-denied", denied.read() === EnrolledCredential.Unusable && confirming)
                verify("$edge-$recoveryEdge-controller-denied", controller(denied).state().phase == EnrollmentPhase.STORAGE_UNUSABLE)
            }
            var syncedFile = false; var syncedDir = false
            val acknowledged = object : AndroidDurableFileOps() {
                override fun syncExisting(file: File) { super.syncExisting(file); if (file.name == "custody") syncedFile = true }
                override fun syncDirectory(directory: File) { super.syncDirectory(directory); if (syncedFile) syncedDir = true }
            }
            val recovered = EncryptedCredentialStore(DurableCredentialRecord(payload, AndroidDurableFileOps()), keys,
                DurableCredentialRecord(journal, acknowledged))
            val state = recovered.read()
            verify("$edge-acknowledged-io", syncedFile && syncedDir)
            verify("$edge-acknowledged-state", if (edge == "rename-before") state === EnrolledCredential.Unusable else state is EnrolledCredential.Available)
            keys.delete()
        }

        for (edge in listOf("file", "dir")) {
            val child = File(dir, "reset-sync-$edge"); check(child.mkdir()); AndroidDurableFileOps().syncDirectory(dir)
            val keys = AndroidCredentialCipher("holoc107.synthetic.reset-sync.$edge")
            val payload = File(child, "payload"); val journal = File(child, "custody")
            fun record(file: File) = DurableCredentialRecord(file, AndroidDurableFileOps())
            verify("$edge-reset-fixture", EncryptedCredentialStore(record(payload), keys, record(journal)).install(credential('f')))
            var confirming = false
            val fault = object : AndroidDurableFileOps() {
                override fun syncExisting(file: File) {
                    if (file == payload) { confirming = true; if (edge == "file") throw java.io.IOException() }
                    super.syncExisting(file)
                }
                override fun syncDirectory(directory: File) {
                    if (confirming && edge == "dir") throw java.io.IOException()
                    super.syncDirectory(directory)
                }
            }
            val reopened = EncryptedCredentialStore(DurableCredentialRecord(payload, fault), keys, record(journal))
            var rotated = false
            verify("$edge-reset-denied", !reopened.reset { rotated = true } && confirming && !rotated)
            verify("$edge-credential-preserved", EncryptedCredentialStore(record(payload), keys, record(journal)).read() is EnrolledCredential.Available)
            keys.delete()
        }

        for (edge in listOf("sync", "close", "rename", "directory")) {
            val child = File(dir, "fault-$edge")
            check(child.mkdir())
            AndroidDurableFileOps().syncDirectory(dir)
            val alias = "holoc107.synthetic.fault.$edge"
            val faultKeys = AndroidCredentialCipher(alias)
            val ops = object : AndroidDurableFileOps() {
                private fun fail(name: String) { if (edge == name) throw java.io.IOException("synthetic durability fault") }
                override fun sync(stream: FileOutputStream) { super.sync(stream); fail("sync") }
                override fun close(stream: FileOutputStream) { super.close(stream); fail("close") }
                override fun rename(from: File, to: File) { super.rename(from, to); fail("rename") }
                override fun syncDirectory(directory: File) { super.syncDirectory(directory); fail("directory") }
            }
            val payload = DurableCredentialRecord(File(child, "payload"), ops)
            val journal = DurableCredentialRecord(File(child, "custody"), AndroidDurableFileOps())
            val faultStore = EncryptedCredentialStore(payload, faultKeys, journal)
            verify("$edge-reported-not-complete", !faultStore.install(credential('e')))
            val again = EncryptedCredentialStore(DurableCredentialRecord(File(child, "payload"), AndroidDurableFileOps()), faultKeys, journal)
            verify("$edge-denies-after-reopen", again.read() === EnrolledCredential.Unusable)
            verify("$edge-intent-handle-retained", again.handles().last().requestId == "e".repeat(32))
            verify("$edge-reset-cannot-clear-uncertainty", !again.reset { error("must not rotate") })
            faultKeys.delete() // synthetic fixture cleanup only; no remote issuer exists
        }
    }
}
