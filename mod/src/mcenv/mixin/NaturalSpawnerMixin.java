package mcenv.mixin;

import mcenv.Det;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.util.RandomSource;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.MobCategory;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.NaturalSpawner;
import net.minecraft.world.level.chunk.LevelChunk;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Natural spawning draws from the level's shared random, so any difference in earlier draws changes every later
 * spawn. Each spawn attempt (one category in one chunk in one tick) instead gets its own random keyed on
 * (seed, clock, chunk, attempt), used for the position, the mob type and the mob's setup (LevelMixin routes
 * level.getRandom() to it while the attempt runs).
 */
@Mixin(NaturalSpawner.class)
public abstract class NaturalSpawnerMixin {
    private static final String SPAWN_AT = "spawnCategoryForPosition(Lnet/minecraft/world/entity/MobCategory;Lnet/minecraft/server/level/ServerLevel;Lnet/minecraft/world/level/chunk/ChunkAccess;Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/NaturalSpawner$SpawnPredicate;Lnet/minecraft/world/level/NaturalSpawner$AfterSpawnCallback;)V";
    private static final String VALID_POS = "isValidSpawnPostitionForType(Lnet/minecraft/server/level/ServerLevel;Lnet/minecraft/world/entity/MobCategory;Lnet/minecraft/world/level/StructureManager;Lnet/minecraft/world/level/chunk/ChunkGenerator;Lnet/minecraft/world/level/biome/MobSpawnSettings$SpawnerData;Lnet/minecraft/core/BlockPos$MutableBlockPos;D)Z";
    private static final String FOR_CHUNK = "spawnCategoryForChunk(Lnet/minecraft/world/entity/MobCategory;Lnet/minecraft/server/level/ServerLevel;Lnet/minecraft/world/level/chunk/LevelChunk;Lnet/minecraft/world/level/NaturalSpawner$SpawnPredicate;Lnet/minecraft/world/level/NaturalSpawner$AfterSpawnCallback;)V";

    @Inject(method = FOR_CHUNK, at = @At("HEAD"))
    private static void mcenv$begin(MobCategory cat, ServerLevel level, LevelChunk chunk, NaturalSpawner.SpawnPredicate p,
                                    NaturalSpawner.AfterSpawnCallback cb, CallbackInfo ci) {
        if (Det.ON) Det.beginSpawnAttempt(level.getOverworldClockTime(), chunk.getPos().x(), chunk.getPos().z());
    }

    @Inject(method = FOR_CHUNK, at = @At("RETURN"))
    private static void mcenv$end(MobCategory cat, ServerLevel level, LevelChunk chunk, NaturalSpawner.SpawnPredicate p,
                                  NaturalSpawner.AfterSpawnCallback cb, CallbackInfo ci) {
        Det.SPAWN.remove();
    }

    @Redirect(method = "getRandomPosWithin(Lnet/minecraft/world/level/Level;Lnet/minecraft/world/level/chunk/LevelChunk;)Lnet/minecraft/core/BlockPos;",
        at = @At(value = "FIELD", target = "Lnet/minecraft/world/level/Level;random:Lnet/minecraft/util/RandomSource;"))
    private static RandomSource mcenv$posRandom(Level level) { return level.getRandom(); }

    @Redirect(method = {SPAWN_AT, VALID_POS}, at = @At(value = "FIELD",
        target = "Lnet/minecraft/server/level/ServerLevel;random:Lnet/minecraft/util/RandomSource;"))
    private static RandomSource mcenv$spawnRandom(ServerLevel level) { return level.getRandom(); }

    @Inject(method = "getMobForSpawn(Lnet/minecraft/server/level/ServerLevel;Lnet/minecraft/world/entity/EntityType;)Lnet/minecraft/world/entity/Mob;", at = @At("RETURN"))
    private static void mcenv$reseedMob(ServerLevel level, EntityType<?> type, CallbackInfoReturnable<Mob> cir) {
        Mob mob = cir.getReturnValue();
        RandomSource r = Det.ON ? Det.SPAWN.get() : null;
        if (mob != null && r != null) mob.getRandom().setSeed(r.nextLong());
    }
}
