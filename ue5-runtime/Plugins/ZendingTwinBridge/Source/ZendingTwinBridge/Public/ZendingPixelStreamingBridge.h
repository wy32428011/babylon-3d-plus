#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "ZendingSceneBundleTypes.h"
#include "ZendingPixelStreamingBridge.generated.h"

DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FZendingFocusAssetCommandSignature, const FString&, RequestId, const FString&, AssetCode);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_ThreeParams(FZendingRegionViewCommandSignature, const FString&, RequestId, const FString&, ViewId, bool, bAnimate);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FZendingRuntimeActionSignature, const FString&, RequestId, const FString&, ActionName);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_FourParams(FZendingFocusGeoPointSignature, const FString&, RequestId, double, Longitude, double, Latitude, double, AltitudeMeters);

/**
 * Pixel Streaming 2 DataChannel adapter compatible with `zending.digital-twin.bridge` v1.
 * Receives commands from the Web Pixel Streaming shell (`src/ue5-player/`) and emits
 * actor picking (`event.assetClicked`) and command result acknowledgements back.
 */
UCLASS()
class ZENDINGTWINBRIDGE_API UZendingPixelStreamingBridge : public UGameInstanceSubsystem
{
    GENERATED_BODY()

public:
    UFUNCTION(BlueprintCallable, Category = "Zending|PixelStreaming")
    void HandleDataChannelMessage(const FString& RawJson);

    UFUNCTION(BlueprintCallable, Category = "Zending|PixelStreaming")
    FString BuildAssetClickedJson(const FString& EntityId, const FString& AssetCode, const FString& DeviceType) const;

    UFUNCTION(BlueprintCallable, Category = "Zending|PixelStreaming")
    FString BuildCommandResultJson(const FString& RequestId, bool bOk, const FString& PayloadOrErrorJson) const;

    UFUNCTION(BlueprintCallable, Category = "Zending|PixelStreaming")
    FString BuildRegionViewsJson(const FString& RequestId, const TArray<FZendingRegionView>& Views) const;

    UFUNCTION(BlueprintCallable, Category = "Zending|PixelStreaming")
    FString BuildRegionViewResultJson(const FString& RequestId, bool bOk, const FString& PayloadOrErrorJson) const;

    UPROPERTY(BlueprintAssignable, Category = "Zending|PixelStreaming")
    FZendingFocusAssetCommandSignature OnFocusAssetCommand;

    UPROPERTY(BlueprintAssignable, Category = "Zending|PixelStreaming")
    FZendingRegionViewCommandSignature OnRegionViewCommand;

    UPROPERTY(BlueprintAssignable, Category = "Zending|PixelStreaming")
    FZendingRuntimeActionSignature OnRuntimeActionCommand;

    UPROPERTY(BlueprintAssignable, Category = "Zending|PixelStreaming")
    FZendingFocusGeoPointSignature OnFocusGeoPointCommand;
};
