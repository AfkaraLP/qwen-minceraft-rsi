package mcenv;

import java.util.concurrent.atomic.AtomicLong;
import net.minecraft.util.RandomSource;

/** Deterministic randomness for rollouts. Off unless MCENV_RNG_SEED is set; all rollouts of a task share the seed. */
public final class Det {
    public static final boolean ON;
    public static final long SEED;
    static {
        String s = System.getenv("MCENV_RNG_SEED");
        ON = s != null && !s.isEmpty();
        SEED = ON ? Long.parseLong(s) : 0L;
        if (ON) System.out.println("[mcenv-determinism] seeded randomness, seed " + SEED);
    }

    /** MCENV_DEBUG=<file>: append a line per event, to diff two runs. */
    public static final boolean DEBUG = System.getenv("MCENV_DEBUG") != null;
    private static java.io.PrintWriter LOG;
    public static synchronized void log(String line) {
        try {
            if (LOG == null) LOG = new java.io.PrintWriter(new java.io.FileWriter(System.getenv("MCENV_DEBUG"), true), true);
            LOG.println(line);
        } catch (java.io.IOException ignored) {}
    }

    private static final AtomicLong COUNTER = new AtomicLong();

    /** Replaces counter ^ System.nanoTime(): same sequence on every run. */
    public static long nextUniqueSeed() {
        return mix(SEED ^ mix(COUNTER.incrementAndGet()));
    }

    /** Random used by natural spawning for one spawn attempt, keyed on place and time, not on how many draws came before. */
    public static final ThreadLocal<RandomSource> SPAWN = new ThreadLocal<>();
    private static final ThreadLocal<long[]> LAST = ThreadLocal.withInitial(() -> new long[] {Long.MIN_VALUE, 0, 0, 0});

    /** Called once per (category, chunk, tick), in a fixed category order. */
    public static void beginSpawnAttempt(long clock, int cx, int cz) {
        long[] last = LAST.get();
        // Several categories try the same chunk in the same tick, in a fixed order: count them.
        if (last[0] == clock && last[1] == cx && last[2] == cz) last[3]++;
        else { last[0] = clock; last[1] = cx; last[2] = cz; last[3] = 0; }
        long h = mix(SEED ^ 0x5DEECE66DL);
        h = mix(h ^ clock);
        h = mix(h ^ cx * 0x9E3779B97F4A7C15L);
        h = mix(h ^ cz * 0xC2B2AE3D27D4EB4FL);
        h = mix(h ^ last[3]);
        SPAWN.set(RandomSource.create(h));
    }

    public static long mix(long z) {
        z = (z ^ (z >>> 30)) * 0xBF58476D1CE4E5B9L;
        z = (z ^ (z >>> 27)) * 0x94D049BB133111EBL;
        return z ^ (z >>> 31);
    }
}
