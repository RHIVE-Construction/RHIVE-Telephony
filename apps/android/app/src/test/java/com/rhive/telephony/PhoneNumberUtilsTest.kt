package com.rhive.telephony

import com.rhive.telephony.domain.PhoneNumberUtils
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneNumberUtilsTest {

    @Test
    fun normalizesNorthAmericanAndFormattedNumbersToE164() {
        assertEquals("+18014491451", PhoneNumberUtils.normalizeToE164("8014491451"))
        assertEquals("+18014491451", PhoneNumberUtils.normalizeToE164("(801) 449-1451"))
        assertEquals("+18014491451", PhoneNumberUtils.normalizeToE164("1-801-449-1451"))
        assertEquals("+18398676637", PhoneNumberUtils.normalizeToE164("+1 (839) 867-6637"))
        assertEquals("+442079460958", PhoneNumberUtils.normalizeToE164("+44 20 7946 0958"))
    }

    @Test
    fun rejectsMalformedOrShortNumbers() {
        assertNull(PhoneNumberUtils.normalizeToE164(null))
        assertNull(PhoneNumberUtils.normalizeToE164(""))
        assertNull(PhoneNumberUtils.normalizeToE164("   "))
        assertNull(PhoneNumberUtils.normalizeToE164("911"))
        assertNull(PhoneNumberUtils.normalizeToE164("12345"))
        assertNull(PhoneNumberUtils.normalizeToE164("abc-def-ghij"))
        assertFalse(PhoneNumberUtils.isValidE164("8014491451"))
        assertTrue(PhoneNumberUtils.isValidE164("+18014491451"))
    }

    @Test
    fun formatsUsNumbersCleanlyForPixelDisplay() {
        assertEquals("(839) 867-6637", PhoneNumberUtils.formatDisplay("+18398676637"))
        assertEquals("(801) 449-1451", PhoneNumberUtils.formatDisplay("8014491451"))
        assertEquals("+442079460958", PhoneNumberUtils.formatDisplay("+442079460958"))
        assertEquals("Unknown", PhoneNumberUtils.formatDisplay(""))
    }
}
