"""Tests of the lyrics catalogue lookup. Nothing here reaches the network: the catalogue is a function."""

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
        self.assertIsNone(lc.find("某人《明月千里寄相思》", heard(0.0, breaks={8: 15.0}), opener=catalogue([{"id": 3, "syncedLyrics": ENTRY}]), log=notes.append))
        self.assertIn("nothing that fits", notes[-1])

    def test_a_catalogue_that_cannot_be_reached_is_no_answer(self):
        def down(request, timeout=None):
            raise OSError("no network")

        self.assertIsNone(lc.find("某人《明月千里寄相思》", heard(0.0), opener=down, log=lambda message: None))

    def test_lines_as_lrc(self):
        self.assertEqual(lc.render_lrc([(75.5, 80.0, "一句"), (0.0, 1.0, "头")]), "[01:15.50]一句\n[00:00.00]头\n")
        self.assertEqual([(line.start, line.text) for line in lc.parse_lrc("[01:15.50]一句\n[00:02.0][00:01]两次\nno tag")],
                         [(1.0, "两次"), (2.0, "两次"), (75.5, "一句")])


if __name__ == "__main__":
    unittest.main()
