"""Search by meaning for more channels at normal price, at most 2,400 passages a minute: Google allows this
account 3,000 a minute in all, and the live site's questions use the same account.
python run_paced.py fast <channels...>   (answers come from the piped input; C:\\yt-archive must be up to date)"""
import sys, threading, time
ROOT, PER_MIN = r'C:\yt-archive', 2400
sys.path.insert(0, ROOT)
import app as m
lock, nxt, real = threading.Lock(), [0.0], m._gemini_embed
def paced(texts, *a, **k):  # every try counts, repeats too
    with lock:
        t = max(time.time(), nxt[0]); nxt[0] = t + len(texts) * 60 / PER_MIN
    time.sleep(max(0, t - time.time()))
    return real(texts, *a, **k)
m._gemini_embed = paced
if __name__ == '__main__':
    assert str(m.OUTPUT).lower() == (ROOT + r'\output').lower() and m.need_key('GEMINI_API_KEY')
    m.meaning_cli(m.load_settings(), sys.argv[1:])
