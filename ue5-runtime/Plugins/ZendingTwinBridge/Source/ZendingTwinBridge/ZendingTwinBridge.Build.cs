using UnrealBuildTool;

public class ZendingTwinBridge : ModuleRules
{
    public ZendingTwinBridge(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

        PublicDependencyModuleNames.AddRange(new string[]
        {
            "Core",
            "CoreUObject",
            "Engine",
            "Json",
            "JsonUtilities",
            "HTTP",
            "WebSockets",
            "Niagara"
        });

        PrivateDependencyModuleNames.AddRange(new string[]
        {
            "PixelStreaming2",
            "PixelStreaming2Core"
        });
    }
}
