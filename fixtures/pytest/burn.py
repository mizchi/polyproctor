import math
import os

# Fixed amount of CPU work, calibrated by gen.mjs: 14743 iterations ~ 1ms.
ITERS_PER_MS = 14743
SCALE = float(os.environ.get("PROCTOR_BURN_SCALE", "1"))


def burn(ms):
    x = 1.0
    for i in range(int(ms * ITERS_PER_MS * SCALE)):
        x += math.sqrt(x + i)
    return x
