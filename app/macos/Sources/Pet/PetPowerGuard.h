#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

extern NSString *const ChonkyFishPreventSleepChangedNotification;

@interface PetPowerGuard : NSObject
+ (instancetype)shared;
- (BOOL)preventIdleSleep;
- (void)setPreventIdleSleep:(BOOL)enabled;
- (void)releaseAssertion;
@end

NS_ASSUME_NONNULL_END
