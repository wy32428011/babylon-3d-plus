#include "ZendingTelemetrySubsystem.h"

void UZendingTelemetrySubsystem::ConfigureMqttEndpoint(const FString& BrokerWsUrl, const TArray<FString>& Topics)
{
    ConfiguredBrokerUrl = BrokerWsUrl;
    SubscribedTopics = Topics;
}

void UZendingTelemetrySubsystem::ConfigureHistoryReplayEndpoint(const FString& ApiBaseUrl, const FString& ProjectId)
{
    HistoryApiBaseUrl = ApiBaseUrl;
    HistoryProjectId = ProjectId;
}

void UZendingTelemetrySubsystem::DispatchTelemetryPayload(const FString& AssetCode, const FString& DeviceType, const FString& PayloadJson)
{
    OnDeviceTelemetryUpdated.Broadcast(AssetCode, DeviceType, PayloadJson);
}
