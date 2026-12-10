# How far the planner's simulation was off, per batch: the batch's actual duration over its
# duration in the plan's simulated schedule, by suite, for the planned runs of a bench (sequential
# and calibration left out), split into rigid plans (admission cap = C) and crowded ones.
#
#   python3 probes/sim-vs-actual.py <dir with run dirs of one bench>
import json,glob,os,sys,statistics as st
from collections import defaultdict
agg=defaultdict(list)
for d in sorted(glob.glob(sys.argv[1]+'/*')):
    b=os.path.basename(d)
    if '-driver-' in d or 'calibrate' in d or 'sequential' in d: continue
    if not (os.path.exists(d+'/plan.json') and os.path.exists(d+'/result.json')): continue
    p=json.load(open(d+'/plan.json')); r=json.load(open(d+'/result.json'))
    sched={s['batch']['id']:s for s in p['schedule']}
    kind='rigid' if p.get('admitCores')==p.get('cores') else 'crowded'
    for x in r['batches']:
        s=sched[x['batch']['id']]
        agg[(x['batch']['suite'],kind)].append((x['endMs']-x['startMs'])/(s['endMs']-s['startMs']))
for k in sorted(agg): print(f"{k[0]:10} {k[1]:8} n={len(agg[k]):2} actual/simulated median {st.median(agg[k]):.2f}  [{min(agg[k]):.2f}-{max(agg[k]):.2f}]")
