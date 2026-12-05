#!/usr/bin/env python3
"""German to English, offline. Used by src/scripts/translate-jobs.js.

Reads JSON lines {"id", "title", "text"} on stdin and writes JSON lines
{"id", "title_en", "text_en"} on stdout, one per input line, in order.

The model is Argos Translate's German-English package (open source, MIT;
https://github.com/argosopentech/argos-translate), an OPUS-MT model converted
for CTranslate2. It runs on the CPU with no account, key or network once the
package is on disk:

    python3 scripts/translate.py --model DIR < in.jsonl > out.jsonl

DIR is the unzipped .argosmodel (it holds model/ and sentencepiece.model).
Only ctranslate2 and sentencepiece are needed (pip install ctranslate2
sentencepiece); Argos's own package pulls in a sentence splitter we don't use.
"""

import argparse
import json
import os
import re
import sys

import ctranslate2
import sentencepiece

# Sentences end at . ! ? followed by a capital (German nouns are capitalised,
# so this also splits "...Kenntnisse. Erfahrung..."). Bullets and colons split
# too: job ads are mostly lists run together once their markup is gone.
SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[A-ZÄÖÜ0-9\"„(•\-–])|\s+(?=[•·▪●◦])|(?<=:)\s+(?=[A-ZÄÖÜ])")
MAX_WORDS = 60  # longer pieces are cut at commas, then at word counts


def pieces(text):
    out = []
    for sentence in SENTENCE_END.split(text):
        sentence = sentence.strip()
        if not sentence:
            continue
        words = sentence.split()
        if len(words) <= MAX_WORDS:
            out.append(sentence)
            continue
        chunk = []
        for part in re.split(r"(?<=[,;])\s+", sentence):
            if chunk and len(" ".join(chunk + [part]).split()) > MAX_WORDS:
                out.append(" ".join(chunk))
                chunk = []
            chunk.append(part)
        tail = " ".join(chunk)
        tail_words = tail.split()
        for i in range(0, len(tail_words), MAX_WORDS):
            out.append(" ".join(tail_words[i : i + MAX_WORDS]))
    return out


class Translator:
    def __init__(self, model_dir, threads):
        self.sp = sentencepiece.SentencePieceProcessor(model_file=os.path.join(model_dir, "sentencepiece.model"))
        self.tr = ctranslate2.Translator(
            os.path.join(model_dir, "model"), device="cpu", inter_threads=1, intra_threads=threads, compute_type="int8"
        )

    def many(self, sentences):
        if not sentences:
            return []
        tokens = [self.sp.encode(s, out_type=str) for s in sentences]
        results = self.tr.translate_batch(tokens, beam_size=2, max_batch_size=32, max_decoding_length=256)
        return [self.sp.decode(r.hypotheses[0]).replace("▁", " ").strip() for r in results]

    def text(self, text):
        return " ".join(self.many(pieces(text or "")))


def model_dir(path):
    # The .argosmodel zip unpacks to one folder; accept it or its parent.
    if os.path.exists(os.path.join(path, "sentencepiece.model")):
        return path
    for name in sorted(os.listdir(path)):
        inner = os.path.join(path, name)
        if os.path.exists(os.path.join(inner, "sentencepiece.model")):
            return inner
    sys.exit(f"no sentencepiece.model under {path}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--threads", type=int, default=os.cpu_count() or 2)
    args = ap.parse_args()
    t = Translator(model_dir(args.model), args.threads)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        job = json.loads(line)
        out = {"id": job["id"], "title_en": t.text(job.get("title") or ""), "text_en": t.text(job.get("text") or "")}
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
