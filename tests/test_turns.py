import unittest
from types import SimpleNamespace

from backend.turns import speaker_turns, timed_units


def segment(text, words, start=0.0, end=40.0):
    return SimpleNamespace(text=text, start=start, end=end,
                           words=[SimpleNamespace(start=s, end=e, word=t) for s, e, t in words])


class SpeakerTurnTests(unittest.TestCase):
    def test_split_silence_and_merge_one_phrase_across_whisper_segments(self):
        units = []
        for source in [
            segment(" Делай вид.", [(17.95, 18.43, " Делай"), (18.43, 18.55, " вид.")]),
            segment(" Делай. Ни о чём.", [(19.39, 20.15, " Делай."), (30.57, 30.91, " Ни"),
                                            (30.91, 31.09, " о"), (31.09, 31.69, " чём.")]),
        ]:
            aligned, accurate = timed_units(source, "Богдан", 0, 70)
            self.assertTrue(accurate)
            units.extend(aligned)
        units.extend(timed_units(segment(" О чём ты?", [(28.03, 29.23, " О чём ты?")]), "Саша", 1, 70)[0])
        result = speaker_turns(units)
        self.assertEqual([(s["speaker"], s["text"]) for s in result], [
            ("Богдан", "Делай вид. Делай."), ("Саша", "О чём ты?"), ("Богдан", "Ни о чём.")])
        self.assertEqual((result[0]["start"], result[0]["end"]), (17.95, 20.15))
        self.assertEqual((result[2]["start"], result[2]["end"]), (30.57, 31.69))

    def test_another_speakers_short_reply_blocks_joining_across_a_short_pause(self):
        a = timed_units(segment(" Yes. Sure.", [(1, 1.3, " Yes."), (1.9, 2.1, " Sure.")]), "A", 0, 10)[0]
        for start in (1.3, 1.4):
            with self.subTest(reply_start=start):
                b = timed_units(segment(" What?", [(start, 1.7, " What?")]), "B", 1, 10)[0]
                self.assertEqual([s["speaker"] for s in speaker_turns(a + b)], ["A", "B", "A"])

    def test_simultaneous_speech_remains_overlapping_without_word_by_word_fragmentation(self):
        a = timed_units(segment(" Still speaking.", [(1, 2, " Still"), (2, 3, " speaking.")]), "A", 0, 10)[0]
        b = timed_units(segment(" Interrupting!", [(1.5, 2.3, " Interrupting!")]), "B", 1, 10)[0]
        result = speaker_turns(a + b)
        self.assertEqual(len(result), 2)
        self.assertEqual(result[0]["text"], "Still speaking.")
        self.assertGreater(result[0]["end"], result[1]["start"])
        self.assertEqual((result[1]["start"], result[1]["end"]), (1.5, 2.3))

    def test_invalid_or_incomplete_word_alignment_preserves_the_whole_segment(self):
        for words in [[], [(0, 1, " Lost")], [(float("nan"), 1, " Keep all words.")],
                      [(2, 1, " Keep all words.")], [(100, 101, " Keep all words.")],
                      [(3, 4, " Keep"), (1, 2, " all words.")]]:
            with self.subTest(words=words):
                units, accurate = timed_units(segment(" Keep all words.", words, start=1, end=5), "A", 0, 10)
                self.assertFalse(accurate)
                result = speaker_turns(units)
                self.assertEqual(result, [{"start": 1, "end": 5, "text": "Keep all words.", "speaker": "A", "track": 0}])

    def test_words_and_punctuation_are_preserved_in_languages_without_spaces(self):
        source = segment("你好，世界。", [(1, 1.2, "你好，"), (1.2, 1.5, "世界。")])
        units, accurate = timed_units(source, "A", 0, 10)
        self.assertTrue(accurate)
        self.assertEqual(speaker_turns(units)[0]["text"], source.text)

    def test_long_speech_is_bounded_and_never_loses_or_duplicates_words(self):
        words = [(i, i + 0.5, f" word{i}") for i in range(90)]
        text = "".join(w[2] for w in words)
        units, accurate = timed_units(segment(text, words, end=90), "A", 0, 90)
        self.assertTrue(accurate)
        result = speaker_turns(units)
        self.assertGreater(len(result), 1)
        self.assertEqual(" ".join(s["text"] for s in result), text.strip())
        self.assertTrue(all(s["end"] - s["start"] <= 30 for s in result))


if __name__ == "__main__":
    unittest.main()
