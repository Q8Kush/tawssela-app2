"""Lists Arabic UI phrases that the English dictionary (web/shared/i18n-en.json) cannot translate yet.

It scans the source files for Arabic runs (same rule as RUN in web/shared/i18n.js) and applies the same matching as
the browser: an exact phrase, or the longest known word sequences. Runs that would stay Arabic are written to
/tmp/i18n-missing.txt as "index<TAB>phrase"; add their English to the dictionary.

Usage: python3 scripts/i18n_extract.py
"""
import json, re, subprocess

FILES = subprocess.run(
    "git ls-files 'web/*.js' 'server/routes/*.js' 'server/lib/*.js' 'server/app.js'",
    shell=True, capture_output=True, text=True).stdout.split()
# Chat bots, dispute chats and seed data speak Arabic to people on purpose; they are not translated.
SKIP = re.compile(r'wasupport|disputes|appchat|vendor|seed|/ai/')
RUN = re.compile('[ء-ي][ء-ٰٟ\\sـ]*[ء-ي]|[ء-ي]')


def norm(s):
    return re.sub(r'\s+', ' ', re.sub('[ً-ٰٟـ]', '', s)).strip()


known = {norm(k) for k in json.load(open('web/shared/i18n-en.json', encoding='utf-8'))}
max_words = max(len(k.split()) for k in known)


def translatable(n):
    if n in known:
        return True
    w, i, unknown = n.split(), 0, 0
    while i < len(w):
        for k in range(min(max_words, len(w) - i), 0, -1):
            if ' '.join(w[i:i + k]) in known:
                i += k
                break
        else:
            unknown += 1
            i += 1
    return unknown == 0 or (len(w) >= 5 and unknown / len(w) <= 0.2)


missing = {}
for f in FILES:
    if SKIP.search(f):
        continue
    for line in open(f, encoding='utf-8'):
        s = line.strip()
        if s.startswith(('//', '*', '/*')):
            continue
        for r in RUN.findall(line):
            n = norm(r)
            if n != 'العربية' and not translatable(n):
                missing.setdefault(n, f)

with open('/tmp/i18n-missing.txt', 'w', encoding='utf-8') as out:
    out.write('\n'.join(f'{i}\t{k}' for i, k in enumerate(sorted(missing))))
print(f'{len(missing)} phrases missing -> /tmp/i18n-missing.txt')
