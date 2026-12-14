#import "PetPowerGuard.h"
#import <IOKit/pwr_mgt/IOPMLib.h>

NSString *const ChonkyFishPreventSleepChangedNotification = @"ChonkyFishPreventSleepChangedNotification";

@implementation PetPowerGuard {
    dispatch_queue_t _queue;
    IOPMAssertionID _assertionId;
    BOOL _preventIdleSleep;
}

+ (instancetype)shared {
    static PetPowerGuard *guard;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        guard = [[PetPowerGuard alloc] init];
    });
    return guard;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _queue = dispatch_queue_create("local.chonkyfish.pet.power-guard", DISPATCH_QUEUE_SERIAL);
        _assertionId = kIOPMNullAssertionID;
        _preventIdleSleep = NO;
    }
    return self;
}

- (BOOL)preventIdleSleep {
    __block BOOL current = NO;
    dispatch_sync(_queue, ^{
        current = self->_preventIdleSleep;
    });
    return current;
}

- (void)setPreventIdleSleep:(BOOL)enabled {
    dispatch_async(_queue, ^{
        if (enabled) {
            if (self->_assertionId == kIOPMNullAssertionID) {
                IOPMAssertionID aid = kIOPMNullAssertionID;
                IOReturn rc = IOPMAssertionCreateWithName(
                    kIOPMAssertionTypePreventUserIdleSystemSleep,
                    kIOPMAssertionLevelOn,
                    CFSTR("ChonkyFish Desktop Schedule & Companion"),
                    &aid
                );
                if (rc == kIOReturnSuccess) {
                    self->_assertionId = aid;
                }
            }
            self->_preventIdleSleep = (self->_assertionId != kIOPMNullAssertionID);
        } else {
            if (self->_assertionId != kIOPMNullAssertionID) {
                IOPMAssertionRelease(self->_assertionId);
                self->_assertionId = kIOPMNullAssertionID;
            }
            self->_preventIdleSleep = NO;
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            [[NSNotificationCenter defaultCenter] postNotificationName:ChonkyFishPreventSleepChangedNotification object:self];
        });
    });
}

- (void)releaseAssertion {
    dispatch_sync(_queue, ^{
        self->_preventIdleSleep = NO;
        if (self->_assertionId != kIOPMNullAssertionID) {
            IOPMAssertionRelease(self->_assertionId);
            self->_assertionId = kIOPMNullAssertionID;
        }
    });
}

@end
