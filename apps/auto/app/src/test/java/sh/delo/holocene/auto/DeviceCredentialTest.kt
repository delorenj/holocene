package sh.delo.holocene.auto

import java.net.InetAddress
import java.net.ServerSocket
import org.junit.Assert.*
import org.junit.Test

class DeviceCredentialTest {
    private val secret = "x".repeat(48)

    @Test fun validPairYieldsACredentialAndAnyShortOrBlankInputYieldsNull() {
        val c = DeviceCredential.orNull("holocene-auto", secret)!!
        assertEquals("holocene-auto", c.deviceId)
        assertNull(DeviceCredential.orNull("holocene-auto", "x".repeat(31)))
        assertNull(DeviceCredential.orNull("holocene-auto", ""))
        assertNull(DeviceCredential.orNull("holocene-auto", null))
        assertNull(DeviceCredential.orNull("", secret))
        assertNull(DeviceCredential.orNull(null, secret))
        assertNull(DeviceCredential.orNull("Bad Id", secret))
    }

    @Test fun printingNeverRevealsTheSecret() {
        val c = DeviceCredential.orNull("holocene-auto", secret)!!
        assertFalse(c.toString().contains(secret))
        assertFalse(DeviceCredentials(mapOf("holocene-auto" to secret)).toString().contains(secret))
    }

    @Test fun theMapIsKeyedByDeviceIdAndDropsInvalidEntries() {
        val map = DeviceCredentials(mapOf("holocene-auto" to secret, "wingman" to "y".repeat(40), "short" to "abc", "" to secret))
        assertNotNull(map["holocene-auto"])
        assertNotNull(map["wingman"])
        assertNull(map["short"])
        assertNull(map["nobody"])
    }

    @Test fun theBuildWithoutTheEnvCarriesNoCredential() {
        // CI and plain debug builds leave HOLOCENE_AUTO_DEVICE_SECRET unset: the field is empty and reads stay off.
        if (BuildConfig.DEVICE_SECRET.isEmpty()) assertNull(DeviceCredentials.fromBuild()[DeviceCredential.AUTO_DEVICE_ID])
        else assertNotNull(DeviceCredentials.fromBuild()[DeviceCredential.AUTO_DEVICE_ID])
    }

    @Test fun hostDefaultWithACredentialIsAConfiguredClientForTheHttpsPadOrigin() {
        val client = PadDigestClient.production(DeviceCredentials(mapOf("holocene-auto" to secret)))
        assertTrue(client.configured)
        assertEquals("https://agent-pad.delo.sh/", client.origin)
        assertEquals(AgentPadPolicy.URL, client.origin)
        assertTrue(client.origin!!.startsWith("https://"))
    }

    @Test fun hostDefaultWithoutAUsableCredentialIsTheNullClient() {
        for (map in listOf(emptyMap(), mapOf("holocene-auto" to ""), mapOf("holocene-auto" to "x".repeat(31)),
            mapOf("other-device" to secret))) {
            val client = PadDigestClient.production(DeviceCredentials(map))
            assertFalse(client.configured)
            assertNull(client.origin)
            assertNull(client.read("/v1/pad-digest?agentId=a"))
        }
    }

    @Test fun theProductionClientSendsTheDeviceSecretAsTheBearerAndNothingElseIsExposed() {
        val server = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
        var auth: String? = null
        val worker = Thread {
            server.accept().use { socket ->
                val input = socket.getInputStream().bufferedReader()
                while (true) {
                    val line = input.readLine() ?: break
                    if (line.isEmpty()) break
                    if (line.startsWith("Authorization:", ignoreCase = true)) auth = line.substringAfter(':').trim()
                }
                val body = """{"status":"missing"}""".toByteArray()
                val out = socket.getOutputStream()
                out.write("HTTP/1.1 200 OK\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
                out.write(body); out.flush()
            }
        }
        worker.isDaemon = true
        worker.start()
        try {
            val client = PadDigestClient.production(DeviceCredentials(mapOf("holocene-auto" to secret)), "http://127.0.0.1:${server.localPort}/")
            // read() is the byte transport; JSON decoding is android.jar's stub in plain unit tests.
            assertEquals("""{"status":"missing"}""", String(client.read("/v1/pad-digest?agentId=a")!!))
            worker.join(2000)
            assertEquals("Bearer $secret", auth)
        } finally { server.close() }
    }
}
