from unittest import TestCase
from unittest.mock import Mock, patch
from tempfile import TemporaryDirectory
from pathlib import Path
from fastapi import HTTPException
import requests
from broker import Angel
from engine import Run, Rules


class BrokerRecovery(TestCase):
    def setUp(self):
        self.a = Angel()
        self.a.headers = {"Authorization": "mock"}

    def reply(self, status, text):
        res = requests.Response()
        res.status_code = status
        res._content = text.encode()
        return res

    @patch("broker.requests.post")
    def test_throttle(self, post):
        post.return_value = self.reply(
            403, "Access denied because of exceeding access rate secret"
        )
        with self.assertRaises(HTTPException) as err:
            self.a.call("getCandleData", {})
        self.assertEqual(err.exception.status_code, 429)
        self.assertIn("HTTP 403", err.exception.detail)
        self.assertNotIn("secret", err.exception.detail)
        self.assertTrue(self.a.headers)

    @patch("broker.requests.post")
    def test_auth(self, post):
        post.return_value = self.reply(
            200, '{"status":false,"errorcode":"AG8001","message":"secret"}'
        )
        with self.assertRaises(HTTPException) as err:
            self.a.call("getCandleData", {})
        self.assertEqual(err.exception.status_code, 401)
        self.assertIn("AG8001", err.exception.detail)
        self.assertNotIn("secret", err.exception.detail)
        self.assertIsNone(self.a.headers)

    @patch("broker.time.sleep")
    @patch("broker.requests.post")
    def test_retry(self, post, sleep):
        post.side_effect = [
            requests.Timeout(),
            self.reply(503, "html"),
            self.reply(200, '{"status":true,"data":[1]}'),
        ]
        self.assertEqual(self.a.call("getCandleData", {}), [1])
        self.assertEqual(post.call_count, 3)

    @patch("broker.requests.post")
    def test_signin_never_retried(self, post):
        post.return_value = self.reply(502, "secret")
        with self.assertRaises(HTTPException) as err:
            self.a.call("loginByPassword", {}, {"test": "key"})
        self.assertEqual(post.call_count, 1)
        self.assertIn("sign-in (HTTP 502)", err.exception.detail)
        self.assertNotIn("secret", err.exception.detail)

    @patch("broker.time.sleep")
    def test_resume(self, sleep):
        q = Run(
            source="Broker",
            symbol="RELIANCE",
            begin="2024-01-01",
            end="2024-06-30",
            rules=Rules(name="test"),
        )

        def reply(path, body):
            if "searchscrip" in body:
                return [dict(symboltoken="1", tradingsymbol="RELIANCE-EQ")]
            return [[body["fromdate"][:10] + "T09:15:00+05:30", 100, 101, 98, 99, 1000]]

        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.a.call = Mock(
                side_effect=[
                    reply("", {"searchscrip": 1}),
                    reply("", {"fromdate": "2024-01-01"}),
                    HTTPException(429, "wait"),
                ]
            )
            with self.assertRaises(HTTPException):
                self.a.history(q, root)
            self.a.call = Mock(side_effect=reply)
            df = self.a.history(q, root)
            self.assertEqual(len(df), 3)
            self.assertEqual(
                self.a.call.call_args_list[1].args[1]["fromdate"], "2024-03-31 09:15"
            )
            self.a.headers = None
            self.assertTrue(self.a.history(q, root).equals(df))
