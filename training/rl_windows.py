"""Loss masks index predictions, so mask[i] labels tokens[i+1]."""
import math

def windows(sample, limit):
    t, m, lp = (sample[k] for k in ("tokens","mask","logprobs"))
    if limit < 2 or len(t)-1 != len(m) or len(lp) != len(m):
        raise ValueError("Invalid training sequence or context limit")
    if not math.isfinite(sample["advantage"]) or any(not math.isfinite(p) for p in lp):
        raise ValueError("Non-finite advantage or recorded log probability")
    # Keep at least half the context on continuation windows. Right-align
    # the final window to retain the longest possible prefix of recent history.
    lo = 0
    while lo < len(m):
        hi = min(len(m), limit-1 if not lo else lo + limit//2)
        start = max(0, hi+1-limit)
        if any(m[lo:hi]):
            yield dict(sample, tokens=t[start:hi+1], mask=[0]*(lo-start)+m[lo:hi],
                       logprobs=lp[start:hi], offset=start)
        lo = hi

def exclude_repeated_targets(sample, minimum=512):
    """Mask positive targets in generated windows with at most eight distinct IDs.

    Use a sliding window within each contiguous generated span. This catches
    short repeated phrases and near-identical loops without crossing prompts.
    Negative advantages still train against the loop. Never change context.
    """
    if sample['advantage'] <= 0:
        return 0
    tokens, mask = sample['tokens'], sample['mask']
    if len(mask) != len(tokens)-1:
        raise ValueError('Bad mask alignment')
    counts = {}
    ranges = []
    start = 0
    for i, active in enumerate(mask):
        if not active:
            counts.clear()
            start = i+1
            continue
        token = tokens[i+1]
        counts[token] = counts.get(token,0)+1
        if i-start+1 > minimum:
            old = tokens[start+1]
            counts[old] -= 1
            if not counts[old]:
                del counts[old]
            start += 1
        if i-start+1 == minimum and len(counts) <= 8:
            # Keep unrelated tokens at the edges of a loop.
            if not ranges or ranges[-1][1] < start:
                ranges.append([start,i+1])
            else:
                ranges[-1][1] = i+1
    removed = 0
    for a,b in ranges:
        freq = {t: 0 for t in tokens[a+1:b+1]}
        for i in range(a,b):
            freq[tokens[i+1]] += 1
        for i in range(a,b):
            if freq[tokens[i+1]] >= min(8,minimum):
                mask[i] = 0
                removed += 1
    return removed

def episode_scales(samples):
    """Normalize once per episode across all its disjoint target windows."""
    from collections import Counter
    tokens=Counter()
    for s in samples:
        tokens[s['group'],s['tag']]+=sum(s['mask'])
    sizes=Counter(g for (g,t),n in tokens.items() if n)
    return {key:1/(sizes[key[0]]*n) for key,n in tokens.items() if n}
