package sh.delo.holocene.replyplayer

import org.junit.Assert.assertFalse
import org.junit.Test

class ReplyAdmissionTest {
    @Test fun unavailableAuthorityDeniesProductionEntryPoints() {
        assertFalse(ReplyAdmission.available())
    }
}
