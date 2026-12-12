"""Offline: python3 -B voice/test_speech_models.py"""

import fcntl
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import speech_models as models

script = Path(__file__).resolve().parents[1] / "scripts/speech-models.py"
spec = importlib.util.spec_from_file_location("installer", script)
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class SpeechModels(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())) / "shared cache"
        self.enterContext(patch.dict(os.environ, {models.CACHE_ENV: str(self.root), 'HOME': str(self.root.parent)}))
        self.addCleanup(signal.signal, signal.SIGTERM, signal.getsignal(signal.SIGTERM))
        self.files = {}
        pins = {}
        for repo, (revision, assets) in models.MODELS.items():
            fake = []
            for asset in assets:
                data = f"{repo}:{asset.name}".encode()
                self.files[f"https://huggingface.co/{repo}/resolve/{revision}/{asset.name}"] = data
                fake.append(models.Asset(asset.name, len(data), hashlib.sha256(data).hexdigest()))
            pins[repo] = (revision, fake)
        self.enterContext(patch.dict(models.MODELS, pins))
        self.enterContext(patch.object(installer, "CHUNK", 8))
        self.fetch = self.enterContext(patch.object(installer, "urlopen", side_effect=lambda url, timeout: io.BytesIO(self.files[url])))

    def cli(self, action, expected=0, *flags):
        output = io.StringIO()
        with patch.object(sys, "argv", [str(script), action, *flags]), patch.object(sys, "stdout", output):
            result = installer.main()
        self.assertEqual(result, expected, output.getvalue())
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(events[-1]["event"], {0: "ready", 1: "error", 130: "cancelled"}[expected])
        return events

    def test_interactive_install_requires_consent_and_stops_at_package_failure(self):
        work = self.root.parent
        uv = work / 'uv'
        uv.write_text('#!/bin/sh\necho "$@" >> calls\nexit "$RESULT"\n')
        uv.chmod(0o700)
        python = work / 'voice/.venv/bin/python'
        python.parent.mkdir(parents=True)
        python.write_text('#!/bin/sh\necho "$@" >> calls\n')
        python.chmod(0o700)

        def setup(answer, status=0):
            return subprocess.run(['/bin/sh', script.with_name('setup-speech.sh')], cwd=work,
                                  env={'PATH': str(work), 'RESULT': str(status)},
                                  input=answer, capture_output=True, text=True).returncode

        calls = work / 'calls'
        for answer in ['', 'n\n', 'maybe\n']:
            self.assertEqual(setup(answer), 0)
            self.assertFalse(calls.exists())
        self.assertEqual(setup('yes\n', 17), 17)
        self.assertEqual(calls.read_text(), 'sync --frozen --project voice\n')
        calls.unlink()
        self.assertEqual(setup('\n'), 0)
        self.assertEqual(calls.read_text().splitlines(), ['sync --frozen --project voice',
                         '-I -B scripts/speech-models.py install --terminal'])

    def test_terminal_install_progress_does_not_change_settings_protocol(self):
        output = io.StringIO()
        with patch.object(sys, 'argv', [str(script), 'install', '--terminal']), patch.object(sys, 'stdout', output):
            self.assertEqual(installer.main(), 0)
        self.assertIn('100%  verified', output.getvalue())
        self.assertTrue(output.getvalue().endswith('Voice is ready.\n'))
        self.cli('verify')

    def test_install_progress_reuse_and_read_only_check(self):
        self.cli("verify", 1)
        self.assertFalse(self.root.exists())
        self.fetch.assert_not_called()
        events = self.cli("install")
        counts = [e["bytes"] for e in events]
        self.assertEqual(counts, sorted(counts))
        self.assertEqual(counts[-1], sum(map(len, self.files.values())))
        self.assertEqual([c.args[0] for c in self.fetch.call_args_list], list(self.files))
        self.fetch.reset_mock()
        self.cli("install")
        self.cli("verify")
        self.fetch.assert_not_called()
        for repo in models.MODELS:
            self.assertEqual(Path(models.verified_source(repo)), models.directory(self.root, repo))

    def test_optional_voice_checked_at_playback_and_not_required_for_startup(self):
        self.cli('install')
        heart = models.verified_source(models.KOKORO, voice='af_heart')
        michael = Path(models.verified_source(models.KOKORO, voice='am_michael'))
        self.assertNotEqual(str(michael), heart)
        self.assertEqual(models.playback_voice(models.call_voice('am_michael')), str(michael))
        for choice in (None, [], '../am_michael', 'other', str(michael)):
            self.assertEqual(models.call_voice(choice), 'af_heart')
        for state in ('missing', 'corrupt', 'link'):
            self.fetch.reset_mock()
            if state == 'corrupt':
                michael.write_bytes(b'x' * michael.stat().st_size)
            else:
                michael.unlink()
                if state == 'link':
                    michael.symlink_to(heart)
            self.cli('verify')
            models.verified_source(models.KOKORO)
            with self.assertRaises(ValueError):
                models.verified_source(models.KOKORO, voice='am_michael')
            self.assertEqual(models.playback_voice('am_michael'), heart)
            self.fetch.assert_not_called()
            self.cli('repair')
            self.assertEqual(self.fetch.call_count, 1)
            self.assertEqual(models.playback_voice('am_michael'), str(michael))

    def test_corrupt_voice_rejected_and_only_bad_file_repaired(self):
        self.cli("install")
        voice = Path(models.verified_source(models.KOKORO, voice="af_heart"))
        voice.write_bytes(b"x" * voice.stat().st_size)
        self.fetch.reset_mock()
        for name in (None, "af_heart", "other"):
            with self.assertRaises(ValueError):
                models.verified_source(models.KOKORO, voice=name)
        self.cli("verify", 1)
        self.fetch.assert_not_called()
        self.cli("repair")
        self.assertEqual(self.fetch.call_count, 1)
        self.assertEqual(voice.read_bytes(), self.files[self.fetch.call_args.args[0]])
        self.cli("verify")

    def test_failed_repair_preserves_old_revision_and_other_good_files(self):
        self.cli("install")
        old = Path(models.verified_source(models.PARAKEET)) / "model.safetensors"
        before = old.read_bytes()
        _, assets = models.MODELS[models.PARAKEET]
        models.MODELS[models.PARAKEET] = ("a" * 40, assets)
        path = models.directory(self.root, models.PARAKEET)
        path.mkdir(parents=True)
        config = path / "config.json"
        config.write_bytes(old.with_name("config.json").read_bytes())
        for bad in (b"", b"x" * len(before), before + b"!"):
            self.fetch.side_effect = [io.BytesIO(bad)]
            self.assertEqual(self.cli("repair", 1)[-1]["code"], "integrity")
            self.assertEqual(old.read_bytes(), before)
            self.assertEqual(list(path.iterdir()), [config])
            with self.assertRaises(ValueError):
                models.verified_source(models.PARAKEET)

    def test_sigterm_mid_download_cleans_staging(self):
        class Interrupted(io.BytesIO):
            def read(self, size):
                if self.tell():
                    signal.raise_signal(signal.SIGTERM)
                return super().read(size)

        self.fetch.side_effect = [Interrupted(b"partial bytes")]
        events = self.cli("install", 130)
        self.assertEqual(events[-2]["event"], "downloading")
        self.assertEqual(list(models.directory(self.root, models.PARAKEET).iterdir()), [])

    def test_unverified_extra_weight_and_link_refused(self):
        self.cli("install")
        path = Path(models.verified_source(models.KOKORO))
        extra = path / "extra.safetensors"
        extra.touch()
        with self.assertRaises(ValueError):
            models.verified_source(models.KOKORO)
        extra.unlink()
        config = path / "config.json"
        config.rename(extra.with_suffix(".bak"))
        config.symlink_to(extra.with_suffix(".bak"))
        self.cli("verify", 1)

    def test_no_unpinned_fallback(self):
        os.environ[models.CACHE_ENV] = ""
        with self.assertRaises(ValueError):
            models.verified_source(models.PARAKEET)
        del os.environ[models.CACHE_ENV]
        with self.assertRaises(ValueError):
            models.verified_source(models.PARAKEET)
        self.cli('install')
        self.assertTrue(Path(models.verified_source(models.PARAKEET)).is_relative_to(Path.home() / '.cache/cue/speech'))

    def test_cache_link_and_parallel_writer_refused(self):
        self.root.mkdir()
        link = self.root.with_name('alias')
        link.symlink_to(self.root)
        with patch.dict(os.environ, {models.CACHE_ENV: str(link)}):
            self.cli('install', 1)
        fd = os.open(self.root, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            self.cli('repair', 1)
        finally:
            os.close(fd)
        self.fetch.assert_not_called()
        self.cli('repair')

    def test_update_reuses_other_model_and_leaves_old_revision(self):
        self.cli('install')
        old = Path(models.verified_source(models.KOKORO)) / 'config.json'
        before = old.read_bytes()
        revision, assets = models.MODELS[models.KOKORO]
        models.MODELS[models.KOKORO] = ('a' * 40, assets)
        self.files = {url.replace(revision, 'a' * 40): data for url, data in self.files.items()}
        self.fetch.reset_mock()
        self.cli('update', 1, '--offline')
        self.fetch.assert_not_called()
        self.cli('update')
        self.cli('verify')
        self.assertEqual(self.fetch.call_count, len(assets))
        self.assertEqual(old.read_bytes(), before)
        self.assertNotEqual(Path(models.verified_source(models.KOKORO)), old.parent)

    def test_legacy_snapshot_reused_only_if_verified_and_never_changed(self):
        hub = Path.home() / '.cache/huggingface/hub' / ('models--' + models.PARAKEET.replace('/', '--'))
        snapshot = hub / 'snapshots' / 'old'
        snapshot.mkdir(parents=True)
        blob = hub / 'blobs' / 'old'
        blob.parent.mkdir()
        config, weights, *_ = self.files.values()
        blob.write_bytes(weights)
        (snapshot / 'model.safetensors').symlink_to(blob)
        stale = snapshot / 'config.json'
        stale.write_bytes(b'x' * len(config))
        self.cli('install')
        self.assertEqual(self.fetch.call_count, len(self.files) - 1)
        self.assertEqual(stale.read_bytes(), b'x' * len(config))
        self.assertEqual(blob.read_bytes(), weights)
        blob.unlink()
        self.cli('verify')


if __name__ == "__main__":
    unittest.main()
