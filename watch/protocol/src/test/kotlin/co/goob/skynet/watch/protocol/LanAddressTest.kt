package co.goob.skynet.watch.protocol

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class LanAddressTest {
    @Test
    fun privateRangesAreAccepted() {
        for (host in listOf("10.0.0.1", "10.255.255.254", "172.16.0.1", "172.31.255.254", "192.168.0.1", "192.168.1.20", "192.168.255.254")) {
            assertNotNull(LanAddress.parsePrivateIpv4(host), host)
        }
        assertContentEquals(byteArrayOf(192.toByte(), 168.toByte(), 1, 20), LanAddress.parsePrivateIpv4("192.168.1.20"))
    }

    @Test
    fun everythingElseIsRefused() {
        val refused = listOf(
            "8.8.8.8", "1.1.1.1", // public
            "127.0.0.1", "0.0.0.0", // loopback, unspecified
            "169.254.1.1", // link-local
            "100.64.0.1", "100.100.100.100", // carrier-grade NAT, VPN overlays
            "172.15.255.255", "172.32.0.1", // either side of 172.16/12
            "192.167.1.1", "192.169.1.1", "11.0.0.1", "9.255.255.255",
            "224.0.0.1", "239.255.255.250", "255.255.255.255", // multicast, broadcast
            "example.com", "localhost", "desktop.local", // names are never resolved
            "::1", "fe80::1", "fd00::1", "::ffff:192.168.1.1", // no IPv6 in any form
            "192.168.1", "192.168.1.1.1", "192.168.1.256", "192.168.-1.1", "192.168.1.", ".168.1.1",
            "192.168.01.1", "0192.168.1.1", "192.168.1.1 ", " 192.168.1.1", "192.168.1.1\n", "0xC0.0xA8.1.1", "3232235777",
            "", "...",
        )
        for (host in refused) assertNull(LanAddress.parsePrivateIpv4(host), "'$host' was accepted")
        assertNull(LanAddress.parsePrivateIpv4(null))
    }

    @Test
    fun parsingAndRangeAreSeparateQuestions() {
        assertNotNull(LanAddress.parseIpv4("8.8.8.8"), "a valid address")
        assertFalse(LanAddress.isPrivate(LanAddress.parseIpv4("8.8.8.8")!!), "that is not private")
        assertTrue(LanAddress.isPrivate(LanAddress.parseIpv4("10.1.2.3")!!))
        assertFalse(LanAddress.isPrivate(ByteArray(16)), "sixteen bytes is IPv6")
    }

    @Test
    fun portsBelow1024AreRefused() {
        assertTrue(LanAddress.validPort(7422))
        assertTrue(LanAddress.validPort(1024))
        assertTrue(LanAddress.validPort(65535))
        assertFalse(LanAddress.validPort(0))
        assertFalse(LanAddress.validPort(53))
        assertFalse(LanAddress.validPort(65536))
        assertFalse(LanAddress.validPort(-1))
    }

    @Test
    fun miniJsonReadsWhatItWrites() {
        val text = "tab\there \"quoted\" back\\slash é 中 line\nend"
        val quoted = MiniJson.quote(text)
        assertTrue(quoted.all { it.code in 0x20..0x7E })
        assertEquals(text, MiniJson.parse(quoted))

        val parsed = MiniJson.parse(" {\"a\": [1, -2, 3.5, 1e3, true, false, null], \"b\": {\"c\": \"d\"}, \"e\": {}} ") as Map<*, *>
        assertEquals(listOf(1L, -2L, 3.5, 1000.0, true, false, null), parsed["a"])
        assertEquals(mapOf("c" to "d"), parsed["b"])
        assertEquals(emptyMap<String, Any?>(), parsed["e"])

        assertEquals("99.8", MiniJson.tenths(99.84f))
        assertEquals("99.9", MiniJson.tenths(99.85001f))
        assertEquals("100.0", MiniJson.tenths(99.96f))
        assertEquals("0.0", MiniJson.tenths(Float.NaN))
        assertEquals("0.0", MiniJson.tenths(-3f))
        assertEquals("9.806650161743164", MiniJson.f32(9.80665f))
    }
}
