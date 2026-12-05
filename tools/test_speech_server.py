"""
Tests for tools/speech-server.py without the GPU or the model (2026-12-05, cadence).

    %LOCALAPPDATA%/SkynetOS/voice/tts/venv/Scripts/python.exe tools/test_speech_server.py

Profiles are fake WAVs in a temp folder; F5 is a stand-in that records what it was asked. The
round trip binds 127.0.0.1 on a port the OS picks, never the server's own 47832.
"""
from __future__ import annotations

import importlib.util
import io
import json
import math
import struct
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import wave
from http.server import ThreadingHTTPServer
from pathlib import Path

_spec = importlib.util.spec_from_file_location("speech_server", Path(__file__).with_name("speech-server.py"))
srv = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(srv)

RATE = 16_000


def write_wav(path: Path, parts: list[tuple[float, float]]) -> None:
    """(seconds, amplitude) runs of a 220 Hz tone; amplitude 0 is digital silence."""
    frames = bytearray()
    for seconds, amp in parts:
        for i in range(int(RATE * seconds)):
            frames += struct.pack("<h", int(amp * 32767 * math.sin(2 * math.pi * 220 * i / RATE)))
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(bytes(frames))


def make_profile(root: Path, lines: list[dict], wavs: dict[str, list[tuple[float, float]]]) -> Path:
    folder = root / "jarvis"
    folder.mkdir(parents=True, exist_ok=True)
    for file, parts in wavs.items():
        write_wav(folder / file, parts)
    (folder / "profile.json").write_text(json.dumps({"name": "jarvis", "lines": lines}), encoding="utf-8")
    return folder


STATEMENT = "The board is green and nothing is on fire."
QUESTION = "It appears to be overcast today. Might I suggest you bring an umbrella, sir?"


class ParseRequest(unittest.TestCase):
    def test_an_old_body_is_read_as_it_always_was(self):
        r = srv.parse_synth_request({"text": "  Very   well,\n sir. ", "profile": "jarvis"})
        self.assertEqual(r, {"text": "Very well, sir.", "profile": "jarvis", "nfe": srv.DEFAULT_NFE, "cfg": srv.DEFAULT_CFG, "speed": 1.0, "style": None})

    def test_speed_and_style_are_optional_checked_and_clamped(self):
        self.assertEqual(srv.parse_synth_request({"text": "x", "profile": "p", "speed": 0.95, "style": "question"})["speed"], 0.95)
        self.assertEqual(srv.parse_synth_request({"text": "x", "profile": "p", "style": "question"})["style"], "question")
        self.assertEqual(srv.parse_synth_request({"text": "x", "profile": "p", "speed": 0.1})["speed"], srv.SPEED_MIN)
        self.assertEqual(srv.parse_synth_request({"text": "x", "profile": "p", "speed": 9})["speed"], srv.SPEED_MAX)
        self.assertIsNone(srv.parse_synth_request({"text": "x", "profile": "p", "style": "shout"})["style"])
        for bad in ("fast", float("nan"), float("inf"), [1]):
            with self.assertRaises(ValueError):
                srv.parse_synth_request({"text": "x", "profile": "p", "speed": bad})

    def test_the_old_refusals_stand(self):
        for body, why in (
            ({"profile": "p"}, "NOTHING TO SAY"),
            ({"text": "x"}, "NAME A PROFILE"),
            ({"text": "x", "profile": "../etc"}, "NAME A PROFILE"),
            ({"text": "x", "profile": "p", "nfe_step": "many"}, "nfe_step"),
            ([1, 2], "JSON OBJECT"),
        ):
            with self.assertRaises(ValueError) as caught:
                srv.parse_synth_request(body)
            self.assertIn(why, str(caught.exception))
        r = srv.parse_synth_request({"text": "x", "profile": "p", "nfe_step": 1000, "cfg_strength": 0.01})
        self.assertEqual((r["nfe"], r["cfg"]), (128, 0.5))

    def test_a_long_spelled_out_line_is_kept_to_max_chars(self):
        self.assertEqual(len(srv.parse_synth_request({"text": "a" * 2000, "profile": "p"})["text"]), srv.MAX_CHARS)
        self.assertEqual(srv.MAX_CHARS, 800)


class LineStyle(unittest.TestCase):
    def test_a_lines_own_style_wins_and_its_last_mark_decides_otherwise(self):
        self.assertEqual(srv.line_style({"text": "Shall we?"}), "question")
        self.assertEqual(srv.line_style({"text": 'Shall we?"'}), "question")
        self.assertEqual(srv.line_style({"text": "At once!"}), "exclaim")
        self.assertEqual(srv.line_style({"text": "Very well."}), "statement")
        self.assertEqual(srv.line_style({"text": ""}), "statement")
        self.assertEqual(srv.line_style({"text": "Very well.", "style": "question"}), "question")
        self.assertEqual(srv.line_style({"text": "Shall we?", "style": "shout"}), "question")


class References(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_leading_and_trailing_silence_are_measured(self):
        path = self.root / "a.wav"
        write_wav(path, [(0.5, 0.0), (3.0, 0.3), (0.25, 0.0)])
        st = srv.clip_stats(path)
        self.assertAlmostEqual(st["lead"], 0.5, delta=0.06)
        self.assertAlmostEqual(st["tail"], 0.25, delta=0.06)
        self.assertAlmostEqual(st["seconds"], 3.75, delta=0.01)

    def test_a_question_takes_a_question_line_evened_out_to_the_best_lines_pace(self):
        folder = make_profile(self.root, [
            {"id": "import-1", "text": STATEMENT, "file": "line-import-1.wav"},
            {"id": "import-2", "text": QUESTION, "file": "line-import-2.wav"},
        ], {
            "line-import-1.wav": [(0.1, 0.0), (6.8, 0.3), (0.1, 0.0)],
            "line-import-2.wav": [(0.1, 0.0), (6.8, 0.3), (0.1, 0.0)],
        })
        # No style: the best line, as before (equal scores: the first).
        self.assertEqual(srv.pick_reference(folder)[0].name, "line-import-1.wav")
        best = srv.choose_reference(folder)
        self.assertEqual((best["path"].name, best["pace_ratio"]), ("line-import-1.wav", 1.0))
        q = srv.choose_reference(folder, style="question")
        self.assertEqual(q["path"].name, "line-import-2.wav")
        self.assertEqual(q["style"], "question")
        # The question's transcript is longer for the same seconds: it is said quicker per byte, so
        # F5 is asked for a slower speed to match the best line's pace.
        expected = (len(STATEMENT.encode()) + 1) / (len(QUESTION.encode()) + 1)
        self.assertAlmostEqual(q["pace_ratio"], max(srv.PACE_RATIO_MIN, expected), places=2)
        self.assertLess(q["pace_ratio"], 1.0)
        # No exclaim line: the best line.
        self.assertEqual(srv.choose_reference(folder, style="exclaim")["path"].name, "line-import-1.wav")
        # And pick_reference answers for a style too.
        self.assertEqual(srv.pick_reference(folder, style="question")[0].name, "line-import-2.wav")

    def test_a_poor_styled_line_is_not_taken_over_a_good_one(self):
        folder = make_profile(self.root, [
            {"id": "import-1", "text": STATEMENT, "file": "line-import-1.wav"},
            {"id": "import-2", "text": "Shall I?", "file": "line-import-2.wav"},
        ], {
            "line-import-1.wav": [(0.1, 0.0), (6.8, 0.3), (0.1, 0.0)],
            "line-import-2.wav": [(0.1, 0.0), (2.3, 0.3), (0.1, 0.0)],
        })
        cands = srv.reference_candidates(folder)
        self.assertGreater(cands[0]["score"] - cands[1]["score"], srv.STYLE_MARGIN)
        self.assertEqual(srv.choose_reference(folder, style="question")["path"].name, "line-import-1.wav")

    def test_a_style_field_marks_a_line_and_the_pace_is_clamped(self):
        folder = make_profile(self.root, [
            {"id": "import-1", "text": STATEMENT, "file": "line-import-1.wav"},
            {"id": "import-2", "text": "Right.", "file": "line-import-2.wav", "style": "exclaim"},
        ], {
            "line-import-1.wav": [(0.1, 0.0), (6.8, 0.3), (0.1, 0.0)],
            "line-import-2.wav": [(0.1, 0.0), (6.8, 0.3), (0.1, 0.0)],
        })
        e = srv.choose_reference(folder, style="exclaim")
        self.assertEqual(e["path"].name, "line-import-2.wav")
        # "Right." over 6.8 s is a very slow pace: evened out no further than the clamp.
        self.assertEqual(e["pace_ratio"], srv.PACE_RATIO_MAX)

    def test_no_profile_no_reference(self):
        self.assertIsNone(srv.choose_reference(self.root / "nobody", style="question"))
        self.assertIsNone(srv.pick_reference(self.root / "nobody"))


class FakeModel:
    def __init__(self):
        self.calls: list[dict] = []

    def infer(self, **kwargs):
        import numpy as np  # noqa: WPS433

        self.calls.append(kwargs)
        return np.zeros(2400, dtype=np.float32), 24_000, None


class Synthesis(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.model = FakeModel()
        self.saved = (srv.model_for, srv.padded_reference)
        srv.model_for = lambda folder: (self.model, "fake")
        srv.padded_reference = lambda path: path

    def tearDown(self):
        srv.model_for, srv.padded_reference = self.saved
        self.tmp.cleanup()

    def test_the_speed_reaches_f5_and_the_answer_is_a_wav(self):
        data, name = srv.synthesize("Very well, sir.", self.root / "r.wav", "ref", self.root, speed=0.93)
        self.assertEqual(name, "fake")
        self.assertEqual(self.model.calls[-1]["speed"], 0.93)
        self.assertTrue(self.model.calls[-1]["remove_silence"])
        with wave.open(io.BytesIO(data), "rb") as w:
            self.assertEqual((w.getsampwidth(), w.getframerate(), w.getnframes()), (2, 24_000, 2400))

    def test_without_a_speed_f5_runs_at_its_own(self):
        srv.synthesize("Very well, sir.", self.root / "r.wav", "ref", self.root)
        self.assertEqual(self.model.calls[-1]["speed"], 1.0)


class RoundTrip(unittest.TestCase):
    """The HTTP route, on a port the OS picks, with F5 replaced."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        make_profile(root, [
            {"id": "import-1", "text": STATEMENT, "file": "line-import-1.wav"},
            {"id": "import-2", "text": QUESTION, "file": "line-import-2.wav"},
        ], {
            "line-import-1.wav": [(0.1, 0.0), (6.8, 0.3), (0.1, 0.0)],
            "line-import-2.wav": [(0.1, 0.0), (6.8, 0.3), (0.1, 0.0)],
        })
        self.model = FakeModel()
        self.saved = (srv.model_for, srv.padded_reference, srv.Handler.profiles)
        srv.model_for = lambda folder: (self.model, "fake")
        srv.padded_reference = lambda path: path
        srv.Handler.profiles = root
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        srv.model_for, srv.padded_reference, srv.Handler.profiles = self.saved
        self.tmp.cleanup()

    def post(self, body: dict) -> tuple[int, bytes]:
        req = urllib.request.Request(f"{self.base}/synthesize", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                return res.status, res.read()
        except urllib.error.HTTPError as err:
            return err.code, err.read()

    def test_an_old_request_is_answered_as_before(self):
        status, data = self.post({"text": "Very well, sir.", "profile": "jarvis"})
        self.assertEqual(status, 200)
        self.assertEqual(data[:4], b"RIFF")
        call = self.model.calls[-1]
        self.assertEqual(call["speed"], 1.0)
        self.assertTrue(call["ref_file"].endswith("line-import-1.wav"))

    def test_a_question_gets_its_reference_and_its_speed(self):
        status, _ = self.post({"text": "Shall I open it?", "profile": "jarvis", "speed": 0.98, "style": "question"})
        self.assertEqual(status, 200)
        call = self.model.calls[-1]
        self.assertTrue(call["ref_file"].endswith("line-import-2.wav"))
        ratio = srv.choose_reference(srv.Handler.profiles / "jarvis", style="question")["pace_ratio"]
        self.assertAlmostEqual(call["speed"], 0.98 * ratio, places=6)

    def test_a_bad_speed_is_a_400_and_nothing_is_synthesised(self):
        status, body = self.post({"text": "x", "profile": "jarvis", "speed": "fast"})
        self.assertEqual(status, 400)
        self.assertIn(b"speed", body)
        self.assertEqual(self.model.calls, [])

    def test_the_profile_route_names_a_reference_per_style(self):
        with urllib.request.urlopen(f"{self.base}/profile/jarvis", timeout=10) as res:
            body = json.loads(res.read())
        self.assertEqual(body["reference"]["file"], "line-import-1.wav")
        self.assertEqual(body["references"]["statement"]["file"], "line-import-1.wav")
        self.assertEqual(body["references"]["question"]["file"], "line-import-2.wav")
        self.assertEqual(body["references"]["exclaim"]["file"], "line-import-1.wav")


if __name__ == "__main__":
    unittest.main()
