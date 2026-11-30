package sh.delo.holocene.auto

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PadPrefsTest {
    private class MemStore : PadPrefs.Store {
        val m = HashMap<String, String>()
        override fun get(key: String) = m[key]
        override fun put(key: String, value: String) { m[key] = value }
    }

    private val key = "agentpad.lastDoneReply"

    @Test fun roundTripsTheReplyMarker() {
        val s = MemStore()
        val p = PadPrefs(s)
        assertEquals("", p.get(key))
        assertTrue(p.set(key, "replies/2026/10/16/204554Z-holocene-pm-de7e0540.ogg"))
        // a new PadPrefs over the same store is the next process: the marker is still there
        assertEquals("replies/2026/10/16/204554Z-holocene-pm-de7e0540.ogg", PadPrefs(s).get(key))
    }

    @Test fun wingmanSessionSurvivesColdStart() {
        val store = MemStore()
        val id = "11111111-1111-4111-8111-111111111111"
        assertTrue(PadPrefs(store).set("wingman.session_id", id))
        assertEquals(id, PadPrefs(store).get("wingman.session_id"))
    }

    @Test fun pendingCreateIdentityAndFullDraftSurviveColdStartAndClear() {
        val store = MemStore()
        val id = "11111111-1111-4111-8111-111111111111"
        val draft = """{"session_id":"$id","text":"${"focus ".repeat(1300)}","projects":[{"mention":"unclear"}]}"""
        assertTrue(draft.length > PadPrefs.MAX_VALUE)
        val p = PadPrefs(store)
        assertTrue(p.set("wingman.pending_create_draft", draft))
        assertTrue(p.set("wingman.pending_create_id", id))
        val cold = PadPrefs(store)
        assertEquals(id, cold.get("wingman.pending_create_id"))
        assertEquals(draft, cold.get("wingman.pending_create_draft"))
        assertEquals("", cold.get("wingman.session_id"))
        assertTrue(cold.set("wingman.pending_create_id", ""))
        assertTrue(cold.set("wingman.pending_create_draft", ""))
        assertEquals("", PadPrefs(store).get("wingman.pending_create_draft"))
        assertFalse(p.set("wingman.pending_create_draft", "x".repeat(PadPrefs.MAX_FOCUS_DRAFT + 1)))
        assertFalse(p.set("wingman.pending_create_id", "x".repeat(PadPrefs.MAX_VALUE + 1)))
    }

    @Test fun otherKeysAreRefusedBothWays() {
        val s = MemStore()
        val p = PadPrefs(s)
        assertFalse(p.set("anything.else", "x"))
        assertTrue(s.m.isEmpty())
        s.m["anything.else"] = "secret"
        assertEquals("", p.get("anything.else"))
    }

    @Test fun oversizedValuesAreRefused() {
        val s = MemStore()
        val p = PadPrefs(s)
        assertFalse(p.set(key, "x".repeat(PadPrefs.MAX_VALUE + 1)))
        assertTrue(p.set(key, "x".repeat(PadPrefs.MAX_VALUE)))
    }
}
