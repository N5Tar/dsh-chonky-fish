#import <Foundation/Foundation.h>

// The only values a pet presenter can receive. No payload, source or action identifier.
typedef NS_ENUM(NSUInteger, WorkNoticeKind) {
    WorkNoticeAttention,
    WorkNoticeCompleted,
    WorkNoticeFailed,
};
