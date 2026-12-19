package mcenv.mixin;

import mcenv.Det;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.dedicated.DedicatedServer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/** Start frozen: the world only advances when the env unfreezes or steps it, never during wall-clock setup time. */
@Mixin(DedicatedServer.class)
public abstract class DedicatedServerMixin {
    @Inject(method = "initServer", at = @At("RETURN"))
    private void mcenv$startFrozen(CallbackInfoReturnable<Boolean> cir) {
        if (Det.ON) ((MinecraftServer) (Object) this).tickRateManager().setFrozen(true);
    }
}
