package sh.delo.holocene.auto

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.TimeUnit

class NativeWithdrawalTransportTest {
    private val token = "x".repeat(40)
    private val creds = CredentialResolver { DeviceCredential.orNull("holocene-auto", token) }
    private val receipt = NativeWithdrawalReceipt("car", "device", "r1", "replies", "replies/a.ogg", "g1")

    @Test fun authenticatedReadAndExactEcho() {
        MockWebServer().use { server ->
            server.start()
            val client = NativeWithdrawalTransport.fixture(server.url("/v1/withdrawal").toString().replace("localhost", "127.0.0.1"), "car", "device", creds)
            server.enqueue(MockResponse().setBody("{\"revision\":1}"))
            assertEquals("{\"revision\":1}", client.snapshot())
            val read = server.takeRequest(1, TimeUnit.SECONDS)!!
            assertEquals("GET", read.method)
            assertEquals("Bearer $token", read.getHeader("Authorization"))
            server.enqueue(MockResponse().setBody(receipt.wire()))
            assertTrue(client.receipt(receipt))
            val sent = server.takeRequest(1, TimeUnit.SECONDS)!!
            assertEquals("POST", sent.method)
            assertEquals(StrictJson.parse(receipt.wire()), StrictJson.parse(sent.body.readUtf8()))
        }
    }

    @Test fun echoScopeFailuresAndOfflineAreNotSuccess() {
        MockWebServer().use { server ->
            server.start()
            val client = NativeWithdrawalTransport.fixture(server.url("/v1/withdrawal").toString().replace("localhost", "127.0.0.1"), "car", "device", creds)
            assertFalse(client.receipt(receipt.copy(enrollmentId = "other")))
            assertEquals(0, server.requestCount)
            server.enqueue(MockResponse().setBody(receipt.copy(generation = "g2").wire()))
            assertFalse(client.receipt(receipt))
            server.enqueue(MockResponse().setBody(receipt.wire().dropLast(1) + ",\"result\":\"withdrawn\"}"))
            assertFalse(client.receipt(receipt))
            server.enqueue(MockResponse().setResponseCode(503))
            assertNull(client.snapshot())
            server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "/v1/withdrawal"))
            assertFalse(client.receipt(receipt))
            server.shutdown()
            assertFalse(client.receipt(receipt))
        }
    }

    @Test fun producerGeneratedSnapshotsDriveActualAdmissionAndEchoDecoder() {
        val script = java.io.File("../tests/native_withdrawal_producer_fixture.py")
        val process = ProcessBuilder("/usr/bin/python3", "-B", script.absolutePath)
            .redirectErrorStream(true).start()
        val lines = process.inputStream.bufferedReader().readLines()
        assertEquals(lines.joinToString("\n"), 0, process.waitFor())
        assertEquals(3, lines.size)
        val decode = { n: Int -> String(java.util.Base64.getDecoder().decode(lines[n]), Charsets.UTF_8) }
        val active = decode(0); val withdrawn = decode(1); val echo = decode(2)
        val reader = object : WithdrawalAuthority {
            override val routeId = "car"; override val enrollmentId = "device"
            var raw = active
            override fun readSnapshot() = raw
        }
        val gate = WithdrawalAdmission(reader)
        assertTrue(gate.snapshot(active))
        val activeObject = StrictJson.parse(active) as Map<*, *>
        val generation = (activeObject["active"] as List<*>).single() as Map<*, *>
        val bytes = "synthetic audio".toByteArray()
        val binding = AudioGeneration(generation["generation"] as String, generation["key"] as String,
            generation["sha256"] as String, bytes.size.toLong(), "car", "device", 0)
        assertTrue(gate.allows(binding, bytes, "replies"))
        reader.raw = withdrawn
        assertTrue(gate.snapshot(withdrawn)); assertFalse(gate.allows(binding, bytes, "replies"))
        val receiptFields = StrictJson.parse(echo) as Map<*, *>
        assertEquals(binding.generationId, receiptFields["generation"])
        val receipt = NativeWithdrawalReceipt("car", "device", receiptFields["request_id"] as String,
            "replies", binding.key, binding.generationId)
        MockWebServer().use { server ->
            server.start(); server.enqueue(MockResponse().setBody(echo))
            val endpoint = server.url("/v1/withdrawal").toString().replace("localhost", "127.0.0.1")
            assertTrue(NativeWithdrawalTransport.fixture(endpoint, "car", "device", creds).receipt(receipt))
        }
        // Producer acceptance is synthetic; this test does not establish native quiescence.
    }

    @Test fun absentCredentialAndUnsafeEndpointsFailClosed() {
        val noCredential = CredentialResolver { null }
        val client = NativeWithdrawalTransport.fixture("http://127.0.0.1:1/v1/withdrawal", "car", "device", noCredential)
        assertNull(client.snapshot()); assertFalse(client.receipt(receipt))
        for (url in listOf("http://example.org/v1/withdrawal", "https://user@example.org/v1/withdrawal", "https://example.org/other", "https://example.org/v1/withdrawal?x=1")) {
            try { NativeWithdrawalTransport.configured(url, "car", "device", creds); fail(url) } catch (_: IllegalArgumentException) { }
        }
    }
}
