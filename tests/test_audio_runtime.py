"""Small decoder regression checks without media models or desktop state."""

import unittest
import tracemalloc
from unittest.mock import patch

import numpy as np

from backend.audio_tracks import decode_track


class AudioRuntimeTests(unittest.TestCase):
    def test_decoded_float32_is_normalized_and_owns_a_writable_buffer(self):
        pcm = np.array([-32768, -1, 0, 1, 32767], dtype="<i2").tobytes()
        with patch("backend.audio_tracks.track_pcm", return_value=iter([pcm[:4], pcm[4:]])):
            audio = decode_track("unused", 0)
        self.assertEqual(audio.dtype, np.float32)
        self.assertTrue(audio.flags.owndata)
        self.assertTrue(audio.flags.writeable)
        np.testing.assert_array_equal(audio, np.array([-32768, -1, 0, 1, 32767], dtype=np.float32) / 32768)
        audio[0] = 0

    def test_normalization_does_not_allocate_a_second_float32_recording(self):
        if tracemalloc.is_tracing():
            self.skipTest("An external profiler already owns tracemalloc")
        chunk = bytes(3200)
        tracemalloc.start()
        try:
            with patch("backend.audio_tracks.track_pcm", return_value=iter([chunk] * 600)):
                audio = decode_track("unused", 0)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        # One PCM buffer plus the float32 output fits under 2x the output size.
        # A separate division result used to raise this peak to about 2.5x.
        self.assertLess(peak, audio.nbytes * 2)


if __name__ == "__main__":
    unittest.main()
