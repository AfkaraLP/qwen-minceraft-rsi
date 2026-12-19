package mcenv.mixin;

import mcenv.Det;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.level.entity.EntityAccess;
import net.minecraft.world.level.entity.PersistentEntitySectionManager;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Entities get their random from a global counter at construction, and chunk-generated animals are built on worker
 * threads in varying order. Reseed every entity when it enters the world, from what it is, where, and when.
 */
@Mixin(PersistentEntitySectionManager.class)
public abstract class EntityManagerMixin {
    @Inject(method = "addEntity", at = @At("HEAD"))
    private void mcenv$reseed(EntityAccess access, boolean worldGenSpawned, CallbackInfoReturnable<Boolean> cir) {
        if (!Det.ON || !(access instanceof Entity e)) return;
        long h = Det.mix(Det.SEED ^ 0x2545F4914F6CDD1DL);
        h = Det.mix(h ^ e.getType().toString().hashCode());
        h = Det.mix(h ^ e.blockPosition().asLong());
        h = Det.mix(h ^ e.level().getOverworldClockTime());
        e.getRandom().setSeed(h);
        if (Det.DEBUG) Det.log(e.level().getOverworldClockTime() + " add " + e.getType() + " " + e.blockPosition().toShortString());
    }
}
