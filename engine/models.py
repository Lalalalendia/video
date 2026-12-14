"""CPU-only models. All assets live alongside this module."""
import os
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"
import numpy as np
import onnxruntime as ort

ROOT = Path(__file__).resolve().parent


def session(name):
    config = ort.SessionOptions()
    config.intra_op_num_threads = min(os.cpu_count() or 2, 4)
    config.inter_op_num_threads = 1
    return ort.InferenceSession(str(ROOT / name), sess_options=config, providers=["CPUExecutionProvider"])


def unit(x):
    return x / np.maximum(np.linalg.norm(x, axis=-1, keepdims=True), 1e-8)


class Encoder:
    def __init__(self):
        from tokenizers import Tokenizer
        self.model = session("semantic.onnx")
        self.tokenizer = Tokenizer.from_str((ROOT / "tokenizer.json").read_text(encoding="utf-8"))
        self.tokenizer.enable_truncation(max_length=128)
        self.tokenizer.enable_padding(pad_id=self.tokenizer.token_to_id("<pad>") or 0, pad_token="<pad>")

    def __call__(self, snippets):
        tokens = self.tokenizer.encode_batch(snippets)
        inputs = {name: np.asarray([getattr(t, attr) for t in tokens], dtype=np.int64)
                  for name, attr in (("input_ids","ids"), ("attention_mask","attention_mask"),
                                     ("token_type_ids","type_ids"))}
        features = self.model.run(None, {p.name: inputs[p.name] for p in self.model.get_inputs()})[0]
        if features.ndim == 3:
            mask = inputs["attention_mask"][:, :, None].astype(np.float32)
            features = (mask * features).sum(axis=1) / mask.sum(axis=1).clip(min=1)
        return unit(features)


class Voice:
    """Streaming 16 kHz VAD. Carry the recurrent state across video frames."""
    def __init__(self):
        self.model = session("voice.onnx")
        self.state = np.zeros((2, 1, 128), dtype=np.float32)
        self.context = np.zeros(64, dtype=np.float32)

    def __call__(self, pcm):
        x = np.concatenate((self.context, pcm))
        self.context = x[-64:]
        prob, self.state = self.model.run(None, {"input":x[None, :], "state":self.state,
                                                "sr":np.asarray(16000, dtype=np.int64)})
        return float(prob.flat[0])


def detector(width,height):
    import cv2
    cv2.setNumThreads(1)
    return cv2.FaceDetectorYN.create("face.onnx","",(width,height),0.72,0.3,100)
