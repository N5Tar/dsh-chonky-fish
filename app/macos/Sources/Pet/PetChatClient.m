#import "PetChatClient.h"
#import "PetHostProcess.h"
#import "PetBuildConfig.h"

@interface PetChatClient () <NSURLSessionDataDelegate>
@end

/**
 * 所有流状态（_streamTask / _stopped / _sseBuffer / _reconnectTimer）严格限定在主线程访问，
 * 避免 NSURLSession 后台回调与主线程生命周期调用发生数据竞争。
 */
@implementation PetChatClient {
    NSURLSession *_streamSession;
    NSURLSessionDataTask *_streamTask;
    NSInteger _connectedPort;
    NSMutableData *_sseBuffer;
    BOOL _started;
    BOOL _stopped;
    dispatch_source_t _reconnectTimer;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _sseBuffer = [NSMutableData data];
    }
    return self;
}

- (void)dealloc {
    [self stop];
}

- (void)start {
    if (_started) return;
    _started = YES;
    _stopped = NO;

    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(onHostReady:)
                                                 name:ChonkyFishHostReadyNotification
                                               object:nil];

    NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    config.timeoutIntervalForRequest = 3600;
    config.timeoutIntervalForResource = 86400 * 7;
    config.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    _streamSession = [NSURLSession sessionWithConfiguration:config
                                                   delegate:self
                                              delegateQueue:NSOperationQueue.mainQueue];

    NSInteger port = [PetHostProcess.shared currentPort];
    if (port > 0) {
        [self connectStreamOnPort:port];
    } else {
        [self scheduleReconnectAfter:1.0];
    }
}

- (void)stop {
    _stopped = YES;
    _started = NO;
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    [self cancelReconnectTimer];
    [_streamTask cancel];
    _streamTask = nil;
    _connectedPort = 0;
    [_streamSession invalidateAndCancel];
    _streamSession = nil;
    [_sseBuffer setLength:0];
}

- (void)onHostReady:(NSNotification *)notification {
    if (_stopped) return;
    NSNumber *portNum = notification.userInfo[@"port"];
    NSInteger port = portNum ? portNum.integerValue : [PetHostProcess.shared currentPort];
    if (port > 0 && (!_streamTask || port != _connectedPort)) {
        [self cancelReconnectTimer];
        [self connectStreamOnPort:port];
    }
}

- (void)cancelReconnectTimer {
    if (_reconnectTimer) {
        dispatch_source_cancel(_reconnectTimer);
        _reconnectTimer = nil;
    }
}

- (void)scheduleReconnectAfter:(NSTimeInterval)delaySeconds {
    if (_stopped) return;
    [self cancelReconnectTimer];
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_timer(timer,
                              dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delaySeconds * NSEC_PER_SEC)),
                              DISPATCH_TIME_FOREVER,
                              100 * NSEC_PER_MSEC);
    __weak PetChatClient *weakSelf = self;
    dispatch_source_set_event_handler(timer, ^{
        PetChatClient *strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_stopped) return;
        [strongSelf cancelReconnectTimer];
        NSInteger port = [PetHostProcess.shared currentPort];
        if (port > 0) {
            [strongSelf connectStreamOnPort:port];
        } else {
            [strongSelf scheduleReconnectAfter:1.5];
        }
    });
    dispatch_resume(timer);
    _reconnectTimer = timer;
}

- (void)connectStreamOnPort:(NSInteger)port {
    if (_stopped || !_streamSession || port <= 0) return;
    if (_streamTask) {
        NSURLSessionDataTask *oldTask = _streamTask;
        _streamTask = nil;
        [oldTask cancel];
    }
    [_sseBuffer setLength:0];
    _connectedPort = port;
    NSString *urlString = [NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)port, @CHONKYFISH_ROUTE_CHAT_STREAM];
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:urlString]];
    [req setValue:@"text/event-stream" forHTTPHeaderField:@"Accept"];
    _streamTask = [_streamSession dataTaskWithRequest:req];
    [_streamTask resume];
}

- (void)processSSEEventData:(NSData *)eventData {
    NSString *block = [[NSString alloc] initWithData:eventData encoding:NSUTF8StringEncoding];
    if (block.length == 0) return;
    NSMutableArray<NSString *> *dataLines = [NSMutableArray array];
    for (NSString *rawLine in [block componentsSeparatedByCharactersInSet:[NSCharacterSet newlineCharacterSet]]) {
        if ([rawLine hasPrefix:@"data:"]) {
            NSString *payload = [rawLine substringFromIndex:5];
            if ([payload hasPrefix:@" "]) payload = [payload substringFromIndex:1];
            [dataLines addObject:payload];
        }
    }
    if (dataLines.count == 0) return;
    NSString *jsonText = [dataLines componentsJoinedByString:@"\n"];
    NSData *jsonBytes = [jsonText dataUsingEncoding:NSUTF8StringEncoding];
    if (!jsonBytes) return;
    id parsed = [NSJSONSerialization JSONObjectWithData:jsonBytes options:0 error:nil];
    if (![parsed isKindOfClass:[NSDictionary class]]) return;
    if (!_stopped) {
        [self.delegate petChatClient:self didReceiveSnapshot:(NSDictionary *)parsed];
    }
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)dataTask didReceiveData:(NSData *)data {
    (void)session;
    if (_stopped || dataTask != _streamTask || data.length == 0) return;
    static NSData *sepLF = nil;
    static NSData *sepCRLF = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        sepLF = [@"\n\n" dataUsingEncoding:NSUTF8StringEncoding];
        sepCRLF = [@"\r\n\r\n" dataUsingEncoding:NSUTF8StringEncoding];
    });

    [_sseBuffer appendData:data];
    while (YES) {
        NSRange lfRange = [_sseBuffer rangeOfData:sepLF options:0 range:NSMakeRange(0, _sseBuffer.length)];
        NSRange crlfRange = [_sseBuffer rangeOfData:sepCRLF options:0 range:NSMakeRange(0, _sseBuffer.length)];
        NSRange match = NSMakeRange(NSNotFound, 0);
        if (lfRange.location != NSNotFound && (crlfRange.location == NSNotFound || lfRange.location < crlfRange.location)) {
            match = lfRange;
        } else if (crlfRange.location != NSNotFound) {
            match = crlfRange;
        }
        if (match.location == NSNotFound) break;
        NSData *eventData = [_sseBuffer subdataWithRange:NSMakeRange(0, match.location)];
        [_sseBuffer replaceBytesInRange:NSMakeRange(0, NSMaxRange(match)) withBytes:NULL length:0];
        [self processSSEEventData:eventData];
    }
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    (void)session;
    (void)error;
    if (task != _streamTask) return;
    _streamTask = nil;
    _connectedPort = 0;
    if (!_stopped) {
        [self scheduleReconnectAfter:1.5];
    }
}

- (void)sendText:(NSString *)text {
    NSString *trimmed = [text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (trimmed.length == 0) return;

    __weak PetChatClient *weakSelf = self;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        NSInteger port = [PetHostProcess.shared ensureRunningPort];
        if (port <= 0) {
            dispatch_async(dispatch_get_main_queue(), ^{
                PetChatClient *strongSelf = weakSelf;
                if (strongSelf && !strongSelf->_stopped) {
                    [strongSelf.delegate petChatClient:strongSelf didFailToSend:@"桌面宿主未启动，暂时连不上大肥鱼"];
                }
            });
            return;
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            PetChatClient *strongSelf = weakSelf;
            if (strongSelf && !strongSelf->_stopped && (!strongSelf->_streamTask || strongSelf->_connectedPort != port)) {
                [strongSelf connectStreamOnPort:port];
            }
        });

        NSString *urlString = [NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)port, @CHONKYFISH_ROUTE_CHAT_SEND];
        NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:urlString]];
        req.HTTPMethod = @"POST";
        req.timeoutInterval = 15;
        [req setValue:@"application/json; charset=utf-8" forHTTPHeaderField:@"Content-Type"];
        req.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{ @"text": trimmed } options:0 error:nil];

        NSURLSessionDataTask *task = [[NSURLSession sharedSession] dataTaskWithRequest:req
                                                                     completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            NSHTTPURLResponse *http = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
            if (error || !http || http.statusCode >= 400) {
                NSString *msg = error.localizedDescription ?: @"发送失败";
                if (data.length > 0) {
                    id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                    if ([parsed isKindOfClass:[NSDictionary class]] && [parsed[@"error"] isKindOfClass:[NSString class]]) {
                        msg = parsed[@"error"];
                    }
                }
                dispatch_async(dispatch_get_main_queue(), ^{
                    PetChatClient *strongSelf = weakSelf;
                    if (strongSelf && !strongSelf->_stopped) {
                        [strongSelf.delegate petChatClient:strongSelf didFailToSend:msg];
                    }
                });
            }
        }];
        [task resume];
    });
}

- (void)stopGeneration {
    NSInteger port = [PetHostProcess.shared currentPort];
    if (port <= 0) return;
    NSString *urlString = [NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)port, @CHONKYFISH_ROUTE_CHAT_STOP];
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:urlString]];
    req.HTTPMethod = @"POST";
    req.timeoutInterval = 5;
    [[[NSURLSession sharedSession] dataTaskWithRequest:req] resume];
}

@end
