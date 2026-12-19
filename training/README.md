# Clean 6 training helpers

The [model statistics](https://huggingface.co/AfkaraLP/Qwen4-35B-A3B-Minecraft-Clean6/tree/main/stats) include the per-episode inputs and outputs of the reward calculation. Download training.csv and run the following from this directory to check it.

```python
import csv
from math import isclose
from efficiency_reward import shape

with open("training.csv") as f:
    rows = list(csv.DictReader(f))

expected = [float(row["advantage"]) for row in rows]
for row in rows:
    for key in ("R", "tokens", "loops", "fraction"):
        row[key] = float(row[key])
shape(rows)
assert all(isclose(r["advantage"], a, abs_tol=1e-8) for r, a in zip(rows, expected))
```

Each task ID appears in one collection step here. When reusing the calculation on repeated tasks, pass one collection step at a time. The score already includes the health adjustment. The multiplier compares output length with the shortest attempt scoring at least as well. A late-budget discount and repetition penalty apply before the group mean is subtracted.

`repetition.py` counts low-diversity sequences at token cutoffs in recorded model calls. `rl_windows.py` splits token sequences while masking previously supervised positions. These utilities do not launch a trainer.
