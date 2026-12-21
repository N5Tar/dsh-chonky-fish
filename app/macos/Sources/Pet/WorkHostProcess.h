#import "WorkNotice.h"

// All requests and replies are confined to the main queue. Only pipe I/O and waiting run in the background.
@interface WorkHostProcess : NSObject
@property(nonatomic, copy) void (^notice)(WorkNoticeKind kind);
@property(nonatomic, copy) void (^browserRequest)(NSDictionary *request, void (^finish)(NSDictionary *result));
@property(nonatomic, copy) void (^browserCancel)(NSString *identifier);
- (instancetype)initWithReply:(void (^)(NSDictionary *))reply;
- (void)send:(NSDictionary *)command;
- (void)stop;
+ (void)waitForShutdown;
@end
