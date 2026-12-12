"""Local GLiClass, GLiNER2.5 and Laya worker. See local-router.ts for setup."""
import hashlib
import json
from pathlib import Path
import re
import sys

import numpy as np
from tokenizers import Tokenizer


variant = sys.argv[1]
directory = Path('.amp/in/orb-backup') / ('gliclass/ref' if variant == 'reference' else variant)


def checked(name, digest):
    path = directory / name
    with path.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != digest:
            raise ValueError(f'Unexpected checksum: {path}')
    return str(path)


if variant == 'laya':
    tokenizer = Tokenizer.from_file(checked('tokenizer.json', '9fd55248d51d33976b324fc11592e28071da7d41e0e9401dfb7082e30574b7b1'))
    graph = checked('laya.onnx', 'f4e29e431074a059977293de52408c4e18ce7f6e38d6b7b77e7e3e9406d67f34')
    config = checked('rl_agent_config.json', '0de1e0f35ca425556e6276ae5cdd4f43e526f7a5de1769957e6239cbd55eaa88')
    laya = json.loads(Path(config).read_text())
elif variant == 'gliner':
    tokenizer = Tokenizer.from_file(checked('tokenizer.json', '3ad87d9ffe669147063e70850927dd2da90249e2acc5c8527f1eb65df467bcc8'))
    graph = checked('model.onnx', '37af0b3a55a4199a798674cdf7786b88d4764df3e9575ebfcec3673cde0838be')
    checked('model.onnx_data', 'f5aef45f7892cf3acf277516e225d5e653d6b4946918d728b3c3ab0882ac8d58')
else:
    tokenizer = Tokenizer.from_file(checked('tokenizer.json', 'fac3bf8dbdea44df6c0dd296ca81ca058710c69abdb8d69905d5c26d4dccf66a'))
    if variant == 'gliclass':
        graph = checked('model_q8.onnx', '78e4bfd4e271417a79b95a9690109f54190bc70bd57453f715f9b06522591b42')

if variant == 'reference':
    import torch
    from gliclass import GLiClassModel, ZeroShotClassificationPipeline

    checked('model.safetensors', '672cabebce49caa011ce4b5c62eaa19857e45b27644e20b242abc30a02bb2702')
    model = GLiClassModel.from_pretrained(str(directory), dtype=torch.float32, local_files_only=True).eval()
    pipeline = ZeroShotClassificationPipeline(model, str(directory), device='cpu', classification_type='single-label', progress_bar=False).pipe
else:
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    model = ort.InferenceSession(graph, sess_options=options, providers=['CPUExecutionProvider'])


def gliclass_inputs(labels, prompt, text):
    sequence = ''.join('<<LABEL>>' + label for label in labels) + '<<SEP>>' + prompt + '\n' + text
    ids = np.array([tokenizer.encode(sequence).ids], dtype=np.int64)
    if np.count_nonzero(ids == 128001) != len(labels) or np.count_nonzero(ids == 128002) != 1:
        raise ValueError('Unexpected GLiClass control token')
    return {'input_ids': ids, 'attention_mask': np.ones_like(ids)}


def gliner_inputs(labels, prompt, text):
    # GLiNER2 2.0.0 classification layout. Tokenize schema strings whole,
    # but split the state into lowercase words before subword tokenization.
    parts = ['(', '[P]', prompt, '(']
    for label in labels:
        parts.extend(['[L]', label])
    parts.extend([')', ')', '[SEP_TEXT]'])
    if text and not text.endswith(('.', '!', '?')):
        text += '.'
    words = re.findall(r'https?://\S+|www\.\S+|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|@[a-z0-9_]+|\w+(?:[-_]\w+)*|\S', text, re.I)
    parts.extend(word.lower() for word in words)
    ids = np.array([[i for part in parts for i in tokenizer.encode(part, add_special_tokens=False).ids]], dtype=np.int64)
    markers = np.flatnonzero(ids == tokenizer.token_to_id('[L]'))
    if len(markers) != len(labels) or ids.size > 512:
        raise ValueError('Invalid GLiNER label count or input length')
    return {'input_ids': ids, 'attention_mask': np.ones_like(ids), 'marker_positions': markers[None, :]}


def laya_scores(message, history, paths):
    # Published compact_fill layout with shortlist_k=0. Refuse over-budget
    # inputs rather than dropping competitors or truncating the message.
    def tokens(value):
        return tokenizer.encode(value.replace('[MASK]', ' '), add_special_tokens=False).ids

    instruction = ('choice question: A user sent this message to a conversational workflow that branches '
                   'into the paths below. Which path is the message asking for?')
    state = {'message': message}
    if history:
        state['history'] = history
        instruction += (' `history` holds the earlier turns of this conversation, oldest first; a short or '
                        'elliptical message usually continues the intent of the most recent turns.')
    cls, sep, mask = map(tokenizer.token_to_id, ('[CLS]', '[SEP]', '[MASK]'))
    ids = [cls, *tokens(instruction), sep]
    options = [f' {key}: "{description}"' for key, description in paths]
    options.append(' __none__: Gibberish, filler words, or a message unrelated to every other path.')
    positions = []
    for option in options:
        encoded = tokens(option)
        if len(encoded) > 96:
            raise ValueError('Laya option too long')
        positions.append(len(ids))
        ids.extend([mask, *encoded])
    if len(ids) - 2 > laya['head_max_len']:
        raise ValueError('Laya menu too long')
    ids.extend([sep, *tokens(json.dumps(state, ensure_ascii=False)), sep])
    if len(ids) > laya['max_len']:
        raise ValueError('Laya input too long')
    n = len(positions)
    logits = model.run(['logits'], {
        'input_ids': np.array([ids], dtype=np.int64),
        'attention_mask': np.ones((1, len(ids)), dtype=np.int64),
        'marker_pos': np.array([positions], dtype=np.int64),
        'marker_mask': np.ones((1, n), dtype=bool),
        'qtype': np.zeros(1, dtype=np.int64),
    })[0][0]
    bucket = '2' if n <= 2 else '3-5' if n <= 5 else '6-10' if n <= 10 else '11+'
    scaled = logits / laya['temperature_by_options']['choice:' + bucket]
    weights = np.exp(scaled - scaled.max())
    return (weights / weights.sum()).tolist()


def scores(labels, prompt, text):
    encode = gliner_inputs if variant == 'gliner' else gliclass_inputs
    inputs = encode(labels, prompt, text)
    if variant == 'reference':
        # Compare our Q8 preprocessing and softmax with the model card's
        # single-label decision pipeline on every reference turn.
        official = pipeline.prepare_inputs([text], labels, same_labels=True, prompt=prompt + '\n')
        for key, values in inputs.items():
            np.testing.assert_array_equal(values, official[key].numpy())
        with torch.no_grad():
            raw = model(**official, max_num_classes=len(labels)).logits[0, :len(labels)].float()
            logits = raw.numpy()
    else:
        logits = model.run(['logits'], inputs)[0][0]
    if logits.shape != (len(labels),):
        raise ValueError('Expected one logit per label')
    weights = np.exp(logits - logits.max())
    probabilities = weights / weights.sum()
    if variant == 'reference':
        np.testing.assert_allclose(probabilities, torch.softmax(raw, dim=-1).numpy(), atol=1e-6, rtol=0)
    return probabilities.tolist()


predict = laya_scores if variant == 'laya' else scores
print('ready', flush=True)
for line in sys.stdin:
    print(json.dumps(predict(**json.loads(line)), allow_nan=False), flush=True)
