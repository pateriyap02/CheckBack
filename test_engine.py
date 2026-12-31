import unittest
from unittest.mock import Mock, patch
import numpy as np
import polars as pl
from engine import Run, Rules, simulate, calculate, sample
from broker import Angel


def test_run():
    return Run(
        rules=Rules(name="BB"),
        symbol="RELIANCE",
        source="Sample",
        begin="2025-01-06",
        end="2025-01-10",
    )


def trade(start=665, side=1, stop=0, fee=0.0, last=840, flat=900):
    a = np.array(
        [
            [99, 101, 98, 100, start, side, 100, 0],
            [100, 102, 99, 101, start + 5, 0, 101, 0],
            [99, 104, 97, 99, start + 10, 0, 100, 1],
        ],
        dtype=float,
    )
    return simulate(a, 660, last, flat, stop, 1.0, 1000, fee)


class Checks(unittest.TestCase):
    def test_calendar_limit(self):
        params = test_run().model_dump(exclude={"begin","end"})
        for begin,end in [("2019-03-01","2024-03-01"),("2020-02-29","2025-02-28")]:
            Run(**params,begin=begin,end=end)
        with self.assertRaisesRegex(ValueError,"5 years"):
            Run(**params,begin="2019-03-01",end="2024-03-02")

    @patch("broker.time.sleep")
    def test_five_year_batches(self, sleep):
        from datetime import date, timedelta
        q = Run(**{**test_run().model_dump(), "source":"Broker", "begin":"2019-03-01", "end":"2024-03-01"})
        a = Angel()
        a.headers = {"Authorization":"mock"}
        windows = []
        def respond(path, body):
            if "searchscrip" in body:
                return [dict(symboltoken="1",tradingsymbol="RELIANCE-EQ")]
            start, end = [date.fromisoformat(body[k][:10]) for k in ("fromdate","todate")]
            windows.append((start,end))
            return [[f"{start}T09:15:00+05:30",100,101,98,99,1000]]
        a.call = respond
        df = a.history(q)
        self.assertEqual(len(df),len(windows))
        self.assertEqual(windows[0][0],q.begin)
        self.assertEqual(windows[-1][1],q.end)
        for left,right in zip(windows,windows[1:]):
            self.assertEqual(left[1]+timedelta(days=1),right[0])

    def test_times(self):
        self.assertFalse(trade(660))
        self.assertFalse(trade(840))
        self.assertTrue(trade(835))
        self.assertEqual(trade(flat=670)[0][-1], 2)

    def test_stop_and_fee(self):
        self.assertEqual(trade()[0], (1, 2, 1, 100, 98, 10, -20, 0))
        self.assertAlmostEqual(trade(fee=0.001)[0][-2], -21.98)
        self.assertEqual(trade(stop=1)[0][1], 2)
        self.assertEqual(trade(side=-1)[0][4], 101)

    def test_no_overnight(self):
        q = test_run()
        result = calculate(q, sample(q))
        self.assertTrue(result["trades"])
        for t in result["trades"]:
            self.assertEqual(t["entry"][:10], t["exit"][:10])
            self.assertTrue("11:00" < t["entry"][11:] <= "14:00")
            self.assertLessEqual(t["exit"][11:], "15:00")

    def test_history(self):
        a = Angel()
        a.headers = {"Authorization": "mock"}
        a.call = Mock(
            side_effect=[
                [dict(symboltoken="1", tradingsymbol="RELIANCE-EQ")],
                [["2025-01-06T09:15:00+05:30", 100, 101, 98, 99, 1000]],
            ]
        )
        df = a.history(test_run())
        self.assertEqual(str(df["time"][0]), "2025-01-06 09:20:00")
        self.assertEqual(a.call.call_args.args[1]["interval"], "FIVE_MINUTE")

    @patch("broker.requests.post")
    @patch("broker.requests.get")
    @patch("broker.socket.socket")
    @patch("broker.credentials", return_value=("fake", "fake", "fake"))
    def test_login(self, cred, sock, get, post):
        sock.return_value.__enter__.return_value.getsockname.return_value = (
            "127.0.0.1",
            0,
        )
        get.return_value.text = "192.0.2.1"
        post.return_value.json.return_value = {
            "status": True,
            "data": {"jwtToken": "mock"},
        }
        a = Angel()
        a.connect("000000")
        self.assertEqual(a.headers["Authorization"], "Bearer mock")


if __name__ == "__main__":
    unittest.main()
