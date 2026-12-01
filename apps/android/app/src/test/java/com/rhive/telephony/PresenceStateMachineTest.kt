package com.rhive.telephony

import com.rhive.telephony.domain.PresenceMode
import org.junit.Assert.assertEquals
import org.junit.Test

class PresenceStateMachineTest {

    @Test
    fun presenceCyclesDeterministicallyRingMeToHoneyShieldToDndAndBack() {
        val step1 = PresenceMode.RING_ME.next()
        assertEquals(PresenceMode.HONEY_SHIELD, step1)
        assertEquals("honey_shield", step1.apiValue)
        assertEquals("ON ROOF", step1.shortLabel)

        val step2 = step1.next()
        assertEquals(PresenceMode.DND, step2)
        assertEquals("dnd", step2.apiValue)
        assertEquals("DND", step2.shortLabel)

        val step3 = step2.next()
        assertEquals(PresenceMode.RING_ME, step3)
        assertEquals("ring_me", step3.apiValue)
        assertEquals("RING ME", step3.shortLabel)
    }

    @Test
    fun fromApiValueParsesCaseInsensitivelyAndFailsSafeToRingMe() {
        assertEquals(PresenceMode.RING_ME, PresenceMode.fromApiValue("ring_me"))
        assertEquals(PresenceMode.HONEY_SHIELD, PresenceMode.fromApiValue("HONEY_SHIELD"))
        assertEquals(PresenceMode.DND, PresenceMode.fromApiValue(" dnd "))
        assertEquals(PresenceMode.RING_ME, PresenceMode.fromApiValue(null))
        assertEquals(PresenceMode.RING_ME, PresenceMode.fromApiValue(""))
        assertEquals(PresenceMode.RING_ME, PresenceMode.fromApiValue("unknown_mode"))
    }
}
