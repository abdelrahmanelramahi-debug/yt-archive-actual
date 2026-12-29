"""The paid indexing run, with PR 45's code, while C:\\yt-archive itself stays as it is.
python run_meaning.py fast <channels...>   (answers come from the piped input)"""
import sys, types, pathlib
here = pathlib.Path(__file__).resolve().parent
ROOT = r'C:\yt-archive'
sys.path.insert(0, ROOT)
m = types.ModuleType('app'); m.__file__ = ROOT + r'\app.py'; sys.modules['app'] = m
exec(compile((here / 'app_new.py').read_text(encoding='utf-8'), 'app_new.py', 'exec'), m.__dict__)
assert str(m.OUTPUT).lower() == (ROOT + r'\output').lower() and m.need_key('GEMINI_API_KEY')
m.meaning_cli(m.load_settings(), sys.argv[1:])
