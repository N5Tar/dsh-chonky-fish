#import <Cocoa/Cocoa.h>

// The chrome sits above the native website and its agent pointer. Only the
// controls and resize handles consume events; the document stays interactive.
@interface WorkMiniPlayer : NSView
@property(nonatomic, readonly) NSView *backdrop;
@property(copy) void (^place)(NSRect frame, NSSize source);
@property(copy) void (^command)(NSString *action);
- (void)layoutInCanvas:(NSRect)canvas source:(NSSize)source;
- (void)setHuman:(BOOL)human;
@end
