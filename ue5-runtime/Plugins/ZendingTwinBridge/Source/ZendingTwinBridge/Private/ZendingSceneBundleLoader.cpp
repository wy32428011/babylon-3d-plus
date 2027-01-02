#include "ZendingSceneBundleLoader.h"
#include "Dom/JsonObject.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

namespace
{
    FVector ReadJsonVec3(const TSharedPtr<FJsonObject>& Obj, const FVector& Fallback = FVector::ZeroVector)
    {
        if (!Obj.IsValid()) return Fallback;
        double X = Fallback.X, Y = Fallback.Y, Z = Fallback.Z;
        Obj->TryGetNumberField(TEXT("x"), X);
        Obj->TryGetNumberField(TEXT("y"), Y);
        Obj->TryGetNumberField(TEXT("z"), Z);
        return FVector(X, Y, Z);
    }

    FRotator ReadJsonRotator(const TSharedPtr<FJsonObject>& Obj)
    {
        if (!Obj.IsValid()) return FRotator::ZeroRotator;
        double Pitch = 0.0, Yaw = 0.0, Roll = 0.0;
        Obj->TryGetNumberField(TEXT("pitch"), Pitch);
        Obj->TryGetNumberField(TEXT("yaw"), Yaw);
        Obj->TryGetNumberField(TEXT("roll"), Roll);
        return FRotator(Pitch, Yaw, Roll);
    }
}

bool UZendingSceneBundleLoader::LoadBundleFromDirectory(const FString& BundleDirectory)
{
    ActorByEntityId.Reset();
    ActorsByAssetCode.Reset();
    ParsedEntities.Reset();
    RegionViews.Reset();
    GisAnchor = FZendingGisAnchor();

    const FString ManifestPath = FPaths::Combine(BundleDirectory, TEXT("ue5-scene-manifest.json"));
    FString JsonText;
    if (!FFileHelper::LoadFileToString(JsonText, *ManifestPath))
    {
        OnBundleLoaded.Broadcast(false);
        return false;
    }

    TSharedPtr<FJsonObject> RootObj;
    const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonText);
    if (!FJsonSerializer::Deserialize(Reader, RootObj) || !RootObj.IsValid())
    {
        OnBundleLoaded.Broadcast(false);
        return false;
    }

    int32 SchemaVersion = 0;
    if (!RootObj->TryGetNumberField(TEXT("schemaVersion"), SchemaVersion) || SchemaVersion != 1)
    {
        OnBundleLoaded.Broadcast(false);
        return false;
    }

    // Parse GIS anchor for CesiumGeoreference synchronization
    const TSharedPtr<FJsonObject>* GisObj = nullptr;
    if (RootObj->TryGetObjectField(TEXT("gis"), GisObj) && GisObj && GisObj->IsValid())
    {
        (*GisObj)->TryGetBoolField(TEXT("enabled"), GisAnchor.bEnabled);
        const TSharedPtr<FJsonObject>* OriginObj = nullptr;
        if ((*GisObj)->TryGetObjectField(TEXT("origin"), OriginObj) && OriginObj && OriginObj->IsValid())
        {
            (*OriginObj)->TryGetNumberField(TEXT("longitude"), GisAnchor.Longitude);
            (*OriginObj)->TryGetNumberField(TEXT("latitude"), GisAnchor.Latitude);
            (*OriginObj)->TryGetNumberField(TEXT("altitudeMeters"), GisAnchor.AltitudeMeters);
            (*OriginObj)->TryGetNumberField(TEXT("trueNorthOffsetDegrees"), GisAnchor.TrueNorthOffsetDegrees);
        }
    }

    // Parse entities metadata & transforms for glTFRuntime / Interchange instantiation
    const TArray<TSharedPtr<FJsonValue>>* EntitiesArray = nullptr;
    if (RootObj->TryGetArrayField(TEXT("entities"), EntitiesArray) && EntitiesArray)
    {
        for (const TSharedPtr<FJsonValue>& Entry : *EntitiesArray)
        {
            const TSharedPtr<FJsonObject> EntObj = Entry->AsObject();
            if (!EntObj.IsValid()) continue;
            FZendingBundleEntity Entity;
            EntObj->TryGetStringField(TEXT("entityId"), Entity.EntityId);
            EntObj->TryGetStringField(TEXT("name"), Entity.Name);
            EntObj->TryGetStringField(TEXT("assetCode"), Entity.AssetCode);
            EntObj->TryGetStringField(TEXT("deviceType"), Entity.DeviceType);
            EntObj->TryGetStringField(TEXT("modelPath"), Entity.ModelRelativePath);
            FString MobilityStr;
            if (EntObj->TryGetStringField(TEXT("mobility"), MobilityStr) && MobilityStr == TEXT("Movable"))
            {
                Entity.Mobility = EZendingMobility::Movable;
            }
            EntObj->TryGetBoolField(TEXT("naniteEnabled"), Entity.bNaniteEnabled);
            EntObj->TryGetBoolField(TEXT("visible"), Entity.bVisible);
            const TSharedPtr<FJsonObject>* TransformObj = nullptr;
            if (EntObj->TryGetObjectField(TEXT("transform"), TransformObj) && TransformObj && TransformObj->IsValid())
            {
                const TSharedPtr<FJsonObject>* LocObj = nullptr;
                if ((*TransformObj)->TryGetObjectField(TEXT("locationCm"), LocObj) && LocObj)
                {
                    Entity.Transform.LocationCm = ReadJsonVec3(*LocObj, FVector::ZeroVector);
                }
                const TSharedPtr<FJsonObject>* RotObj = nullptr;
                if ((*TransformObj)->TryGetObjectField(TEXT("rotationDeg"), RotObj) && RotObj)
                {
                    Entity.Transform.RotationDeg = ReadJsonRotator(*RotObj);
                }
                const TSharedPtr<FJsonObject>* ScaleObj = nullptr;
                if ((*TransformObj)->TryGetObjectField(TEXT("scale"), ScaleObj) && ScaleObj)
                {
                    Entity.Transform.Scale3D = ReadJsonVec3(*ScaleObj, FVector::OneVector);
                }
            }
            ParsedEntities.Add(MoveTemp(Entity));
        }
    }

    // Parse region views for DataChannel regionView switching
    const TSharedPtr<FJsonObject>* CamerasObj = nullptr;
    if (RootObj->TryGetObjectField(TEXT("cameras"), CamerasObj) && CamerasObj && CamerasObj->IsValid())
    {
        const TArray<TSharedPtr<FJsonValue>>* ViewsArray = nullptr;
        if ((*CamerasObj)->TryGetArrayField(TEXT("regionViews"), ViewsArray) && ViewsArray)
        {
            for (const TSharedPtr<FJsonValue>& Entry : *ViewsArray)
            {
                const TSharedPtr<FJsonObject> ViewObj = Entry->AsObject();
                if (!ViewObj.IsValid()) continue;
                FZendingRegionView View;
                ViewObj->TryGetStringField(TEXT("id"), View.ViewId);
                ViewObj->TryGetStringField(TEXT("name"), View.Name);
                const TSharedPtr<FJsonObject>* PoseObj = nullptr;
                if (ViewObj->TryGetObjectField(TEXT("pose"), PoseObj) && PoseObj && PoseObj->IsValid())
                {
                    const TSharedPtr<FJsonObject>* LocObj = nullptr;
                    if ((*PoseObj)->TryGetObjectField(TEXT("locationCm"), LocObj) && LocObj)
                    {
                        View.CameraLocationCm = ReadJsonVec3(*LocObj, FVector::ZeroVector);
                    }
                    const TSharedPtr<FJsonObject>* TargetObj = nullptr;
                    if ((*PoseObj)->TryGetObjectField(TEXT("targetCm"), TargetObj) && TargetObj)
                    {
                        View.TargetLocationCm = ReadJsonVec3(*TargetObj, FVector::ZeroVector);
                    }
                }
                RegionViews.Add(MoveTemp(View));
            }
        }
    }

    // Runtime GLB instantiation is delegated to glTFRuntime / Interchange plugin hooks in project Blueprints.
    OnBundleLoaded.Broadcast(true);
    return true;
}

AActor* UZendingSceneBundleLoader::FindActorByEntityId(const FString& EntityId) const
{
    if (const TWeakObjectPtr<AActor>* Found = ActorByEntityId.Find(EntityId))
    {
        return Found->Get();
    }
    return nullptr;
}

TArray<AActor*> UZendingSceneBundleLoader::FindActorsByAssetCode(const FString& AssetCode) const
{
    TArray<AActor*> Result;
    if (const TArray<TWeakObjectPtr<AActor>>* FoundList = ActorsByAssetCode.Find(AssetCode))
    {
        for (const TWeakObjectPtr<AActor>& WeakActor : *FoundList)
        {
            if (AActor* Actor = WeakActor.Get())
            {
                Result.Add(Actor);
            }
        }
    }
    return Result;
}
