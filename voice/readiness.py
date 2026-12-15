"""Record the local files behind a successful offline speech check."""
import hashlib
import json
from pathlib import Path
import sys


def record(models):
    root = Path(__file__).parent
    env = root / '.venv'
    if Path(sys.prefix) != env or sys.version_info[:2] != (3, 12):
        raise RuntimeError('Check voice with the project Python 3.12 environment')
    files = [env / 'bin/python', env / 'pyvenv.cfg']
    import en_core_web_sm
    files.append(Path(en_core_web_sm.__file__))
    files.extend(Path(en_core_web_sm.__file__).parent.rglob('model'))
    files.extend((env / 'lib/python3.12/site-packages/pipecat').rglob('*.onnx'))
    hub = Path.home() / '.cache/huggingface/hub'
    for model in models:
        repo = hub / ('models--' + model.replace('/', '--'))
        ref = repo / 'refs/main'
        snapshot = repo / 'snapshots' / ref.read_text().strip()
        weights = list(snapshot.glob('*.safetensors'))
        if not weights:
            raise RuntimeError(f'No local weights for {model}')
        files.extend([ref, *snapshot.glob('*.json'), *weights])
        files.extend(snapshot.rglob('af_heart.*'))
    # Some mlx-audio versions source the embedding from the original Kokoro
    # repository rather than from the quantized checkpoint.
    files.extend((hub / 'models--hexgrad--Kokoro-82M/snapshots').glob('*/voices/af_heart.*'))
    manifest = {
        'lock': hashlib.sha256((root / 'uv.lock').read_bytes()).hexdigest(),
        'files': {str(p): p.stat().st_size for p in files},
    }
    temp = env / 'voice-ready.tmp'
    temp.write_text(json.dumps(manifest))
    temp.replace(env / 'voice-ready.json')
