# R17 design lane: the word counts of the pages photographed, before and after, as one Markdown table (evidence/design/r17-design/words.md).
# The count is the one scripts/uiux-shots.ts makes: the words of <main>'s innerText (which includes the names inside a closed select and
# text kept for a screen reader, and leaves out what a closed disclosure holds).
#   python3 evidence/design/r17-design/tools/words.py <before/pages.jsonl> <after/pages.jsonl> <out.md>
import json, sys
from collections import OrderedDict
before_f, after_f, out = sys.argv[1:4]
import re
# a record's address names its own id, which differs between two seeded stacks: the same kind of page is one row
ID = [(r'/(pay/repeat|save/auto|holdings/regular)/prg_[a-z0-9]+', r'/\1/<id>'), (r'/record/act_[a-z0-9]+', '/record/<id>'), (r'/receipts/rcp_[a-z0-9]+', '/receipts/<id>'),
      (r'/evidence/[^/?#]+', '/evidence/<case>'), (r'/vault/job/[0-9a-f-]+', '/vault/job/<id>')]
def kind(route):
    for a, b in ID: route = re.sub(a, b, route)
    return route
def load(f):
    rows = OrderedDict()
    try:
        for line in open(f, encoding='utf8'):
            d = json.loads(line)
            d['route'] = kind(d['route'])
            rows[(d['account'], d['route'], d['width'], d['theme'])] = d   # a page photographed twice keeps its latest count
    except FileNotFoundError:
        pass
    return rows
B, A = load(before_f), load(after_f)
keys = list(OrderedDict.fromkeys([k[:2] for k in list(B) + list(A)]))
W = [1440, 768, 375, 320]
def cell(rows, acct, route, w):
    # the count does not depend on the theme: the dark picture's, else the light one's
    d = rows.get((acct, route, w, 'dark')) or rows.get((acct, route, w, 'light'))
    return '' if d is None else str(d['words'])
def parts(rows, acct, route):
    d = rows.get((acct, route, 1440, 'dark')) or rows.get((acct, route, 1440, 'light'))
    if not d: return ''
    return ', '.join(f"{k} {v}" for k, v in d.get('parts', {}).items() if v is not None)
L = ['# R17 design lane: words in `main`, before and after', '',
     'The method is `scripts/uiux-shots.ts`\'s: the words of `document.querySelector(\'main\').innerText`, split on white space. It counts the names inside a closed',
     'select and text kept for a screen reader, and leaves out what a closed disclosure holds. The count is the same in both themes (before: dark;',
     'after: 1440 and 320 dark, 768 and 375 light; `before/pages.jsonl`, `after/pages.jsonl`). "Parts" are the same count inside one part of the page, at 1440.',
     'A record\'s address differs between the two seeded stacks: such a page is one row, its id written `<id>`.', '',
     '| Account | Route | 1440 before | 1440 after | 768 before | 768 after | 375 before | 375 after | 320 before | 320 after | Parts at 1440, before | Parts at 1440, after |', '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|']
for acct, route in keys:
    row = [acct, f'`{route}`']
    for w in W: row += [cell(B, acct, route, w), cell(A, acct, route, w)]
    row += [parts(B, acct, route), parts(A, acct, route)]
    L.append('| ' + ' | '.join(row) + ' |')
open(out, 'w', encoding='utf8').write('\n'.join(L) + '\n')
print(len(keys), 'pages;', len(B), 'before rows;', len(A), 'after rows ->', out)
