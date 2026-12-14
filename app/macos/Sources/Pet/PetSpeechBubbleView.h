#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

@interface PetBubblePanel : NSPanel
+ (instancetype)createBubblePanel;
@end

@interface PetSpeechBubbleView : NSView
@property (nonatomic, copy, nullable) void (^onHoverChange)(BOOL hovering);
@property (nonatomic, copy, nullable) void (^onReplyTap)(void);
@property (nonatomic, copy, nullable) void (^onCloseTap)(void);
@property (nonatomic, assign) CGFloat tailX;
@property (nonatomic, assign) BOOL tailOnTop;
@property (nonatomic, assign) BOOL workNotice;
- (void)applyText:(NSString *)text
      statusTitle:(NSString *)statusTitle
         dotColor:(NSColor *)dotColor
   scrollToBottom:(BOOL)scrollToBottom;
- (NSSize)preferredSizeForText:(NSString *)text;
@end

NS_ASSUME_NONNULL_END
