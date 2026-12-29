"""Finds and downloads the data archive when it sits in a private GitHub repository. Used by entrypoint.sh.

A private release's ordinary download links answer 404 even with a token: its files have to be fetched by id, from
GitHub's API. DATA_ARCHIVE_URL keeps its ordinary form (https://github.com/OWNER/REPO/releases/download/TAG/NAME);
DATA_ARCHIVE_TOKEN is a token that can only read that repository, sent to GitHub's API alone and never printed.

  private_archive.py list          one line per part, in order: id size updated name
  private_archive.py get ID PATH   adds that part to the end of PATH"""
import http.client
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

API = os.environ.get("DATA_GITHUB_API", "https://api.github.com")  # the tests put a stand-in here


def final(e):
    """Would asking again be useless? A refused token or a missing file stays that way, a hiccup passes."""
    return isinstance(e, urllib.error.HTTPError) and e.code in (401, 403, 404)


def call(path, accept, offset=0):
    req = urllib.request.Request(API + path, headers={"Accept": accept, "User-Agent": "la-tafti-server"})
    # GitHub answers a download with a redirect to its file storage, which must not be sent the token
    req.add_unredirected_header("Authorization", "Bearer " + os.environ["DATA_ARCHIVE_TOKEN"].strip())
    if offset:
        req.add_header("Range", f"bytes={offset}-")
    return urllib.request.urlopen(req, timeout=60)


def place():
    m = re.fullmatch(r"https://github\.com/([^/]+/[^/]+)/releases/download/([^/]+)/([^/]+)", os.environ["DATA_ARCHIVE_URL"])
    if not m:
        sys.exit("DATA_ARCHIVE_URL isn't a GitHub release download link")
    return m.groups()


def parts():
    repo, tag, name = place()
    for attempt in range(4):  # nothing asks again until the next start
        try:
            with call(f"/repos/{repo}/releases/tags/{tag}", "application/vnd.github+json") as r:
                found = {a["name"]: a for a in json.load(r)["assets"] if a["state"] == "uploaded"}
            break
        except (OSError, http.client.HTTPException) as e:
            if final(e) or attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))
    out = []
    while (a := found.get(name if not out else f"{name}.part{len(out) + 1}")):
        out.append(a)
    if not out:
        sys.exit(f"{name} isn't in the release")
    return out


def get(asset_id, path):
    repo = place()[0]
    start = os.path.getsize(path) if os.path.exists(path) else 0
    size = None
    for attempt in range(4):
        try:
            done = os.path.getsize(path) - start if os.path.exists(path) else 0
            if size is not None and done >= size:
                break
            with call(f"/repos/{repo}/releases/assets/{asset_id}", "application/octet-stream", done) as r, open(path, "ab") as f:
                if done and r.status != 206:  # it sent the whole file again
                    f.truncate(start)
                    done = 0
                size = done + int(r.headers["Content-Length"])
                while chunk := r.read(1 << 20):
                    f.write(chunk)
        except (OSError, http.client.HTTPException) as e:
            if final(e) or attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))
    if size is None or os.path.getsize(path) - start != size:
        sys.exit("the download stopped early")


if __name__ == "__main__":
    try:
        if sys.argv[1] == "list":
            for a in parts():
                print(a["id"], a["size"], a["updated_at"], a["name"])
        else:
            get(sys.argv[2], sys.argv[3])
    except (OSError, http.client.HTTPException) as e:  # a refused token, a wrong address, no network
        sys.exit(f"GitHub: {e}")
