package mcenv.mixin;

import mcenv.Det;
import net.minecraft.world.level.levelgen.RandomSupport;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/** Every unseeded RandomSource (levels, entities) gets its seed here; make the sequence deterministic. */
@Mixin(RandomSupport.class)
public abstract class RandomSupportMixin {
    @Inject(method = "generateUniqueSeed", at = @At("HEAD"), cancellable = true)
    private static void mcenv$deterministic(CallbackInfoReturnable<Long> cir) {
        if (Det.ON) cir.setReturnValue(Det.nextUniqueSeed());
    }
}
