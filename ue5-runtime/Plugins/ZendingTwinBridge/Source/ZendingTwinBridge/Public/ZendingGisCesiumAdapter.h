#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "ZendingSceneBundleTypes.h"
#include "ZendingGisCesiumAdapter.generated.h"

/**
 * Synchronizes `ue5-scene-manifest.json` WGS-84 GIS anchor, 3D Tiles layers, and GeoJSON geofences
 * with Cesium for Unreal (`CesiumGeoreference` / `Cesium3DTileset`) when `manifest.gis.enabled == true`.
 */
UCLASS(ClassGroup=(Zending), meta=(BlueprintSpawnableComponent))
class ZENDINGTWINBRIDGE_API UZendingGisCesiumAdapter : public UActorComponent
{
    GENERATED_BODY()

public:
    UFUNCTION(BlueprintCallable, Category = "Zending|GIS")
    void ApplyGisAnchor(const FZendingGisAnchor& Anchor);

    UFUNCTION(BlueprintPure, Category = "Zending|GIS")
    const FZendingGisAnchor& GetAppliedAnchor() const { return AppliedAnchor; }

private:
    UPROPERTY(VisibleAnywhere, Category = "Zending|GIS")
    FZendingGisAnchor AppliedAnchor;
};
