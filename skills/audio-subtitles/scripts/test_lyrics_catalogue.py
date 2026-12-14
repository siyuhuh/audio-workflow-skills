"""Tests of the lyrics catalogue lookup. Nothing here reaches the network: the catalogue is a function."""

from __future__ import annotations

import io
import json
import unittest

import lyrics_catalogue as lc

# A song as its catalogue entry has it: a line every four seconds from 0:20.
WORDS = [
    "夜色茫茫罩四周", "天边新月如钩", "回忆往事恍如梦", "重寻梦境何处求",
    "人隔千里路悠悠", "未曾遥问心已愁", "请明月代问候", "思念的人儿泪常流",
    "月色朦朦夜未尽", "周遭寂寞宁静", "桌上寒灯光不明", "伴我独坐苦孤零",
    "人隔千里无音讯", "欲待遥问终无凭", "请明月代传信", "寄我片纸儿慰离情",
]
ENTRY = "[00:00.00]明月千里寄相思 - 某人\n[00:01.00]作词：某人\n" + "\n".join(
    f"[{(20 + 4 * index) // 60:02d}:{(20 + 4 * index) % 60:05.2f}]{text}" for index, text in enumerate(WORDS)
)


OTHER_WORDS = ["我的心里只有你没有他", "你要相信我的情意并不假", "只有你才是我梦想", "只有你才叫我牵挂", "我的心里没有他", "你要相信我的情意并不假"] * 2
OTHER = "\n".join(f"[00:{10 + 5 * index:05.2f}]{text}" for index, text in enumerate(OTHER_WORDS))


def heard(shift: float, words=WORDS, spoil: int = 3, breaks: dict[int, float] | None = None):
    """The song as recognition hears it: every `spoil`-th character wrong, each line `shift` later."""
    lines = []
    extra = 0.0
    for index, text in enumerate(words):
        extra += (breaks or {}).get(index, 0.0)
        wrong = "".join("啊" if place % spoil == 2 else char for place, char in enumerate(text))
        start = 20 + 4 * index + shift + extra
        lines.append((start, start + 3.2, wrong))
    return lines


def catalogue(rows):
    """Stands in for urlopen: answers every query with `rows` and remembers what was asked."""
    asked = []

    class Response(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def opener(request, timeout=None):
        asked.append(request.full_url)
        return Response(json.dumps(rows).encode("utf-8"))

    opener.asked = asked
    return opener


class TitleTest(unittest.TestCase):
    def pairs(self, title):
        return [tuple(query.values()) for query in lc.song_queries(title)]

    def test_the_name_in_quotes_and_the_artist_before_it(self):
        self.assertEqual(self.pairs("经典老歌，梅艳芳《女人花》催人泪下 [HZf26r_DplA]")[:2], [("女人花", "梅艳芳"), ("女人花",)])
        self.assertEqual(self.pairs("《后来》刘若英 MV 1080P")[0], ("后来", "刘若英"))
        self.assertEqual(self.pairs("付笛声、任静经典情歌《知心爱人》，情歌之首")[0], ("知心爱人", "付笛声"))

    def test_artist_and_song_round_a_hyphen_in_either_order(self):
        self.assertEqual(self.pairs("The Beatles - Two Of Us 【4K修复】")[:2], [("Two Of Us", "The Beatles"), ("The Beatles", "Two Of Us")])
        self.assertEqual(self.pairs("陶喆 David Tao – 天天 Close To You (官方完整版MV)")[0], ("天天", "陶喆"))
        self.assertEqual(self.pairs("方大同-爱爱爱  (神级现场Live)")[0], ("爱爱爱", "方大同"))
        # Quotes that hold a line of the song do not come before "artist - song".
        self.assertEqual(self.pairs("方大同 - 特別的人『我們是對方 特別的人』【動態歌詞Lyrics】")[0], ("特別的人", "方大同"))

    def test_two_words_and_a_name_in_brackets(self):
        self.assertIn(("思凡", "林宥嘉"), self.pairs("思凡 林宥嘉 (歌词版)"))
        self.assertEqual(self.pairs("張震嶽 A-Yue【路口】Official Music Video")[0], ("路口", "張震嶽"))

    def test_a_year_and_a_cover_name_the_song(self):
        self.assertEqual(self.pairs("Paul McCartney - Yesterday, 1973")[0], ("Yesterday", "Paul McCartney"))
        self.assertIn(("Creep", "Radiohead"), self.pairs("Billie Eilish - Creep (Radiohead cover)"))
        self.assertIn(("Creep",), self.pairs("Billie Eilish - Creep (Radiohead cover)"))
        self.assertEqual(self.pairs("James Blunt - 1973")[0], ("1973", "James Blunt"))

    def test_a_name_alone_is_asked_last_and_never_for_a_guessed_word(self):
        # Asking "Three" alone brings twenty other songs, which once crowded out the right one.
        self.assertEqual(self.pairs("Twenty Three")[-1], ("Twenty Three",))
        self.assertNotIn(("Three",), self.pairs("Twenty Three"))
        # A Chinese song and singer guessed apart are still asked alone, after the pair.
        pairs = self.pairs("思凡 林宥嘉 (歌词版)")
        self.assertLess(pairs.index(("思凡 林宥嘉",)), pairs.index(("思凡",)))
        pairs = self.pairs("City of Stars - Laufey (La La Land cover)")
        self.assertLess(pairs.index(("City of Stars Laufey",)), pairs.index(("City of Stars",)))

    def test_what_a_file_name_adds_is_dropped(self):
        self.assertEqual(lc.strip_file_parts("毛宁 涛声依旧 [S8XyCNtqucg]_(Vocals)_model_bs_roformer_ep_317"), "毛宁 涛声依旧")
        self.assertEqual(lc.strip_file_parts("一念之間 [wMTLiRY-kR0].preview"), "一念之間")


class FitTest(unittest.TestCase):
    def test_the_same_recording_fits_and_gives_its_shift(self):
        result = lc.fit(heard(7.5), lc.parse_lrc(ENTRY))
        self.assertTrue(result.good, result)
        self.assertAlmostEqual(result.shift, 7.5, delta=0.5)
        self.assertEqual(result.anchors, len(WORDS))

    def test_traditional_and_simplified_are_the_same_words(self):
        entry = ENTRY.replace("梦", "夢").replace("寻", "尋").replace("处", "處")
        self.assertGreater(lc.fit(heard(0.0), lc.parse_lrc(entry), lc.simplifier()).likeness, 0.6)

    def test_another_song_does_not_fit(self):
        other = "\n".join(f"[00:{10 + 5 * index:05.2f}]{text}" for index, text in enumerate(
            ["我的心里只有你没有他", "你要相信我的情意并不假", "只有你才是我梦想", "只有你才叫我牵挂", "我的心里没有他", "你要相信我的情意并不假"] * 2
        ))
        self.assertFalse(lc.fit(heard(0.0), lc.parse_lrc(other)).good)

    def test_a_recording_cut_differently_does_not_fit(self):
        # The second half comes fifteen seconds later than in the catalogue: a longer bridge.
        self.assertFalse(lc.fit(heard(0.0, breaks={8: 15.0}), lc.parse_lrc(ENTRY)).good)

    def test_too_little_heard_is_not_enough(self):
        self.assertFalse(lc.fit(heard(0.0)[:4], lc.parse_lrc(ENTRY)).good)


class ReadAlongTest(unittest.TestCase):
    def test_lines_are_put_where_their_words_were_heard(self):
        reading, lines = lc.read_along(heard(0.0, spoil=6, breaks={8: 15.0}), WORDS)
        self.assertTrue(reading.good, reading)
        self.assertEqual([text for _, _, text in lines], WORDS)
        for index, (start, end, _) in enumerate(lines):
            self.assertAlmostEqual(start, 20 + 4 * index + (15.0 if index >= 8 else 0.0), delta=0.5)
            self.assertGreater(end, start)

    def test_a_chorus_sung_once_more_is_shown_again(self):
        # The last four lines are sung twice; the entry writes them once.
        song = heard(0.0, words=WORDS + WORDS[12:], spoil=6)
        reading, lines = lc.read_along(song, WORDS)
        self.assertTrue(reading.good, reading)
        self.assertEqual([text for _, _, text in lines], WORDS + WORDS[12:])
        self.assertAlmostEqual(lines[-1][0], 20 + 4 * 19, delta=0.5)

    def test_a_line_not_heard_between_two_that_were_is_kept(self):
        song = [line for index, line in enumerate(heard(0.0, spoil=6)) if index != 5]
        _, lines = lc.read_along(song, WORDS)
        self.assertEqual([text for _, _, text in lines], WORDS)
        self.assertTrue(lines[4][0] < lines[5][0] < lines[6][0])

    def test_another_song_is_not_read_along(self):
        self.assertFalse(lc.read_along(heard(0.0, spoil=6), lc.entry_texts({"syncedLyrics": OTHER}))[0].good)

    def test_a_song_sung_in_part_is_not_enough(self):
        # A medley sings the first nine lines of this song and then goes on with another one.
        other = [(60 + 4 * index, 63.2 + 4 * index, text) for index, text in enumerate(OTHER_WORDS[:3])]
        reading, _ = lc.read_along(heard(0.0, spoil=6)[:9] + other, WORDS)
        self.assertGreater(reading.heard, lc.READ_HEARD)
        self.assertGreater(reading.written, lc.READ_WRITTEN)
        self.assertFalse(reading.good, reading)          # the last third of the song is not there

    def test_the_names_of_parts_are_not_lines(self):
        texts = lc.entry_texts({"plainLyrics": "[Chorus]\n(Verse 2)\n副歌：\nChorus x2\nHook me up\n夜色茫茫罩四周\n\n"})
        self.assertEqual(texts, ["Hook me up", "夜色茫茫罩四周"])


class FindTest(unittest.TestCase):
    def test_the_entry_that_fits_is_used_on_this_recordings_clock(self):
        rows = [
            {"id": 1, "trackName": "别的歌", "artistName": "别人", "syncedLyrics": "[00:10.00]完全不一样的一首歌\n[00:15.00]没有一句相同"},
            {"id": 2, "trackName": "明月千里寄相思", "artistName": "某人", "syncedLyrics": None},
            {"id": 3, "trackName": "明月千里寄相思", "artistName": "某人", "syncedLyrics": ENTRY},
        ]
        opener = catalogue(rows)
        notes = []
        found = lc.find("某人《明月千里寄相思》高清MV [abcdefghijk]", heard(-3.0), 120.0, opener=opener, log=notes.append)
        self.assertIsNotNone(found, notes)
        lines, info = found
        self.assertEqual((info["provider"], info["id"]), ("lrclib", 3))
        self.assertAlmostEqual(info["shift_seconds"], -3.0, delta=0.5)
        self.assertEqual([text for _, _, text in lines], WORDS)        # the heading and the credit are not sung
        self.assertAlmostEqual(lines[0][0], 17.0, delta=0.5)
        self.assertTrue(all(end > start for start, end, _ in lines))
        self.assertEqual(len(opener.asked), 1)                           # the first question was enough
        self.assertIn("track_name=%E6%98%8E%E6%9C%88", opener.asked[0])
        self.assertIn("artist_name=%E6%9F%90%E4%BA%BA", opener.asked[0])

    def test_nothing_that_fits_keeps_the_recognised_lyrics(self):
        notes = []
        self.assertIsNone(lc.find("某人《明月千里寄相思》", heard(0.0), opener=catalogue([{"id": 4, "syncedLyrics": OTHER}]), log=notes.append))
        self.assertIn("nothing that fits", notes[-1])

    def test_a_recording_with_other_timing_lends_its_words(self):
        # A concert: the second half fifteen seconds later than the catalogue's recording.
        notes = []
        found = lc.find("某人《明月千里寄相思》现场", heard(2.0, spoil=6, breaks={8: 15.0}), 140.0,
                        opener=catalogue([{"id": 3, "trackName": "明月千里寄相思", "syncedLyrics": ENTRY}]), log=notes.append)
        self.assertIsNotNone(found, notes)
        lines, info = found
        self.assertEqual(info["timing"], "recognised")
        self.assertNotIn("shift_seconds", info)
        self.assertEqual([text for _, _, text in lines], WORDS)
        self.assertAlmostEqual(lines[0][0], 22.0, delta=0.5)
        self.assertAlmostEqual(lines[8][0], 20 + 4 * 8 + 2.0 + 15.0, delta=0.5)
        self.assertIn("read along", notes[-1])

    def test_plain_lyrics_are_read_along(self):
        plain = "明月千里寄相思\n\n[Verse 1]\n" + "\n".join(WORDS[:8]) + "\n副歌：\n" + "\n".join(WORDS[8:])
        rows = [{"id": 5, "trackName": "明月千里寄相思", "syncedLyrics": None, "plainLyrics": plain},
                {"id": 6, "trackName": "明月千里寄相思", "instrumental": True, "plainLyrics": None}]
        found = lc.find("某人《明月千里寄相思》", heard(0.0, spoil=6), 120.0, opener=catalogue(rows), log=lambda message: None)
        self.assertIsNotNone(found)
        lines, info = found
        self.assertEqual((info["id"], info["timing"]), (5, "recognised"))
        self.assertEqual([text for _, _, text in lines], WORDS)

    def test_an_answer_cut_off_on_the_way_is_asked_again(self):
        import http.client

        calls = []
        good = catalogue([{"id": 3, "syncedLyrics": ENTRY}])

        def flaky(request, timeout=None):
            calls.append(request.full_url)
            if len(calls) == 1:
                raise http.client.IncompleteRead(b"[{", 100)
            return good(request, timeout)

        self.assertEqual([row["id"] for row in lc.ask({"track_name": "明月千里寄相思"}, flaky)], [3])
        self.assertEqual(len(calls), 2)

    def test_a_catalogue_that_cannot_be_reached_is_no_answer(self):
        def down(request, timeout=None):
            raise OSError("no network")

        self.assertIsNone(lc.find("某人《明月千里寄相思》", heard(0.0), opener=down, log=lambda message: None))

    def test_lines_as_lrc(self):
        self.assertEqual(lc.render_lrc([(75.5, 80.0, "一句"), (0.0, 1.0, "头")]), "[01:15.50]一句\n[00:00.00]头\n")
        self.assertEqual([(line.start, line.text) for line in lc.parse_lrc("[01:15.50]一句\n[00:02.0][00:01]两次\nno tag")],
                         [(1.0, "两次"), (2.0, "两次"), (75.5, "一句")])


class WordTimesTest(unittest.TestCase):
    def test_pieces_give_the_line_back(self):
        self.assertEqual(lc.pieces("宁愿我哭泣 不让我"), [
            ("宁", "宁"), ("愿", "愿"), ("我", "我"), ("哭", "哭"), ("泣 ", "泣"), ("不", "不"), ("让", "让"), ("我", "我")])
        self.assertEqual(lc.pieces("Merry Christmas, Mr. Lawrence"),
                         [("Merry ", "merry"), ("Christmas, ", "christmas"), ("Mr. ", "mr"), ("Lawrence", "lawrence")])
        self.assertEqual("".join(piece for piece, _ in lc.pieces("“你好”，再见！")), "“你好”，再见！")

    def test_words_take_the_time_they_were_heard(self):
        lines = [(10.0, 16.0, "你是我最苦涩的等待")]
        heard = [(10.2, 10.6, "你"), (10.6, 11.0, "是"), (11.0, 11.8, "我"), (11.8, 12.3, "最"),
                 (12.3, 12.9, "苦涩"), (12.9, 13.5, "的"), (13.5, 14.2, "等待")]
        words = lc.word_times(lines, heard)[0]
        self.assertEqual([piece for _, _, piece in words], list("你是我最苦涩的等待"))
        self.assertEqual(words[0][:2], (10.2, 10.6))
        self.assertEqual(words[4][:2], (12.3, 12.6))  # a word of two characters shares its time
        self.assertEqual(words[-1][:2], (13.85, 14.2))
        self.assertTrue(all(a[0] <= b[0] for a, b in zip(words, words[1:])))

    def test_words_not_heard_share_the_time_between(self):
        # Recognition misheard 苦涩 as 哭色: the two take the time between 最 and 的.
        heard = [(0.0, 0.5, "你是"), (0.5, 1.0, "我最"), (1.0, 2.0, "哭色"), (2.0, 2.5, "的等"), (2.5, 3.0, "待")]
        words = lc.word_times([(0.0, 5.0, "你是我最苦涩的等待")], heard, lc.simplifier())[0]
        self.assertAlmostEqual(words[4][0], 1.0, places=2)
        self.assertAlmostEqual(words[5][0], 1.5, places=2)
        self.assertAlmostEqual(words[6][0], 2.0, places=2)

    def test_a_line_mostly_not_heard_keeps_line_timing(self):
        heard = [(0.0, 0.5, "你是"), (0.5, 1.0, "别的歌词")]
        self.assertIsNone(lc.word_times([(0.0, 5.0, "你是我最苦涩的等待")], heard)[0])

    def test_a_word_heard_in_another_line_is_not_used(self):
        # The same words are sung again a minute later; only the time inside the line counts.
        lines = [(0.0, 4.0, "一二三四"), (60.0, 64.0, "五六七八")]
        heard = [(60.5, 61.0, "一二"), (61.0, 61.5, "三四")]
        self.assertEqual(lc.word_times(lines, heard), [None, None])

    def test_enhanced_lrc(self):
        words = [(1.0, 1.5, "泣 "), (2.0, 2.4, "不"), (2.4, 3.0, "让")]
        self.assertEqual(lc.worded_lrc_line(0.9, words), "[00:00.90]<00:01.00>泣 <00:01.50><00:02.00>不<00:02.40>让<00:03.00>")
        self.assertEqual(lc.lrc_clock(59.999), "01:00.00")
        lines = lc.parse_lrc("[00:00.90]<00:01.00>泣 <00:01.50><00:02.00>不<00:02.40>让<00:03.00>\n")
        self.assertEqual([(line.start, line.text) for line in lines], [(0.9, "泣 不让")])


if __name__ == "__main__":
    unittest.main()
