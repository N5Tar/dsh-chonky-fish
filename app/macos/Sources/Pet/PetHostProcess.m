#import "PetHostProcess.h"
#import "PetPowerGuard.h"
#import "PetBuildConfig.h"
#import <fcntl.h>
#import <signal.h>

NSNotificationName const ChonkyFishHostReadyNotification = @"ChonkyFishHostReadyNotification";
NSNotificationName const ChonkyFishHostStoppedNotification = @"ChonkyFishHostStoppedNotification";
NSNotificationName const ChonkyFishPluginResultNotification = @"ChonkyFishPluginResultNotification";
NSNotificationName const ChonkyFishLocaleChangedNotification = @"ChonkyFishLocaleChangedNotification";

static NSDictionary *ReadObject(NSString *line, NSString *prefix) {
    NSData *payload = [[line substringFromIndex:prefix.length] dataUsingEncoding:NSUTF8StringEncoding];
    id object = [NSJSONSerialization JSONObjectWithData:payload options:0 error:NULL];
    return [object isKindOfClass:NSDictionary.class] ? object : nil;
}

static BOOL SendCommand(NSTask *task, NSDictionary *command) {
    if (!task.running) return NO;
    NSMutableData *frame = [[NSJSONSerialization dataWithJSONObject:command options:0 error:NULL] mutableCopy];
    if (!frame) return NO;
    [frame appendBytes:"\n" length:1];
    NSPipe *pipe = task.standardInput;
    return [pipe.fileHandleForWriting writeData:frame error:NULL];
}

static NSSet<NSString *> *ActivePlugins(NSDictionary *catalog) {
    NSDictionary *factories = CHONKYFISH_NATIVE_FACTORIES;
    NSMutableSet *active = [NSMutableSet set];
    for (NSDictionary *row in catalog[@"plugins"]) {
        if (![row isKindOfClass:NSDictionary.class] || ![row[@"id"] isKindOfClass:NSString.class]) continue;
        NSString *identifier = row[@"id"];
        NSArray *binding = factories[identifier];
        if (![catalog[@"active"] containsObject:identifier]) continue;
        if (!binding && row[@"native"]) continue;
        if (binding && (![binding[0] isEqual:row[@"native"]] || ![binding[1] isEqual:row[@"version"]])) continue;
        [active addObject:identifier];
    }
    // The JS catalog predates native version checks. Removing one mismatched
    // factory can also invalidate its owner and transitive dependents.
    NSUInteger previous;
    do {
        previous = active.count;
        for (NSString *identifier in active.allObjects) {
            NSArray *binding = factories[identifier];
            for (NSString *dependency in binding[2]) {
                if ([active containsObject:dependency]) continue;
                [active removeObject:identifier];
                break;
            }
        }
    } while (active.count != previous);
    return active;
}

@implementation PetHostProcess {
    dispatch_queue_t _lifecycleQueue;
    NSObject *_stateLock;
    NSTask *_task;
    dispatch_semaphore_t _ended;
    NSInteger _port;
    NSMutableData *_stdoutBuffer;
    NSDictionary *_catalog;
    NSSet<NSString *> *_active;
    BOOL _changePending;
    BOOL _shuttingDown;
    NSString *_currentLocale;
    NSString *_availabilityID;
    void (^_whenAvailable)(void);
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
        _stateLock = [NSObject new];
        _stdoutBuffer = [NSMutableData data];
        _currentLocale = @"zh-CN";
    }
    return self;
}

- (void)post:(NSNotificationName)name task:(NSTask *)task info:(NSDictionary *)info {
    dispatch_async(dispatch_get_main_queue(), ^{
        @synchronized (self->_stateLock) {
            // Deliver teardown before any later host's ready notification, even on an immediate retry.
            if (self->_shuttingDown || (task && self->_task != task)) return;
        }
        [[NSNotificationCenter defaultCenter] postNotificationName:name object:self userInfo:info];
    });
}

// Split complete byte frames before decoding. A UTF-8 plugin title may span pipe reads.
- (void)consume:(NSData *)chunk task:(NSTask *)task ready:(dispatch_semaphore_t)ready {
    @synchronized (_stateLock) {
        if (_task != task || _shuttingDown) return;
        [_stdoutBuffer appendData:chunk];
        NSData *newline = [NSData dataWithBytes:"\n" length:1];
        while (_stdoutBuffer.length) {
            NSRange nl = [_stdoutBuffer rangeOfData:newline options:0 range:NSMakeRange(0, _stdoutBuffer.length)];
            if (nl.location == NSNotFound) break;
            NSString *line = [[NSString alloc] initWithBytes:_stdoutBuffer.bytes length:nl.location encoding:NSUTF8StringEncoding];
            [_stdoutBuffer replaceBytesInRange:NSMakeRange(0, NSMaxRange(nl)) withBytes:NULL length:0];
            if ([line hasPrefix:@"PLUGINS="]) {
                NSDictionary *catalog = ReadObject(line, @"PLUGINS=");
                if (![catalog[@"active"] isKindOfClass:NSArray.class] ||
                    ![catalog[@"revision"] isKindOfClass:NSString.class] ||
                    ![catalog[@"plugins"] isKindOfClass:NSArray.class]) continue;
                _catalog = catalog;
                // Only the launch handshake activates native factories. Later snapshots are pending changes.
                if (!_port) _active = ActivePlugins(catalog);
            } else if ([line hasPrefix:@"PORT="] && _active && !_port) {
                NSString *value = [line substringFromIndex:@"PORT=".length];
                NSInteger port = value.integerValue;
                if (port < 1 || port > UINT16_MAX || ![value isEqual:@(port).stringValue]) continue;
                _port = port;
                [self post:ChonkyFishHostReadyNotification task:task info:@{@"port": @(port)}];
                dispatch_semaphore_signal(ready);
            } else if ([line hasPrefix:@"PREF:preventIdleSleep="] && _port && [_active containsObject:@CHONKYFISH_PLUGIN_PREFERENCES]) {
                [PetPowerGuard.shared setPreventIdleSleep:[[line substringFromIndex:@"PREF:preventIdleSleep=".length] boolValue]];
            } else if ([line hasPrefix:@"PREF:locale="]) {
                NSString *loc = [line substringFromIndex:@"PREF:locale=".length];
                if ([loc isEqual:@"zh-CN"] || [loc isEqual:@"en"]) {
                    if (![_currentLocale isEqual:loc]) {
                        _currentLocale = [loc copy];
                        [self post:ChonkyFishLocaleChangedNotification task:task info:@{@"locale": _currentLocale, @"source": @"companion"}];
                    }
                }
            } else if ([line hasPrefix:@"PET_AVAILABILITY="] && _availabilityID) {
                NSDictionary *answer = ReadObject(line, @"PET_AVAILABILITY=");
                if (![_availabilityID isEqual:answer[@"requestId"]]) continue;
                void (^show)(void) = _whenAvailable;
                _availabilityID = nil;
                _whenAvailable = nil;
                if (answer.count == 2 && answer[@"available"] == (__bridge id)kCFBooleanTrue) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        @synchronized (self->_stateLock) {
                            if (self->_task != task || self->_shuttingDown) return;
                        }
                        show();
                    });
                }
            } else if ([line hasPrefix:@"PLUGIN_RESULT="] && _changePending) {
                _changePending = NO;
                NSDictionary *result = ReadObject(line, @"PLUGIN_RESULT=");
                [self post:ChonkyFishPluginResultNotification task:task info:result ?: @{@"ok":@NO}];
            }
        }
    }
}

- (NSInteger)ensureRunningOnLifecycleQueue {
    @synchronized (_stateLock) {
        if (_shuttingDown) return 0;
        if (_task) return _task.running ? _port : 0;
    }
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@CHONKYFISH_NODE];
    task.arguments = @[@CHONKYFISH_PAGE_SERVER];
    NSMutableDictionary *environment = [NSProcessInfo.processInfo.environment mutableCopy];
    environment[@"CHONKYFISH_DESKTOP_PARENT"] = @"1";
    NSString *systemLocale = environment[@"CHONKYFISH_SYSTEM_LOCALE"] ?: NSLocale.preferredLanguages.firstObject;
    if (systemLocale.length) environment[@"CHONKYFISH_SYSTEM_LOCALE"] = systemLocale;
    NSString *bundleID = NSBundle.mainBundle.bundleIdentifier ?: NSProcessInfo.processInfo.processName;
    NSString *appSupport = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject.path;
    NSString *cachesBase = [NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject.path;
    NSString *libraryBase = [NSFileManager.defaultManager URLsForDirectory:NSLibraryDirectory inDomains:NSUserDomainMask].firstObject.path;
    if (appSupport.length && bundleID.length) {
        environment[@"CHONKYFISH_STORAGE_ATTACHMENTS"] = [[appSupport stringByAppendingPathComponent:bundleID]
            stringByAppendingPathComponent:@CHONKYFISH_WORK_ATTACHMENT_DIR];
    }
    NSMutableArray<NSString *> *cacheRoots = [NSMutableArray array];
    if (cachesBase.length && bundleID.length) [cacheRoots addObject:[cachesBase stringByAppendingPathComponent:bundleID]];
    if (libraryBase.length && bundleID.length) {
        [cacheRoots addObject:[[libraryBase stringByAppendingPathComponent:@"WebKit"] stringByAppendingPathComponent:bundleID]];
    }
    if (cacheRoots.count) environment[@"CHONKYFISH_STORAGE_CACHES"] = [cacheRoots componentsJoinedByString:@":"];
    task.environment = environment;
    NSPipe *output = [NSPipe pipe];
    NSPipe *input = [NSPipe pipe];
    task.standardOutput = output;
    task.standardInput = input;
    fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1);

    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    dispatch_semaphore_t ended = dispatch_semaphore_create(0);
    __weak NSTask *weakTask = task;
    __weak PetHostProcess *weakSelf = self;
    output.fileHandleForReading.readabilityHandler = ^(NSFileHandle *handle) {
        NSData *data = handle.availableData;
        if (data.length) [weakSelf consume:data task:weakTask ready:ready];
        else handle.readabilityHandler = nil;
    };
    task.terminationHandler = ^(NSTask *stopped) {
        output.fileHandleForReading.readabilityHandler = nil;
        PetHostProcess *host = weakSelf;
        if (host) {
            @synchronized (host->_stateLock) {
                if (host->_task == stopped) {
                    host->_task = nil;
                    host->_port = 0;
                    host->_active = nil;
                    host->_catalog = nil;
                    host->_availabilityID = nil;
                    host->_whenAvailable = nil;
                    [PetPowerGuard.shared releaseAssertion];
                    [host post:ChonkyFishHostStoppedNotification task:nil info:@{@"pending":@(host->_changePending)}];
                    host->_changePending = NO;
                }
            }
        }
        dispatch_semaphore_signal(ended);
        dispatch_semaphore_signal(ready);
    };

    @synchronized (_stateLock) {
        if (_shuttingDown || ![task launchAndReturnError:NULL]) {
            output.fileHandleForReading.readabilityHandler = nil;
            return 0;
        }
        [_stdoutBuffer setLength:0];
        _catalog = nil;
        _active = nil;
        _port = 0;
        _ended = ended;
        _task = task;
    }
    if (dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, CHONKYFISH_STARTUP_TIMEOUT_MS * NSEC_PER_MSEC))) {
        if (task.running) [task terminate];
        return 0;
    }
    return [self currentPort];
}

- (NSInteger)currentPort {
    @synchronized (_stateLock) {
        return !_shuttingDown && _task.running ? _port : 0;
    }
}

- (void)startInBackground {
    dispatch_async(_lifecycleQueue, ^{ [self ensureRunningOnLifecycleQueue]; });
}

- (void)prepareWithCompletion:(void (^)(NSInteger))completion {
    dispatch_async(_lifecycleQueue, ^{
        NSInteger port = [self ensureRunningOnLifecycleQueue];
        dispatch_async(dispatch_get_main_queue(), ^{
            @synchronized (self->_stateLock) {
                if (self->_shuttingDown) return;
            }
            completion(port);
        });
    });
}

- (NSInteger)ensureRunningPort {
    __block NSInteger port = 0;
    dispatch_sync(_lifecycleQueue, ^{ port = [self ensureRunningOnLifecycleQueue]; });
    return port;
}

- (BOOL)isPluginActive:(NSString *)identifier {
    @synchronized (_stateLock) {
        return [self currentPort] && [_active containsObject:identifier];
    }
}

- (BOOL)isCompanionReadOnly {
    @synchronized (_stateLock) {
        // Unknown or older launch handshakes cannot enable cross-domain notices.
        return ![self currentPort] || _catalog[@"readOnly"] != (__bridge id)kCFBooleanFalse;
    }
}

- (NSString *)currentLocale {
    @synchronized (_stateLock) {
        return _currentLocale ?: @"zh-CN";
    }
}

- (BOOL)isEnglish {
    return [[self currentLocale] isEqual:@"en"];
}

- (void)updateLocale:(NSString *)locale source:(NSString *)source {
    if (![locale isEqual:@"zh-CN"] && ![locale isEqual:@"en"]) return;
    BOOL changed = NO;
    @synchronized (_stateLock) {
        if (![_currentLocale isEqual:locale]) {
            _currentLocale = [locale copy];
            changed = YES;
        }
    }
    if (changed) {
        [self post:ChonkyFishLocaleChangedNotification task:nil info:@{@"locale": locale, @"source": source ?: @""}];
    }
}

// Query only a one-bit quiet/busy decision. The request ID is independent of all work IDs.
- (void)ifPetAvailable:(void (^)(void))show {
    NSString *token = NSUUID.UUID.UUIDString;
    @synchronized (_stateLock) {
        if (_availabilityID || self.isCompanionReadOnly || ![self isPluginActive:@CHONKYFISH_PLUGIN_WORK_NOTICE]) return;
        if (!SendCommand(_task, @{@"type":@"pet.availability", @"requestId":token})) return;
        _availabilityID = token;
        _whenAvailable = [show copy];
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, CHONKYFISH_WORK_AVAILABILITY_TIMEOUT_MS * NSEC_PER_MSEC),
                   dispatch_get_main_queue(), ^{
        @synchronized (self->_stateLock) {
            if (![self->_availabilityID isEqual:token]) return;
            self->_availabilityID = nil;
            self->_whenAvailable = nil;
        }
    });
}

- (NSDictionary *)plugin:(NSString *)identifier revision:(NSString *)revision {
    @synchronized (_stateLock) {
        if (![self currentPort] || _changePending || ![_catalog[@"revision"] isEqual:revision]) return nil;
        for (id plugin in _catalog[@"plugins"]) {
            if ([plugin isKindOfClass:NSDictionary.class] && [plugin[@"id"] isEqual:identifier]) return plugin;
        }
        return nil;
    }
}

// Only use the catalog received from our child. Include transitive dependencies selected for next launch.
- (NSArray<NSDictionary *> *)dependentsOf:(NSString *)identifier revision:(NSString *)revision {
    @synchronized (_stateLock) {
        if (![self plugin:identifier revision:revision]) return @[];
        NSMutableArray<NSString *> *queue = [NSMutableArray arrayWithObject:identifier];
        NSMutableArray *affected = [NSMutableArray array];
        for (NSUInteger index = 0; index < queue.count; index++) {
            for (NSDictionary *row in _catalog[@"plugins"]) {
                if (![row isKindOfClass:NSDictionary.class] || ![row[@"enabled"] isEqual:@YES] ||
                    ![row[@"id"] isKindOfClass:NSString.class] || [queue containsObject:row[@"id"]] ||
                    ![row[@"requires"] isKindOfClass:NSArray.class] || ![row[@"requires"] containsObject:queue[index]]) continue;
                [queue addObject:row[@"id"]];
                [affected addObject:row];
            }
        }
        return affected;
    }
}

- (BOOL)requestPlugin:(NSString *)identifier enabled:(BOOL)enabled revision:(NSString *)revision {
    @synchronized (_stateLock) {
        if (![self plugin:identifier revision:revision]) return NO;
        _changePending = SendCommand(_task, @{@"type":@"plugins.set", @"id":identifier,
                                              @"enabled":@(enabled), @"revision":revision});
        return _changePending;
    }
}

- (void)syncPreventIdleSleepPreference:(BOOL)enabled {
    if (![self isPluginActive:@CHONKYFISH_PLUGIN_PREFERENCES]) return;
    NSInteger port = [self currentPort];
    if (port <= 0) return;
    NSString *urlText = [NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)port, @CHONKYFISH_ROUTE_PREFERENCES];
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:urlText]];
    req.HTTPMethod = @"PUT";
    [req setValue:@"application/json" forHTTPHeaderField:@"content-type"];
    req.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{@"preventIdleSleep":@(enabled)} options:0 error:NULL];
    // The host echoes successfully persisted values over the launch pipe.
    [[[NSURLSession sharedSession] dataTaskWithRequest:req] resume];
}

- (void)shutdown {
    NSTask *task;
    dispatch_semaphore_t ended;
    @synchronized (_stateLock) {
        if (_shuttingDown) return;
        _shuttingDown = YES;
        _availabilityID = nil;
        _whenAvailable = nil;
        _port = 0;
        task = _task;
        ended = _ended;
        if (task.running) {
            SendCommand(task, @{@"type":@"shutdown"});
            NSPipe *input = task.standardInput;
            [input.fileHandleForWriting closeAndReturnError:NULL];
        }
    }
    [PetPowerGuard.shared releaseAssertion];
    if (!task || !ended) return;
    if (dispatch_semaphore_wait(ended, dispatch_time(DISPATCH_TIME_NOW, CHONKYFISH_SHUTDOWN_TIMEOUT_MS * NSEC_PER_MSEC))) {
        if (task.running) [task terminate];
    }
}

@end
