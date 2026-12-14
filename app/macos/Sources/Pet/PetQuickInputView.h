#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

@interface PetQuickInputPanel : NSPanel
+ (instancetype)createQuickInputPanel;
@end

@interface PetQuickInputView : NSView
@property (nonatomic, copy, nullable) void (^onSubmit)(NSString *text);
@property (nonatomic, copy, nullable) void (^onStop)(void);
@property (nonatomic, copy, nullable) void (^onEscape)(void);
@property (nonatomic, readonly) NSTextField *inputField;
- (void)setRunning:(BOOL)running;
- (void)clearInput;
@end

NS_ASSUME_NONNULL_END
