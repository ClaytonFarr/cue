"""Install or check Cue's shared speech cache. Install, update and repair
reuse verified files. Verify never writes or downloads.
"""

import argparse
import json
import fcntl
import os
import shutil
import signal
import sys
import tempfile
from http.client import HTTPException
from pathlib import Path
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "voice"))
from speech_models import CHUNK, MODELS, cache_root, directory, required, valid


def emit(event, **fields):
    if terminal:
        if event in ('checking', 'downloading', 'verified'):
            print(f"\r{fields['bytes'] * 100 // fields['total']:3}%  {event} {fields['file']:<36}", end='', flush=True)
        else:
            print('\n' + fields.get('message', 'Voice is ready.' if event == 'ready' else 'Voice setup cancelled.'))
        return
    print(json.dumps({"event": event, **fields}), flush=True)


class IntegrityError(ValueError):
    pass


def install_file(repo, revision, dest, asset, progress):
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as staging:
        part = Path(staging) / "download"
        # Older Cue installs used Hugging Face snapshots (links to blobs). Never
        # change those files or trust a revision name instead of checking bytes.
        hub = Path.home() / '.cache/huggingface/hub' / ('models--' + repo.replace('/', '--'))
        for snapshot in (hub / 'snapshots').glob('*'):
            source = (snapshot / asset.name).resolve()
            if source.is_relative_to(hub.resolve()) and source.is_file() and source.stat().st_size == asset.size:
                shutil.copyfile(source, part)
                if valid(part, asset):
                    part.replace(dest)
                    return
                part.unlink()
        url = f"https://huggingface.co/{repo}/resolve/{revision}/{asset.name}"
        with urlopen(url, timeout=30) as response, part.open("xb") as out:
            while chunk := response.read(CHUNK):
                if out.tell() + len(chunk) > asset.size:
                    raise IntegrityError(f"Oversized download: {dest}")
                out.write(chunk)
                progress(out.tell())
        if not valid(part, asset):
            raise IntegrityError(f"Size or SHA-256 mismatch: {dest}")
        part.replace(dest)


def run(root, action, *, offline=False):
    # Separate helpers can share a cache. Lock its directory, not a marker file that
    # would make verification write or leave a stale lock after a killed process.
    if action != 'verify' and not offline:
        directory(root, next(iter(MODELS)))
        root.mkdir(parents=True, exist_ok=True)
    elif not root.exists():
        return check_files(root, True)
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        lock = fcntl.LOCK_SH if action == 'verify' or offline else fcntl.LOCK_EX
        fcntl.flock(fd, lock | fcntl.LOCK_NB)
        return check_files(root, action == 'verify' or offline)
    finally:
        os.close(fd)


def check_files(root, read_only):
    # Startup verifies the base install. Extra voices are verified at playback;
    # a missing or damaged extra must not block dictation or the default voice.
    total = sum(a.size for _, assets in MODELS.values() for a in assets if not read_only or required(a))
    done = 0
    for repo, (revision, assets) in MODELS.items():
        path = directory(root, repo)
        for asset in assets:
            if read_only and not required(asset):
                continue
            dest = path / asset.name
            fields = dict(model=repo, revision=revision, file=asset.name, total=total)
            emit("checking", bytes=done, **fields)
            if not valid(dest, asset):
                if read_only:
                    raise ValueError(f"Missing or corrupt: {dest}; run repair")
                install_file(repo, revision, dest, asset, lambda n: emit("downloading", bytes=done + n, **fields))
            done += asset.size
            emit("verified", bytes=done, **fields)
    return done


terminal = False


def main():
    global terminal
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("install", "update", "verify", "repair"))
    parser.add_argument('--terminal', action='store_true', help='Show progress instead of machine-readable events')
    parser.add_argument("--cache", type=Path, default=cache_root())
    parser.add_argument("--offline", action="store_true", help="Require already verified local speech files")
    args = parser.parse_args()
    terminal = args.terminal
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        done = run(args.cache, args.action, offline=args.offline)
        emit("ready", bytes=done, total=done)
    except KeyboardInterrupt:
        emit("cancelled")
        return 130
    except IntegrityError as exc:
        emit("error", code="integrity", message=str(exc))
        return 1
    except (ValueError, OSError, HTTPException) as exc:
        emit("error", message=str(exc))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
