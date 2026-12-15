"""Local GLiNER2.5-Decide CPU scorer. One JSON request and score vector per line."""
import hashlib
import json
from pathlib import Path
import re
import sys

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


def checked(name, digest):
    path = Path(sys.argv[1]) / name
    with path.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != digest:
            raise ValueError(f'Unexpected checksum: {name}')
    return str(path)


tokenizer = Tokenizer.from_file(checked('tokenizer.json', '3ad87d9ffe669147063e70850927dd2da90249e2acc5c8527f1eb65df467bcc8'))
graph = checked('model.onnx', '37af0b3a55a4199a798674cdf7786b88d4764df3e9575ebfcec3673cde0838be')
checked('model.onnx_data', 'f5aef45f7892cf3acf277516e225d5e653d6b4946918d728b3c3ab0882ac8d58')
options = ort.SessionOptions()
options.intra_op_num_threads = 2
model = ort.InferenceSession(graph, sess_options=options, providers=['CPUExecutionProvider'])


def scores(labels, text):
    # Studio schema: tokenize each label whole, then each lowercased word separately.
    parts = ['(', '[P]', 'What is the user asking the coordinator to do?', '(']
    for label in labels:
        parts.extend(['[L]', label])
    parts.extend([')', ')', '[SEP_TEXT]'])
    if not text.endswith(('.', '!', '?')):
        text += '.'
    words = re.findall(r'https?://\S+|www\.\S+|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|@[a-z0-9_]+|\w+(?:[-_]\w+)*|\S', text, re.I)
    parts.extend(word.lower() for word in words)
    ids = np.array([[i for part in parts for i in tokenizer.encode(part, add_special_tokens=False).ids]], dtype=np.int64)
    markers = np.flatnonzero(ids == tokenizer.token_to_id('[L]'))
    if len(markers) != len(labels) or ids.size > 512:
        return []
    inputs = {'input_ids': ids, 'attention_mask': np.ones_like(ids), 'marker_positions': markers[None, :]}
    logits = model.run(['logits'], inputs)[0][0]
    weights = np.exp(logits - logits.max())
    return (weights / weights.sum()).tolist()


for line in sys.stdin:
    request = json.loads(line)
    print(json.dumps({'id': request.pop('id'), 'scores': scores(**request)}, allow_nan=False), flush=True)
