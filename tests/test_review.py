import copy
import queue
import unittest
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

import numpy as np

from backend.review import attach_reviews, compare_track, plan_reviews, segment_reasons


def raw(start=10, end=11, text=" Hello.", words=None, **kwargs):
    return NS(start=start, end=end, text=text, words=words if words is not None else [
        NS(start=start, end=end, word=text, probability=.95)], **kwargs)


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.audio = np.full(16000 * 100, .001, dtype=np.float32)

    def test_quiet_speech_is_not_treated_as_silence(self):
        self.assertEqual(segment_reasons(raw(), self.audio), [])
        self.assertIn('words_in_silence', segment_reasons(raw(), np.zeros_like(self.audio)))

    def test_detects_impossible_gaps_stretched_words_and_repetition(self):
        words = [NS(start=0, end=3, word=' One', probability=.1), NS(start=13, end=14, word=' word.', probability=.2)]
        reasons = segment_reasons(raw(words=words), self.audio)
        self.assertTrue({'word_gaps', 'stretched_word', 'low_confidence'} <= set(reasons))
        self.assertIn('repetition', segment_reasons(raw(text='aaaaaaaaaaaaaaaa'), self.audio))
        self.assertNotIn('word_gaps', segment_reasons(raw(words=[NS(start=0, end=1, word=' Yes.'), NS(start=4, end=5, word=' Sure.')]), self.audio))

    def test_scope_owns_whole_turn_and_does_not_take_touching_neighbor(self):
        baseline = [dict(start=9, end=11, text='Whole turn.'), dict(start=11, end=12, text='Neighbor.')]
        plans = plan_reviews([raw(avg_logprob=-2)], baseline, self.audio)
        self.assertEqual([(p['start'], p['end']) for p in plans], [(9, 11)])

    def test_retry_retains_original_and_restores_global_time(self):
        baseline = [dict(start=50, end=51, text='Original', track=1, speaker='B')]
        snapshot = copy.deepcopy(baseline)
        model = Mock()
        def transcribe(audio, **kwargs):
            self.assertGreaterEqual(len(audio), 60 * 16000)
            self.assertEqual(kwargs['hotwords'], 'RareName')
            self.assertFalse(kwargs['condition_on_previous_text'])
            # Window starts at 20.5; 29.5 seconds in the clip = 50 seconds globally.
            return iter([raw(start=29.5, end=30.5, text=' Alternative.')]), NS()
        model.transcribe.side_effect = transcribe
        budget = [1]
        reviews = compare_track(model, self.audio, [raw(50, 51, avg_logprob=-2)], baseline,
                                {'hotwords': 'RareName'}, 1, 'B', 'en', queue.Queue(), budget)
        self.assertEqual(baseline, snapshot)
        self.assertEqual(budget, [0])
        self.assertEqual(reviews[0]['alternative'][0]['start'], 50)
        self.assertEqual(reviews[0]['status'], 'pending')
        other = dict(start=50, end=51, text='Other voice', track=0, speaker='A')
        attached = attach_reviews(baseline + [other], reviews)
        self.assertEqual([s['text'] for s in attached[0]['original']], ['Original'])

    def test_failed_or_exhausted_retry_preserves_review_and_text(self):
        baseline = [dict(start=10, end=11, text='Keep me', track=0)]
        for budget in ([0], [1]):
            model = Mock(); model.transcribe.side_effect = RuntimeError('test failure')
            reviews = compare_track(model, self.audio, [raw(avg_logprob=-2)], baseline, {}, 0, '', 'en', queue.Queue(), budget)
            self.assertEqual(reviews[0]['alternative'], [])
            self.assertEqual(reviews[0]['status'], 'pending')
            self.assertIn('notice', reviews[0])
            self.assertEqual(baseline[0]['text'], 'Keep me')

    def test_diarized_speaker_boundaries_are_never_erased(self):
        review = dict(id='r', track=0, start=0, end=4, alternative=[dict(start=0, end=4, text='mixed')], status='pending')
        segments = [dict(start=0, end=2, text='A', speaker='A'), dict(start=2, end=4, text='B', speaker='B')]
        result = attach_reviews(segments, [review])
        self.assertEqual(result[0]['alternative'], [])
        self.assertEqual(result[0]['comparison'], 'unavailable')

    def test_progress_counts_only_eligible_budgeted_comparisons_including_failures(self):
        audio = np.ones(300 * 16000, dtype=np.float32)
        plans = [dict(start=0, end=150, reasons=[]), dict(start=170, end=171, reasons=[]),
                 dict(start=200, end=201, reasons=[]), dict(start=240, end=241, reasons=[])]
        for limit, expected in [(0, []), (1, [0, 100]), (2, [0, 50, 50, 100])]:
            events = queue.Queue()
            model = Mock()
            model.transcribe.side_effect = [RuntimeError('test failure'), (iter([]), NS())]
            with patch('backend.review.plan_reviews', return_value=plans):
                reviews = compare_track(model, audio, [], [], {}, 0, '', 'en', events, [limit])
            messages = list(events.queue)
            self.assertIsNone(messages[0]['progress'])
            measured = [m for m in messages if m['progress'] is not None]
            self.assertEqual([m['progress'] for m in measured], expected)
            self.assertEqual(model.transcribe.call_count, limit)
            self.assertEqual(len(reviews), len(plans))
            if measured:
                self.assertIn(f'{limit}/{limit}', measured[-1]['message'])

    def test_reviews_follow_dialogue_time_across_tracks(self):
        segments = [dict(start=20, end=21, text='A', speaker='A', track=0), dict(start=0, end=1, text='B', speaker='B', track=1)]
        reviews = [dict(id=str(i), start=s['start'], end=s['end'], track=s['track'], alternative=[]) for i, s in enumerate(segments)]
        self.assertEqual([r['track'] for r in attach_reviews(segments, reviews)], [1, 0])

    def test_identical_context_windows_are_recognized_once_with_separate_proposals(self):
        audio = np.ones(40 * 16000, dtype=np.float32)
        plans = [dict(start=t, end=t + 1, reasons=['low_confidence']) for t in (2, 10, 30)]
        model = Mock()
        model.transcribe.return_value = (iter([raw(t, t + 1, text=f' Word{t}.') for t in (2, 10, 30)]), NS())
        budget, events = [1], queue.Queue()
        with patch('backend.review.plan_reviews', return_value=plans):
            reviews = compare_track(model, audio, [], [], {}, 0, 'A', 'en', events, budget)
        self.assertEqual(model.transcribe.call_count, 1)
        self.assertEqual(budget, [0])
        self.assertEqual([r['alternative'][0]['text'] for r in reviews], ['Word2.', 'Word10.', 'Word30.'])
        self.assertEqual([r['alternative'][0]['start'] for r in reviews], [2, 10, 30])
        self.assertEqual([e['progress'] for e in list(events.queue) if e['progress'] is not None], [0, 100])

    def test_identical_failed_windows_do_not_repeat_inference(self):
        model = Mock()
        model.transcribe.side_effect = RuntimeError('Shared failure')
        plans = [dict(start=t, end=t + 1, reasons=[]) for t in (2, 10)]
        budget = [20]
        with patch('backend.review.plan_reviews', return_value=plans):
            reviews = compare_track(model, np.ones(40 * 16000), [], [], {}, 0, '', 'en', queue.Queue(), budget)
        self.assertEqual(model.transcribe.call_count, 1)
        self.assertEqual(budget, [19])
        self.assertTrue(all('Shared failure' in review['notice'] for review in reviews))


if __name__ == '__main__':
    unittest.main()
