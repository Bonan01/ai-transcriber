import json
import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend.routers import library


class LibraryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, 'library.json')
        self.patch = patch.object(library, 'LIBRARY_FILE', self.path)
        self.patch.start()
        app = FastAPI(); app.include_router(library.router)
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close(); self.patch.stop(); self.tmp.cleanup()

    def correction(self, **kwargs):
        return self.client.post('/library/corrections', json=dict(decision_id='file:review', original='call Jon',
            confirmed='call John', source='recording.mkv', speaker='A', start=0, end=1, **kwargs))

    def test_only_explicit_dictionary_terms_become_hints(self):
        self.assertEqual(self.correction().status_code, 200)
        self.assertEqual(library.recognition_hints(), '')
        first = self.client.post('/library/terms', json={'text': ' John '}).json()
        again = self.client.post('/library/terms', json={'text': 'john'}).json()
        self.assertEqual(first['id'], again['id'])
        self.assertEqual(library.recognition_hints(), 'John')
        self.client.delete('/library/terms/' + first['id'])
        self.assertEqual(library.recognition_hints(), '')

    def test_decisions_are_idempotent_and_undo_removes_example(self):
        self.correction(); self.correction()
        data = self.client.get('/library').json()
        self.assertEqual(len(data['corrections']), 1)
        self.assertEqual(data['corrections'][0]['suggestions'], ['John'])
        self.client.delete('/library/decisions/file:review')
        self.assertEqual(self.client.get('/library').json()['corrections'], [])

    def test_invalid_data_and_capacity_do_not_silently_discard_entries(self):
        self.assertEqual(self.client.post('/library/terms', json={'text':'   '}).status_code, 422)
        with patch.object(library, 'MAX_TERMS', 1):
            self.client.post('/library/terms', json={'text':'First'})
            self.assertEqual(self.client.post('/library/terms', json={'text':'Second'}).status_code, 409)
        self.assertEqual(library.recognition_hints(), 'First')

    def test_corrupt_library_is_preserved(self):
        with open(self.path, 'w', encoding='utf-8') as f: f.write('{broken')
        self.assertEqual(self.client.post('/library/terms', json={'text':'word'}).status_code, 500)
        with open(self.path, encoding='utf-8') as f: self.assertEqual(f.read(), '{broken')

    def test_hints_stay_within_context_budget(self):
        for index in range(45): self.client.post('/library/terms', json={'text':f'Word{index}'})
        hints = library.recognition_hints()
        self.assertEqual(len(hints.split(', ')), 40)
        self.assertNotIn('Word0,', hints)
        self.assertLessEqual(len(hints), 800)
