package mcenv.mixin;

import java.util.List;
import mcenv.Det;
import net.minecraft.server.level.ServerChunkCache;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.util.RandomSource;
import net.minecraft.util.Util;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

/** The spawning-chunk order (which decides who gets mobs once the cap fills) is shuffled with the level's shared
 *  random; shuffle with a random keyed on (seed, clock) instead, so earlier draws elsewhere can't change it. */
@Mixin(ServerChunkCache.class)
public abstract class ServerChunkCacheMixin {
    @Shadow @Final ServerLevel level;

    @Redirect(method = "tickChunks(Lnet/minecraft/util/profiling/ProfilerFiller;J)V", at = @At(value = "INVOKE",
        target = "Lnet/minecraft/util/Util;shuffle(Ljava/util/List;Lnet/minecraft/util/RandomSource;)V"))
    private void mcenv$shuffle(List<?> list, RandomSource random) {
        if (!Det.ON) { Util.shuffle(list, random); return; }
        if (Det.DEBUG) Det.log(level.getOverworldClockTime() + " chunks " + list.size());
        // Sort first: the list's starting order comes from a hash map, which can differ between runs.
        list.sort(java.util.Comparator.comparingLong(c -> ((net.minecraft.world.level.chunk.LevelChunk) c).getPos().pack()));
        Util.shuffle(list, RandomSource.create(Det.mix(Det.SEED ^ 0x7F4A7C15L ^ Det.mix(level.getOverworldClockTime()))));
    }
}
