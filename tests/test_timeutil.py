import unittest

from falseaudit.timeutil import parse_time, format_time, z_value


class TestTimeUtil(unittest.TestCase):
    def test_epoch_number(self):
        self.assertEqual(parse_time(0), 0.0)
        self.assertEqual(parse_time("1767254400"), 1767254400.0)

    def test_iso_with_offset_and_z(self):
        # 2026-01-01T08:00:00+00:00 == 2026-01-01T08:00:00Z
        a = parse_time("2026-01-01T08:00:00+00:00")
        b = parse_time("2026-01-01T08:00:00Z")
        self.assertEqual(a, b)
        self.assertEqual(format_time(a), "2026-01-01T08:00:00Z")

    def test_naive_iso_is_utc(self):
        self.assertEqual(parse_time("2026-01-01 00:00:00"),
                         parse_time("2026-01-01T00:00:00+00:00"))

    def test_bare_clock(self):
        self.assertEqual(parse_time("08:00:00"), 8 * 3600)
        self.assertAlmostEqual(parse_time("1:02:03.5"), 3723.5)

    def test_bad(self):
        with self.assertRaises(Exception):
            parse_time("not a time")
        with self.assertRaises(Exception):
            parse_time("")

    def test_z_table(self):
        self.assertAlmostEqual(z_value(0.95), 1.959963984540054, places=12)
        self.assertAlmostEqual(z_value(0.99), 2.5758293035489004, places=12)
        # 近似分支也应接近 1.96
        self.assertAlmostEqual(z_value(0.951), 1.969, delta=0.01)


if __name__ == "__main__":
    unittest.main()
