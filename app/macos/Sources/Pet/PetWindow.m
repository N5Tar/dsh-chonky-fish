#import <Cocoa/Cocoa.h>

const CGFloat PetEdge = 144;
const CGFloat PetMargin = 16;
const CGFloat PetHidden = 30;

NSRect PetFrame(NSRect visible, BOOL hidden) {
    CGFloat side = hidden ? PetHidden : PetEdge;
    return NSMakeRect(NSMaxX(visible) - PetMargin - side, NSMinY(visible) + PetMargin, side, side);
}

@interface PetPanel : NSPanel
@end

@implementation PetPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

PetPanel *PetPanelCreate(NSRect frame) {
    PetPanel *panel = [[PetPanel alloc] initWithContentRect:frame
                                                  styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                                    backing:NSBackingStoreBuffered
                                                      defer:NO];
    panel.floatingPanel = YES;
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorFullScreenAuxiliary;
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = NO;
    panel.hidesOnDeactivate = NO;
    panel.ignoresMouseEvents = YES;
    return panel;
}
