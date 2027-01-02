#include "ZendingPixelStreamingBridge.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

void UZendingPixelStreamingBridge::HandleDataChannelMessage(const FString& RawJson)
{
    TSharedPtr<FJsonObject> Msg;
    const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(RawJson);
    if (!FJsonSerializer::Deserialize(Reader, Msg) || !Msg.IsValid())
    {
        return;
    }

    FString Type;
    if (!Msg->TryGetStringField(TEXT("type"), Type))
    {
        return;
    }

    FString RequestId;
    Msg->TryGetStringField(TEXT("requestId"), RequestId);

    const TSharedPtr<FJsonObject>* Payload = nullptr;
    Msg->TryGetObjectField(TEXT("payload"), Payload);

    if (Type == TEXT("command.focusAsset") && Payload && Payload->IsValid())
    {
        FString AssetCode;
        if ((*Payload)->TryGetStringField(TEXT("assetCode"), AssetCode))
        {
            OnFocusAssetCommand.Broadcast(RequestId, AssetCode);
        }
    }
    else if (Type == TEXT("command.regionView") && Payload && Payload->IsValid())
    {
        FString ViewId;
        bool bAnimate = true;
        if ((*Payload)->TryGetStringField(TEXT("viewId"), ViewId))
        {
            (*Payload)->TryGetBoolField(TEXT("animate"), bAnimate);
            OnRegionViewCommand.Broadcast(RequestId, ViewId, bAnimate);
        }
    }
    else if (
        Type == TEXT("command.globalOverview")
        || Type == TEXT("command.startAutoPatrol")
        || Type == TEXT("command.startManualRoam")
        || Type == TEXT("command.clearSelection")
        || Type == TEXT("command.cancelFocusAsset")
        || Type == TEXT("command.cancelRegionView")
        || Type == TEXT("host.regionViews")
    )
    {
        OnRuntimeActionCommand.Broadcast(RequestId, Type);
    }
    else if ((Type == TEXT("command.focusGeoPoint") || Type == TEXT("focusGeoPoint")) && Payload && Payload->IsValid())
    {
        double Lon = 0.0, Lat = 0.0, Alt = 0.0;
        if ((*Payload)->TryGetNumberField(TEXT("longitude"), Lon) && (*Payload)->TryGetNumberField(TEXT("latitude"), Lat))
        {
            (*Payload)->TryGetNumberField(TEXT("altitudeMeters"), Alt);
            OnFocusGeoPointCommand.Broadcast(RequestId, Lon, Lat, Alt);
        }
    }
}

FString UZendingPixelStreamingBridge::BuildAssetClickedJson(const FString& EntityId, const FString& AssetCode, const FString& DeviceType) const
{
    TSharedRef<FJsonObject> Root = MakeShared<FJsonObject>();
    Root->SetStringField(TEXT("type"), TEXT("event.assetClicked"));

    TSharedRef<FJsonObject> Payload = MakeShared<FJsonObject>();
    if (!EntityId.IsEmpty()) Payload->SetStringField(TEXT("entityId"), EntityId);
    if (!AssetCode.IsEmpty()) Payload->SetStringField(TEXT("assetCode"), AssetCode);
    if (!DeviceType.IsEmpty()) Payload->SetStringField(TEXT("deviceType"), DeviceType);
    Root->SetObjectField(TEXT("payload"), Payload);

    FString Output;
    const TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Output);
    FJsonSerializer::Serialize(Root, Writer);
    return Output;
}

namespace
{
    FString BuildStructuredResultJson(
        const FString& ResultType,
        const FString& RequestId,
        bool bOk,
        const FString& PayloadOrErrorJson)
    {
        TSharedRef<FJsonObject> Root = MakeShared<FJsonObject>();
        Root->SetStringField(TEXT("type"), ResultType);
        Root->SetStringField(TEXT("requestId"), RequestId);
        Root->SetBoolField(TEXT("ok"), bOk);

        const FString FieldKey = bOk ? TEXT("payload") : TEXT("error");
        TSharedPtr<FJsonObject> ParsedObj;
        const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(PayloadOrErrorJson);
        if (FJsonSerializer::Deserialize(Reader, ParsedObj) && ParsedObj.IsValid())
        {
            Root->SetObjectField(FieldKey, ParsedObj);
        }
        else if (!bOk)
        {
            TSharedRef<FJsonObject> FallbackErr = MakeShared<FJsonObject>();
            FallbackErr->SetStringField(TEXT("code"), TEXT("INTERNAL_ERROR"));
            FallbackErr->SetStringField(TEXT("message"), PayloadOrErrorJson.IsEmpty() ? TEXT("UE5 command failed.") : PayloadOrErrorJson);
            Root->SetObjectField(FieldKey, FallbackErr);
        }
        else if (!PayloadOrErrorJson.IsEmpty())
        {
            TSharedRef<FJsonObject> FallbackPayload = MakeShared<FJsonObject>();
            FallbackPayload->SetStringField(TEXT("detail"), PayloadOrErrorJson);
            Root->SetObjectField(FieldKey, FallbackPayload);
        }

        FString Output;
        const TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Output);
        FJsonSerializer::Serialize(Root, Writer);
        return Output;
    }
}

FString UZendingPixelStreamingBridge::BuildCommandResultJson(const FString& RequestId, bool bOk, const FString& PayloadOrErrorJson) const
{
    return BuildStructuredResultJson(TEXT("command.result"), RequestId, bOk, PayloadOrErrorJson);
}

FString UZendingPixelStreamingBridge::BuildRegionViewsJson(const FString& RequestId, const TArray<FZendingRegionView>& Views) const
{
    TSharedRef<FJsonObject> Root = MakeShared<FJsonObject>();
    Root->SetStringField(TEXT("type"), TEXT("viewer.regionViews"));
    Root->SetStringField(TEXT("requestId"), RequestId);

    TArray<TSharedPtr<FJsonValue>> Items;
    for (const FZendingRegionView& View : Views)
    {
        TSharedRef<FJsonObject> Entry = MakeShared<FJsonObject>();
        Entry->SetStringField(TEXT("id"), View.ViewId);
        Entry->SetStringField(TEXT("name"), View.Name);
        Items.Add(MakeShared<FJsonValueObject>(Entry));
    }
    TSharedRef<FJsonObject> Payload = MakeShared<FJsonObject>();
    Payload->SetArrayField(TEXT("views"), Items);
    Root->SetObjectField(TEXT("payload"), Payload);

    FString Output;
    const TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Output);
    FJsonSerializer::Serialize(Root, Writer);
    return Output;
}

FString UZendingPixelStreamingBridge::BuildRegionViewResultJson(const FString& RequestId, bool bOk, const FString& PayloadOrErrorJson) const
{
    return BuildStructuredResultJson(TEXT("viewer.regionViewResult"), RequestId, bOk, PayloadOrErrorJson);
}
