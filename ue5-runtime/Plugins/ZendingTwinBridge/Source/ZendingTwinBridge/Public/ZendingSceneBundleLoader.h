#pragma once

#include "CoreMinimal.h"
#include "Subsystems/WorldSubsystem.h"
#include "ZendingSceneBundleTypes.h"
#include "ZendingSceneBundleLoader.generated.h"

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FZendingBundleLoadedSignature, bool, bSuccess);

/**
 * Runtime loader for ZENDING UE5 Scene Bundle (`ue5-scene-manifest.json`).
 * Indexes spawned actors by EntityId and AssetCode, enables Nanite on static structures,
 * and preserves Movable mobility for telemetry-driven equipment.
 */
UCLASS()
class ZENDINGTWINBRIDGE_API UZendingSceneBundleLoader : public UWorldSubsystem
{
    GENERATED_BODY()

public:
    UFUNCTION(BlueprintCallable, Category = "Zending|Bundle")
    bool LoadBundleFromDirectory(const FString& BundleDirectory);

    UFUNCTION(BlueprintPure, Category = "Zending|Bundle")
    AActor* FindActorByEntityId(const FString& EntityId) const;

    UFUNCTION(BlueprintPure, Category = "Zending|Bundle")
    TArray<AActor*> FindActorsByAssetCode(const FString& AssetCode) const;

    UFUNCTION(BlueprintPure, Category = "Zending|Bundle")
    const TArray<FZendingRegionView>& GetRegionViews() const { return RegionViews; }

    UFUNCTION(BlueprintPure, Category = "Zending|Bundle")
    const TArray<FZendingBundleEntity>& GetParsedEntities() const { return ParsedEntities; }

    UFUNCTION(BlueprintPure, Category = "Zending|Bundle")
    const FZendingGisAnchor& GetGisAnchor() const { return GisAnchor; }

    UPROPERTY(BlueprintAssignable, Category = "Zending|Bundle")
    FZendingBundleLoadedSignature OnBundleLoaded;

private:
    TMap<FString, TWeakObjectPtr<AActor>> ActorByEntityId;
    TMap<FString, TArray<TWeakObjectPtr<AActor>>> ActorsByAssetCode;
    TArray<FZendingBundleEntity> ParsedEntities;
    TArray<FZendingRegionView> RegionViews;
    FZendingGisAnchor GisAnchor;
};
