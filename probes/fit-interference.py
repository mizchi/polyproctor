# Which suites delay which: for every crowded batch of a bench, rho = the sum of its units'
# corrected times over the sum of solo * f(n) (the history's solo durations and stretch, as the
# executor computes it), against x_T, the share of the batch's life during which a batch of
# suite T ran beside it (presence) or T's workers beside it (workers). Fits ln rho = sum x_T ln c_T
# per suite with c >= 1 over every other suite, on all runs, and on the learning runs only,
# scored on the rest (does a coefficient for every pair generalise from a few runs?).
#
#   python3 probes/fit-interference.py <dir with run dirs of one bench> <history.json of that bench>
#   (needs numpy)
import json,glob,os,sys,math
import numpy as np
runs=sorted(d for d in glob.glob(sys.argv[1]+'/*') if '-driver-' not in d and os.path.exists(d+'/result.json'))
h=json.load(open(sys.argv[2]))
SU=['vitest','playwright','e2e','pytest','go']
def interp(points,n):
    points=sorted(points)
    if n<=points[0][0]: return points[0][1]
    for i in range(1,len(points)):
        if n<=points[i][0]:
            (n0,f0),(n1,f1)=points[i-1],points[i]; return f0+(f1-f0)*(n-n0)/(n1-n0)
    return points[-1][1]
def f(s,n):
    st=h['stretch'][s]; return interp([(st['anchor'],1)]+[(int(k),v['f']) for k,v in st['f'].items()],n)
def cw(bs,i):
    b=bs[i]; life=b['endMs']-b['startMs']
    o=sum(x['batch']['workers']*max(0,min(b['endMs'],x['endMs'])-max(b['startMs'],x['startMs'])) for j,x in enumerate(bs) if j!=i and x['batch']['suite']==b['batch']['suite'])
    return max(1,round(b['batch']['workers']+o/life))
def cover(b,xs):
    iv=sorted((max(x['startMs'],b['startMs']),min(x['endMs'],b['endMs'])) for x in xs)
    cov=0;cur=None
    for a,e in iv:
        if e<=a: continue
        if cur and a<=cur[1]: cur=(cur[0],max(cur[1],e))
        else:
            if cur: cov+=cur[1]-cur[0]
            cur=(a,e)
    if cur: cov+=cur[1]-cur[0]
    return cov/(b['endMs']-b['startMs'])
data={s:[] for s in SU}
for d in runs:
    if 'calibrate' in d or 'sequential' in d: continue
    res=json.load(open(d+'/result.json')); bs=res['batches']
    for i,b in enumerate(bs):
        s=b['batch']['suite']
        if b.get('solo'): continue
        n=cw(bs,i); rs=b.get('unitRates') or [b['rate']]*len(b['units'])
        num=den=0
        for j,u in enumerate(b['units']):
            so=h['units'].get(f"{s}:{u['path']}",{}).get('solo')
            if so and u['ok']: num+=u['ms']*rs[j]; den+=so*f(s,n)
        if not den: continue
        xp={t:cover(b,[x for x in bs if x['batch']['suite']==t and x is not b]) for t in SU if t!=s}
        xw={t:sum(x['batch']['workers']*max(0,min(b['endMs'],x['endMs'])-max(b['startMs'],x['startMs'])) for x in bs if x['batch']['suite']==t)/(b['endMs']-b['startMs']) for t in SU if t!=s}
        data[s].append((b['rate'],num/den,xp,xw,'learn' in d))
def nnls(X,y):
    act=list(range(X.shape[1]))
    while True:
        a=np.zeros(X.shape[1])
        if act: a[act]=np.linalg.lstsq(X[:,act],y,rcond=None)[0]
        neg=[i for i in act if a[i]<0]
        if not neg: return a
        act.remove(min(neg,key=lambda i:a[i]))
rm=lambda e: math.sqrt(np.mean(e**2))
for s in SU:
    D=data[s]; others=[t for t in SU if t!=s]
    y=np.array([math.log(r[1]) for r in D]); lr=np.array([math.log(r[0]) for r in D])
    Xp=np.array([[r[2][t] for t in others] for r in D]); Xw=np.array([[r[3][t] for t in others] for r in D])
    ap=nnls(Xp,y); aw=nnls(Xw,y)
    # train on learn runs only, test on the rest
    L=np.array([r[4] for r in D])
    apl=nnls(Xp[L],y[L]) if L.sum() else ap
    print(f"{s:10} n={len(D):2} (learn {L.sum()}) rmse none {rm(y):.3f} | presence {rm(y-Xp@ap):.3f} [{' '.join(f'{t}:{math.exp(v):.2f}' for t,v in zip(others,ap))}] | workers {rm(y-Xw@aw):.3f} [{' '.join(f'{t}:{math.exp(v):.3f}' for t,v in zip(others,aw))}] | presence from learn only, on the rest: {rm((y-Xp@apl)[~L]):.3f} vs none {rm(y[~L]):.3f}")
