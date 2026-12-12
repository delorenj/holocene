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
        override fun read(): ByteArray? { check(!failRead); return bytes?.clone() }
        override fun write(bytes: ByteArray) { check(!failWrite); this.bytes = bytes.clone() }
        override fun delete() { bytes = null }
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
        override fun delete() { key = null }
    }
    private class Identity : EnrollmentIdentity {
        val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        var lost = false
        override fun publicKey(): String { check(!lost); return b64(keys.public.encoded) }
        override fun sign(transcript: ByteArray): String {
            check(!lost)
            return b64(Signature.getInstance("SHA256withECDSA").run { initSign(keys.private); update(transcript); sign() })
        }
    }

    /** Implements the frozen HOLOC-105 flat JSON/signature contract, not its issuance adapters. */
    private class Protocol : AutoCloseable {
        val id = "0123456789abcdef0123456789abcdef"
        val secret = "synthetic-enrolled-" + "e".repeat(40)
        val expiry = System.currentTimeMillis() + 590_000
        private val first = b64(ByteArray(32) { 1 })
        private val second = b64(ByteArray(32) { 2 })
        private var publicKey: java.security.PublicKey? = null
        @Volatile var state = "challenged"
        var denyBegin = false
        var denyConfirm = false
        var failStatus = false
        var failRedeemBeforeIssuance = false
        var loseRedeem = false
        var loseConfirm = false
        var malformedRedeem = false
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
                return json("""{"status":"missing"}""")
            }
            check(request.method == "POST" && request.getHeader("Authorization") == null)
            check(request.getHeader("Content-Type")?.startsWith("application/json") == true)
            val body = EnrollmentJson.decode(request.body.readUtf8())
            when (path.substringAfterLast('/')) {
                "begin" -> {
                    if (denyBegin) return MockResponse().setResponseCode(403).setBody(secret)
                    check(body.keys == setOf("public_key"))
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
                    if (failRedeemBeforeIssuance) { failRedeemBeforeIssuance = false; return MockResponse().setResponseCode(503) }
                    issues++; state = "redeemed"
                    if (loseRedeem) return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
                    return json("""{"status":"redeemed","install_id":"auto-$id","credential":"${if (malformedRedeem) "short" else secret}"}""")
                }
                "status" -> {
                    check(body.keys == setOf("request_id") && body["request_id"] == id)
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
            assertEquals(EnrollmentPhase.IDLE, restarted.state().phase)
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
            p.denyConfirm = false; p.loseConfirm = true
            assertEquals(EnrollmentPhase.RETRY, c.start().phase)
            assertSame(fallback, resolver.resolve())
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
            "recovered" to EnrollmentPhase.RECOVERY_REQUIRED, "unknown" to EnrollmentPhase.INVALID_RESPONSE)) Protocol().use { p ->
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
            assertEquals(EnrollmentPhase.EXPIRED, c.check().phase)
            assertEquals(count, p.requests.size)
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

    @Test fun writeFailureRollsBackPristineStoreAndLeavesFallbackAndExplicitRetryIntact() {
        Protocol().use { p ->
            val record = Record().apply { failWrite = true }; val cipher = JvmCipher()
            val store = EncryptedCredentialStore(record, cipher)
            val resolver = AutoCredentialResolver(store) { fallback }
            val c = AutoEnrollmentController(Identity(), AutoEnrollmentTransport.loopback(p.origin), store)
            c.start(); p.approve()
            assertEquals(EnrollmentPhase.RECOVERY_REQUIRED, c.check().phase)
            assertSame(EnrolledCredential.Absent, store.read()); assertFalse(cipher.exists())
            assertSame(fallback, resolver.resolve())
            record.failWrite = false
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
            assertEquals(EnrollmentPhase.INVALID_RESPONSE, c.check().phase)
            assertEquals(0, p.issues); assertSame(EnrolledCredential.Absent, store.read())
            identity.lost = false; c.start(); p.approve(); p.malformedRedeem = true
            assertEquals(EnrollmentPhase.INVALID_RESPONSE, c.check().phase)
            assertSame(EnrolledCredential.Absent, store.read())
        }
    }

    @Test fun transportRejectsRedirectsOversizeSlowBodyAndOperatorRoutes() {
        MockWebServer().use { server ->
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            val t = AutoEnrollmentTransport.loopback(server.url("/").newBuilder().host("127.0.0.1").build().toString(), 200)
            server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", "/operator-login"))
            assertEquals(307, t.post("status", mapOf("request_id" to "a".repeat(32))).status)
            assertEquals(1, server.requestCount)
            for (action in listOf("approve", "recover", "../approve", "status?query=1", "//other.invalid")) {
                try { t.post(action, emptyMap()); fail("Rejected action expected") } catch (_: IllegalArgumentException) {}
            }
            server.enqueue(MockResponse().setBody("x".repeat(5000)))
            try { t.post("status", mapOf("request_id" to "a".repeat(32))); fail() } catch (_: EnrollmentNetworkFailure) {}
            server.enqueue(MockResponse().setBody("{}").setBodyDelay(1, java.util.concurrent.TimeUnit.SECONDS))
            try { t.post("status", mapOf("request_id" to "a".repeat(32))); fail() } catch (_: EnrollmentNetworkFailure) {}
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

    companion object {
        private fun b64(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}
