"""Offline tests for sung-language detection and mixed-language word joining."""
from __future__ import annotations

import importlib.util
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch

import generate_subtitles as pipeline


def probabilities(**values: float) -> list[tuple[str, float]]:
    return sorted(values.items(), key=lambda item: item[1], reverse=True)


def word(text: str, start: float, end: float, probability: float = 0.9) -> SimpleNamespace:
    return SimpleNamespace(word=text, start=start, end=end, probability=probability)


class TitleHintTests(unittest.TestCase):
    def test_script_of_the_title(self):
        cases = {
            "圣诞结 陈奕迅 (歌词版) [AlOPEe2Q-q4]": "zh",
            "【4K修復】 陶喆 《二十二》 華語R&B神級現場 （Soul Power） [xFtScbZwRHk]": "zh",
            "周杰倫・告白氣球": "zh",
            "残酷な天使のテーゼ": "ja",
            "아이유 좋은 날": "ko",
            "Twenty-Two [2G_Pnakzdc0]": None,
            "": None,
        }
        for title, expected in cases.items():
            with self.subTest(title=title):
                self.assertEqual(pipeline.title_language_hint(title), expected)


class ChooseLanguageTests(unittest.TestCase):
    def test_title_overrides_an_unsure_unrelated_language(self):
        windows = [probabilities(cy=0.6, la=0.17, en=0.13), probabilities(cy=0.55, zh=0.2, en=0.1)]
        language, _, detail = pipeline.choose_song_language(windows, "zh")
        self.assertEqual(language, "zh")
        self.assertEqual(detail["chosen_by"], "title")

    def test_clear_audio_beats_the_title(self):
        windows = [probabilities(en=0.96, zh=0.02)] * 3
        language, probability, detail = pipeline.choose_song_language(windows, "zh")
        self.assertEqual(language, "en")
        self.assertAlmostEqual(probability, 0.96)
        self.assertEqual(detail["chosen_by"], "audio")

    def test_kanji_title_does_not_override_japanese(self):
        windows = [probabilities(ja=0.55, zh=0.35)]
        self.assertEqual(pipeline.choose_song_language(windows, "zh")[0], "ja")

    def test_windows_are_averaged_without_a_hint(self):
        windows = [probabilities(zh=0.9, en=0.1), probabilities(cy=0.7, zh=0.3), probabilities(zh=0.95, en=0.05)]
        language, probability, detail = pipeline.choose_song_language(windows, None)
        self.assertEqual(language, "zh")
        self.assertAlmostEqual(probability, (0.9 + 0.3 + 0.95) / 3)
        self.assertEqual(detail["windows"], 3)
        self.assertEqual(detail["top"][0][0], "zh")


@unittest.skipUnless(importlib.util.find_spec("numpy"), "numpy is not installed")
class DetectLanguageTests(unittest.TestCase):
    def test_windows_spread_over_the_sung_parts(self):
        import numpy as np

        rate = pipeline.LANGUAGE_SAMPLE_RATE
        audio = np.zeros(400 * rate, dtype=np.float32)
        audio[60 * rate:260 * rate] = 1.0  # 200 s of singing after a 60 s intro

        def speech_chunks(samples, _options):
            return [{"start": 60 * rate, "end": 260 * rate}]

        def collect(samples, chunks):
            return [samples[chunk["start"]:chunk["end"]] for chunk in chunks], []

        vad = ModuleType("faster_whisper.vad")
        vad.VadOptions = lambda: None
        vad.get_speech_timestamps = speech_chunks
        vad.collect_chunks = collect
        seen = []

        def detect_language(audio):
            seen.append((len(audio), float(audio.min())))
            return "zh", 0.99, probabilities(zh=0.99, en=0.01)

        model = SimpleNamespace(model=SimpleNamespace(is_multilingual=True), detect_language=detect_language)
        package = sys.modules.get("faster_whisper") or ModuleType("faster_whisper")
        with patch.dict(sys.modules, {"faster_whisper": package, "faster_whisper.vad": vad}):
            language, _, detail = pipeline.detect_song_language(model, audio, "圣诞结")
        self.assertEqual(language, "zh")
        self.assertEqual(detail["windows"], pipeline.LANGUAGE_MAX_WINDOWS)
        # Every window is 30 s of singing; none falls in the intro.
        self.assertTrue(all(length == 30 * rate and minimum == 1.0 for length, minimum in seen))

    def test_english_only_models_skip_detection(self):
        model = SimpleNamespace(model=SimpleNamespace(is_multilingual=False))
        self.assertIsNone(pipeline.detect_song_language(model, [], "圣诞结"))


class WordJoiningTests(unittest.TestCase):
    def cue_texts(self, words):
        return [cue.text for cue in pipeline.cues_from_words(words, 40, 12, 1.0)]

    def test_token_pieces_in_chinese_mode_form_english_words(self):
        words = [word(" M", 0.0, 0.2), word("erry", 0.2, 0.5), word(" Merry", 0.5, 0.9),
                 word(" Christmas", 0.9, 1.4), word(" L", 1.4, 1.5, 0.6), word("on", 1.5, 1.6),
                 word("ely", 1.6, 1.9), word("想", 2.0, 2.2), word("祝", 2.2, 2.4)]
        cues = pipeline.cues_from_words(words, 40, 12, 1.0)
        self.assertEqual([cue.text for cue in cues], ["Merry Merry Christmas Lonely想祝"])
        lonely = cues[0].words[3]
        self.assertEqual((lonely.text, lonely.start, lonely.end, lonely.confidence), ("Lonely", 1.4, 1.9, 0.6))

    def test_spaced_words_and_chinese_are_unchanged(self):
        self.assertEqual(self.cue_texts([word(" Hello", 0, 0.4), word(" world.", 0.4, 0.9)]), ["Hello world."])
        self.assertEqual(self.cue_texts([word("我", 0, 0.2), word("住", 0.2, 0.4), word("的", 0.4, 0.6)]), ["我住的"])

    def test_contractions_join(self):
        self.assertEqual(self.cue_texts([word(" don", 0, 0.2), word("'t", 0.2, 0.3), word(" go", 0.3, 0.6)]),
                         ["don't go"])


if __name__ == "__main__":
    unittest.main()
