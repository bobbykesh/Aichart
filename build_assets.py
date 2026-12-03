#!/usr/bin/env python3
"""
build_assets.py — split the single-file frontend into transport-safe assets.

WHY THIS EXISTS
---------------
The Vercel deployment transport silently corrupts large inline file payloads.
A 125,411-byte `index.html` was uploaded and served back with a stray `}`
inserted after the `module.exports` block, which produced a hard JavaScript
SyntaxError — the whole inline script failed to parse, so the app was dead in
the browser even though the deployment reported READY.

The fix: ship the frontend as several small files, each well under the
corruption region, referenced by the root `index.html`.

The script is cut only where it is safe to load a piece as its own <script>:
at the start of a line that sits at the top level (not inside a string,
template literal, comment, regex or any (), [], {} nesting) and that follows a
finished statement. Cutting at an arbitrary line boundary — as the first
version of this script did — can land inside a multi-line template literal and
leave two pieces that both fail to parse.

Usage:
    python3 scripts/build_assets.py
    # reads  ./index.single.html  (the authoritative single-file source)
    # writes ./app.css, ./app0.js .. ./appN.js, ./index.html (rewritten)

The rewritten index.html is the deployable artifact; the single-file source in
`index.single.html` is never modified.
"""
import hashlib
import os
import re
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "index.single.html")
MAX_ASSET_BYTES = 28000  # comfortably under the observed corruption region

IDENT = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$")
# a '/' after one of these words starts a regex literal, not a division
REGEX_AFTER_WORD = {
    "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
    "case", "do", "else", "yield", "await", "throw",
}
# a line starting with one of these could continue the previous line
CONTINUES_PREVIOUS = set("([`+-/*.,)]}?:;=<>&|%^~")


def sha1(data: bytes) -> str:
    return hashlib.sha1(data).hexdigest()


def safe_cut_points(text: str):
    """Offsets (always line starts) where the script may be cut.

    A cut is safe when the scanner is at the top level, the previous
    significant character finished a statement (';' or '}'), and the next
    significant character cannot continue the previous line.
    """
    n = len(text)
    i = 0
    state = "NORMAL"
    stack = []            # ("tpl",) for a template, ["expr", depth] for ${...}
    brace = paren = bracket = 0
    last_sig = None
    last_word = ""
    in_class = False
    safe = set()

    def sig(ch):
        nonlocal last_sig, last_word
        last_sig = ch
        last_word = last_word + ch if ch in IDENT else ""

    while i < n:
        c = text[i]
        if c == "\n":
            if state == "LINE":
                state = "NORMAL"
            if (state == "NORMAL" and not stack and brace == 0 and paren == 0
                    and bracket == 0 and last_sig in (";", "}") and i + 1 < n):
                j = i + 1
                while j < n and text[j] in " \t\r\n":
                    j += 1
                if j < n and text[j] not in CONTINUES_PREVIOUS:
                    safe.add(i + 1)
            i += 1
            continue

        if state == "NORMAL":
            if c in " \t\r":
                i += 1
                continue
            if c == "/" and i + 1 < n and text[i + 1] == "/":
                state = "LINE"
                i += 2
                continue
            if c == "/" and i + 1 < n and text[i + 1] == "*":
                state = "BLOCK"
                i += 2
                continue
            if c == "/":
                is_regex = True
                if last_sig is not None:
                    if last_sig in ")]}":
                        is_regex = False
                    elif last_sig in IDENT:
                        is_regex = last_word in REGEX_AFTER_WORD
                if is_regex:
                    state = "REGEX"
                    in_class = False
                    i += 1
                    continue
                sig(c)
                i += 1
                continue
            if c == "'" or c == '"':
                state = "SQ" if c == "'" else "DQ"
                i += 1
                continue
            if c == "`":
                stack.append(("tpl",))
                state = "TPL"
                i += 1
                continue
            if c == "{":
                if stack and stack[-1][0] == "expr":
                    stack[-1][1] += 1
                else:
                    brace += 1
            elif c == "}":
                if stack and stack[-1][0] == "expr":
                    if stack[-1][1] == 0:
                        stack.pop()
                        state = "TPL"
                        sig(c)
                        i += 1
                        continue
                    stack[-1][1] -= 1
                else:
                    brace -= 1
            elif c == "(":
                paren += 1
            elif c == ")":
                paren -= 1
            elif c == "[":
                bracket += 1
            elif c == "]":
                bracket -= 1
            sig(c)
            i += 1
            continue

        if state == "LINE":
            i += 1
            continue
        if state == "BLOCK":
            if c == "*" and i + 1 < n and text[i + 1] == "/":
                state = "NORMAL"
                i += 2
            else:
                i += 1
            continue
        if state in ("SQ", "DQ"):
            if c == "\\":
                i += 2
            elif c == ("'" if state == "SQ" else '"'):
                state = "NORMAL"
                i += 1
            else:
                i += 1
            continue
        if state == "TPL":
            if c == "\\":
                i += 2
            elif c == "`":
                stack.pop()
                state = "NORMAL" if (not stack or stack[-1][0] == "expr") else "TPL"
                i += 1
            elif c == "$" and i + 1 < n and text[i + 1] == "{":
                stack.append(["expr", 0])
                state = "NORMAL"
                i += 2
            else:
                i += 1
            continue
        if state == "REGEX":
            if c == "\\":
                i += 2
            elif c == "[":
                in_class = True
                i += 1
            elif c == "]":
                in_class = False
                i += 1
            elif c == "/" and not in_class:
                i += 1
                while i < n and text[i] in IDENT:
                    i += 1
                state = "NORMAL"
                sig("/")
            else:
                i += 1
            continue

    if state != "NORMAL" or stack or brace or paren or bracket:
        raise SystemExit(
            "scanner lost sync (state=%s stack=%d brace=%d paren=%d bracket=%d) — "
            "refusing to split" % (state, len(stack), brace, paren, bracket)
        )
    return sorted(safe)


def split_safe(text: str, max_bytes: int):
    """Split text into pieces of <= max_bytes (or the next safe cut)."""
    cuts = [0]
    pos, n = 0, len(text)
    safe = safe_cut_points(text)
    while pos < n:
        limit = pos + max_bytes
        cand = max((s for s in safe if pos < s <= limit), default=None)
        if cand is None:                      # no safe cut in range: take the next one
            cand = min((s for s in safe if s > limit), default=n)
        cuts.append(cand)
        pos = cand
    pieces = [text[a:b] for a, b in zip(cuts, cuts[1:])]
    assert "".join(pieces) == text, "split must reassemble exactly"
    return pieces


def check_pieces(pieces, paths):
    """Each piece must parse on its own, or the page dies in the browser."""
    node = shutil.which("node")
    if not node:
        print("node not found — skipped the per-piece syntax check")
        return
    for piece, path in zip(pieces, paths):
        r = subprocess.run([node, "--check", path], capture_output=True, text=True)
        if r.returncode != 0:
            sys.stderr.write(r.stderr)
            raise SystemExit("piece %s does not parse on its own — aborting" % os.path.basename(path))


def main():
    if not os.path.exists(SRC):
        print(f"missing source: {SRC}", file=sys.stderr)
        return 1

    original = open(SRC, encoding="utf-8").read()

    m_style = re.search(r"<style>(.*?)</style>", original, re.S)
    m_script = re.search(r"<script>(.*?)</script>", original, re.S)
    if not m_style or not m_script:
        print("could not locate <style> / <script> blocks", file=sys.stderr)
        return 1

    css = m_style.group(1)
    js = m_script.group(1)

    # ---- CSS -------------------------------------------------------------
    css_path = os.path.join(ROOT, "app.css")
    open(css_path, "w", encoding="utf-8").write(css)

    # ---- JS, split at safe cut points -----------------------------------
    js_pieces = split_safe(js, MAX_ASSET_BYTES)
    js_paths = []
    for i, piece in enumerate(js_pieces):
        p = os.path.join(ROOT, f"app{i}.js")
        open(p, "w", encoding="utf-8").write(piece)
        js_paths.append(p)
    check_pieces(js_pieces, js_paths)

    # ---- rewrite index.html ----------------------------------------------
    head = original[: m_style.start()]
    mid = original[m_style.end() : m_script.start()]
    tail = original[m_script.end() :]

    script_tags = "\n".join(f'<script src="/app{i}.js"></script>' for i in range(len(js_paths)))
    new_html = (
        head
        + '<link rel="stylesheet" href="/app.css">'
        + mid
        + "\n"
        + script_tags
        + "\n"
        + tail
    )

    idx_path = os.path.join(ROOT, "index.html")

    open(idx_path, "w", encoding="utf-8").write(new_html)

    # ---- manifest --------------------------------------------------------
    names = ["index.html", "app.css"] + [f"app{i}.js" for i in range(len(js_paths))]
    manifest = {f: sha1(open(os.path.join(ROOT, f), "rb").read()) for f in names}
    open(os.path.join(ROOT, "MANIFEST.sha1"), "w", encoding="utf-8").write(
        "".join(f"{h}  {f}\n" for f, h in manifest.items())
    )

    print("built assets:")
    for f, h in manifest.items():
        n = os.path.getsize(os.path.join(ROOT, f))
        print(f"  {f:<14} {n:>7} bytes  sha1={h}")
    print(f"\nreassembly check: js pieces == original js -> {''.join(js_pieces) == js}")
    print(f"css exact: {css == m_style.group(1)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
