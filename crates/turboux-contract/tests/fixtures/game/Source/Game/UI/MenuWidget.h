#pragma once
UCLASS(Blueprintable, meta=(Tag="(x)"))
class GAME_API UMenuWidget : public UUserWidget
{
};
UENUM()
enum class EMenuMode : uint8 { A };
