"""Pinned Mac speech assets. Only the installer downloads; loaders fail closed."""

from __future__ import annotations

import hashlib
import os
from dataclasses import dataclass
from pathlib import Path

CACHE_ENV = "CUE_SPEECH_MODEL_DIR"
CHUNK = 1024 * 1024
PARAKEET = "mlx-community/parakeet-tdt-0.6b-v3"
KOKORO = "mlx-community/Kokoro-82M-bf16"
DEFAULT_VOICE = "af_heart"
VOICES = {name: f"voices/{name}.safetensors" for name in (DEFAULT_VOICE, "am_michael")}


@dataclass(frozen=True)
class Asset:
    name: str
    size: int
    sha256: str


# huggingface.co/api/models/<repo>?blobs=true: revision and LFS SHA-256.
# Configs are Git blobs: SHA-256 of /resolve/<revision>/config.json after
# matching the Git blob ID. Only the files read by the versions in uv.lock.
MODELS = {
    PARAKEET: ("ed2b7e8c15f9aaa0b5772e2efb986255eaef7e15", (
        Asset("config.json", 244093, "f320f1292511f34ec47f513755fe20fd01dbfc09a925d42730e66059a6e1ef4c"),
        Asset("model.safetensors", 2508288736, "05e01c7f396c298cf7d23f61da7b504adeab698f0aaeafd9c82d198625464592"),
    )),
    KOKORO: ("a71e4d38b236d968966a2002c4c895dbd12b1c3c", (
        Asset("config.json", 2351, "5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f"),
        Asset("kokoro-v1_0.safetensors", 327115152, "4e9ecdf03b8b6cf906070390237feda473dc13327cb8d56a43deaa374c02acd8"),
        Asset(VOICES[DEFAULT_VOICE], 522320, "2c1c733b0e6576c810e268d3e440c21dea4e0f0131a3ba4cfc98d7fe6136d094"),
        Asset(VOICES["am_michael"], 522320, "3940147ded35deba0bb52e8132f89b719298e0520258c34584358aa5a24da2ea"),
    )),
}


def required(asset: Asset) -> bool:
    return asset.name not in VOICES.values() or asset.name == VOICES[DEFAULT_VOICE]


def call_voice(choice: object) -> str:
    return choice if isinstance(choice, str) and choice in VOICES else DEFAULT_VOICE


def directory(root: Path, repo: str) -> Path:
    if not root.is_absolute() or '..' in root.parts or root.is_symlink() or any(c in str(root) for c in "*?[,"):
        raise ValueError(f"{CACHE_ENV} must be an absolute path without glob characters or commas")
    revision, assets = MODELS[repo]
    path = root / revision / repo.split("/")[-1]
    if any(p.is_symlink() for p in (path.parent, path, path / "voices")):
        raise ValueError(f"Unexpected directory link for {repo}")
    # mlx-audio globs weights. Never load additional unverified tensors.
    expected = {a.name for a in assets}
    if any(p.name not in expected for p in path.glob("*.safetensors")):
        raise ValueError(f"Unexpected weights in {path}")
    return path


def valid(path: Path, asset: Asset) -> bool:
    if path.is_symlink() or not path.is_file() or path.stat().st_size != asset.size:
        return False
    digest = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest() == asset.sha256


def cache_root() -> Path:
    return Path(os.environ.get(CACHE_ENV, Path.home() / '.cache/cue/speech'))


def verified_source(repo: str, *, voice: str | None = None) -> str:
    if repo not in MODELS or (voice is not None and (repo != KOKORO or not isinstance(voice, str) or voice not in VOICES)):
        raise ValueError("Unpinned speech model or voice")
    path = directory(cache_root(), repo)
    for asset in MODELS[repo][1]:
        if voice is not None and asset.name != VOICES[voice]:
            continue
        if voice is None and not required(asset):
            continue
        if not valid(path / asset.name, asset):
            raise ValueError(f"Missing or corrupt {repo}/{asset.name}; install or repair speech models in Settings → Voice")
        if voice is not None:
            return str(path / asset.name)
    if voice is not None:
        raise ValueError("Missing voice pin")
    return str(path)


def playback_voice(choice: str) -> str:
    # A saved preference can outlive the optional file. Never pass a client path to MLX.
    if choice != DEFAULT_VOICE:
        try:
            return verified_source(KOKORO, voice=call_voice(choice))
        except (ValueError, OSError):
            pass
    return verified_source(KOKORO, voice=DEFAULT_VOICE)
