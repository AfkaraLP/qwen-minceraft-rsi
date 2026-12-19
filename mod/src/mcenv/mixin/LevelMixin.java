package mcenv.mixin;

import mcenv.Det;
import net.minecraft.util.RandomSource;
import net.minecraft.world.level.Level;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(Level.class)
public abstract class LevelMixin {
    /** Level seeds its random-tick LCG from netty's ThreadLocalRandom; use the deterministic sequence instead. */
    @Redirect(method = "<init>", at = @At(value = "INVOKE",
        target = "Lnet/minecraft/util/RandomSource;createThreadLocalInstance()Lnet/minecraft/util/RandomSource;"))
    private RandomSource mcenv$threadLocal() {
        return Det.ON ? RandomSource.create(Det.nextUniqueSeed()) : RandomSource.createThreadLocalInstance();
    }

    /** The level's shared random (chunk tick order, random ticks, drops) gets a seed from (seed, dimension), not from
     *  how many randoms other threads happened to create first. */
    @Inject(method = "<init>", at = @At("RETURN"))
    private void mcenv$reseed(CallbackInfo ci) {
        if (!Det.ON) return;
        Level self = (Level) (Object) this;
        self.getRandom().setSeed(Det.mix(Det.SEED ^ self.dimension().identifier().toString().hashCode()));
    }

    /** During a natural spawn attempt, everything that asks the level for randomness gets the attempt's own random. */
    @Inject(method = "getRandom", at = @At("HEAD"), cancellable = true)
    private void mcenv$spawnRandom(CallbackInfoReturnable<RandomSource> cir) {
        if (!Det.ON) return;
        RandomSource r = Det.SPAWN.get();
        if (r != null) cir.setReturnValue(r);
    }
}
