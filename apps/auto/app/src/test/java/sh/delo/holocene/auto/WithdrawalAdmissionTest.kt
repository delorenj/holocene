package sh.delo.holocene.auto

import org.junit.Assert.assertFalse
import org.junit.Test

class WithdrawalAdmissionTest {
    @Test fun absentAuthorityCannotAdmitReplyOrProgress() {
        assertFalse(WithdrawalAdmission.allows())
    }
}
