import re,glob,json,sys
AR=re.compile(r'[\u0600-\u06FF]')
def literals(src):
    # yields (kind, text) for '..', "..", `..` (template static parts split on ${})
    i=0;n=len(src);out=[]
    while i<n:
        c=src[i]
        if src.startswith('//',i): j=src.find('\n',i); i=n if j<0 else j; continue
        if src.startswith('/*',i): j=src.find('*/',i+2); i=n if j<0 else j+2; continue
        if c in '\'"':
            j=i+1;buf=''
            while j<n and src[j]!=c:
                if src[j]=='\\': buf+=src[j:j+2]; j+=2; continue
                if src[j]=='\n': break
                buf+=src[j]; j+=1
            out.append(buf); i=j+1; continue
        if c=='`':
            j=i+1;buf='';depth=0;parts=[]
            while j<n:
                if src[j]=='\\': buf+=src[j:j+2]; j+=2; continue
                if src[j]=='`': break
                if src.startswith('${',j):
                    parts.append(buf); buf=''; d=1; j+=2
                    # skip expression (may contain nested templates)
                    while j<n and d>0:
                        if src[j]=='{': d+=1
                        elif src[j]=='}': d-=1
                        elif src[j]=='`':
                            k=j+1
                            while k<n and src[k]!='`':
                                if src[k]=='\\': k+=1
                                k+=1
                            sub=src[j:k+1]; out.extend(literals(sub)); j=k
                        elif src[j] in '\'"':
                            q=src[j];k=j+1
                            while k<n and src[k]!=q and src[k]!='\n':
                                if src[k]=='\\': k+=1
                                k+=1
                            out.append(src[j+1:k]); j=k
                        j+=1
                    parts.append('\x00'); continue
                buf+=src[j]; j+=1
            parts.append(buf); out.extend(p for p in ''.join(parts).split('\x00')); i=j+1; continue
        i+=1
    return out
def pieces(s):
    s=s.replace('\\n','\n').replace("\\'","'").replace('\\"','"')
    res=[]
    for m in re.finditer(r'(?:placeholder|title|aria-label|label|alt)="([^"]*)"',s):
        res.append(m.group(1))
    for t in re.split(r'<[^>]*>',re.sub(r'(?:placeholder|title|aria-label|label|alt)="[^"]*"','',s)):
        res.append(t)
    out=[]
    for t in res:
        for line in t.split('\n'):
            t2=re.sub(r'\s+',' ',line).strip(' ·—-|:،,.؟?!()«»"\'')
            if AR.search(t2): out.append(re.sub(r'\s+',' ',line).strip())
    return out
files=sys.argv[1:]
chunks={}
for f in files:
    src=open(f,encoding='utf-8').read()
    lits = literals(src) if f.endswith(('.js','.mjs')) else [src]
    for l in lits:
        for p in pieces(l):
            chunks[p]=chunks.get(p,0)+1
json.dump(sorted(chunks),open('/tmp/chunks.json','w'),ensure_ascii=False)
print(len(chunks), sum(len(k) for k in chunks))

# Arabic runs (same rule as RUN in web/shared/i18n.js) and which of them the English dictionary lacks.
# Usage: python3 scripts/i18n_extract.py $(git ls-files 'web/*.js' 'server/*.js') -> /tmp/missing.txt
RUN=re.compile('[\u0621-\u064A][\u0621-\u065F\u0670\\s\u0640]*[\u0621-\u064A]|[\u0621-\u064A]')
def norm(s): return re.sub(r'\s+',' ',re.sub(r'[ً-ٟـ]','',s)).strip()
runs=set()
for c in chunks:
    for r in RUN.findall(c.replace('ج.س','')): runs.add(norm(r))
try: have={norm(k) for k in json.load(open('web/shared/i18n-en.json',encoding='utf-8'))}
except FileNotFoundError: have=set()
miss=sorted(r for r in runs if r not in have)
open('/tmp/missing.txt','w',encoding='utf-8').write('\n'.join(miss))
print('runs',len(runs),'missing',len(miss))
