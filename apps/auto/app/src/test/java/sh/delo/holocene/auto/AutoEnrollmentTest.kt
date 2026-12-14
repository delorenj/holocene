package sh.delo.holocene.auto

import java.net.InetAddress
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.concurrent.ConcurrentLinkedQueue
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Test

/** JVM JCE and in-memory disk/key doubles, NOT Android Keystore or Play/Honda proof. */
class AutoEnrollmentTest {
    private val fallback = DeviceCredential.orNull("holocene-auto", "synthetic-sideload-" + "s".repeat(40))!!

    private class Record : CredentialRecord {
        var bytes: ByteArray? = null
        var failWrite = false
        var failRead = false
        var failDelete = false
        override fun read(): ByteArray? { check(!failRead); return bytes?.clone() }
        override fun write(bytes: ByteArray) { check(!failWrite); this.bytes = bytes.clone() }
        override fun delete() { check(!failDelete); bytes = null }
    }
    private class JvmCipher : CredentialCipher {
        var key: SecretKey? = null
        var invalidated = false
        override fun exists() = key != null
        override fun encrypt(clear: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
            check(!invalidated)
            if (key == null) key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
            init(Cipher.ENCRYPT_MODE, key)
            updateAAD("holocene-auto-credential-v1".toByteArray(Charsets.US_ASCII))
            iv + doFinal(clear)
        }
        override fun decrypt(sealed: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
            check(!invalidated)
            init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed.copyOfRange(0, 12)))
            updateAAD("holocene-auto-credential-v1".toByteArray(Charsets.US_ASCII))
            doFinal(sealed, 12, sealed.size - 12)
        }
        override fun delete() { key = null; invalidated = false }
    }
    private class Identity : ResettableEnrollmentIdentity {
        var keys = fresh()
        var lost = false
        var transientFailure = false
        var failReset = false
        private fun fresh() = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        override fun reset() { check(!failReset); keys = fresh(); lost = false }
        override fun publicKey(): String {
            if (transientFailure) throw EnrollmentIdentityUnavailable(false)
            if (lost) throw EnrollmentIdentityUnavailable(true)
            return b64(keys.public.encoded)
        }
        override fun sign(transcript: ByteArray): String {
            if (lost) throw EnrollmentIdentityUnavailable(true)
            return b64(Signature.getInstance("SHA256withECDSA").run { initSign(keys.private); update(transcript); sign() })
        }
    }

    /** Implements the frozen HOLOC-105 flat JSON/signature contract, not its issuance adapters. */
    private class Protocol : AutoCloseable {
        var id = "0123456789abcdef0123456789abcdef"
            private set
        var begins = 0
        val secret = "synthetic-enrolled-" + "e".repeat(40)
        val expiry = System.currentTimeMillis() + 600_000
        private val first = b64(ByteArray(32) { 1 })
        private val second = b64(ByteArray(32) { 2 })
        private var publicKey: java.security.PublicKey? = null
        @Volatile var state = "challenged"
        var denyBegin = false
        var denyConfirm = false
        var failStatus = false
        var statusCode: Int? = null
        var disconnectStatus = false
        var delayStatus = false
        var failRedeemBeforeIssuance = false
        var loseRedeem = false
        var loseConfirm = false
        var malformedRedeem = false
        var wireFault: String? = null
        var beforeRedeem: () -> Unit = {}
        var privateDelayMs = 0L
        var issues = 0
        var confirms = 0
        val failures = ConcurrentLinkedQueue<String>()
        val requests = ConcurrentLinkedQueue<RecordedRequest>()
        val server = MockWebServer()
        val origin: String
        init {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    requests.add(request)
                    return try { route(request) } catch (_: Exception) {
                        failures.add("protocol contract violation")
                        MockResponse().setResponseCode(400)
                    }
                }
            }
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            origin = server.url("/").newBuilder().host("127.0.0.1").build().toString()
        }
        fun approve() { check(state == "pending"); state = "approved" } // operator-side fixture, NOT native /approve
        private fun json(body: String) = MockResponse().setHeader("Content-Type", "application/json")
            .setHeader("Cache-Control", "no-store").setBody(body)
        private fun route(request: RecordedRequest): MockResponse {
            val path = request.path!!
            check(request.getHeader("Origin") == null && !path.contains('?'))
            if (!path.startsWith("/api/auto-enrollment/")) {
                check(request.getHeader("Authorization") == "Bearer $secret" ||
                    request.getHeader("Authorization") == "Bearer synthetic-sideload-${"s".repeat(40)}")
                return json("""{"status":"missing"}""").setBodyDelay(privateDelayMs, java.util.concurrent.TimeUnit.MILLISECONDS)
            }
            check(request.method == "POST" && request.getHeader("Authorization") == null)
            check(request.getHeader("Content-Type")?.startsWith("application/json") == true)
            val body = EnrollmentJson.decode(request.body.readUtf8())
            when (path.substringAfterLast('/')) {
                "begin" -> {
                    if (denyBegin) return MockResponse().setResponseCode(403).setBody(secret)
                    check(body.keys == setOf("public_key"))
                    begins++; id = "%032x".format(begins)
                    val der = Base64.getUrlDecoder().decode(body.getValue("public_key"))
                    publicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(der))
                    check((publicKey as java.security.interfaces.ECPublicKey).params.curve.field.fieldSize == 256)
                    check(b64(publicKey!!.encoded) == body["public_key"])
                    state = "challenged"
                    return json("""{"request_id":"$id","challenge":"$first","expires_at":$expiry}""")
                }
                "confirm", "redeem" -> {
                    val confirm = path.endsWith("/confirm")
                    check(body.keys == setOf("request_id", "proof") && body["request_id"] == id)
                    val sig = Base64.getUrlDecoder().decode(body.getValue("proof"))
                    check(sig[0] == 0x30.toByte() && b64(sig) == body["proof"]) // canonical DER ECDSA
                    val purpose = if (confirm) "create" else "redeem"
                    val challenge = if (confirm) first else second
                    val transcript = "holocene-auto-enrollment-v1\n$purpose\n$id\n$challenge".toByteArray(Charsets.US_ASCII)
                    check(Signature.getInstance("SHA256withECDSA").run { initVerify(publicKey); update(transcript); verify(sig) })
                    if (confirm) {
                        confirms++
                        if (denyConfirm) return MockResponse().setResponseCode(403)
                        check(state == "challenged")
                        state = "pending"
                        if (loseConfirm) { loseConfirm = false; return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST) }
                        return json("""{"status":"pending","code":"00123456","challenge":"$second","expires_at":$expiry}""")
                    }
                    check(state == "approved")
                    beforeRedeem()
                    if (failRedeemBeforeIssuance) { failRedeemBeforeIssuance = false; return MockResponse().setResponseCode(503) }
                    issues++; state = "redeemed"
                    if (loseRedeem) return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
                    if (wireFault == "json") return json("""{"status":""")
                    if (wireFault == "utf8") return MockResponse().setBody(okio.Buffer().write(byteArrayOf(0xc3.toByte(), 0x28)))
                    if (wireFault == "truncate") return json("""{"credential":"${"x".repeat(300)}"}""")
                        .setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY)
                    return json("""{"status":"redeemed","install_id":"auto-$id","credential":"${if (malformedRedeem) "short" else secret}"}""")
                }
                "status" -> {
                    check(body.keys == setOf("request_id", "proof") && body["request_id"] == id)
                    val sig = Base64.getUrlDecoder().decode(body.getValue("proof"))
                    check(sig[0] == 0x30.toByte() && b64(sig) == body["proof"])
                    val challenge = if (state == "challenged") first else second
                    val transcript = "holocene-auto-enrollment-v1\nstatus\n$id\n$challenge".toByteArray(Charsets.US_ASCII)
                    check(Signature.getInstance("SHA256withECDSA").run { initVerify(publicKey); update(transcript); verify(sig) })
                    if (disconnectStatus) { disconnectStatus = false; return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST) }
                    if (delayStatus) { delayStatus = false; return json("{}").setHeadersDelay(300, java.util.concurrent.TimeUnit.MILLISECONDS) }
                    statusCode?.let { statusCode = null; return MockResponse().setResponseCode(it) }
                    if (failStatus) { failStatus = false; return MockResponse().setResponseCode(503).setBody(secret) }
                    return json("""{"status":"$state","expires_at":$expiry}""")
                }
                else -> error("Native must not call operator endpoints")
            }
        }
        override fun close() { server.close(); assertTrue(failures.toString(), failures.isEmpty()) }
    }

    @Test fun playAndSideloadCompleteProtocolAndBothExistingClientsSwitchDynamicallyAndSurviveRestart() {
        for (sideload in listOf(false, true)) Protocol().use { protocol ->
            val record = Record(); val cipher = JvmCipher()
            val store = EncryptedCredentialStore(record, cipher)
            val resolver = AutoCredentialResolver(store) { if (sideload) fallback else null }
            val digest = PadDigestClient(protocol.origin, resolver)
            val wingman = SessionFocusClient(protocol.origin, resolver, true)
            val controller = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(protocol.origin), store)
            assertEquals(EnrollmentPhase.IDLE, controller.state().phase)
            assertTrue(protocol.requests.isEmpty()) // constructors and startup do not network or create keys
            assertFalse(cipher.exists())
            assertEquals(sideload, digest.read("/v1/pad-digest") != null)
            assertEquals(sideload, wingman.request("GET", "/api/session-focus/projects", null, null) != null)
            if (!sideload) assertTrue(protocol.requests.isEmpty())
            val pending = controller.start()
            assertEquals(EnrollmentPhase.PENDING, pending.phase); assertEquals("00123456", pending.code)
            val pendingCount = protocol.requests.size
            assertEquals(EnrollmentPhase.PENDING, controller.start().phase)
            assertEquals(pendingCount, protocol.requests.size) // duplicate start preserves the same code/request
            assertSame(EnrolledCredential.Absent, store.read())
            assertEquals(EnrollmentPhase.PENDING, controller.check().phase)
            protocol.approve()
            assertEquals(EnrollmentPhase.COMPLETE, controller.check().phase)
            assertEquals(1, protocol.issues)
            assertNotNull(digest.read("/v1/pad-summary"))
            assertNotNull(wingman.request("GET", "/api/session-focus/projects", null, null))
            assertEquals(listOf("Bearer ${protocol.secret}", "Bearer ${protocol.secret}"),
                protocol.requests.toList().takeLast(2).map { it.getHeader("Authorization") })
            val reopened = EncryptedCredentialStore(record, cipher) // durable bytes/key double; no cached credential
            val fresh = AutoCredentialResolver(reopened) { fallback }
            assertEquals("auto-${protocol.id}", fresh.resolve()!!.deviceId)
            assertNotNull(PadDigestClient(protocol.origin, fresh).read("/v1/pad-digest"))
            assertNotNull(SessionFocusClient(protocol.origin, fresh, true).request("GET", "/api/session-focus/projects", null, null))
            assertFalse(String(record.bytes!!, Charsets.ISO_8859_1).contains(protocol.secret))
            assertFalse(store.read().toString().contains(protocol.secret))
            assertFalse(controller.state().toString().contains(protocol.secret))
            assertFalse(EnrollmentReply(200, mapOf("credential" to protocol.secret)).toString().contains(protocol.secret))
            val count = protocol.requests.size
            controller.check(); controller.start() // completed enrollment is not repeated
            val restarted = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(protocol.origin), reopened)
            assertEquals(EnrollmentPhase.COMPLETE, restarted.state().phase)
            assertEquals(EnrollmentPhase.COMPLETE, restarted.start().phase)
            assertEquals(count, protocol.requests.size)
        }
    }

    @Test fun failedAndRetriedEnrollmentDoesNotDisableSideloadFallbackOrInstallPartialCredentials() {
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher())
            val resolver = AutoCredentialResolver(store) { fallback }
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            p.denyBegin = true
            assertEquals(EnrollmentPhase.DENIED, c.start().phase)
            assertSame(fallback, resolver.resolve())
            p.denyBegin = false; p.denyConfirm = true
            assertEquals(EnrollmentPhase.DENIED, c.start().phase)
            assertEquals(EnrollmentPhase.IDLE, c.resetDamagedIdentity().phase)
            p.denyConfirm = false; p.loseConfirm = true
            assertEquals(EnrollmentPhase.RETRY, c.start().phase)
            assertSame(fallback, resolver.resolve())
            assertEquals(EnrollmentPhase.IDLE, c.resetDamagedIdentity().phase)
            assertEquals(EnrollmentPhase.PENDING, c.start().phase) // new begin, no unsafe confirm replay
            p.failStatus = true
            assertEquals(EnrollmentPhase.RETRY, c.check().phase)
            assertEquals(EnrollmentPhase.PENDING, c.check().phase)
            p.approve(); p.failRedeemBeforeIssuance = true
            assertEquals(EnrollmentPhase.RETRY, c.check().phase)
            assertSame(fallback, resolver.resolve())
            assertEquals(EnrollmentPhase.COMPLETE, c.check().phase)
            assertEquals(1, p.issues)
        }
    }

    @Test fun actualBuildInjectionFeedsBothClientsOnlyInTheExplicitSyntheticSideloadTestBuild() {
        val injected = DeviceCredentials.fromBuild()[DeviceCredential.AUTO_DEVICE_ID]
        // Never send a developer's actual injected credential to a fixture, even on loopback.
        require(injected == null || injected.secret == fallback.secret) { "Unit transport tests require a synthetic build credential" }
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher())
            val resolver = AutoCredentialResolver(store) { DeviceCredentials.fromBuild()[DeviceCredential.AUTO_DEVICE_ID] }
            val digest = PadDigestClient(p.origin, resolver)
            val wingman = SessionFocusClient(p.origin, resolver, true)
            assertEquals(injected != null, digest.read("/v1/pad-digest") != null)
            assertEquals(injected != null, wingman.request("GET", "/api/session-focus/projects", null, null) != null)
            if (injected == null) assertTrue(p.requests.isEmpty())
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            assertEquals(EnrollmentPhase.PENDING, c.start().phase)
            p.approve()
            assertEquals(EnrollmentPhase.COMPLETE, c.check().phase)
            assertNotNull(digest.read("/v1/pad-digest"))
            assertNotNull(wingman.request("GET", "/api/session-focus/projects", null, null))
            assertTrue(p.requests.toList().takeLast(2).all { it.getHeader("Authorization") == "Bearer ${p.secret}" })
        }
    }

    @Test fun ambiguousRedemptionReadsStatusButNeverMintsTwice() {
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher())
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            c.start(); p.approve(); p.loseRedeem = true
            assertEquals(EnrollmentPhase.RETRY, c.check().phase)
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, c.check().phase)
            c.check()
            assertEquals(1, p.issues)
            assertSame(EnrolledCredential.Absent, store.read())
        }
    }

    @Test fun expiredDeniedAndServerTerminalStatesNeverPersist() {
        for ((state, expected) in listOf("denied" to EnrollmentPhase.DENIED, "expired" to EnrollmentPhase.EXPIRED,
            "issuing" to EnrollmentPhase.RECOVERY_REQUIRED, "failed" to EnrollmentPhase.RECOVERY_REQUIRED,
            "recovered" to EnrollmentPhase.RESET_REQUIRED, "unknown" to EnrollmentPhase.INVALID_RESPONSE)) Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher())
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            c.start(); p.state = state
            assertEquals(expected, c.check().phase)
            assertSame(EnrolledCredential.Absent, store.read())
        }
        Protocol().use { p ->
            var now = System.currentTimeMillis()
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin),
                EncryptedCredentialStore(Record(), JvmCipher())) { now }
            c.start(); now = p.expiry
            val count = p.requests.size
            p.state = "expired"
            assertEquals(EnrollmentPhase.EXPIRED, c.check().phase)
            assertEquals(count + 1, p.requests.size)
        }
    }

    @Test fun corruptLostInvalidatedAndUnreadableStorageFailClosedForAllConsumersNotFallback() {
        for (failure in listOf("corrupt", "lost", "invalidated", "unreadable", "record-lost")) Protocol().use { p ->
            val record = Record(); val cipher = JvmCipher(); val store = EncryptedCredentialStore(record, cipher)
            assertTrue(store.install(DeviceCredential.orNull("auto-${p.id}", p.secret)!!))
            when (failure) {
                "corrupt" -> record.bytes = byteArrayOf(1, 2, 3)
                "lost" -> cipher.key = null
                "invalidated" -> cipher.invalidated = true
                "unreadable" -> record.failRead = true
                "record-lost" -> record.bytes = null
            }
            val reopened = EncryptedCredentialStore(record, cipher)
            var fallbackReads = 0
            val resolver = AutoCredentialResolver(reopened) { fallbackReads++; fallback }
            assertSame(EnrolledCredential.Unusable, reopened.read())
            assertNull(resolver.resolve())
            assertNull(PadDigestClient(p.origin, resolver).read("/v1/pad-digest"))
            assertNull(SessionFocusClient(p.origin, resolver, true).request("GET", "/api/session-focus/projects", null, null))
            assertEquals(EnrollmentPhase.STORAGE_UNUSABLE,
                AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), reopened).start().phase)
            assertEquals(0, fallbackReads)
            assertTrue(p.requests.isEmpty())
        }
    }

    @Test fun issuedCredentialWriteFailureRetainsHandleAndCannotResetUntilAuthoritativeRecovery() {
        Protocol().use { p ->
            val record = Record(); val cipher = JvmCipher()
            val store = EncryptedCredentialStore(record, cipher)
            val resolver = AutoCredentialResolver(store) { fallback }
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            c.start(); p.approve()
            record.failWrite = true
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, c.check().phase)
            assertSame(EnrolledCredential.Unusable, store.read())
            assertNull(resolver.resolve())
            assertEquals(p.id, c.recoveryHandles()!!.last().requestId)
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, c.start().phase)
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, c.resetDamagedIdentity().phase)
            record.failWrite = false
            p.state = "recovered" // operator-side fixture only, native never calls /recover
            assertEquals(EnrollmentPhase.RESET_REQUIRED, c.check().phase)
            assertEquals(EnrollmentPhase.IDLE, c.resetDamagedIdentity().phase)
            assertSame(fallback, resolver.resolve())
            assertEquals(EnrollmentPhase.PENDING, c.start().phase)
            p.approve(); assertEquals(EnrollmentPhase.COMPLETE, c.check().phase)
        }
    }

    @Test fun malformedRedemptionAndLostProofKeyNeverCommitCredentials() {
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher())
            val identity = Identity()
            val c = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), store)
            c.start(); p.approve(); identity.lost = true
            assertEquals(EnrollmentPhase.IDENTITY_UNUSABLE, c.check().phase)
            assertEquals(0, p.issues); assertSame(EnrolledCredential.Absent, store.read())
            identity.lost = false; p.malformedRedeem = true
            assertEquals(EnrollmentPhase.RETRY, c.check().phase)
            identity.lost = true
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, c.check().phase)
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, c.resetDamagedIdentity().phase)
            identity.lost = false
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, c.check().phase)
            assertSame(EnrolledCredential.Absent, store.read())
        }
    }

    @Test fun transportRejectsRedirectsOversizeSlowBodyAndOperatorRoutes() {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            val t = AutoEnrollmentTransport.loopback(server.url("/").newBuilder().host("127.0.0.1").build().toString(), 200)
            server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", "/operator-login"))
            assertEquals(307, t.post("status", mapOf("request_id" to "a".repeat(32), "proof" to "synthetic")).status)
            assertEquals(1, server.requestCount)
            for (action in listOf("approve", "recover", "../approve", "status?query=1", "//other.invalid")) {
                try { t.post(action, emptyMap()); fail("Rejected action expected") } catch (_: IllegalArgumentException) {}
            }
            server.enqueue(MockResponse().setBody("x".repeat(5000)))
            try { t.post("status", mapOf("request_id" to "a".repeat(32), "proof" to "synthetic")); fail() } catch (_: EnrollmentNetworkFailure) {}
            server.enqueue(MockResponse().setBody("{}").setBodyDelay(1, java.util.concurrent.TimeUnit.SECONDS))
            try { t.post("status", mapOf("request_id" to "a".repeat(32), "proof" to "synthetic")); fail() } catch (_: EnrollmentNetworkFailure) {}
            assertEquals(3, server.requestCount)
        }
    }

    @Test fun transcriptAndCodecAreStrictCanonicalAndDoNotAcceptTrailingOrDuplicateInput() {
        val challenge = b64(ByteArray(32))
        assertEquals("holocene-auto-enrollment-v1\ncreate\n${"a".repeat(32)}\n$challenge",
            String(EnrollmentProof.transcript("create", "a".repeat(32), challenge), Charsets.US_ASCII))
        for (bad in listOf(challenge + "=", "z".repeat(43), "a\n".repeat(22))) {
            try { EnrollmentProof.transcript("redeem", "a".repeat(32), bad); fail() } catch (_: IllegalArgumentException) {}
        }
        for (json in listOf("""{"status":"pending","status":"approved"}""", """{"x":true}""", """{"x":{} }""",
            """{"x":"bad\escape"}""", """{"x":1,}""", """{"x":01}""", """{"x":1}trailing""",
            """{"credential":123456789012345678901234567890123456}""", """{"expires_at":"123"}""")) {
            try { EnrollmentJson.decode(json); fail("Invalid flat JSON expected") } catch (_: IllegalArgumentException) {}
        }
        assertEquals("a\"b\\c", EnrollmentJson.decode(""" { "credential" : "a\"b\\c", "expires_at":123 } """)["credential"])
        assertEquals(emptyMap<String, String>(), EnrollmentJson.decode(" { } "))
        assertEquals("x".repeat(3500), EnrollmentJson.decode("""{"x":"${"x".repeat(3500)}"}""")["x"])
        assertNull(DeviceCredential.orNull("auto-test", "x".repeat(31) + "\nsecret"))
        assertNull(DeviceCredential.orNull("auto-test", "op://" + "x".repeat(40)))
    }

    @Test fun explicitResetRepairsDamagedEnrolledMaterialWithoutRestoringFallbackOrDroppingOldHandle() {
        for (failure in listOf("corrupt", "lost", "invalidated", "record-lost")) Protocol().use { p ->
            val record = Record(); val journal = Record(); val cipher = JvmCipher()
            val store = EncryptedCredentialStore(record, cipher, journal)
            val oldId = p.id
            assertTrue(store.install(DeviceCredential.orNull("auto-$oldId", p.secret)!!))
            when (failure) {
                "corrupt" -> record.bytes = byteArrayOf(1, 2)
                "lost" -> cipher.key = null
                "invalidated" -> cipher.invalidated = true
                "record-lost" -> record.bytes = null
            }
            val identity = Identity()
            val c = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), store)
            assertEquals(EnrollmentPhase.STORAGE_UNUSABLE, c.start().phase)
            assertEquals(EnrollmentPhase.IDLE, c.resetDamagedIdentity().phase)
            assertNull(AutoCredentialResolver(store) { fallback }.resolve()) // deliberate re-enrollment, NOT legacy identity
            assertEquals(oldId, c.recoveryHandles()!!.first().requestId)
            assertEquals(EnrollmentPhase.PENDING, c.start().phase)
            p.approve()
            assertEquals(EnrollmentPhase.COMPLETE, c.check().phase)
            assertEquals("auto-${p.id}", AutoCredentialResolver(store) { fallback }.resolve()!!.deviceId)
            assertTrue(c.recoveryHandles()!!.any { it.requestId == oldId })
        }
    }

    @Test fun resetMarkerSurvivesFailedDeleteAndRestartAndKnownValidCredentialIsNeverReset() {
        Protocol().use { p ->
            val record = Record(); val journal = Record(); val cipher = JvmCipher(); val identity = Identity()
            val store = EncryptedCredentialStore(record, cipher, journal)
            val c = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), store)
            assertTrue(store.install(DeviceCredential.orNull("auto-${p.id}", p.secret)!!))
            val key = identity.keys
            assertEquals(EnrollmentPhase.COMPLETE, c.resetDamagedIdentity().phase)
            assertSame(key, identity.keys)
            assertNotNull(AutoCredentialResolver(store) { fallback }.resolve())
            cipher.invalidated = true; record.failDelete = true
            assertEquals(EnrollmentPhase.RESET_REQUIRED, c.resetDamagedIdentity().phase)
            assertEquals(CustodyStage.RESETTING, store.custody()!!.stage)
            val reopened = EncryptedCredentialStore(record, cipher, journal)
            val again = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), reopened)
            assertNull(AutoCredentialResolver(reopened) { fallback }.resolve())
            assertEquals(EnrollmentPhase.RESET_REQUIRED, again.start().phase)
            record.failDelete = false
            assertEquals(EnrollmentPhase.IDLE, again.resetDamagedIdentity().phase)
            assertNull(AutoCredentialResolver(reopened) { fallback }.resolve())
            assertTrue(again.recoveryHandles()!!.isNotEmpty())
        }
    }

    @Test fun invalidProofAliasAndPreIssuanceOrphanHaveDeliberateRetryAndPreservePristineFallback() {
        Protocol().use { p ->
            val record = Record(); val journal = Record(); val cipher = JvmCipher()
            val store = EncryptedCredentialStore(record, cipher, journal)
            val identity = Identity().apply { lost = true }
            val c = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), store)
            assertEquals(EnrollmentPhase.IDENTITY_UNUSABLE, c.start().phase)
            assertEquals(0, p.begins)
            assertSame(fallback, AutoCredentialResolver(store) { fallback }.resolve())
            identity.failReset = true
            assertEquals(EnrollmentPhase.RESET_REQUIRED, c.resetDamagedIdentity().phase)
            assertNull(AutoCredentialResolver(EncryptedCredentialStore(record, cipher, journal)) { fallback }.resolve())
            identity.failReset = false
            assertEquals(EnrollmentPhase.IDLE, c.resetDamagedIdentity().phase)
            assertSame(fallback, AutoCredentialResolver(store) { fallback }.resolve())
            record.failWrite = true
            assertEquals(EnrollmentPhase.INVALID_RESPONSE, c.start().phase) // AES made; payload commit failed before confirm
            assertTrue(cipher.exists())
            assertEquals(CustodyStage.CHALLENGED, store.custody()!!.stage)
            record.failWrite = false
            assertEquals(EnrollmentPhase.IDLE, c.resetDamagedIdentity().phase)
            assertFalse(cipher.exists())
            assertSame(fallback, AutoCredentialResolver(store) { fallback }.resolve())
            assertEquals(EnrollmentPhase.PENDING, c.start().phase)
        }
    }

    @Test fun allMalformedRedeemBoundariesPersistUncertaintyAcrossRestartAndDeviceExpiry() {
        for (fault in listOf("json", "utf8", "truncate", "credential")) Protocol().use { p ->
            val record = Record(); val journal = Record(); val cipher = JvmCipher(); val identity = Identity()
            val store = EncryptedCredentialStore(record, cipher, journal)
            val c = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), store)
            c.start(); p.approve()
            p.beforeRedeem = {
                assertEquals(CustodyStage.UNCERTAIN, EncryptedCredentialStore(record, cipher, journal).custody()!!.stage)
            }
            if (fault == "credential") p.malformedRedeem = true else p.wireFault = fault
            assertEquals(EnrollmentPhase.RETRY, c.check().phase)
            val oldId = p.id
            val count = p.requests.size
            val restarted = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin),
                EncryptedCredentialStore(record, cipher, journal)) { p.expiry + 86_400_000 }
            assertEquals(count, p.requests.size)
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, restarted.start().phase)
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, restarted.resetDamagedIdentity().phase)
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, restarted.check().phase)
            assertEquals(oldId, restarted.recoveryHandles()!!.last().requestId)
            p.state = "expired" // overloaded server expiry cannot prove that an issuing effect disappeared
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, restarted.check().phase)
            assertEquals(1, p.begins); assertEquals(1, p.issues)
        }
    }

    @Test fun restartBeforeDispatchReconcilesSameIdAndPendingSecretsAreEncrypted() {
        Protocol().use { p ->
            val record = Record(); val journal = Record(); val cipher = JvmCipher(); val identity = Identity()
            val store = EncryptedCredentialStore(record, cipher, journal)
            val c = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), store)
            c.start()
            val pending = store.pending()
            assertFalse(String(record.bytes!!, Charsets.ISO_8859_1).contains(pending.code))
            assertFalse(String(journal.bytes!!, Charsets.ISO_8859_1).contains(pending.code))
            assertFalse(String(journal.bytes!!, Charsets.ISO_8859_1).contains(pending.challenge))
            store.uncertain(p.id) // simulate process death after durable intent, BEFORE any HTTP effect
            val again = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin),
                EncryptedCredentialStore(record, cipher, journal))
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, again.start().phase)
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, again.check().phase) // pending is not a reason to forget
            p.approve()
            assertEquals(EnrollmentPhase.COMPLETE, again.check().phase)
            assertEquals(1, p.begins); assertEquals(1, p.issues)
        }
    }

    @Test fun missingOrCorruptCustodyJournalNeverLooksFreshOrAllowsResetToEraseUnknownIssuance() {
        for (missing in listOf(false, true)) Protocol().use { p ->
            val record = Record(); val journal = Record(); val cipher = JvmCipher()
            val store = EncryptedCredentialStore(record, cipher, journal)
            AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store).start()
            store.uncertain(p.id)
            journal.bytes = if (missing) null else byteArrayOf(1, 2)
            val reopened = EncryptedCredentialStore(record, cipher, journal)
            val again = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), reopened)
            assertNull(AutoCredentialResolver(reopened) { fallback }.resolve())
            assertEquals(EnrollmentPhase.STORAGE_UNUSABLE, again.start().phase)
            assertEquals(EnrollmentPhase.STORAGE_UNUSABLE, again.resetDamagedIdentity().phase)
            assertNull(again.recoveryHandles())
            assertEquals(1, p.begins); assertEquals(0, p.issues)
        }
    }

    @Test fun journalLossAfterCompletedResetCannotReenableSideloadAndInterruptedInitializationIsExplicitlyRepairable() {
        Protocol().use { p ->
            val record = Record(); val journal = Record(); val cipher = JvmCipher(); val identity = Identity()
            var store = EncryptedCredentialStore(record, cipher, journal)
            assertTrue(store.install(DeviceCredential.orNull("auto-${p.id}", p.secret)!!))
            cipher.invalidated = true
            assertEquals(EnrollmentPhase.IDLE,
                AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), store).resetDamagedIdentity().phase)
            assertFalse(cipher.exists()); assertNull(record.bytes)
            journal.bytes = null
            store = EncryptedCredentialStore(record, cipher, journal)
            assertNull(AutoCredentialResolver(store) { fallback }.resolve())
            val c = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), store)
            assertEquals(EnrollmentPhase.STORAGE_UNUSABLE, c.start().phase)
            assertEquals(EnrollmentPhase.STORAGE_UNUSABLE, c.resetDamagedIdentity().phase)
        }
        Protocol().use { p ->
            val record = Record(); val journal = Record().apply { failWrite = true }; val cipher = JvmCipher()
            val store = EncryptedCredentialStore(record, cipher, journal)
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            c.start()
            assertFalse(cipher.exists()); assertEquals(0, p.confirms)
            assertNull(AutoCredentialResolver(store) { fallback }.resolve())
            journal.failWrite = false
            assertEquals(EnrollmentPhase.IDLE, c.resetDamagedIdentity().phase)
            assertSame(fallback, AutoCredentialResolver(store) { fallback }.resolve())
        }
    }

    @Test fun transientProofProviderFailureDoesNotRotateIdentityOrDamageFallback() {
        Protocol().use { p ->
            val identity = Identity().apply { transientFailure = true }
            val keys = identity.keys
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val c = AutoEnrollmentController(identity, AutoEnrollmentTransport.loopback(p.origin), store)
            assertEquals(EnrollmentPhase.RETRY, c.start().phase)
            assertSame(keys, identity.keys); assertEquals(0, p.begins)
            assertSame(fallback, AutoCredentialResolver(store) { fallback }.resolve())
            identity.transientFailure = false
            assertEquals(EnrollmentPhase.PENDING, c.start().phase)
            assertSame(keys, identity.keys)
        }
    }

    @Test fun processDeathAfterRedeemResponseBeforeLocalCommitStillPreservesDurableRecoveryIdentity() {
        Protocol().use { p ->
            val record = Record(); val journal = Record(); val cipher = JvmCipher(); val identity = Identity()
            val http = AutoEnrollmentTransport.loopback(p.origin)
            class SyntheticProcessDeath : Error()
            val dying = EnrollmentTransport { action, fields ->
                val reply = http.post(action, fields)
                if (action == "redeem") throw SyntheticProcessDeath()
                reply
            }
            val store = EncryptedCredentialStore(record, cipher, journal)
            val c = AutoEnrollmentController(identity, dying, store)
            c.start(); p.approve()
            try { c.check(); fail("Synthetic process death expected") } catch (_: SyntheticProcessDeath) { }
            val again = AutoEnrollmentController(identity, http, EncryptedCredentialStore(record, cipher, journal))
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, again.start().phase)
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, again.check().phase)
            assertEquals(p.id, again.recoveryHandles()!!.last().requestId)
            assertEquals(1, p.begins); assertEquals(1, p.issues)
        }
    }

    @Test fun boundedClockSkewUsesServerStatusInsteadOfDeviceExpiryAndNeverReissuesExpiredRequests() {
        for (skew in listOf(-20_000L, 20_000L, -240_000L, 240_000L)) Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store) {
                System.currentTimeMillis() + skew
            }
            assertEquals(EnrollmentPhase.PENDING, c.start().phase)
            p.approve(); assertEquals(EnrollmentPhase.COMPLETE, c.check().phase)
        }
        Protocol().use { p ->
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin),
                EncryptedCredentialStore(Record(), JvmCipher(), Record())) { System.currentTimeMillis() - 1_800_000 }
            assertEquals(EnrollmentPhase.INVALID_RESPONSE, c.start().phase)
            assertEquals(0, p.confirms); assertEquals(0, p.issues)
        }
    }

    @Test fun bothComposedClientsAdmitAfterControllerCommitInsideHostCallbackNotWithSelectedFallback() {
        for (focus in listOf(false, true)) Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val resolver = AutoCredentialResolver(store) { fallback }
            val digest = PadDigestClient(p.origin, resolver); val wingman = SessionFocusClient(p.origin, resolver, true)
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            c.start(); p.approve()
            val first = java.util.concurrent.atomic.AtomicBoolean(true)
            val current = {
                if (first.getAndSet(false)) assertEquals(EnrollmentPhase.COMPLETE, c.check().phase)
                true
            }
            if (focus) assertNotNull(wingman.request("GET", "/api/session-focus/projects", null, null, current))
            else assertNotNull(digest.read("/v1/pad-digest", current))
            assertEquals("Bearer ${p.secret}", p.requests.last().getHeader("Authorization"))
        }
    }

    @Test fun inflightLegacyLeaseIsCancelledAndResponseDiscardedOnEnrolledTransitionWithoutDeadlock() {
        for (focus in listOf(false, true)) Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val resolver = AutoCredentialResolver(store) { fallback }
            p.privateDelayMs = 1500
            val result = java.util.concurrent.atomic.AtomicReference<Any?>("not-finished")
            val thread = Thread {
                result.set(if (focus) SessionFocusClient(p.origin, resolver, true).request("GET", "/api/session-focus/projects", null, null)
                    else PadDigestClient(p.origin, resolver).read("/v1/pad-digest"))
            }.apply { isDaemon = true; start() }
            val admitted = p.server.takeRequest(2, java.util.concurrent.TimeUnit.SECONDS)!!
            assertEquals("Bearer ${fallback.secret}", admitted.getHeader("Authorization"))
            assertTrue(store.install(DeviceCredential.orNull("auto-${p.id}", p.secret)!!))
            thread.join(2500)
            assertFalse(thread.isAlive); assertNull(result.get())
        }
    }

    @Test(timeout = 8000) fun focusTransitionAfterSelectionCancelsLeaseInsteadOfSendingOrRetargetingIt() {
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val resolver = AutoCredentialResolver(store) { fallback }
            val focus = SessionFocusClient(p.origin, resolver, true)
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            c.start(); p.approve()
            var callbacks = 0
            val answer = focus.request("GET", "/api/session-focus/projects", null, null) {
                callbacks++
                // First is before selection. Second deliberately transitions AFTER the lease was selected.
                if (callbacks == 2) assertEquals(EnrollmentPhase.COMPLETE, c.check().phase)
                true
            }
            assertNull(answer)
            assertFalse(p.requests.any { it.path == "/api/session-focus/projects" })
            assertNotNull(focus.request("GET", "/api/session-focus/projects", null, null))
            assertEquals("Bearer ${p.secret}", p.requests.last().getHeader("Authorization"))
        }
    }

    @Test fun bothClientsDenyIfExplicitRecoveryChangesSelectionToUnusableAtAdmission() {
        for (focus in listOf(false, true)) Protocol().use { p ->
            val cipher = JvmCipher()
            val store = EncryptedCredentialStore(Record(), cipher, Record())
            assertTrue(store.install(DeviceCredential.orNull("auto-${p.id}", p.secret)!!))
            val resolver = AutoCredentialResolver(store) { fallback }
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            val current = {
                cipher.invalidated = true
                assertEquals(EnrollmentPhase.IDLE, c.resetDamagedIdentity().phase)
                true
            }
            if (focus) assertNull(SessionFocusClient(p.origin, resolver, true).request("GET", "/api/session-focus/projects", null, null, current))
            else assertNull(PadDigestClient(p.origin, resolver).read("/v1/pad-digest", current))
            assertTrue(p.requests.isEmpty())
        }
    }

    @Test(timeout = 8000) fun lateRedeemReplyCannotOverwriteAnotherControllersExplicitRecoveredResetAndNewRequest() {
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val identity = Identity(); val http = AutoEnrollmentTransport.loopback(p.origin)
            val next = AutoEnrollmentController(identity, http, store)
            val delayed = EnrollmentTransport { action, fields ->
                val reply = http.post(action, fields)
                if (action == "redeem") {
                    p.state = "recovered" // synthetic operator action, not native recovery authorization
                    assertEquals(EnrollmentPhase.RESET_REQUIRED, next.check().phase)
                    assertEquals(EnrollmentPhase.IDLE, next.resetDamagedIdentity().phase)
                    assertEquals(EnrollmentPhase.PENDING, next.start().phase)
                }
                reply
            }
            val old = AutoEnrollmentController(identity, delayed, store)
            old.start(); val oldId = p.id; p.approve()
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, old.check().phase)
            assertNotEquals(oldId, store.custody()!!.requestId)
            assertEquals(CustodyStage.PENDING, store.custody()!!.stage)
            assertSame(fallback, AutoCredentialResolver(store) { fallback }.resolve()) // no poisoning of newer custody
            p.approve(); assertEquals(EnrollmentPhase.COMPLETE, next.check().phase)
            assertEquals("auto-${p.id}", AutoCredentialResolver(store) { fallback }.resolve()!!.deviceId)
        }
    }

    @Test fun presentationCoordinatorAndRealClientsFollowEnrollmentAndServiceFailures() {
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val resolver = AutoCredentialResolver(store) { null }
            val controller = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            val flow = EnrollmentCoordinator(resolver, store, controller)
            val digest = PadDigestClient(p.origin, resolver)
            val focus = SessionFocusClient(p.origin, resolver, true)
            assertEquals(EnrollmentAction.START, flow.snapshot().action)
            assertTrue(flow.snapshot().message.contains(EnrollmentPresentation.NEEDED))
            assertNull(digest.read("/v1/pad-digest")); assertNull(focus.request("GET", "/api/session-focus/projects", null, null))
            assertTrue(p.requests.isEmpty())
            val controls = DriveControls().also { it.active = true; it.navigating = true }
            assertEquals(DriveAction.MENU, controls.onCommand(Keys.F2, 1000).action)
            val navigator = SpokenActions()
            navigator.enter(DrivingDiagnostics.mainMenu)
            val wingman = DrivingDiagnostics.mainMenu.indexOfFirst { it.id == "tab:${PadTab.WINGMAN.name}" }
            repeat(wingman) {
                assertEquals(DriveAction.SELECT_NEXT, controls.onCommand(Keys.MEDIA_NEXT, 1100L + it * 100).action)
                navigator.move(1)
            }
            assertEquals(DriveAction.TOGGLE_RECORD, controls.onCommand(Keys.ENTER, 2000).action)
            assertEquals(SpokenRoute.TAB, SpokenRouting.route(navigator.selected!!.id))
            assertTrue(PadTabs.allowed(PadTab.WINGMAN, PadMode.DRIVING))
            assertEquals("Start enrollment", navigator.enter(listOf(EnrollmentPresentation.spokenItem(flow.snapshot().action))))
            assertEquals(DriveAction.TOGGLE_RECORD, controls.onCommand(Keys.ENTER, 3000).action)
            assertEquals(SpokenRoute.ENROLLMENT_START, SpokenRouting.route(navigator.selected!!.id))
            flow.perform(flow.snapshot().action)
            assertEquals(EnrollmentAction.CHECK, flow.snapshot().action)
            assertEquals("Check enrollment", navigator.enter(listOf(EnrollmentPresentation.spokenItem(flow.snapshot().action))))
            assertEquals(SpokenRoute.ENROLLMENT_CHECK, SpokenRouting.route(navigator.selected!!.id))
            assertTrue(flow.snapshot().message.contains("0 0 1 2 3 4 5 6"))
            p.failStatus = true; flow.perform(EnrollmentAction.CHECK)
            assertEquals(EnrollmentAction.CHECK, flow.snapshot().action)
            p.approve(); flow.perform(EnrollmentAction.CHECK)
            assertEquals(NativeAccessState.AVAILABLE, flow.snapshot().access)
            assertNotNull(digest.read("/v1/pad-digest")); assertNotNull(focus.request("GET", "/api/session-focus/projects", null, null))
            p.server.shutdown()
            assertNull(digest.read("/v1/pad-digest")); assertNull(focus.request("GET", "/api/session-focus/projects", null, null))
            assertEquals(NativeAccessState.AVAILABLE, flow.snapshot().access)
        }
    }

    @Test fun issuedCredentialCompletesActivityWheelCoordinatorWithoutClaimingNewMenu() {
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val flow = EnrollmentCoordinator(AutoCredentialResolver(store) { null }, store,
                AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store))
            val menu = SpokenActions()
            var heard: (() -> Unit)? = null
            val wheel = EnrollmentWheelCoordinator(menu, { _, done -> heard = done }, {})
            flow.perform(EnrollmentAction.START)
            wheel.guidance(flow.snapshot()) { true }; heard!!.invoke()
            assertEquals("enrollment-check", menu.selected?.id)
            p.approve(); flow.perform(EnrollmentAction.CHECK)
            wheel.complete(flow.snapshot(), true) { true }
            assertEquals(NativeAccessState.AVAILABLE, flow.snapshot().access)
            assertFalse(menu.open)
            val controls = DriveControls().also { it.active = true; it.navigating = false }
            assertEquals(DriveAction.TOGGLE_RECORD, controls.onCommand(Keys.ENTER, 9000).action)
        }
    }

    @Test fun checkOutcomesReachProductionGuidance() {
        for (fault in listOf("429", "503", "disconnect", "timeout", "denied", "expired")) Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val flow = EnrollmentCoordinator(AutoCredentialResolver(store) { null }, store,
                AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin, if (fault == "timeout") 100 else 5000), store))
            flow.perform(EnrollmentAction.START)
            when (fault) {
                "429", "503" -> p.statusCode = fault.toInt()
                "disconnect" -> p.disconnectStatus = true
                "timeout" -> p.delayStatus = true
                else -> p.state = fault
            }
            flow.perform(EnrollmentAction.CHECK)
            val state = flow.snapshot()
            var spoken = ""
            val menu = SpokenActions()
            val wheel = EnrollmentWheelCoordinator(menu, { text, _ -> spoken = text }, {})
            wheel.guidance(state) { true }
            assertTrue(spoken.contains(state.message))
            when (fault) {
                "denied", "expired" -> {
                    assertTrue(spoken.contains(fault)); assertEquals(EnrollmentAction.RESET, state.action)
                }
                else -> {
                    assertTrue(spoken.contains("status check failed")); assertTrue(spoken.contains("Retry"))
                    assertTrue(spoken.contains("0 0 1 2 3 4 5 6")); assertEquals(EnrollmentAction.CHECK, state.action)
                }
            }
        }
    }

    @Test fun coordinatorPerformsOnlyCurrentAction() {
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val flow = EnrollmentCoordinator(AutoCredentialResolver(store) { null }, store,
                AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store))
            flow.perform(EnrollmentAction.RESET)
            assertEquals(0, p.begins)
            flow.perform(EnrollmentAction.START)
            val count = p.requests.size
            flow.perform(EnrollmentAction.START)
            assertEquals(count, p.requests.size)
            assertEquals(CustodyStage.PENDING, store.custody()!!.stage)
        }
    }

    @Test fun coordinatorRecoveryNeverResetsUncertainIssuance() {
        Protocol().use { p ->
            val store = EncryptedCredentialStore(Record(), JvmCipher(), Record())
            val controller = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            val flow = EnrollmentCoordinator(AutoCredentialResolver(store) { null }, store, controller)
            flow.perform(EnrollmentAction.START); p.approve(); p.loseRedeem = true
            flow.perform(EnrollmentAction.CHECK)
            assertEquals(CustodyStage.UNCERTAIN, store.custody()!!.stage)
            assertEquals(EnrollmentAction.CHECK, flow.snapshot().action)
            flow.perform(EnrollmentAction.CHECK)
            assertEquals(EnrollmentAction.CHECK, flow.snapshot().action)
            assertEquals(1, p.issues)
        }
    }

    companion object {
        private fun b64(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}
