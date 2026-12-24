package app.signalmap.pro

/** פענוח ובנייה של חבילות DNS בתוך IPv4/UDP. קוד טהור, ללא תלות באנדרואיד. */
object DnsPacket {
    class Query(val source: ByteArray, val destination: ByteArray, val port: Int, val dns: ByteArray)

    private fun u8(b: ByteArray, i: Int) = b[i].toInt() and 0xFF
    private fun u16(b: ByteArray, i: Int) = (u8(b, i) shl 8) or u8(b, i + 1)
    private fun put16(b: ByteArray, i: Int, v: Int) {
        b[i] = (v ushr 8).toByte()
        b[i + 1] = v.toByte()
    }

    /** מחזיר שאילתה רק אם זו חבילת IPv4/UDP שלמה לפורט 53. */
    fun parse(p: ByteArray, length: Int): Query? {
        if (length < 28 || u8(p, 0) ushr 4 != 4) return null
        val ihl = (u8(p, 0) and 0x0F) * 4
        val total = u16(p, 2)
        if (ihl < 20 || total > length || total < ihl + 8 || u8(p, 9) != 17) return null
        if (u16(p, 6) and 0x3FFF != 0) return null // חבילה מפוצלת
        if (u16(p, ihl + 2) != 53) return null
        val dns = p.copyOfRange(ihl + 8, total)
        if (dns.size < 17 || u16(dns, 4) != 1) return null
        return Query(p.copyOfRange(12, 16), p.copyOfRange(16, 20), u16(p, ihl), dns)
    }

    /** סוף מקטע השאלה, או -1 אם החבילה פגומה. */
    private fun questionEnd(dns: ByteArray): Int {
        var i = 12
        while (i < dns.size) {
            val n = u8(dns, i)
            if (n == 0) return if (i + 5 <= dns.size) i + 5 else -1
            if (n > 63) return -1
            i += n + 1
        }
        return -1
    }

    fun name(dns: ByteArray): String? {
        val end = questionEnd(dns)
        if (end < 0) return null
        val out = StringBuilder()
        var i = 12
        while (u8(dns, i) != 0) {
            val n = u8(dns, i)
            if (out.isNotEmpty()) out.append('.')
            out.append(String(dns, i + 1, n, Charsets.ISO_8859_1))
            i += n + 1
        }
        return out.toString().lowercase()
    }

    /** מפתח מטמון: השם והסוג, בלי מזהה הבקשה. */
    fun key(dns: ByteArray): String? {
        val end = questionEnd(dns)
        if (end < 0) return null
        return "${name(dns)}/${u16(dns, end - 4)}"
    }

    fun sameId(a: ByteArray, b: ByteArray) = a.size >= 12 && b.size >= 12 && a[0] == b[0] && a[1] == b[1]

    fun withId(answer: ByteArray, query: ByteArray): ByteArray = answer.copyOf().also {
        it[0] = query[0]
        it[1] = query[1]
    }

    /** תשובת "השם לא קיים": האפליקציה נכשלת מיד ואינה ממתינה לפרסומת. */
    fun nxdomain(dns: ByteArray): ByteArray? {
        val end = questionEnd(dns)
        if (end < 0) return null
        val out = dns.copyOf(end)
        out[2] = (0x80 or (u8(dns, 2) and 0x01)).toByte()
        out[3] = 0x83.toByte()
        put16(out, 6, 0)
        put16(out, 8, 0)
        put16(out, 10, 0)
        return out
    }

    /** עוטף תשובת DNS בכותרות IPv4 ו-UDP, בכיוון ההפוך לשאילתה. */
    fun reply(q: Query, answer: ByteArray): ByteArray {
        val p = ByteArray(28 + answer.size)
        p[0] = 0x45
        put16(p, 2, p.size)
        p[8] = 64
        p[9] = 17
        q.destination.copyInto(p, 12)
        q.source.copyInto(p, 16)
        put16(p, 10, checksum(p, 20))
        put16(p, 20, 53)
        put16(p, 22, q.port)
        put16(p, 24, 8 + answer.size) // סכום ביקורת UDP אפס: מותר ב-IPv4
        answer.copyInto(p, 28)
        return p
    }

    fun checksum(b: ByteArray, length: Int): Int {
        var sum = 0
        for (i in 0 until length step 2) sum += u16(b, i)
        while (sum ushr 16 != 0) sum = (sum and 0xFFFF) + (sum ushr 16)
        return sum.inv() and 0xFFFF
    }

    fun isBlocked(name: String, blocked: Set<String>): Boolean {
        var part = name.trimEnd('.')
        while (part.contains('.')) {
            if (part in blocked) return true
            part = part.substringAfter('.')
        }
        return false
    }
}
