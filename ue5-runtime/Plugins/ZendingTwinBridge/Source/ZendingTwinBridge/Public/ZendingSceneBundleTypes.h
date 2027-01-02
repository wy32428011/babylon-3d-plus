#pragma once

#include "CoreMinimal.h"
#include "ZendingSceneBundleTypes.generated.h"

UENUM(BlueprintType)
enum class EZendingMobility : uint8
{
    Static UMETA(DisplayName = "Static (Nanite/Lumen)"),
    Movable UMETA(DisplayName = "Movable (Telemetry Driven)")
};

USTRUCT(BlueprintType)
struct FZendingUe5Transform
{
    GENERATED_BODY()

    /** UE5 Left-Handed Z-Up Centimeters */
    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FVector LocationCm = FVector::ZeroVector;

    /** UE5 FRotator (Pitch, Yaw, Roll in Degrees) */
    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FRotator RotationDeg = FRotator::ZeroRotator;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FVector Scale3D = FVector::OneVector;
};

USTRUCT(BlueprintType)
struct FZendingBundleEntity
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FString EntityId;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FString Name;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FString AssetCode;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FString DeviceType;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FString ModelRelativePath;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    EZendingMobility Mobility = EZendingMobility::Static;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    bool bNaniteEnabled = true;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    bool bVisible = true;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FZendingUe5Transform Transform;
};

USTRUCT(BlueprintType)
struct FZendingRegionView
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FString ViewId;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FString Name;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FVector CameraLocationCm = FVector::ZeroVector;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|Bundle")
    FVector TargetLocationCm = FVector::ZeroVector;
};

USTRUCT(BlueprintType)
struct FZendingGisAnchor
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadWrite, Category = "Zending|GIS")
    bool bEnabled = false;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|GIS")
    double Longitude = 0.0;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|GIS")
    double Latitude = 0.0;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|GIS")
    double AltitudeMeters = 0.0;

    UPROPERTY(BlueprintReadWrite, Category = "Zending|GIS")
    double TrueNorthOffsetDegrees = 0.0;
};
