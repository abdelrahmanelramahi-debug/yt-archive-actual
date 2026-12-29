"""python embed_questions.py <folder with questions.json>, run from C:\\yt-archive. Writes qvec_ar.npz there."""
import sys, json
sys.path.insert(0, '.')
import numpy as np
import app
d = sys.argv[1]
qs = [r['q'] for r in json.load(open(d + '/questions.json', encoding='utf-8'))]
v = app._gemini_embed([f"task: search result | query: {q}" for q in qs])
np.savez(d + '/qvec_ar.npz', v=v)
print(v.shape)
