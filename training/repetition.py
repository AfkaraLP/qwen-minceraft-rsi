"""Flag low diversity at the end of long, cut-off generations. This is a heuristic."""
import json
from functools import lru_cache

@lru_cache(maxsize=512)
def counts(path, size, modified):
    total = repeats = forced = forced_repeats = 0
    with path.open('rb') as f:
        for line in f:
            if not line.endswith(b'\n'):
                continue
            c = json.loads(line)
            ids = c.get('response_ids') or []
            low = c.get('finish_reason')=='length' and len(ids)>500 and len(set(ids[-500:]))<65
            if c.get('effort')=='high':
                total += 1
                repeats += int(low)
            else:
                forced += 1
                forced_repeats += int(low)
    return total,repeats,forced,forced_repeats

def quality(directory, prefix):
    q=dict(calls=0, repetitive=0, affected=0, forced=0, forced_repetitive=0)
    for path in directory.glob(prefix+'*.jsonl'):
        try:
            st=path.stat()
            n,r,f,fr=counts(path,st.st_size,st.st_mtime_ns)
        except (FileNotFoundError,json.JSONDecodeError):
            continue
        q['calls']+=n
        q['repetitive']+=r
        q['affected']+=int(r>0)
        q['forced']+=f
        q['forced_repetitive']+=fr
    return q
