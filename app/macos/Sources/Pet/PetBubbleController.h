#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

@interface PetBubbleController : NSObject
- (instancetype)initWithPetWindow:(NSWindow *)petWindow;
- (void)start;
- (void)updatePetFrame:(NSRect)petFrame hidden:(BOOL)hidden;
- (void)toggleQuickInput;
- (void)openQuickInput;
- (void)hideQuickInput;
- (void)shutdown;
@end

NS_ASSUME_NONNULL_END
