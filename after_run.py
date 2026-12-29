"""After the indexing run: question vectors for the tests, then the new index as one release file.
python after_run.py questions | pack | upload     (C:\\yt-archive stays untouched)"""
import sys, types, pathlib, json, os, tarfile, urllib.error
import numpy as np
here = pathlib.Path(__file__).resolve().parent
ROOT = r'C:\yt-archive'
sys.path.insert(0, ROOT)
m = types.ModuleType('app'); m.__file__ = ROOT + r'\app.py'; sys.modules['app'] = m
exec(compile((here / 'app_new.py').read_text(encoding='utf-8'), 'app_new.py', 'exec'), m.__dict__)
OUT, NAME = pathlib.Path(ROOT) / 'output', 'meaning-test.tar'
TAR, step = here / NAME, sys.argv[1]
if step == 'questions':
    Q, use = json.loads((here / 'questions_ask.json').read_text(encoding='utf-8')), []
    v = np.vstack([m._gemini_embed([f'task: search result | query: {q}' for q in Q[a:a + 50]], usage=use) for a in range(0, len(Q), 50)])
    np.savez(here / 'questions_vec.npz', v=v.astype('f4'))
    print(v.shape, 'tokens', sum(use))
elif step == 'more':  # 78 more question vectors, then the live search words for 177 questions (Claude, stops at 50 cents)
    F, L = [json.loads((here / f).read_text(encoding='utf-8')) for f in ('fresh_ask.json', 'questions_ask.json')]; L = L[:99]; use = []
    v = np.vstack([m._gemini_embed([f'task: search result | query: {q}' for q in F[a:a + 50]], usage=use) for a in range(0, len(F), 50)])
    np.savez(here / 'qvec_fresh.npz', v=v.astype('f4')); print(v.shape, 'tokens', sum(use))
    s, c, spent, res = m.load_settings(), m.anthropic_client(), [0.0], []
    model = s['tag_model']; assert c
    real = m.add_spend
    def count(kind, usd, *a, **k):
        spent[0] += usd; return real(kind, usd, *a, **k)
    m.add_spend = count
    for q in F + L:
        if spent[0] >= 0.50: break
        res.append(m.keyword_terms(c, model, q))
    json.dump(res[:len(F)], open(here / 'fresh_live_terms.json', 'w', encoding='utf-8'), ensure_ascii=False)
    json.dump(res[len(F):], open(here / 'questions_live_terms.json', 'w', encoding='utf-8'), ensure_ascii=False)
    print('done', len(res), 'of', len(F + L), 'empty', sum(not r for r in res), 'usd', round(spent[0], 3))
elif step == 'pack':
    with tarfile.open(TAR, 'w') as t:
        t.add(OUT / 'meaning_log.jsonl', 'meaning_log.jsonl')
        if (here / 'questions_vec.npz').exists():
            t.add(here / 'questions_vec.npz', 'questions_vec.npz')
        for f in sorted(OUT.glob('*/search/meaning*')):
            if f.name in ('meaning.npy', 'meaning_ids.json', 'meaning.json'):
                t.add(f, f.relative_to(OUT).as_posix())
    n = 0
    for f in sorted(OUT.glob('*/search/meaning.npy')):
        ids, rows = len(json.loads((f.parent / 'meaning_ids.json').read_text(encoding='utf-8'))), len(np.load(f, mmap_mode='r'))
        n += ids; print(f.parent.parent.name, ids, 'rows', rows)
    print('total', n, '| size', TAR.stat().st_size)
elif step == 'upload':
    tok = os.environ['GITHUB_TOKEN']; api = f'https://api.github.com/repos/{m.GH_REPO}/releases'
    rel = m._gh_api('GET', f'{api}/tags/{m.GH_DATA_TAG}', tok)
    for a in rel['assets']:
        if a['name'] == NAME:
            m._gh_api('DELETE', f"{api}/assets/{a['id']}", tok)
    up = m._ProgressReader(TAR)
    try:
        r = m._gh_api('POST', f"https://uploads.github.com/repos/{m.GH_REPO}/releases/{rel['id']}/assets?name={NAME}", tok, data=up, content_type='application/x-tar', length=up.total)
    finally:
        up.close()
    print('\n', r.get('state'), r.get('size'))
