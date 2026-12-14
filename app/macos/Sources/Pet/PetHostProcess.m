#import "PetHostProcess.h"
#import "PetPowerGuard.h"
#import "PetBuildConfig.h"

NSNotificationName const ChonkyFishHostReadyNotification = @"ChonkyFishHostReadyNotification";

@implementation PetHostProcess {
    dispatch_queue_t _lifecycleQueue;
    NSObject *_stateLock;
    NSTask *_task;
    NSInteger _port;
    NSMutableString *_stdoutBuffer;
    BOOL _hasLocalOverride;
    BOOL _localOverrideValue;
    BOOL _shuttingDown;
}

+ (instancetype)shared {
    static PetHostProcess *host;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        host = [[PetHostProcess alloc] init];
    });
    return host;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _lifecycleQueue = dispatch_queue_create("local.chonkyfish.pet.host-process", DISPATCH_QUEUE_SERIAL);
        _stateLock = [[NSObject alloc] init];
        _stdoutBuffer = [NSMutableString string];
        _port = 0;
    }
    return self;
}

- (void)consumeStdoutText:(NSString *)chunkText {
    if (chunkText.length == 0) return;
    NSMutableArray<NSNumber *> *prefUpdates = [NSMutableArray array];
    @synchronized (_stateLock) {
        [_stdoutBuffer appendString:chunkText];
        while (YES) {
            NSRange nl = [_stdoutBuffer rangeOfString:@"\n"];
            if (nl.location == NSNotFound) break;
            NSString *line = [[_stdoutBuffer substringToIndex:nl.location]
                stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
            [_stdoutBuffer deleteCharactersInRange:NSMakeRange(0, NSMaxRange(nl))];
            if ([line hasPrefix:@"PORT="]) {
                NSInteger parsed = [[line substringFromIndex:5] integerValue];
                if (parsed > 0) _port = parsed;
            } else if ([line hasPrefix:@"PREF:preventIdleSleep="]) {
                BOOL val = [[line substringFromIndex:22] integerValue] != 0;
                if (_hasLocalOverride) {
                    if (val == _localOverrideValue) {
                        _hasLocalOverride = NO;
                    }
                    continue;
                }
                [prefUpdates addObject:@(val)];
            }
        }
    }
    for (NSNumber *val in prefUpdates) {
        [PetPowerGuard.shared setPreventIdleSleep:val.boolValue];
    }
}

- (void)sendPreferencePut:(BOOL)enabled port:(NSInteger)port {
    if (port <= 0) return;
    NSString *urlText = [NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)port, @CHONKYFISH_ROUTE_PREFERENCES];
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:urlText]];
    req.HTTPMethod = @"PUT";
    [req setValue:@"application/json" forHTTPHeaderField:@"content-type"];
    NSData *body = [NSJSONSerialization dataWithJSONObject:@{ @"preventIdleSleep": @(enabled) } options:0 error:nil];
    req.HTTPBody = body;
    [[[NSURLSession sharedSession] dataTaskWithRequest:req] resume];
}

- (NSInteger)ensureRunningOnLifecycleQueue {
    @synchronized (_stateLock) {
        if (_shuttingDown) return 0;
        if (_port > 0 && _task && _task.running) return _port;
        _port = 0;
        [_stdoutBuffer setString:@""];
    }

    NSTask *task = [[NSTask alloc] init];
    task.executableURL = [NSURL fileURLWithPath:@CHONKYFISH_NODE];
    task.arguments = @[@CHONKYFISH_PAGE_SERVER];
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;

    __weak PetHostProcess *weakSelf = self;
    task.terminationHandler = ^(NSTask *ended) {
        PetHostProcess *strongSelf = weakSelf;
        if (!strongSelf) return;
        @synchronized (strongSelf->_stateLock) {
            if (strongSelf->_task == ended) {
                strongSelf->_port = 0;
            }
        }
    };

    @synchronized (_stateLock) {
        if (_shuttingDown) return 0;
        _task = task;
    }

    NSError *error = nil;
    if (![task launchAndReturnError:&error]) {
        @synchronized (_stateLock) {
            if (_task == task) {
                _task = nil;
                _port = 0;
            }
        }
        return 0;
    }

    NSFileHandle *handle = pipe.fileHandleForReading;
    NSInteger resolvedPort = 0;
    while (resolvedPort <= 0) {
        @synchronized (_stateLock) {
            if (_shuttingDown) break;
        }
        NSData *chunk = handle.availableData;
        if (chunk.length == 0) break;
        NSString *text = [[NSString alloc] initWithData:chunk encoding:NSUTF8StringEncoding];
        [self consumeStdoutText:text];
        @synchronized (_stateLock) {
            resolvedPort = _port;
        }
    }

    if (resolvedPort <= 0) {
        return 0;
    }

    handle.readabilityHandler = ^(NSFileHandle *fh) {
        NSData *data = fh.availableData;
        if (data.length == 0) {
            fh.readabilityHandler = nil;
            return;
        }
        NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        [weakSelf consumeStdoutText:text];
    };

    BOOL shouldFlushOverride = NO;
    BOOL overrideValue = NO;
    @synchronized (_stateLock) {
        if (resolvedPort > 0 && _hasLocalOverride) {
            shouldFlushOverride = YES;
            overrideValue = _localOverrideValue;
        }
    }
    if (shouldFlushOverride) {
        [self sendPreferencePut:overrideValue port:resolvedPort];
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        [[NSNotificationCenter defaultCenter] postNotificationName:ChonkyFishHostReadyNotification
                                                            object:self
                                                          userInfo:@{ @"port": @(resolvedPort) }];
    });
    return resolvedPort;
}

- (NSInteger)currentPort {
    @synchronized (_stateLock) {
        if (_shuttingDown || !_task || !_task.running) return 0;
        return _port;
    }
}

- (void)startInBackground {
    dispatch_async(_lifecycleQueue, ^{
        [self ensureRunningOnLifecycleQueue];
    });
}

- (NSInteger)ensureRunningPort {
    __block NSInteger port = 0;
    dispatch_sync(_lifecycleQueue, ^{
        port = [self ensureRunningOnLifecycleQueue];
    });
    return port;
}

- (void)syncPreventIdleSleepPreference:(BOOL)enabled {
    [PetPowerGuard.shared setPreventIdleSleep:enabled];
    NSInteger currentPort = 0;
    BOOL running = NO;
    @synchronized (_stateLock) {
        _hasLocalOverride = YES;
        _localOverrideValue = enabled;
        currentPort = _port;
        running = (_task != nil && _task.running);
    }
    if (currentPort > 0 && running) {
        [self sendPreferencePut:enabled port:currentPort];
        return;
    }
    dispatch_async(_lifecycleQueue, ^{
        [self ensureRunningOnLifecycleQueue];
    });
}

- (void)shutdown {
    [PetPowerGuard.shared releaseAssertion];
    NSTask *taskToStop = nil;
    @synchronized (_stateLock) {
        _shuttingDown = YES;
        _port = 0;
        taskToStop = _task;
        _task = nil;
    }
    if (taskToStop && taskToStop.running) {
        [taskToStop terminate];
    }
}

@end
