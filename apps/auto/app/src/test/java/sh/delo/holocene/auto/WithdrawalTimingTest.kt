package sh.delo.holocene.auto

import org.junit.Assert.*
import org.junit.Test

class WithdrawalTimingTest {
    private class Clock(var wall: Long = 100000, var elapsed: Long = 1000) : WithdrawalClock {
        override fun wallMillis() = wall
        override fun elapsedMillis() = elapsed
        fun advance(ms: Long) { wall += ms; elapsed += ms }
    }

    @Test fun leaseUsesRequestStartAndRejectsEqualityAndDelayedArrival() {
        val clock = Clock()
        val timing = WithdrawalTiming.start(clock)
        clock.advance(4999)
        assertTrue(timing.current(100000, 105000, 200))
        clock.advance(1)
        assertFalse(timing.current(100000, 105000, 200))
        clock.advance(1)
        assertFalse(timing.current(100000, 105000, 200))

        val delayed = Clock()
        val waiting = WithdrawalTiming.start(delayed)
        delayed.advance(5000)
        assertFalse(waiting.current(100000, 105000, 200))
    }

    @Test fun generationDeadlineIsExclusiveAndWallAndElapsedAreBothEnforced() {
        val clock = Clock(wall = 199000)
        val timing = WithdrawalTiming.start(clock)
        assertTrue(timing.current(199000, 204000, 200))
        clock.advance(1000)
        assertFalse(timing.current(199000, 204000, 200))
        val skewed = Clock()
        val other = WithdrawalTiming.start(skewed)
        skewed.elapsed += 5000
        assertFalse(other.current(100000, 105000, 200))
    }

    @Test fun rollbackPermanentlyPoisonsEnvelope() {
        val wallClock = Clock()
        val wall = WithdrawalTiming.start(wallClock)
        wallClock.advance(100)
        assertTrue(wall.current(100000, 105000, 200))
        wallClock.wall--
        assertFalse(wall.current(100000, 105000, 200))
        wallClock.wall += 2
        assertFalse(wall.current(100000, 105000, 200))
        val monoClock = Clock()
        val mono = WithdrawalTiming.start(monoClock)
        monoClock.elapsed--
        assertFalse(mono.current(100000, 105000, 200))
        monoClock.elapsed += 2
        assertFalse(mono.current(100000, 105000, 200))
    }

    @Test fun slowWallClockNeverExtendsLeaseOrGenerationDeadline() {
        val leaseClock = Clock()
        val lease = WithdrawalTiming.start(leaseClock)
        assertEquals(5000L, lease.remaining(103000, 108000, 200))
        leaseClock.advance(4999)
        assertEquals(1L, lease.remaining(103000, 108000, 200))
        leaseClock.advance(1)
        assertEquals(0L, lease.remaining(103000, 108000, 200))

        val expiryClock = Clock(wall = 196000)
        val expiry = WithdrawalTiming.start(expiryClock)
        assertEquals(1000L, expiry.remaining(199000, 204000, 200))
        expiryClock.advance(1000)
        assertEquals(0L, expiry.remaining(199000, 204000, 200))

        val outside = WithdrawalTiming.start(Clock())
        assertEquals(0L, outside.remaining(103001, 108001, 200))
    }

    @Test fun rejectsInvalidLeasesAndOverflow() {
        val clock = Clock()
        val timing = WithdrawalTiming.start(clock)
        assertFalse(timing.current(103001, 108001, 200))
        assertFalse(timing.current(100000, 105001, 200))
        assertFalse(timing.current(100000, 100000, 200))
        assertFalse(timing.current(100000, 105000, Long.MAX_VALUE))
        assertFalse(timing.current(100000, 105000, 0))
    }
}
