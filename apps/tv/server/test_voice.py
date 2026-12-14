"""Where a song has no singing, and where lyric lines end (find_voice_pauses, line_ends). The same
rule is in Studio (apps/desktop/src/shared/voicePauses.ts); apps/desktop/scripts/test-voice-pauses.mjs
checks that both give the same answers. Run: python3 -m unittest test_voice.py"""
import array
import json
import math
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock

import vocalflow_tv_server as server


def made_up_song(seconds: int, sung: list, rate: int = server.VOICE_RATE):
    """A backing track of noise; the original is the backing plus what its encoding leaves (12 dB
    under it) plus a voice where someone sings. Same numbers as test-voice-pauses.mjs."""
    seed = 12345

    def random() -> float:
        nonlocal seed
        seed = (seed * 1103515245 + 12345) % 2147483648
        return seed / 2147483648 - 0.5

    original, backing = array.array("h"), array.array("h")
    for index in range(seconds * rate):
        t = index / rate
        music = round(random() * 6000)
        residue = round(random() * 1500)
        voice = round(math.sin(index * 0.07) * 6000) if any(a <= t < b for a, b in sung) else 0
        backing.append(music)
        original.append(max(-32768, min(32767, music + residue + voice)))
    return original, backing


class FindVoicePausesTest(unittest.TestCase):
    def test_the_gaps_between_singing_are_found(self) -> None:
        found = server.find_voice_pauses(*made_up_song(60, [(5, 15), (18, 25), (40, 50)]))
        self.assertEqual(found["duration"], 60)
        expected = [(0, 5), (15, 18), (25, 40), (50, 60)]
        self.assertEqual(len(found["pauses"]), len(expected), found["pauses"])
        for (a, b), (x, y) in zip(found["pauses"], expected):
            self.assertLessEqual(abs(a - x), 0.35)
            self.assertLessEqual(abs(b - y), 0.35)

    def test_a_short_gap_is_not_a_pause(self) -> None:
        found = server.find_voice_pauses(*made_up_song(30, [(3, 10), (11.5, 20)]))
        self.assertEqual([[round(a), round(b)] for a, b in found["pauses"]], [[0, 3], [20, 30]])


class LineEndsTest(unittest.TestCase):
    def test_line_ends(self) -> None:
        cases = [
            # the line before the interlude ends with the singing
            ([10, 15, 41], {"duration": 60, "pauses": [[20, 40]]}, [15, 20.3, 53]),
            # too little time left after a short gap
            ([10, 15], {"duration": 30, "pauses": [[12, 14.6]]}, [15, 27]),
            # a line timed in the intro is sung from the intro's end
            ([2, 30], {"duration": 40, "pauses": [[0, 8], [12, 29]]}, [12.3, 40]),
            # a stray line before the singing lasts at most 12 s
            ([2, 30], {"duration": 40, "pauses": [[0, 29.5]]}, [14, 40]),
            # no line lasts longer than 12 s
            ([0, 30], {"duration": 40, "pauses": []}, [12, 40]),
            # the last line ends with the singing
            ([90], {"duration": 100, "pauses": [[95, 100]]}, [95.3]),
            # without the two tracks
            ([1, 20, 22], None, [13, 22, 28]),
        ]
        for starts, voice, expected in cases:
            self.assertEqual([round(end, 6) for end in server.line_ends(starts, voice)], expected, (starts, voice))

    def test_lrc_lines_and_words_end_with_the_singing(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "song.lrc"
            path.write_text("[00:10.00]<00:10.00>你<00:12.00>是<00:19.00>\n[00:41.00]x\n", encoding="utf-8")
            lyrics = server.parse_lrc_lyrics(path, {"duration": 60, "pauses": [[18, 40]]})
        first = lyrics["lines"][0]
        self.assertEqual(first["end"], 18.3)
        self.assertEqual([(w["start"], w["end"]) for w in first["words"]], [(10, 12), (12, 18.3)])
        self.assertEqual(lyrics["lines"][1]["end"], 53)


def write_wav(path: Path, samples: array.array) -> None:
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(server.VOICE_RATE)
        out.writeframes(samples.tobytes())


@unittest.skipUnless(server.FFMPEG, "needs ffmpeg")
class LibraryVoiceTest(unittest.TestCase):
    def test_the_lyrics_route_ends_lines_with_the_singing_and_keeps_the_measure(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            original, backing = made_up_song(60, [(5, 15), (18, 25), (40, 50)])
            write_wav(root / "Song [aaaaaaaaaaa].wav", original)
            write_wav(root / "Song [aaaaaaaaaaa]_(Instrumental)_model.wav", backing)
            (root / "Song [aaaaaaaaaaa].lrc").write_text("[00:05.00]一\n[00:18.00]二\n[00:41.00]三\n", encoding="utf-8")
            library = server.Library(root, root / ".cache")
            library.scan()
            song = library.songs["aaaaaaaaaaa"]
            ends = [line["end"] for line in library.lyrics(song)["lines"]]
            self.assertEqual(ends[0], 17)  # the next line begins before 4 s are left after the gap at 15
            self.assertLess(abs(ends[1] - 25.3), 0.4)  # the interlude from 25 to 40
            self.assertLess(abs(ends[2] - 50.3), 0.4)
            kept = json.loads((root / ".cache" / "voice" / "aaaaaaaaaaa.json").read_text())
            self.assertEqual(len(kept["voice"]["pauses"]), 4)
            with mock.patch.object(server, "decoded_samples", side_effect=AssertionError("measured twice")):
                self.assertEqual([line["end"] for line in library.lyrics(song)["lines"]], ends)


if __name__ == "__main__":
    unittest.main()
