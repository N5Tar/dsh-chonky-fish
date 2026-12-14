#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

extern NSNotificationName const ChonkyFishHostReadyNotification;

@interface PetHostProcess : NSObject
+ (instancetype)shared;
- (void)startInBackground;
- (NSInteger)currentPort;
- (NSInteger)ensureRunningPort;
- (void)syncPreventIdleSleepPreference:(BOOL)enabled;
- (void)shutdown;
@end

NS_ASSUME_NONNULL_END
