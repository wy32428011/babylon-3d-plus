#include "ZendingGisCesiumAdapter.h"

void UZendingGisCesiumAdapter::ApplyGisAnchor(const FZendingGisAnchor& Anchor)
{
    AppliedAnchor = Anchor;
    // Project Blueprints bind this event to ACesiumGeoreference::SetOriginLongitudeLatitudeHeight
    // so the C++ module compiles even when CesiumForUnreal headers are optional.
}
