#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

typedef struct {
    NSRect inputRect;
    NSRect bubbleRect;
    CGFloat tailX;
    BOOL tailOnTop;
} PetOverlayPlacement;

extern PetOverlayPlacement PetComputeOverlayLayout(NSRect petFrame,
                                                   NSRect visibleFrame,
                                                   NSSize bubbleSize,
                                                   BOOL bubbleVisible,
                                                   BOOL inputVisible);

NS_ASSUME_NONNULL_END
