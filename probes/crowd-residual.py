# The delay of crowded batches beyond the contention correction: for each batch of a bench that
# did not run alone (calibration and sequential runs left out), its units' corrected times against
# the same units in the calibration's solo batch at the same k, as the median of the per-unit
# ratios and as the ratio of the sums, the raw (uncorrected) ratio of the sums, and the suites
# that ran beside it (suite + k). Then a fit of the rate exponent on the sums, over the batches
# that had no other batch of their own suite beside them.
#
#   python3 probes/crowd-residual.py <dir with run dirs of one bench> [suite,suite,...]
#   tar xzf results/runs-2026-12-08-crowd-v1.tar.gz -C /tmp && python3 probes/crowd-residual.py /tmp/runs-2026-12-08-crowd-v1
import json,glob,os,sys,math,statistics as st
runs=sorted(d for d in glob.glob(sys.argv[1]+'/*') if '-driver-' not in d and os.path.exists(d+'/result.json'))
suites=sys.argv[2].split(',') if len(sys.argv)>2 else ['vitest','playwright','e2e','pytest','go']
fit={}
def corr(b):
    rs=b.get('unitRates') or [b.get('rate') or 1]*len(b['units'])
    return {u['path']:(u['ms']*rs[i],u['ms']) for i,u in enumerate(b['units'])}
ref={}
for d in runs:
    if 'calibrate' not in d: continue
    for b in json.load(open(d+'/result.json'))['batches']:
        ref[(b['batch']['suite'],b['batch']['workers'])]={p:v[0] for p,v in corr(b).items()}
for d in runs:
    if 'calibrate' in d or 'sequential' in d: continue
    res=json.load(open(d+'/result.json'))
    for b in res['batches']:
        s,k=b['batch']['suite'],b['batch']['workers']
        if s not in suites: continue
        if (s,k) not in ref or b.get('solo'): continue
        c=corr(b); R=ref[(s,k)]; ps=[p for p in c if p in R]
        if not ps: continue
        med=st.median([c[p][0]/R[p] for p in ps]); sm=sum(c[p][0] for p in ps)/sum(R[p] for p in ps); raw=sum(c[p][1] for p in ps)/sum(R[p] for p in ps)
        others=sorted(set(f"{x['batch']['suite']}{x['batch']['workers']}" for x in res['batches'] if x is not b and min(x['endMs'],b['endMs'])>max(x['startMs'],b['startMs'])))
        # the reference is solo at the same k: a batch beside another of its suite (n > k) also has f(n) / f(k) in it
        alone_in_suite=not any(x is not b and x['batch']['suite']==s and min(x['endMs'],b['endMs'])>max(x['startMs'],b['startMs']) for x in res['batches'])
        if alone_in_suite: fit.setdefault(s,[]).append((math.log(b['rate']),math.log(sm)))
        print(f"{s:10} k={k} {os.path.basename(d)[25:]:16} rate {b['rate']:.2f}  rho median {med:.2f} sum {sm:.2f} raw sum {raw:.2f}  with {' '.join(others)}")
print('\nrate exponent g in ln(rho sum) = (1 - g) ln r, through the origin (batches with no other batch of their suite beside them):')
for s,xy in fit.items():
    sxx=sum(x*x for x,_ in xy); sxy=sum(x*y for x,y in xy)
    print(f"  {s:10} {len(xy):2} batches  g = {1-sxy/sxx:.2f}" if sxx>0 else f"  {s:10} -")
