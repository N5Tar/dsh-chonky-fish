#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

extern NSNotificationName const ChonkyFishHostReadyNotification;
extern NSNotificationName const ChonkyFishHostStoppedNotification;
extern NSNotificationName const ChonkyFishPluginResultNotification;

@interface PetHostProcess : NSObject
+ (instancetype)shared;
- (void)startInBackground;
- (NSInteger)currentPort;
- (NSInteger)ensureRunningPort;
- (void)prepareWithCompletion:(void (^)(NSInteger port))completion;
- (BOOL)isPluginActive:(NSString *)identifier;
- (BOOL)isCompanionReadOnly;
- (void)ifPetAvailable:(void (^)(void))show;
- (nullable NSDictionary *)plugin:(NSString *)identifier revision:(NSString *)revision;
- (NSArray<NSDictionary *> *)dependentsOf:(NSString *)identifier revision:(NSString *)revision;
- (BOOL)requestPlugin:(NSString *)identifier enabled:(BOOL)enabled revision:(NSString *)revision;
- (void)syncPreventIdleSleepPreference:(BOOL)enabled;
- (void)shutdown;
@end

NS_ASSUME_NONNULL_END
