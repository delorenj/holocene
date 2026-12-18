package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class ReplyReleaseConfirmationTest {
    private class Backend : ReplyBackend {
        inner class Clip : ReplyBackend.Clip {
            var releaseAllowed = false
            var releases = 0
            override fun start() = Unit
            override fun pause() = Unit
            override fun durationSeconds() = 1.0
            override fun release(): Boolean { releases++; return releaseAllowed }
        }
        val clips = mutableListOf<Clip>()
        override fun acquireFocus(onChange: (Int) -> Unit) = true
        override fun abandonFocus() = Unit
        override fun prepare(bytes: ByteArray, ext: String, prepared: (ReplyBackend.Clip) -> Unit,
            completed: (ReplyBackend.Clip) -> Unit, error: (ReplyBackend.Clip, String) -> Unit): ReplyBackend.Clip =
            Clip().also { clips.add(it) }
    }
    @Test fun failedReleaseRetainsExactHandleAndPreventsReplacement() {
        val backend = Backend(); val player = ReplyPlayer(backend)
        player.play("first", byteArrayOf(1), "ogg")
        val first = backend.clips.single()
        assertFalse(player.stop())
        player.play("second", byteArrayOf(2), "ogg")
        assertEquals(1, backend.clips.size)
        assertFalse(player.retryReleases())
        first.releaseAllowed = true
        assertTrue(player.retryReleases())
        player.play("second", byteArrayOf(2), "ogg")
        assertEquals(2, backend.clips.size)
        assertTrue(first.releases >= 2)
    }
}
