#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

@interface PetView : NSView
@property (nonatomic, copy, nullable) void (^onQuickChatTap)(void);
@property (nonatomic, copy, nullable) void (^onAnchorChanged)(NSRect petFrame, BOOL hidden);
- (instancetype)initWithFrame:(NSRect)frame root:(NSURL *)root;
- (void)resumeIfAllowed;
- (void)showPet;
- (void)shutdown;
@end

extern PetView *PetViewCreate(NSRect frame, NSURL *root);

NS_ASSUME_NONNULL_END
