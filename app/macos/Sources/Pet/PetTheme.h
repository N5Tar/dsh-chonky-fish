#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

static const CGFloat kPetBubbleMinWidth = 196.0;
static const CGFloat kPetBubbleMaxWidth = 284.0;
static const CGFloat kPetBubbleCornerRadius = 16.0;
static const CGFloat kPetBubbleTailHeight = 9.0;
static const CGFloat kPetBubbleTailHalfWidth = 8.0;
static const CGFloat kPetBubbleHeaderHeight = 22.0;
static const CGFloat kPetBubblePadX = 13.0;
static const CGFloat kPetBubblePadTop = 9.0;
static const CGFloat kPetBubblePadBottom = 10.0;
static const CGFloat kPetBubbleMaxTextHeight = 176.0;

static const CGFloat kPetInputWidth = 284.0;
static const CGFloat kPetInputHeight = 42.0;
static const CGFloat kPetOverlayGap = 8.0;
static const CGFloat kPetOverlayScreenMargin = 12.0;

static inline NSColor *PetAccentBlue(void) {
    return [NSColor colorWithSRGBRed:0.039 green:0.400 blue:0.839 alpha:1.0];
}

static inline NSColor *PetSuccessGreen(void) {
    return [NSColor colorWithSRGBRed:0.141 green:0.631 blue:0.376 alpha:1.0];
}

static inline NSColor *PetErrorRed(void) {
    return [NSColor colorWithSRGBRed:0.820 green:0.204 blue:0.247 alpha:1.0];
}

static inline BOOL PetIsDarkAppearance(NSAppearance * _Nullable appearance) {
    if (!appearance) return NO;
    return [appearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameDarkAqua, NSAppearanceNameAqua]] == NSAppearanceNameDarkAqua;
}

NS_ASSUME_NONNULL_END
