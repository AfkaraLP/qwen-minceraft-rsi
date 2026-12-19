"""Per-task token efficiency for clean training only. Grader R already includes health."""
from collections import defaultdict

DESCRIPTION='centered within task: health-adjusted progress * relative token multiplier (max 1.2) * budget factor (1 to 0.9 over last 20% of usable budget) minus 0.1 per repetitive cutoff (max 0.3)'

def shape(rows):
    groups=defaultdict(list)
    for r in rows:
        if not (0<=r['R']<=1 and r['tokens']>0):
            raise ValueError('Invalid score or token count')
        groups[r['env']].append(r)
    for group in groups.values():
        for r in group:
            shortest=min(o['tokens'] for o in group if o['R']>=r['R'])
            multiplier=1+shortest/r['tokens']/5
            # The runner reserves 512 tokens for a final action. Never reward a short zero.
            fraction=r.get('fraction',0)
            factor=1-.1*max(0,min(1,(fraction-.8)/.2))
            penalty=.1*min(3,r['loops'])
            r.update(shortest=shortest,multiplier=multiplier,penalty=penalty,budget_factor=factor,reward=r['R']*multiplier*factor-penalty)
        mean=sum(r['reward'] for r in group)/len(group)
        for r in group:
            r['advantage']=r['reward']-mean
    return rows
