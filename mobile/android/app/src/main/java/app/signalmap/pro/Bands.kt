package app.signalmap.pro

/** המרת תדרים ומספרי ערוץ לתחום (Band). משמש כשהמערכת אינה מדווחת על התחום בעצמה. */
object Bands {
    /** ערוצי downlink של LTE לפי 3GPP TS 36.101: תחום, EARFCN ראשון, EARFCN אחרון. */
    private val LTE = arrayOf(
        intArrayOf(1, 0, 599), intArrayOf(2, 600, 1199), intArrayOf(3, 1200, 1949), intArrayOf(4, 1950, 2399),
        intArrayOf(5, 2400, 2649), intArrayOf(7, 2750, 3449), intArrayOf(8, 3450, 3799), intArrayOf(12, 5010, 5179),
        intArrayOf(13, 5180, 5279), intArrayOf(17, 5730, 5849), intArrayOf(18, 5850, 5999), intArrayOf(19, 6000, 6149),
        intArrayOf(20, 6150, 6449), intArrayOf(25, 8040, 8689), intArrayOf(26, 8690, 9039), intArrayOf(28, 9210, 9659),
        intArrayOf(32, 9920, 10359), intArrayOf(38, 37750, 38249), intArrayOf(39, 38250, 38649), intArrayOf(40, 38650, 39649),
        intArrayOf(41, 39650, 41589), intArrayOf(42, 41590, 43589), intArrayOf(43, 43590, 45589), intArrayOf(66, 66436, 67335),
        intArrayOf(71, 68586, 68935),
    )

    fun lte(earfcn: Int): Int? = LTE.firstOrNull { earfcn in it[1]..it[2] }?.get(0)

    /** תדר Wi-Fi במגה-הרץ -> (תחום, ערוץ). */
    fun wifi(mhz: Int): Pair<String?, Int?> = when {
        mhz in 2412..2472 -> "2.4" to (mhz - 2407) / 5
        mhz == 2484 -> "2.4" to 14
        mhz in 5160..5885 -> "5" to (mhz - 5000) / 5
        mhz == 5935 -> "6" to 2
        mhz in 5955..7115 -> "6" to (mhz - 5950) / 5
        else -> null to null
    }
}
