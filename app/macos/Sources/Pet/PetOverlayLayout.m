#import "PetOverlayLayout.h"
#import "PetTheme.h"

PetOverlayPlacement PetComputeOverlayLayout(NSRect petFrame,
                                            NSRect visibleFrame,
                                            NSSize bubbleSize,
                                            BOOL bubbleVisible,
                                            BOOL inputVisible) {
    PetOverlayPlacement out = {
        .inputRect = NSZeroRect,
        .bubbleRect = NSZeroRect,
        .tailX = bubbleSize.width * 0.5,
        .tailOnTop = NO,
    };

    CGFloat margin = kPetOverlayScreenMargin;
    CGFloat gap = kPetOverlayGap;
    CGFloat petCenterX = NSMidX(petFrame);

    BOOL inputBelowPet = (NSMinY(petFrame) - NSMinY(visibleFrame)) >= (kPetInputHeight + gap + margin);

    if (inputVisible) {
        CGFloat ix = petCenterX - kPetInputWidth * 0.5;
        ix = MIN(MAX(NSMinX(visibleFrame) + margin, ix), NSMaxX(visibleFrame) - margin - kPetInputWidth);
        CGFloat iy = inputBelowPet
            ? (NSMinY(petFrame) - gap - kPetInputHeight)
            : (NSMaxY(petFrame) + gap);
        if (!inputBelowPet && iy + kPetInputHeight > NSMaxY(visibleFrame) - margin) {
            iy = MAX(NSMinY(visibleFrame) + margin, NSMinY(petFrame) - gap - kPetInputHeight);
        }
        out.inputRect = NSMakeRect(round(ix), round(iy), kPetInputWidth, kPetInputHeight);
    }

    if (bubbleVisible) {
        CGFloat bx = petCenterX - bubbleSize.width * 0.5;
        bx = MIN(MAX(NSMinX(visibleFrame) + margin, bx), NSMaxX(visibleFrame) - margin - bubbleSize.width);

        CGFloat anchorTopY = (inputVisible && !inputBelowPet) ? NSMaxY(out.inputRect) : NSMaxY(petFrame);
        CGFloat aboveY = anchorTopY + gap;
        BOOL flipBelow = (aboveY + bubbleSize.height > NSMaxY(visibleFrame) - margin);
        CGFloat by = aboveY;
        if (flipBelow) {
            CGFloat anchorBottomY = (inputVisible && inputBelowPet) ? NSMinY(out.inputRect) : NSMinY(petFrame);
            by = MAX(NSMinY(visibleFrame) + margin, anchorBottomY - gap - bubbleSize.height);
        }
        out.bubbleRect = NSMakeRect(round(bx), round(by), bubbleSize.width, bubbleSize.height);
        out.tailOnTop = flipBelow;
        out.tailX = petCenterX - NSMinX(out.bubbleRect);
    }

    return out;
}
