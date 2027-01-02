#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "ZendingTelemetrySubsystem.generated.h"

DECLARE_DYNAMIC_MULTICAST_DELEGATE_ThreeParams(FZendingDeviceTelemetryUpdatedSignature, const FString&, AssetCode, const FString&, DeviceType, const FString&, PayloadJson);

/**
 * Consumes live MQTT/WS telemetry and central-data-platform History Replay v2 (`/api/v1/twin-history/*`)
 * snapshots using the same adapter semantics (`epv` / `json-path`) exported in `ue5-scene-manifest.json`.
 */
UCLASS()
class ZENDINGTWINBRIDGE_API UZendingTelemetrySubsystem : public UGameInstanceSubsystem
{
    GENERATED_BODY()

public:
    UFUNCTION(BlueprintCallable, Category = "Zending|Telemetry")
    void ConfigureMqttEndpoint(const FString& BrokerWsUrl, const TArray<FString>& Topics);

    UFUNCTION(BlueprintCallable, Category = "Zending|Telemetry")
    void ConfigureHistoryReplayEndpoint(const FString& ApiBaseUrl, const FString& ProjectId);

    UFUNCTION(BlueprintCallable, Category = "Zending|Telemetry")
    void DispatchTelemetryPayload(const FString& AssetCode, const FString& DeviceType, const FString& PayloadJson);

    UPROPERTY(BlueprintAssignable, Category = "Zending|Telemetry")
    FZendingDeviceTelemetryUpdatedSignature OnDeviceTelemetryUpdated;

private:
    FString ConfiguredBrokerUrl;
    TArray<FString> SubscribedTopics;
    FString HistoryApiBaseUrl;
    FString HistoryProjectId;
};
