package app.signalmap.pro

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineTest {
    private fun packet(dns: ByteArray, port: Int = 53): ByteArray {
        val p = ByteArray(28 + dns.size)
        p[0] = 0x45
        p[2] = (p.size shr 8).toByte(); p[3] = p.size.toByte()
        p[9] = 17
        byteArrayOf(10, 111, -34, 1, 10, 111, -34, 2).copyInto(p, 12)
        p[20] = 0x30; p[21] = 0x39
        p[23] = port.toByte()
        dns.copyInto(p, 28)
        return p
    }

    @Test fun parsesQueryAndBuildsReply() {
        val dns = NetProbe.query("Ads.Example.com")
        val raw = packet(dns)
        val q = DnsPacket.parse(raw, raw.size)!!
        assertEquals("ads.example.com", DnsPacket.name(q.dns))
        assertEquals("ads.example.com/1", DnsPacket.key(q.dns))
        assertEquals(12345, q.port)
        val nx = DnsPacket.nxdomain(q.dns)!!
        assertEquals(3, nx[3].toInt() and 0x0F)
        assertTrue(DnsPacket.sameId(nx, dns))
        val r = DnsPacket.reply(q, nx)
        assertEquals(0, DnsPacket.checksum(r, 20))
        assertArrayEquals(byteArrayOf(10, 111, -34, 2), r.copyOfRange(12, 16))
        assertArrayEquals(byteArrayOf(10, 111, -34, 1), r.copyOfRange(16, 20))
        assertArrayEquals(nx, r.copyOfRange(28, r.size))
    }

    @Test fun rejectsMalformedPackets() {
        val raw = packet(NetProbe.query("a.b"))
        for (n in 0 until raw.size) assertNull(DnsPacket.parse(raw, n))
        assertNull(DnsPacket.parse(packet(NetProbe.query("a.b"), 80), raw.size))
        val broken = NetProbe.query("a.b").also { it[12] = 60 }
        assertNull(DnsPacket.name(broken))
        assertNull(DnsPacket.nxdomain(broken))
    }

    @Test fun blocksSubdomainsOnly() {
        val list = setOf("doubleclick.net")
        assertTrue(DnsPacket.isBlocked("ad.doubleclick.net", list))
        assertTrue(DnsPacket.isBlocked("doubleclick.net.", list))
        assertFalse(DnsPacket.isBlocked("notdoubleclick.net", list))
    }

    @Test fun bands() {
        assertEquals(3, Bands.lte(1300))
        assertEquals(7, Bands.lte(3100))
        assertEquals(20, Bands.lte(6300))
        assertEquals(28, Bands.lte(9400))
        assertNull(Bands.lte(70000))
        assertEquals("5" to 36, Bands.wifi(5180))
        assertEquals("2.4" to 6, Bands.wifi(2437))
    }

    @Test fun mtuSearch() {
        var n = 0
        assertEquals(1412, NetProbe.pathMtu { if (it > 1412) NetProbe.Echo.TOO_BIG else if (++n % 3 == 0) NetProbe.Echo.LOST else NetProbe.Echo.OK })
        assertNull(NetProbe.pathMtu { NetProbe.Echo.LOST })
    }
}
