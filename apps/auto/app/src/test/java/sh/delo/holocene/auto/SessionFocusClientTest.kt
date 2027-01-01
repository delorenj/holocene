package sh.delo.holocene.auto

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.TimeUnit

class SessionFocusClientTest {
    private val id = "11111111-1111-4111-8111-111111111111"
    private val secret = "fixture-focus-device-" + "x".repeat(40)
    @Test fun wingmanAllowlistIsExactAndMethodScoped() {
        val paths = listOf("/api/wingman/summary", "/api/wingman/crank/transcribe", "/api/wingman/crank/send")
        assertTrue(SessionFocusClient.allowed("GET", "/api/wingman/panes"))
        assertFalse(SessionFocusClient.allowed("POST", "/api/wingman/panes"))
        for (path in paths) {
            assertTrue(SessionFocusClient.allowed("POST", path))
            assertFalse(SessionFocusClient.allowed("GET", path))
            assertFalse(SessionFocusClient.allowed("POST", "$path?x=1"))
            assertFalse(SessionFocusClient.allowed("POST", "$path/"))
        }
        assertFalse(SessionFocusClient.allowed("POST", "/upload/wingman/crank/send"))
    }
    @Test fun autoReplyAllowlistIsExactAndMethodScoped() {
        val path = "/api/auto-reply/memos"
        assertTrue(SessionFocusClient.allowed("POST", path))
        for (other in listOf("GET", "PUT", "PATCH", "DELETE")) assertFalse(SessionFocusClient.allowed(other, path))
        for (other in listOf("$path/", "$path?x=1", "/api/auto-reply/memos%2f")) assertFalse(SessionFocusClient.allowed("POST", other))
    }
    @Test fun autoReplyPostsExactBodyWithDeviceBearer() {
        MockWebServer().use { server ->
            server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
            val endpoint = server.url("/").newBuilder().host("127.0.0.1").build().toString()
            val client = SessionFocusClient(endpoint, DeviceCredential.orNull("holocene-auto", secret), true)
            val body = "{\"v\":1,\"text\":\"verbatim  text\"}"
            server.enqueue(MockResponse().setResponseCode(202).setBody("{\"status\":\"accepted\"}"))
            assertEquals(202, client.request("POST", "/api/auto-reply/memos", body, null)?.status)
            val request = server.takeRequest(2, TimeUnit.SECONDS)!!
            assertEquals("/api/auto-reply/memos", request.path)
            assertEquals("Bearer $secret", request.getHeader("Authorization"))
            assertEquals(body, request.body.readUtf8())
        }
    }
    @Test fun nativeSocketUsesExistingDeviceBearerCrudAndRevisionEnvelope() {
        MockWebServer().use { server ->
            server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
            val client = SessionFocusClient(server.url("/").newBuilder().host("127.0.0.1").build().toString(), DeviceCredential.orNull("holocene-auto", secret), true)
            for ((method, path) in listOf("GET" to "/projects", "GET" to "/sessions", "POST" to "/sessions",
                "GET" to "/sessions/$id", "PATCH" to "/sessions/$id", "PUT" to "/sessions/$id", "DELETE" to "/sessions/$id")) {
                server.enqueue(MockResponse().setResponseCode(if (method == "POST") 201 else 200).setHeader("ETag", "\"3\"").setBody("{\"fixture\":true}"))
                val body = if (method in setOf("POST", "PATCH", "PUT")) "{\"text\":\"verbatim  text\",\"projects\":[]}" else null
                val answer = client.request(method, "/api/session-focus$path", body, if (method in setOf("PATCH", "PUT", "DELETE")) "\"2\"" else null)
                assertEquals("\"3\"", answer?.etag)
                assertEquals("{\"fixture\":true}", answer?.body)
                val seen = server.takeRequest(2, TimeUnit.SECONDS)!!
                assertEquals(method, seen.method); assertEquals("Bearer $secret", seen.getHeader("Authorization"))
                assertNull(seen.getHeader("CF-Access-Client-Secret")); assertNull(seen.getHeader("Origin"))
                assertEquals("no-store", seen.getHeader("Cache-Control"))
                if (method in setOf("PATCH", "PUT", "DELETE")) assertEquals("\"2\"", seen.getHeader("If-Match"))
                if (body != null) assertEquals(body, seen.body.readUtf8())
            }
        }
    }
    @Test fun failClosedForNoCredentialInsecureProductionTraversalActionsAndRedirects() {
        MockWebServer().use { server ->
            server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
            val endpoint = server.url("/").newBuilder().host("127.0.0.1").build().toString()
            val credential = DeviceCredential.orNull("holocene-auto", secret)
            val client = SessionFocusClient(endpoint, credential, true)
            assertNull(SessionFocusClient(endpoint, null, true).request("GET", "/api/session-focus/projects", null, null))
            assertNull(SessionFocusClient(endpoint, credential).request("GET", "/api/session-focus/projects", null, null))
            for (path in listOf("//evil.invalid/api/session-focus/projects", "/api/session-focus/sessions/..", "/api/session-focus/sessions/%2f", "/api/session-focus/hands", "/api/session-focus/projects?x=1"))
                assertNull(client.request("GET", path, null, null))
            assertNull(client.request("POST", "/api/session-focus/projects", "{}", null))
            assertNull(client.request("PATCH", "/api/session-focus/sessions/$id", "{}", null))
            assertEquals(0, server.requestCount)
            server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "/must-not-follow"))
            assertNull(client.request("GET", "/api/session-focus/projects", null, null))
            assertEquals(1, server.requestCount)
        }
    }
    @Test fun queuedAndInflightWorkCannotReturnToAnotherTabOrNonce() {
        val workers = ArrayList<() -> Unit>(); val ui = ArrayList<() -> Unit>()
        var nonce = "page1"; var calls = 0; var cancels = 0; var shown = 0
        val bridge = SessionFocusBridge({ _, _, _, _, _ -> calls++; FocusAnswer(200, "{}", "\"1\"") }, { cancels++ },
            { it == nonce }, { workers.add(it) }, { ui.add(it) }, { _, _ -> shown++ })
        bridge.request("one", "GET", "/api/session-focus/projects", null, null, "wrong")
        assertTrue(workers.isEmpty())
        bridge.request("two", "POST", "/api/session-focus/sessions", "{}", null, nonce)
        bridge.interrupt(); nonce = "page2"; workers.removeAt(0)()
        assertEquals(0, calls); assertEquals(0, shown)
        bridge.request("three", "GET", "/api/session-focus/projects", null, null, nonce)
        workers.removeAt(0)(); bridge.interrupt(); nonce = "page3"; ui.removeAt(0)()
        assertEquals(1, calls); assertEquals(0, shown); assertEquals(2, cancels)
    }
}
